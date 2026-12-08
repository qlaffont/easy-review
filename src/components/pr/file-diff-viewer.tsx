import { useHotkey } from "@tanstack/react-hotkeys";
import { defaultRangeExtractor, useVirtualizer, type Range } from "@tanstack/react-virtual";
import { diffWords } from "diff";
import {
    ChevronDown,
    ChevronUp,
    Copy,
    Ellipsis,
    FoldVertical,
    MessageSquare,
    PencilLine,
    Plus,
    Search,
    UnfoldVertical,
    X,
} from "lucide-react";
import {
    createContext,
    useCallback,
    useContext,
    useEffect,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
    type CSSProperties,
    type KeyboardEvent as ReactKeyboardEvent,
    type ReactNode,
    type RefObject,
} from "react";
import { createPortal } from "react-dom";

import type { DiffLayout, SplitView } from "#/lib/diff-preferences.ts";
import type {
    DiffLine,
    DiffSide,
    FileDiff,
    FileStubReason,
    PendingLineComment,
    PullRequestFile,
    ReviewThread,
} from "#/lib/session/types.ts";

import { DiffCodeText } from "#/components/pr/diff-code-text.tsx";
import { InlineDiffComments } from "#/components/pr/inline-diff-comments.tsx";
import { MarkdownComposer } from "#/components/pr/markdown-composer.tsx";
import { Button } from "#/components/ui/button.tsx";
import { Checkbox } from "#/components/ui/checkbox.tsx";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
} from "#/components/ui/dropdown-menu.tsx";
import { HelpTooltip } from "#/components/ui/help-tooltip.tsx";
import { Input } from "#/components/ui/input.tsx";
import { DiffLoadingSkeleton } from "#/components/ui/loading.tsx";
import { tokensForDiffLine, useFileSyntaxHighlight, type FileSyntaxMaps } from "#/hooks/use-file-syntax-highlight.ts";
import { collectDiffSearchMatches, searchHighlightsForCell, type DiffSearchMatch } from "#/lib/diff-file-search.ts";
import { clampSplitRatio, SPLIT_RATIO_DEFAULT, SPLIT_RATIO_MAX, SPLIT_RATIO_MIN } from "#/lib/diff-preferences.ts";
import {
    buildVirtualRows,
    lineTargetKey,
    virtualRowAnchorLineIndex,
    virtualRowIndexForLineIndex,
    virtualRowIndexForMatch,
    type LineTarget,
    type SplitRow,
} from "#/lib/diff-rows.ts";
import {
    isLineVisibleInScroller,
    selectionCommentAnchor,
    selectionCommentCoordsFromAnchor,
} from "#/lib/diff-selection-comment.ts";
import { DIFF_EXPAND_CHUNK, expandDiffGap, materializeFileDiff } from "#/lib/session/build-file-diff.ts";
import { isCommentableLine } from "#/lib/session/commentable-lines.ts";
import { buildSuggestionComment, hasSuggestionFence, stripSuggestionFence } from "#/lib/session/suggestion.ts";
import { notifyCopied, notifyError, notifySuccess } from "#/lib/toast.ts";
import { cn } from "#/lib/utils.ts";

const LINE_HEIGHT = 22;
const COMPACT_LINE_HEIGHT = 18;

const STUB_COPY: Record<FileStubReason, { title: string; body: string; canForce: boolean }> = {
    generated: {
        title: "Likely generated",
        body: "Lockfiles and build output are hidden by default so they do not drown the review.",
        canForce: true,
    },
    huge: {
        title: "Large file",
        body: "This blob is over 512 KB. Loading it may slow the tab down.",
        canForce: true,
    },
    binary: {
        title: "Binary file",
        body: "Easy Review cannot show a line diff for this file.",
        canForce: false,
    },
};

type CommentGate = {
    /** Whether GitHub accepts a review comment on the line (inside the file's diff hunks). */
    allows: (target: Pick<LineTarget, "side" | "line">) => boolean;
    /** Why no new comment can be started right now, if so. */
    blockedReason: string | null;
};

const CommentGateContext = createContext<CommentGate>({ allows: () => true, blockedReason: null });

/** An inline comment being written; several can be open at once, like on GitHub. */
export type LineDraft = { target: LineTarget; body: string };

const OUTSIDE_DIFF_HINT = "GitHub only accepts comments on lines inside the diff. Expanded context can't be commented.";

function splitTextLines(text: string | null | undefined): Array<string> {
    if (!text) {
        return [];
    }
    const parts = text.split("\n");
    return text.endsWith("\n") ? parts.slice(0, -1) : parts;
}

export function FileDiffViewer({
    path,
    file,
    diff,
    isLoading,
    error,
    pendingComments,
    threads,
    viewerLogin,
    viewerAvatarUrl,
    minimizeComments,
    commentBlockedReason,
    drafts,
    onDraftsChange,
    previewBaseUrl,
    repository,
    number,
    mentionUsers,
    layout,
    splitView,
    splitRatio,
    hideWhitespace,
    compactLineHeight,
    wrapLines,
    viewed,
    canApplySuggestions,
    onViewedChange,
    onSplitViewChange,
    onSplitRatioChange,
    onLoadAnyway,
    onAddComment,
    onAddSingleComment,
    onRemovePending,
    onUpdatePending,
    onReplyToThread,
    hasPendingReview,
}: {
    path: string;
    file: PullRequestFile | null;
    diff: FileDiff | null;
    isLoading: boolean;
    error: string | null;
    pendingComments: Array<PendingLineComment>;
    threads: Array<ReviewThread>;
    viewerLogin: string | null;
    viewerAvatarUrl: string | null;
    minimizeComments: boolean;
    /** Set when new comments can't be started (commit-range view); shown on hover. */
    commentBlockedReason: string | null;
    /** Comment forms open on this file; kept by the parent so they survive switching files. */
    drafts: ReadonlyArray<LineDraft>;
    onDraftsChange: (drafts: Array<LineDraft>) => void;
    previewBaseUrl: string;
    repository: string;
    number: number;
    canApplySuggestions?: boolean;
    mentionUsers?: Array<{ login: string; name?: string | null; avatarUrl?: string | null }>;
    layout: DiffLayout;
    splitView: SplitView;
    splitRatio: number;
    hideWhitespace: boolean;
    compactLineHeight: boolean;
    wrapLines: boolean;
    viewed: boolean;
    onViewedChange: (viewed: boolean) => void;
    onSplitViewChange: (splitView: SplitView) => void;
    onSplitRatioChange: (ratio: number) => void;
    onLoadAnyway: () => void;
    onAddComment: (target: LineTarget, body: string) => void;
    onAddSingleComment: (target: LineTarget, body: string) => void;
    onRemovePending: (commentId: string) => Promise<void>;
    onUpdatePending: (commentId: string, body: string) => Promise<void>;
    onReplyToThread: (threadId: string, body: string) => Promise<void>;
    /** Any pending comment on the PR, not just this file: GitHub allows one pending review per PR. */
    hasPendingReview: boolean;
}) {
    const [focusKey, setFocusKey] = useState<string | null>(null);
    /** Last clicked line, the start of a Shift+click range. */
    const anchorRef = useRef<{ side: DiffSide; line: number; draftKey: string } | null>(null);
    const [showFullFile, setShowFullFile] = useState(false);
    const [searchOpen, setSearchOpen] = useState(false);
    const [searchQuery, setSearchQuery] = useState("");
    const [activeMatchId, setActiveMatchId] = useState(-1);
    const searchInputRef = useRef<HTMLInputElement>(null);
    const [expansions, setExpansions] = useState<
        Record<string, { fromStart?: number; fromEnd?: number; all?: boolean }>
    >({});

    const effectiveShowFullFile = showFullFile;
    const resolvedDiff = diff?.path === path ? diff : null;

    useEffect(() => {
        setShowFullFile(false);
        setExpansions({});
        setSearchOpen(false);
        setSearchQuery("");
        setActiveMatchId(-1);
    }, [path, hideWhitespace]);

    const fileForPath = file?.path === path ? file : null;
    const commentableLines = fileForPath?.commentableLines;
    const patch = fileForPath?.patch;
    const allows = useCallback(
        (target: Pick<LineTarget, "side" | "line">) => isCommentableLine(commentableLines, target.side, target.line),
        [commentableLines],
    );
    const commentGate = useMemo<CommentGate>(
        () => ({ allows, blockedReason: commentBlockedReason }),
        [allows, commentBlockedReason],
    );

    const sideLines = useMemo(
        () => ({
            LEFT: splitTextLines(resolvedDiff?.beforeText),
            RIGHT: splitTextLines(resolvedDiff?.afterText),
        }),
        [resolvedDiff?.beforeText, resolvedDiff?.afterText],
    );
    const textForRange = useCallback(
        (side: DiffSide, start: number, end: number) => sideLines[side].slice(start - 1, end).join("\n"),
        [sideLines],
    );

    // Lines carrying a comment stay visible even outside the default context (hide whitespace,
    // collapsed context), so no thread or open form is ever hidden in a gap.
    const pinnedKey = [
        ...threads.flatMap((thread) => (thread.line !== null && thread.side ? [`${thread.side}:${thread.line}`] : [])),
        ...pendingComments.flatMap((comment) => (comment.outdated ? [] : [`${comment.side}:${comment.line}`])),
        ...drafts.map((draft) => lineTargetKey(draft.target)),
    ]
        .sort()
        .join(",");
    const pinned = useMemo(() => new Set(pinnedKey ? pinnedKey.split(",") : []), [pinnedKey]);

    const rendered = useMemo(() => {
        if (!resolvedDiff || resolvedDiff.stub || resolvedDiff.beforeText === null || resolvedDiff.afterText === null) {
            return resolvedDiff;
        }

        return materializeFileDiff(path, resolvedDiff.beforeText, resolvedDiff.afterText, {
            ignoreWhitespace: hideWhitespace,
            showFullFile: effectiveShowFullFile,
            expansions: effectiveShowFullFile ? {} : expansions,
            patch,
            pinned,
        });
    }, [resolvedDiff, path, hideWhitespace, effectiveShowFullFile, expansions, patch, pinned]);

    const searchMatches = useMemo(
        () => (rendered?.lines ? collectDiffSearchMatches(rendered.lines, searchQuery, layout, splitView) : []),
        [rendered?.lines, searchQuery, layout, splitView],
    );

    useEffect(() => {
        if (searchMatches.length === 0) {
            setActiveMatchId(-1);
            return;
        }
        setActiveMatchId((current) =>
            searchMatches.some((match) => match.id === current) ? current : searchMatches[0]!.id,
        );
    }, [searchMatches]);

    function openSearch() {
        setSearchOpen(true);
        requestAnimationFrame(() => searchInputRef.current?.focus());
    }

    function closeSearch() {
        setSearchOpen(false);
        setSearchQuery("");
        setActiveMatchId(-1);
    }

    function stepSearchMatch(direction: 1 | -1) {
        if (searchMatches.length === 0) {
            return;
        }
        const currentIndex = searchMatches.findIndex((match) => match.id === activeMatchId);
        const baseIndex = currentIndex === -1 ? 0 : currentIndex;
        const nextIndex = (baseIndex + direction + searchMatches.length) % searchMatches.length;
        setActiveMatchId(searchMatches[nextIndex]!.id);
    }

    // ⌘F opens find-in-file only while the reviewer works in Files changed (virtualized rows defeat
    // the browser's find); elsewhere on the page it stays the browser's.
    const rootRef = useRef<HTMLDivElement>(null);
    const searchOpenRef = useRef(searchOpen);
    searchOpenRef.current = searchOpen;
    useEffect(() => {
        let lastPointerInside = false;
        const area = () => rootRef.current?.closest("#review") ?? rootRef.current;
        const onPointerDown = (event: PointerEvent) => {
            lastPointerInside = event.target instanceof Node && Boolean(area()?.contains(event.target));
        };
        const onKeyDown = (event: KeyboardEvent) => {
            if (!(event.metaKey || event.ctrlKey) || event.altKey || event.key.toLowerCase() !== "f") {
                return;
            }
            const active = document.activeElement;
            const focusInside = active instanceof Node && active !== document.body && Boolean(area()?.contains(active));
            const focusElsewhere = active instanceof Node && active !== document.body && !focusInside;
            if (!focusInside && (focusElsewhere || !lastPointerInside)) {
                return;
            }
            event.preventDefault();
            if (searchOpenRef.current) {
                searchInputRef.current?.focus();
                searchInputRef.current?.select();
                return;
            }
            openSearch();
        };
        document.addEventListener("pointerdown", onPointerDown, true);
        document.addEventListener("keydown", onKeyDown);
        return () => {
            document.removeEventListener("pointerdown", onPointerDown, true);
            document.removeEventListener("keydown", onKeyDown);
        };
    }, []);

    useHotkey(
        "Escape",
        () => {
            if (searchOpen) {
                closeSearch();
            }
        },
        { enabled: searchOpen, ignoreInputs: true },
    );

    const lineHeight = compactLineHeight ? COMPACT_LINE_HEIGHT : LINE_HEIGHT;
    const syntax = useFileSyntaxHighlight(path, diff?.beforeText, diff?.afterText);

    function focusLineNumber(target: Pick<LineTarget, "side" | "line">) {
        requestAnimationFrame(() => {
            rootRef.current
                ?.querySelector<HTMLElement>(`[data-line-number="${lineTargetKey(target)}"]`)
                ?.focus({ preventScroll: true });
        });
    }

    function focusDraft(key: string) {
        setFocusKey(key);
        requestAnimationFrame(() => {
            rootRef.current
                ?.querySelector<HTMLTextAreaElement>(`[data-composer-key="${key}"] textarea`)
                ?.focus({ preventScroll: true });
        });
    }

    function canCommentRange(side: DiffSide, start: number, end: number): boolean {
        for (let line = start; line <= end; line++) {
            if (!allows({ side, line })) {
                return false;
            }
        }
        return true;
    }

    /** Opens (or focuses) the comment form for a line or a range of lines. */
    function openDraft(target: LineTarget, replacingKey?: string) {
        const start = target.startLine ?? target.line;
        if (!canCommentRange(target.side, start, target.line)) {
            notifyError("GitHub only accepts a multi-line comment within one block of the diff.");
            return;
        }
        const normalized: LineTarget = {
            path,
            side: target.side,
            line: target.line,
            text: textForRange(target.side, start, target.line) || target.text,
            ...(start < target.line ? { startLine: start } : {}),
        };
        const key = lineTargetKey(normalized);
        const existing = drafts.find((draft) => lineTargetKey(draft.target) === key);
        const replaced = replacingKey
            ? drafts.find((draft) => lineTargetKey(draft.target) === replacingKey)
            : undefined;
        if (existing && !replaced) {
            focusDraft(key);
            return;
        }
        onDraftsChange([
            ...drafts.filter((draft) => {
                const draftKey = lineTargetKey(draft.target);
                return draftKey !== key && draftKey !== replacingKey;
            }),
            { target: normalized, body: replaced?.body || existing?.body || "" },
        ]);
        setFocusKey(key);
    }

    /** Click on a line number; Shift+click extends the last clicked line into a range, like GitHub. */
    function selectLine(target: LineTarget, extend: boolean) {
        const anchor = anchorRef.current;
        if (extend && anchor && anchor.side === target.side && anchor.line !== target.line) {
            const start = Math.min(anchor.line, target.line);
            const end = Math.max(anchor.line, target.line);
            openDraft({ ...target, line: end, startLine: start }, anchor.draftKey);
            anchorRef.current = { ...anchor, draftKey: lineTargetKey({ side: target.side, line: end }) };
            return;
        }
        anchorRef.current = { side: target.side, line: target.line, draftKey: lineTargetKey(target) };
        openDraft({ path, side: target.side, line: target.line, text: target.text });
    }

    function closeDraft(key: string) {
        const draft = drafts.find((entry) => lineTargetKey(entry.target) === key);
        onDraftsChange(drafts.filter((entry) => lineTargetKey(entry.target) !== key));
        if (draft) {
            focusLineNumber(draft.target);
        }
    }

    function saveDraft(key: string, mode: "stage" | "single") {
        const draft = drafts.find((entry) => lineTargetKey(entry.target) === key);
        const body = draft?.body.trim();
        if (!draft || !body || commentBlockedReason) {
            return;
        }

        if (mode === "stage") {
            onAddComment(draft.target, body);
        } else {
            onAddSingleComment(draft.target, body);
        }
        closeDraft(key);
    }

    function changeDraft(key: string, body: string) {
        onDraftsChange(drafts.map((draft) => (lineTargetKey(draft.target) === key ? { ...draft, body } : draft)));
    }

    // Typing in a form changes `drafts` on every key; rows only depend on where the forms are.
    const draftTargetsKey = drafts
        .map((draft) => `${lineTargetKey(draft.target)}~${draft.target.startLine ?? ""}`)
        .join(",");
    const draftTargets = useMemo(
        () => drafts.map((draft) => draft.target),
        // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed by position, not body
        [draftTargetsKey],
    );

    const selectedKeys = useMemo(() => {
        const keys = new Set<string>();
        for (const target of draftTargets) {
            for (let line = target.startLine ?? target.line; line <= target.line; line++) {
                keys.add(`${target.side}:${line}`);
            }
        }
        return keys;
    }, [draftTargets]);

    return (
        <div ref={rootRef} className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-md border bg-background">
            <FileDiffHeader
                path={path}
                file={file}
                viewed={viewed}
                pendingCount={pendingComments.length}
                splitView={layout === "split" ? splitView : null}
                onSplitViewChange={onSplitViewChange}
                onViewedChange={(next) => {
                    onViewedChange(next);
                    if (next) {
                        setShowFullFile(false);
                        setExpansions({});
                    }
                    notifySuccess(next ? "Marked as viewed" : "Marked as unviewed");
                }}
                showFullFile={effectiveShowFullFile}
                onShowFullFile={() => {
                    setShowFullFile(true);
                    setExpansions({});
                    notifySuccess("Showing full file");
                }}
                onCollapseContext={() => {
                    setShowFullFile(false);
                    setExpansions({});
                    notifySuccess("Collapsed file context");
                }}
                onOpenSearch={openSearch}
            />

            {searchOpen ? (
                <FileDiffSearchBar
                    inputRef={searchInputRef}
                    query={searchQuery}
                    matchCount={searchMatches.length}
                    activeMatchIndex={searchMatches.findIndex((match) => match.id === activeMatchId)}
                    onQueryChange={setSearchQuery}
                    onKeyDown={(event) => {
                        // Enter / Shift+Enter step through matches, like the browser's find bar.
                        if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                            event.preventDefault();
                            stepSearchMatch(event.shiftKey ? -1 : 1);
                        } else if (event.key === "Escape") {
                            event.preventDefault();
                            closeSearch();
                        }
                    }}
                    onPrevious={() => stepSearchMatch(-1)}
                    onNext={() => stepSearchMatch(1)}
                    onClose={closeSearch}
                />
            ) : null}

            {error ? (
                <p className="p-4 text-sm text-destructive">{error}</p>
            ) : isLoading && !resolvedDiff ? (
                <DiffLoadingSkeleton path={path} />
            ) : resolvedDiff?.stub ? (
                <StubPanel stub={resolvedDiff.stub} onLoadAnyway={onLoadAnyway} />
            ) : !rendered || rendered.lines.length === 0 ? (
                <p className="p-4 text-sm text-muted-foreground">No textual changes in this file.</p>
            ) : (
                <div className="flex min-h-0 flex-1 flex-col">
                    {rendered.truncated ? (
                        <p className="border-b bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-200">
                            Showing the first {rendered.lines.length} lines of a longer diff.
                        </p>
                    ) : null}
                    <CommentGateContext.Provider value={commentGate}>
                        <VirtualDiffLines
                            lines={rendered.lines}
                            path={path}
                            layout={layout}
                            splitView={splitView}
                            splitRatio={splitRatio}
                            lineHeight={lineHeight}
                            wrapLines={wrapLines}
                            syntax={syntax}
                            pendingComments={pendingComments}
                            threads={threads}
                            viewerLogin={viewerLogin}
                            viewerAvatarUrl={viewerAvatarUrl}
                            minimizeComments={minimizeComments}
                            previewBaseUrl={previewBaseUrl}
                            repository={repository}
                            number={number}
                            canApplySuggestions={canApplySuggestions}
                            mentionUsers={mentionUsers}
                            drafts={drafts}
                            draftTargets={draftTargets}
                            focusKey={focusKey}
                            selectedKeys={selectedKeys}
                            hasPendingReview={hasPendingReview}
                            textForRange={textForRange}
                            onDraftChange={changeDraft}
                            onCancelDraft={closeDraft}
                            onSaveDraft={saveDraft}
                            onSelectLine={selectLine}
                            onCommentSelection={(target) => {
                                anchorRef.current = {
                                    side: target.side,
                                    line: target.startLine ?? target.line,
                                    draftKey: lineTargetKey(target),
                                };
                                openDraft(target);
                            }}
                            onExpandGap={(gapId, direction) => {
                                if (direction === "full") {
                                    setShowFullFile(true);
                                    setExpansions({});
                                    return;
                                }
                                setShowFullFile(false);
                                setExpansions((current) => expandDiffGap(current, gapId, direction));
                            }}
                            onRemovePending={onRemovePending}
                            onUpdatePending={onUpdatePending}
                            onReplyToThread={onReplyToThread}
                            onSplitRatioChange={onSplitRatioChange}
                            searchMatches={searchMatches}
                            activeMatchId={activeMatchId}
                        />
                    </CommentGateContext.Provider>
                </div>
            )}
        </div>
    );
}

const SPLIT_VIEW_OPTIONS: ReadonlyArray<{ value: SplitView; label: string; hint: string }> = [
    { value: "old", label: "Old", hint: "Show only the old version" },
    { value: "both", label: "Both", hint: "Show old and new side by side" },
    { value: "new", label: "New", hint: "Show only the new version" },
];

function SplitViewToggle({ value, onChange }: { value: SplitView; onChange: (value: SplitView) => void }) {
    return (
        <div
            role="group"
            aria-label="Versions to show"
            className="inline-flex h-7 shrink-0 items-center rounded-md border bg-background p-0.5 text-xs"
        >
            {SPLIT_VIEW_OPTIONS.map((option) => (
                <HelpTooltip key={option.value} label={option.hint}>
                    <button
                        type="button"
                        aria-pressed={value === option.value}
                        className={cn(
                            "h-full cursor-pointer rounded-[5px] px-2 text-muted-foreground transition-colors hover:text-foreground",
                            value === option.value && "bg-muted font-medium text-foreground",
                        )}
                        onClick={() => onChange(option.value)}
                    >
                        {option.label}
                    </button>
                </HelpTooltip>
            ))}
        </div>
    );
}

function FileDiffHeader({
    path,
    file,
    viewed,
    pendingCount,
    splitView,
    onSplitViewChange,
    showFullFile,
    onViewedChange,
    onShowFullFile,
    onCollapseContext,
    onOpenSearch,
}: {
    path: string;
    file: PullRequestFile | null;
    viewed: boolean;
    pendingCount: number;
    /** Null outside the split layout, where there is only one column. */
    splitView: SplitView | null;
    onSplitViewChange: (splitView: SplitView) => void;
    showFullFile: boolean;
    onViewedChange: (viewed: boolean) => void;
    onShowFullFile: () => void;
    onCollapseContext: () => void;
    onOpenSearch: () => void;
}) {
    return (
        <header className="flex shrink-0 flex-wrap items-center gap-2 border-b bg-muted/30 px-2 py-1.5">
            <code
                className="min-w-0 flex-1 truncate font-mono text-xs max-sm:basis-full"
                title={file?.previousPath ? `Renamed from ${file.previousPath}` : path}
            >
                {file?.previousPath && file.previousPath !== path ? (
                    <span className="text-muted-foreground">{file.previousPath} → </span>
                ) : null}
                {path}
            </code>
            <HelpTooltip label="Find in file (⌘F)">
                <Button type="button" variant="ghost" size="icon-sm" className="size-7" onClick={onOpenSearch}>
                    <Search className="size-3.5" aria-hidden="true" />
                    <span className="sr-only">Find in file</span>
                </Button>
            </HelpTooltip>
            <HelpTooltip label="Copy path">
                <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    className="size-7"
                    onClick={() => {
                        void navigator.clipboard.writeText(path).then(
                            () => notifyCopied("path"),
                            () => notifyError("Could not copy path"),
                        );
                    }}
                >
                    <Copy className="size-3.5" aria-hidden="true" />
                    <span className="sr-only">Copy path</span>
                </Button>
            </HelpTooltip>
            {file ? (
                <span className="flex items-center gap-1 text-xs tabular-nums">
                    <span className="text-emerald-600 dark:text-emerald-400">+{file.additions}</span>
                    <span className="text-red-600 dark:text-red-400">−{file.deletions}</span>
                    <DiffStatBars additions={file.additions} deletions={file.deletions} />
                </span>
            ) : null}
            {splitView ? <SplitViewToggle value={splitView} onChange={onSplitViewChange} /> : null}
            <label className="flex cursor-pointer items-center gap-1.5 rounded-md border bg-background px-2 py-1 text-xs">
                <Checkbox checked={viewed} onCheckedChange={(checked) => onViewedChange(checked === true)} />
                Viewed
            </label>
            {pendingCount > 0 ? (
                <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                    <MessageSquare className="size-3.5" aria-hidden="true" />
                    {pendingCount}
                </span>
            ) : null}
            <DropdownMenu>
                <DropdownMenuTrigger asChild>
                    <Button type="button" variant="ghost" size="icon-sm" className="size-7" aria-label="File options">
                        <Ellipsis className="size-3.5" aria-hidden="true" />
                    </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                    {showFullFile ? (
                        <DropdownMenuItem onSelect={onCollapseContext}>
                            <FoldVertical className="size-3.5" aria-hidden="true" />
                            Collapse context
                        </DropdownMenuItem>
                    ) : (
                        <DropdownMenuItem onSelect={onShowFullFile}>
                            <UnfoldVertical className="size-3.5" aria-hidden="true" />
                            Show full file
                        </DropdownMenuItem>
                    )}
                </DropdownMenuContent>
            </DropdownMenu>
        </header>
    );
}

function FileDiffSearchBar({
    inputRef,
    query,
    matchCount,
    activeMatchIndex,
    onQueryChange,
    onKeyDown,
    onPrevious,
    onNext,
    onClose,
}: {
    inputRef: RefObject<HTMLInputElement | null>;
    query: string;
    matchCount: number;
    activeMatchIndex: number;
    onQueryChange: (query: string) => void;
    onKeyDown: (event: ReactKeyboardEvent<HTMLInputElement>) => void;
    onPrevious: () => void;
    onNext: () => void;
    onClose: () => void;
}) {
    const status =
        query.trim().length === 0 ? "" : matchCount === 0 ? "No matches" : `${activeMatchIndex + 1} of ${matchCount}`;

    return (
        <div data-escape-guard="" className="flex shrink-0 items-center gap-2 border-b bg-muted/40 px-2 py-1.5">
            <Search className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
            <Input
                ref={inputRef}
                value={query}
                onChange={(event) => onQueryChange(event.target.value)}
                onKeyDown={onKeyDown}
                placeholder="Find in file…"
                className="h-7 min-w-0 flex-1 font-mono text-xs"
                aria-label="Find in file"
            />
            <span className="w-16 shrink-0 text-right text-xs tabular-nums text-muted-foreground">{status}</span>
            <HelpTooltip label="Previous match (Shift+Enter)">
                <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    className="size-7"
                    disabled={matchCount === 0}
                    onClick={onPrevious}
                >
                    <ChevronUp className="size-3.5" aria-hidden="true" />
                    <span className="sr-only">Previous match</span>
                </Button>
            </HelpTooltip>
            <HelpTooltip label="Next match (Enter)">
                <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    className="size-7"
                    disabled={matchCount === 0}
                    onClick={onNext}
                >
                    <ChevronDown className="size-3.5" aria-hidden="true" />
                    <span className="sr-only">Next match</span>
                </Button>
            </HelpTooltip>
            <HelpTooltip label="Close (Esc)">
                <Button type="button" variant="ghost" size="icon-sm" className="size-7" onClick={onClose}>
                    <X className="size-3.5" aria-hidden="true" />
                    <span className="sr-only">Close find bar</span>
                </Button>
            </HelpTooltip>
        </div>
    );
}

function DiffStatBars({ additions, deletions }: { additions: number; deletions: number }) {
    const total = additions + deletions;
    if (total === 0) {
        return null;
    }

    const blocks = 5;
    const addBlocks = Math.round((additions / total) * blocks);
    const delBlocks = Math.min(blocks - addBlocks, Math.round((deletions / total) * blocks));

    return (
        <span className="ml-0.5 inline-flex gap-px" aria-hidden="true">
            {Array.from({ length: blocks }, (_, index) => (
                <span
                    key={index}
                    className={cn(
                        "size-1.5 rounded-[1px]",
                        index < addBlocks
                            ? "bg-emerald-500"
                            : index < addBlocks + delBlocks
                              ? "bg-red-500"
                              : "bg-muted-foreground/25",
                    )}
                />
            ))}
        </span>
    );
}

function StubPanel({ stub, onLoadAnyway }: { stub: FileStubReason; onLoadAnyway: () => void }) {
    const copy = STUB_COPY[stub];

    return (
        <div className="flex flex-col items-start gap-3 p-6">
            <div>
                <p className="text-sm font-medium">{copy.title}</p>
                <p className="mt-1 text-sm text-muted-foreground">{copy.body}</p>
            </div>
            {copy.canForce ? (
                <Button size="sm" variant="outline" onClick={onLoadAnyway}>
                    Load anyway
                </Button>
            ) : null}
        </div>
    );
}

function LineCommentComposer({
    compose,
    noteValue,
    hasPendingReview,
    disabled,
    autoFocus,
    previewBaseUrl,
    repository,
    number,
    mentionUsers,
    viewerLogin,
    viewerAvatarUrl,
    onNoteChange,
    onCancel,
    onSave,
}: {
    compose: LineTarget;
    noteValue: string;
    hasPendingReview: boolean;
    /** Reason new comments are blocked, shown instead of the submit buttons. */
    disabled: string | null;
    autoFocus: boolean;
    previewBaseUrl: string;
    repository: string;
    number: number;
    mentionUsers?: Array<{ login: string; name?: string | null; avatarUrl?: string | null }>;
    viewerLogin: string | null;
    viewerAvatarUrl: string | null;
    onNoteChange: (value: string) => void;
    onCancel: () => void;
    onSave: (mode: "stage" | "single") => void;
}) {
    const sideLabel = compose.side === "LEFT" ? "L" : "R";
    const author = viewerLogin ?? "you";
    const hasSuggestion = hasSuggestionFence(noteValue);
    const stageLabel = hasPendingReview ? "Add review comment" : "Start a review";
    const canSuggest = compose.side === "RIGHT";
    const canSave = noteValue.trim().length > 0 && !disabled;
    const lineLabel =
        compose.startLine !== undefined
            ? `lines ${sideLabel}${compose.startLine}–${sideLabel}${compose.line}`
            : `line ${sideLabel}${compose.line}`;

    return (
        <div
            data-escape-guard=""
            data-composer-key={lineTargetKey(compose)}
            className="border-y border-amber-200/90 bg-[#fff8c5] px-3 py-2.5 font-sans dark:border-amber-900/50 dark:bg-amber-950"
        >
            <div className="overflow-hidden rounded-md border border-border/80 bg-background shadow-sm">
                <header className="flex items-center gap-2 border-b px-3 py-2">
                    {viewerAvatarUrl ? (
                        <img src={viewerAvatarUrl} alt="" className="size-6 shrink-0 rounded-full" />
                    ) : (
                        <span
                            aria-hidden="true"
                            className="inline-flex size-6 shrink-0 items-center justify-center rounded-full bg-muted text-[10px] font-semibold uppercase"
                        >
                            {author.slice(0, 1)}
                        </span>
                    )}
                    <p className="min-w-0 flex-1 truncate text-sm font-medium">Add a comment on {lineLabel}</p>
                    <div className="flex shrink-0 items-center gap-1">
                        {canSuggest ? (
                            <HelpTooltip
                                label={
                                    hasSuggestion
                                        ? "Remove the suggestion block from this comment"
                                        : "Insert a GitHub suggestion the author can apply in one click"
                                }
                            >
                                <Button
                                    type="button"
                                    size="sm"
                                    variant={hasSuggestion ? "secondary" : "ghost"}
                                    className="h-7 gap-1 px-2 text-xs"
                                    onClick={() => {
                                        if (hasSuggestion) {
                                            onNoteChange(stripSuggestionFence(noteValue));
                                            return;
                                        }
                                        onNoteChange(buildSuggestionComment(noteValue, compose.text ?? ""));
                                    }}
                                >
                                    <PencilLine className="size-3.5" aria-hidden="true" />
                                    {hasSuggestion ? "Remove" : "Suggest"}
                                </Button>
                            </HelpTooltip>
                        ) : null}
                        <Button
                            type="button"
                            size="icon-sm"
                            variant="ghost"
                            className="size-7 text-muted-foreground"
                            aria-label="Cancel comment"
                            onClick={onCancel}
                        >
                            <X className="size-3.5" aria-hidden="true" />
                        </Button>
                    </div>
                </header>

                <div className="p-2">
                    {disabled ? (
                        <p className="mb-2 rounded-md bg-amber-500/10 px-2 py-1.5 text-xs text-amber-800 dark:text-amber-200">
                            {disabled}
                        </p>
                    ) : null}
                    <MarkdownComposer
                        compact
                        autoFocus={autoFocus}
                        value={noteValue}
                        onChange={onNoteChange}
                        rows={hasSuggestion ? 5 : 3}
                        placeholder="Add your comment here, be kind"
                        previewBaseUrl={previewBaseUrl}
                        suggestionOriginal={compose.text ?? ""}
                        suggestionLine={compose.line}
                        repository={repository}
                        mentionUsers={mentionUsers}
                        pullRequestNumber={number}
                        onSubmitKey={() => onSave("stage")}
                        onEscapeKey={() => {
                            if (!noteValue.trim()) {
                                onCancel();
                            }
                        }}
                        className="shadow-sm"
                        footer={
                            <>
                                <Button type="button" size="sm" variant="outline" className="h-7" onClick={onCancel}>
                                    Cancel
                                </Button>
                                {/* GitHub rejects a single comment while the viewer has a pending review. */}
                                {hasPendingReview ? null : (
                                    <Button
                                        type="button"
                                        size="sm"
                                        variant="outline"
                                        className="h-7"
                                        disabled={!canSave}
                                        onClick={() => onSave("single")}
                                    >
                                        Add single comment
                                    </Button>
                                )}
                                <Button
                                    type="button"
                                    size="sm"
                                    disabled={!canSave}
                                    className="h-7 bg-[#1f883d] text-white hover:bg-[#1a7f37] dark:bg-[#238636] dark:hover:bg-[#2ea043]"
                                    onClick={() => onSave("stage")}
                                >
                                    {stageLabel}
                                </Button>
                            </>
                        }
                    />
                </div>
            </div>
        </div>
    );
}

function targetForLine(path: string, line: DiffLine): LineTarget | null {
    if (line.kind === "hunk" || line.kind === "gap") {
        return null;
    }

    const text = line.text ?? "";

    if (line.kind === "del" && line.oldNumber !== null) {
        return { path, line: line.oldNumber, side: "LEFT", text };
    }

    if (line.newNumber !== null) {
        return { path, line: line.newNumber, side: "RIGHT", text };
    }

    if (line.oldNumber !== null) {
        return { path, line: line.oldNumber, side: "LEFT", text };
    }

    return null;
}

function unifiedLineTargets(path: string, line: DiffLine): { left: LineTarget | null; right: LineTarget | null } {
    if (line.kind === "hunk" || line.kind === "gap") {
        return { left: null, right: null };
    }

    const text = line.text ?? "";
    const left = line.oldNumber != null ? { path, line: line.oldNumber, side: "LEFT" as const, text } : null;
    const right = line.newNumber != null ? { path, line: line.newNumber, side: "RIGHT" as const, text } : null;
    return { left, right };
}

function lineTargetFromSelection(
    container: HTMLElement,
    path: string,
): { target: LineTarget; codeEl: HTMLElement } | null {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || !selection.anchorNode) {
        return null;
    }

    const selectedText = selection.toString();
    if (!selectedText.trim()) {
        return null;
    }

    const codeFor = (node: Node | null) => {
        const element = node instanceof Element ? node : (node?.parentElement ?? null);
        const code = element?.closest("[data-diff-code]");
        return code instanceof HTMLElement && container.contains(code) ? code : null;
    };
    const anchorEl = codeFor(selection.anchorNode);
    const focusEl = codeFor(selection.focusNode) ?? anchorEl;
    if (!anchorEl || !focusEl) {
        return null;
    }

    const read = (element: HTMLElement) => ({
        line: Number(element.getAttribute("data-diff-line")),
        side: element.getAttribute("data-diff-side"),
        path: element.getAttribute("data-diff-path"),
    });
    const anchor = read(anchorEl);
    const focus = read(focusEl);
    const side = anchor.side;
    if (anchor.path !== path || !Number.isFinite(anchor.line) || (side !== "LEFT" && side !== "RIGHT")) {
        return null;
    }
    // A selection spanning several lines of one side comments on the whole range.
    const end = focus.side === side && Number.isFinite(focus.line) ? focus.line : anchor.line;
    const start = Math.min(anchor.line, end);
    const last = Math.max(anchor.line, end);

    return {
        target: { path, line: last, side, text: "", ...(start < last ? { startLine: start } : {}) },
        codeEl: last === anchor.line ? anchorEl : focusEl,
    };
}

function codeElementForTarget(container: HTMLElement, target: LineTarget): HTMLElement | null {
    const el = container.querySelector(
        `[data-diff-code][data-diff-path="${CSS.escape(target.path)}"][data-diff-side="${target.side}"][data-diff-line="${String(target.line)}"]`,
    );
    return el instanceof HTMLElement ? el : null;
}

function DiffLineNumber({
    number,
    target,
    primary = true,
    selected,
    onSelect,
}: {
    number: number | null;
    target: LineTarget | null;
    /** Shows the hover "+" (one per row in the unified layout). */
    primary?: boolean;
    selected: boolean;
    onSelect: (target: LineTarget, extend: boolean) => void;
}) {
    const gate = useContext(CommentGateContext);

    if (number == null) {
        return (
            <span className="select-none px-2 text-right text-muted-foreground/70 tabular-nums" aria-hidden="true" />
        );
    }

    const inDiff = target != null && gate.allows(target);
    const clickable = inDiff && gate.blockedReason === null;
    const title = clickable
        ? "Add a comment on this line (Shift+click to comment on a range)"
        : target == null
          ? undefined
          : inDiff
            ? (gate.blockedReason ?? undefined)
            : OUTSIDE_DIFF_HINT;

    return (
        <span
            role={clickable ? "button" : undefined}
            tabIndex={clickable ? 0 : undefined}
            title={title}
            aria-label={clickable ? `Add comment on line ${number}` : undefined}
            {...(target ? { "data-line-number": lineTargetKey(target) } : {})}
            className={cn(
                "relative select-none px-2 text-right text-muted-foreground/70 tabular-nums outline-none",
                clickable &&
                    "cursor-pointer hover:bg-sky-500/15 hover:text-sky-800 focus-visible:bg-sky-500/20 focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-sky-500 dark:hover:bg-sky-500/20 dark:hover:text-sky-200",
                selected && "bg-sky-500/15 font-medium text-sky-700 dark:text-sky-300",
            )}
            onMouseDown={(event) => {
                // Shift+click must not extend a text selection across the code.
                if (clickable && event.shiftKey) {
                    event.preventDefault();
                }
            }}
            onClick={(event) => {
                event.stopPropagation();
                if (clickable) {
                    onSelect(target, event.shiftKey);
                }
            }}
            onKeyDown={(event) => {
                if (!clickable) {
                    return;
                }
                if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    onSelect(target, event.shiftKey);
                }
            }}
        >
            {clickable && primary ? (
                <Plus
                    aria-hidden="true"
                    className="pointer-events-none absolute top-1/2 left-0.5 size-3.5 -translate-y-1/2 rounded-sm bg-sky-600 p-px text-white opacity-0 transition-opacity group-hover/line:opacity-100"
                />
            ) : null}
            {number}
        </span>
    );
}

function DiffCodeCell({
    path,
    target,
    splitSide,
    wrapLines = false,
    children,
}: {
    path: string;
    target: LineTarget | null;
    /** Split column; text turns unselectable while a drag selection runs in the other one. */
    splitSide?: DiffSide;
    wrapLines?: boolean;
    children: ReactNode;
}) {
    return (
        <span
            {...(target
                ? {
                      "data-diff-code": "",
                      "data-diff-path": path,
                      "data-diff-line": target.line,
                      "data-diff-side": target.side,
                  }
                : {})}
            className={cn(
                "block min-w-0 select-text text-foreground",
                wrapLines ? "px-2 whitespace-pre-wrap wrap-anywhere" : "overflow-hidden whitespace-pre",
                splitSide === "LEFT" && "group-data-[select-side=RIGHT]/diff:select-none",
                splitSide === "RIGHT" && "group-data-[select-side=LEFT]/diff:select-none",
            )}
        >
            {wrapLines ? (
                children
            ) : (
                // Only the code scrolls sideways; line numbers stay put, like GitHub.
                <span
                    className="block w-max min-w-full px-2"
                    style={{ transform: "translateX(calc(-1 * var(--diff-scroll-x, 0px)))" }}
                >
                    {children}
                </span>
            )}
        </span>
    );
}

type SelectionPopupState = { target: LineTarget; x: number; y: number; xOffset: number };

function DiffSelectionCommentPopup({
    popup,
    onComment,
}: {
    popup: SelectionPopupState;
    onComment: (target: LineTarget) => void;
}) {
    if (typeof document === "undefined") {
        return null;
    }

    return createPortal(
        <div
            data-diff-selection-comment=""
            data-escape-guard=""
            className="pointer-events-none fixed z-50 -translate-x-1/2 -translate-y-full pb-1.5"
            style={{ left: popup.x, top: popup.y }}
        >
            <Button
                type="button"
                size="sm"
                className="pointer-events-auto h-7 gap-1.5 shadow-md"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => onComment(popup.target)}
            >
                <MessageSquare className="size-3.5" aria-hidden="true" />
                Comment
            </Button>
        </div>,
        document.body,
    );
}

/** Tabs render wider than one column; syntax spans add a little extra width. */
function visualLineLength(text: string): number {
    let length = 0;
    for (const character of text) {
        length += character === "\t" ? 4 : 1;
    }
    return length;
}

function longestLineText(lines: ReadonlyArray<DiffLine>, side?: DiffSide): string | null {
    let longest: string | null = null;
    let max = 0;

    for (const line of lines) {
        if (line.kind === "hunk" || line.kind === "gap") {
            continue;
        }
        if (side === "LEFT" && line.kind === "add") {
            continue;
        }
        if (side === "RIGHT" && line.kind === "del") {
            continue;
        }
        const length = visualLineLength(line.text);
        if (length > max) {
            max = length;
            longest = line.text;
        }
    }

    return longest;
}

const SPLIT_LINE_NUMBER_PX = 48;
const UNIFIED_LINE_NUMBERS_PX = 112;
const CODE_CELL_PADDING_PX = 16;

function expandTabs(text: string): string {
    return text.replace(/\t/g, "    ");
}

function measureTextWidth(text: string, font: string): number {
    if (typeof document === "undefined") {
        return 0;
    }
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d");
    if (!context) {
        return 0;
    }
    context.font = font;
    return context.measureText(expandTabs(text)).width;
}

function measurePaneContentWidth(text: string | null, lineNumbersPx: number, font: string, unifiedPrefix = ""): number {
    if (!text) {
        return 0;
    }
    const textWidth = measureTextWidth(unifiedPrefix + text, font);
    return Math.ceil(lineNumbersPx + CODE_CELL_PADDING_PX + textWidth * 1.04) + 4;
}

function DiffLineWidthProbe({
    text,
    unified = false,
    lineHeight,
    probeRef,
}: {
    text: string;
    unified?: boolean;
    lineHeight: number;
    probeRef: RefObject<HTMLDivElement | null>;
}) {
    return (
        <div
            ref={probeRef}
            className={cn(
                "inline-grid w-max font-mono text-xs",
                unified ? "grid-cols-[3.5rem_3.5rem_minmax(0,max-content)]" : "grid-cols-[3rem_minmax(0,max-content)]",
            )}
            style={{ lineHeight: `${lineHeight}px` }}
        >
            <span className="px-1 text-right text-muted-foreground tabular-nums">9999</span>
            {unified ? <span className="px-1 text-right text-muted-foreground tabular-nums">9999</span> : null}
            <span className="whitespace-pre px-2 text-foreground">
                {unified ? "+" : null}
                {text}
            </span>
        </div>
    );
}

function scrollTrackWidthPx(measuredPx: number): string {
    return measuredPx > 0 ? `${measuredPx}px` : "100%";
}

type HorizontalPane = DiffSide | "unified";

/** Converts a wheel delta to pixels; Firefox reports line or page deltas for mouse wheels. */
function wheelDeltaPx(delta: number, mode: number, lineHeight: number, pageSize: number): number {
    if (mode === 1) {
        return delta * lineHeight;
    }
    if (mode === 2) {
        return delta * pageSize;
    }
    return delta;
}

/**
 * Grid columns for split rows. `--diff-split-ratio` is unitless so the same variable can position
 * the divider handle, which lives outside the scroller and must discount its scrollbar.
 */
function splitColumns(splitView: SplitView): string {
    return splitView === "both" ? "calc(var(--diff-split-ratio) * 100%) minmax(0,1fr)" : "minmax(0,1fr)";
}

function VirtualDiffLines({
    lines,
    path,
    layout,
    splitView,
    splitRatio,
    lineHeight,
    wrapLines,
    syntax,
    pendingComments,
    threads,
    viewerLogin,
    viewerAvatarUrl,
    minimizeComments,
    previewBaseUrl,
    repository,
    number,
    canApplySuggestions,
    mentionUsers,
    drafts,
    draftTargets,
    focusKey,
    selectedKeys,
    hasPendingReview,
    textForRange,
    onDraftChange,
    onCancelDraft,
    onSaveDraft,
    onSelectLine,
    onCommentSelection,
    onExpandGap,
    onRemovePending,
    onUpdatePending,
    onReplyToThread,
    onSplitRatioChange,
    searchMatches,
    activeMatchId,
}: {
    lines: Array<DiffLine>;
    path: string;
    layout: DiffLayout;
    splitView: SplitView;
    splitRatio: number;
    lineHeight: number;
    wrapLines: boolean;
    syntax: FileSyntaxMaps;
    pendingComments: Array<PendingLineComment>;
    threads: Array<ReviewThread>;
    viewerLogin: string | null;
    viewerAvatarUrl: string | null;
    minimizeComments: boolean;
    previewBaseUrl: string;
    repository: string;
    number: number;
    canApplySuggestions?: boolean;
    mentionUsers?: Array<{ login: string; name?: string | null; avatarUrl?: string | null }>;
    drafts: ReadonlyArray<LineDraft>;
    draftTargets: ReadonlyArray<LineTarget>;
    focusKey: string | null;
    selectedKeys: ReadonlySet<string>;
    hasPendingReview: boolean;
    textForRange: (side: DiffSide, start: number, end: number) => string;
    onDraftChange: (key: string, body: string) => void;
    onCancelDraft: (key: string) => void;
    onSaveDraft: (key: string, mode: "stage" | "single") => void;
    onSelectLine: (target: LineTarget, extend: boolean) => void;
    onCommentSelection: (target: LineTarget) => void;
    onExpandGap: (gapId: string, direction: "up" | "down" | "all" | "full") => void;
    onRemovePending: (commentId: string) => Promise<void>;
    onUpdatePending: (commentId: string, body: string) => Promise<void>;
    onReplyToThread: (threadId: string, body: string) => Promise<void>;
    onSplitRatioChange: (ratio: number) => void;
    searchMatches: ReadonlyArray<DiffSearchMatch>;
    activeMatchId: number;
}) {
    const rootRef = useRef<HTMLDivElement>(null);
    const parentRef = useRef<HTMLDivElement>(null);
    const gate = useContext(CommentGateContext);
    const leftScrollRef = useRef<HTMLDivElement>(null);
    const rightScrollRef = useRef<HTMLDivElement>(null);
    const unifiedScrollRef = useRef<HTMLDivElement>(null);
    const [leftScroll, setLeftScroll] = useState(0);
    const [rightScroll, setRightScroll] = useState(0);
    const [unifiedScroll, setUnifiedScroll] = useState(0);
    const [measuredWidths, setMeasuredWidths] = useState({ left: 0, right: 0, unified: 0 });
    const leftProbeRef = useRef<HTMLDivElement>(null);
    const rightProbeRef = useRef<HTMLDivElement>(null);
    const unifiedProbeRef = useRef<HTMLDivElement>(null);
    const [selectionPopup, setSelectionPopup] = useState<SelectionPopupState | null>(null);
    const selectionPopupRef = useRef<SelectionPopupState | null>(null);
    selectionPopupRef.current = selectionPopup;
    /** Classic (non-overlay) vertical scrollbar width, so chrome outside the scroller lines up with rows. */
    const [scrollbarWidth, setScrollbarWidth] = useState(0);

    const showLeft = layout === "split" && splitView !== "new";
    const showRight = layout === "split" && splitView !== "old";
    const bothColumns = showLeft && showRight;

    const virtualRows = useMemo(
        () =>
            buildVirtualRows({
                lines,
                path,
                layout,
                splitView,
                pendingComments,
                threads,
                composers: draftTargets,
            }),
        [lines, path, layout, splitView, pendingComments, threads, draftTargets],
    );
    const virtualRowsRef = useRef(virtualRows);
    virtualRowsRef.current = virtualRows;

    // At least the pane width so short files still fill the editor; grow with long lines for scroll.
    const longestLeft = useMemo(() => longestLineText(lines, "LEFT"), [lines]);
    const longestRight = useMemo(() => longestLineText(lines, "RIGHT"), [lines]);
    const longestUnified = useMemo(() => longestLineText(lines), [lines]);
    const leftTrackWidth = scrollTrackWidthPx(measuredWidths.left);
    const rightTrackWidth = scrollTrackWidthPx(measuredWidths.right);
    const unifiedTrackWidth = scrollTrackWidthPx(measuredWidths.unified);

    useLayoutEffect(() => {
        if (wrapLines) {
            return;
        }

        const root = rootRef.current;
        if (!root) {
            return;
        }

        const font = getComputedStyle(root).font;
        const probeLeft = leftProbeRef.current?.getBoundingClientRect().width ?? 0;
        const probeRight = rightProbeRef.current?.getBoundingClientRect().width ?? 0;
        const probeUnified = unifiedProbeRef.current?.getBoundingClientRect().width ?? 0;

        setMeasuredWidths({
            left: Math.max(probeLeft, measurePaneContentWidth(longestLeft, SPLIT_LINE_NUMBER_PX, font)),
            right: Math.max(probeRight, measurePaneContentWidth(longestRight, SPLIT_LINE_NUMBER_PX, font)),
            unified: Math.max(
                probeUnified,
                measurePaneContentWidth(longestUnified, UNIFIED_LINE_NUMBERS_PX, font, "+"),
            ),
        });
    }, [longestLeft, longestRight, longestUnified, lineHeight, layout, wrapLines]);

    useLayoutEffect(() => {
        const scroller = parentRef.current;
        if (!scroller) {
            return;
        }
        const update = () => setScrollbarWidth(scroller.offsetWidth - scroller.clientWidth);
        update();
        // The content box shrinks when a classic scrollbar appears, which triggers the observer.
        const observer = new ResizeObserver(update);
        observer.observe(scroller);
        return () => observer.disconnect();
    }, []);

    // Keys follow line identity, not array position, so measured heights (and comment thread
    // state) stay attached to the right row when context expands or a composer opens above.
    const getItemKey = useCallback((index: number) => virtualRows[index]?.key ?? index, [virtualRows]);

    const virtualizer = useVirtualizer({
        count: virtualRows.length,
        getScrollElement: () => parentRef.current,
        getItemKey,
        estimateSize: (index) => {
            const row = virtualRows[index];
            if (!row) {
                return lineHeight;
            }
            if (row.kind === "notes") {
                return 140;
            }
            if (row.kind === "compose") {
                return 280;
            }
            if (row.kind === "unified") {
                return row.line.kind === "gap" ? 34 : lineHeight;
            }
            return row.row.kind === "gap" ? 34 : lineHeight;
        },
        measureElement: (element) => element.getBoundingClientRect().height,
        overscan: 24,
        // Open comment forms stay mounted off-screen: remounting would lose focus, caret and
        // uploads, and autofocus would yank the scroll back to them.
        rangeExtractor: useCallback(
            (range: Range) => {
                const indexes = defaultRangeExtractor(range);
                const extra = virtualRows.flatMap((row, index) =>
                    row.kind === "compose" && !indexes.includes(index) ? [index] : [],
                );
                return extra.length === 0 ? indexes : [...indexes, ...extra].sort((a, b) => a - b);
            },
            [virtualRows],
        ),
    });

    // Keep the reader on the same line when the presentation changes (layout, visible versions,
    // wrapping, line height) instead of resetting to the top or landing at a stale pixel offset.
    const viewKey = `${layout}:${splitView}:${wrapLines}:${lineHeight}`;
    const viewKeyRef = useRef(viewKey);
    const anchorLineIndexRef = useRef<number | null>(null);
    const restoringAnchorRef = useRef(false);

    useLayoutEffect(() => {
        if (viewKeyRef.current === viewKey) {
            return;
        }
        viewKeyRef.current = viewKey;
        // Heights measured for the previous presentation no longer apply.
        virtualizer.measure();
        const anchor = anchorLineIndexRef.current;
        const index = anchor === null ? -1 : virtualRowIndexForLineIndex(virtualRows, anchor);
        if (index >= 0) {
            restoringAnchorRef.current = true;
            virtualizer.scrollToIndex(index, { align: "start" });
        }
        // Runs once per presentation change; rows and virtualizer are read at that moment.
        // eslint-disable-next-line react-hooks/exhaustive-deps -- intentional
    }, [viewKey]);

    useEffect(() => {
        if (restoringAnchorRef.current) {
            restoringAnchorRef.current = false;
            return;
        }
        const offset = virtualizer.scrollOffset ?? 0;
        for (const item of virtualizer.getVirtualItems()) {
            const row = virtualRows[item.index];
            const anchor = row ? virtualRowAnchorLineIndex(row) : null;
            if (item.end > offset && anchor !== null) {
                anchorLineIndexRef.current = anchor;
                return;
            }
        }
    });

    const pendingByLine = new Set(
        pendingComments
            .filter((comment) => comment.path === path && !comment.outdated)
            .map((comment) => `${comment.side}:${comment.line}`),
    );

    const horizontalScroller = useCallback(
        (pane: HorizontalPane): { strip: HTMLDivElement; setScroll: (value: number) => void } | null => {
            const strip =
                pane === "LEFT"
                    ? leftScrollRef.current
                    : pane === "RIGHT"
                      ? rightScrollRef.current
                      : unifiedScrollRef.current;
            if (!strip) {
                return null;
            }
            const setScroll = pane === "LEFT" ? setLeftScroll : pane === "RIGHT" ? setRightScroll : setUnifiedScroll;
            return { strip, setScroll };
        },
        [],
    );

    /** Brings the active find-in-file hit into view inside its pane's horizontal scroll. */
    const revealActiveSearchHit = useCallback(() => {
        const hit = rootRef.current?.querySelector<HTMLElement>("[data-search-hit-active]");
        const pane = hit?.closest<HTMLElement>("[data-diff-pane]");
        const paneId = pane?.dataset.diffPane;
        if (!hit || !pane || (paneId !== "LEFT" && paneId !== "RIGHT" && paneId !== "unified")) {
            return Boolean(hit);
        }
        const scroller = horizontalScroller(paneId);
        if (!scroller) {
            return true;
        }
        // The visible part of the code, right of the line numbers.
        const paneRect = (hit.closest<HTMLElement>("[data-diff-code]") ?? pane).getBoundingClientRect();
        const hitRect = hit.getBoundingClientRect();
        if (hitRect.left >= paneRect.left && hitRect.right <= paneRect.right) {
            return true;
        }
        const max = Math.max(0, scroller.strip.scrollWidth - scroller.strip.clientWidth);
        const next = Math.round(
            Math.min(max, Math.max(0, scroller.strip.scrollLeft + hitRect.left - paneRect.left - paneRect.width / 3)),
        );
        scroller.strip.scrollLeft = next;
        scroller.setScroll(next);
        return true;
    }, [horizontalScroller]);

    // Follow the active match only when it changes, not whenever rows change (opening a composer
    // while the find bar is open must not yank the view back to the match).
    useEffect(() => {
        if (activeMatchId < 0 || searchMatches.length === 0) {
            return;
        }
        const match = searchMatches.find((item) => item.id === activeMatchId);
        if (!match) {
            return;
        }
        const rowIndex = virtualRowIndexForMatch(virtualRowsRef.current, match);
        if (rowIndex < 0) {
            return;
        }
        virtualizer.scrollToIndex(rowIndex, { align: "center" });
        let frame = 0;
        let attempts = 0;
        const reveal = () => {
            // The row may render a frame or two after the vertical jump.
            if (!revealActiveSearchHit() && attempts++ < 3) {
                frame = requestAnimationFrame(reveal);
            }
        };
        frame = requestAnimationFrame(reveal);
        return () => cancelAnimationFrame(frame);
    }, [activeMatchId, searchMatches, virtualizer, revealActiveSearchHit]);

    useEffect(() => {
        if (draftTargets.length > 0) {
            setSelectionPopup(null);
        }
    }, [draftTargets]);

    const repositionSelectionPopup = useCallback(() => {
        const scroller = parentRef.current;
        const current = selectionPopupRef.current;
        if (!scroller || !current) {
            return;
        }

        const lineEl = codeElementForTarget(scroller, current.target);
        const lineRect = lineEl?.getBoundingClientRect() ?? null;
        const scrollerRect = scroller.getBoundingClientRect();
        if (!lineRect || !isLineVisibleInScroller(lineRect, scrollerRect)) {
            setSelectionPopup(null);
            return;
        }

        const coords = selectionCommentCoordsFromAnchor({ lineRect, xOffset: current.xOffset });
        setSelectionPopup((prev) => {
            if (!prev) {
                return null;
            }
            if (prev.x === coords.x && prev.y === coords.y) {
                return prev;
            }
            return { ...prev, ...coords };
        });
    }, []);

    useEffect(() => {
        const scroller = parentRef.current;
        if (!scroller || gate.blockedReason) {
            return;
        }

        const onMouseUp = (event: MouseEvent) => {
            const mouseX = event.clientX;
            requestAnimationFrame(() => {
                const match = lineTargetFromSelection(scroller, path);
                if (!match || !gate.allows(match.target)) {
                    setSelectionPopup(null);
                    return;
                }
                const lineRect = match.codeEl.getBoundingClientRect();
                const anchor = selectionCommentAnchor({ lineRect, mouseX });
                setSelectionPopup({
                    target: match.target,
                    x: anchor.x,
                    y: anchor.y,
                    xOffset: anchor.xOffset,
                });
            });
        };

        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === "Escape") {
                setSelectionPopup(null);
            }
        };

        scroller.addEventListener("mouseup", onMouseUp);
        scroller.addEventListener("scroll", repositionSelectionPopup, { passive: true });
        window.addEventListener("scroll", repositionSelectionPopup, { passive: true, capture: true });
        window.addEventListener("keydown", onKeyDown);
        return () => {
            scroller.removeEventListener("mouseup", onMouseUp);
            scroller.removeEventListener("scroll", repositionSelectionPopup);
            window.removeEventListener("scroll", repositionSelectionPopup, { capture: true });
            window.removeEventListener("keydown", onKeyDown);
        };
    }, [path, gate, repositionSelectionPopup]);

    // Lock a drag selection to the column it starts in, so selecting old code in split view does
    // not sweep the new column (and its text) into the selection.
    useEffect(() => {
        const root = rootRef.current;
        const scroller = parentRef.current;
        if (!root || !scroller) {
            return;
        }
        const body = document.body.style;
        const releasePage = () => {
            body.removeProperty("user-select");
            body.removeProperty("-webkit-user-select");
        };
        const onMouseDown = (event: MouseEvent) => {
            const target = event.target instanceof Element ? event.target : null;
            const pane = target?.closest<HTMLElement>("[data-diff-pane]")?.dataset.diffPane;
            if (pane === "LEFT" || pane === "RIGHT") {
                root.dataset.selectSide = pane;
            } else {
                delete root.dataset.selectSide;
            }
            // Keep a drag that starts in the code inside the code (cells are select-text): drifting
            // past the gutter otherwise extends the selection over the file list and page header.
            if (event.button === 0 && target?.closest("[data-diff-code]")) {
                body.setProperty("user-select", "none");
                body.setProperty("-webkit-user-select", "none");
                window.addEventListener("mouseup", releasePage, { once: true });
            }
        };
        scroller.addEventListener("mousedown", onMouseDown);
        return () => {
            scroller.removeEventListener("mousedown", onMouseDown);
            window.removeEventListener("mouseup", releasePage);
            releasePage();
        };
    }, []);

    useEffect(() => {
        repositionSelectionPopup();
    }, [leftScroll, rightScroll, unifiedScroll, repositionSelectionPopup]);

    useEffect(() => {
        if (!selectionPopup) {
            return;
        }

        const scroller = parentRef.current;
        const onPointerDown = (event: PointerEvent) => {
            const node = event.target;
            if (!(node instanceof Node)) {
                setSelectionPopup(null);
                return;
            }
            if (scroller?.contains(node)) {
                return;
            }
            if (node instanceof Element && node.closest("[data-diff-selection-comment]")) {
                return;
            }
            setSelectionPopup(null);
        };

        window.addEventListener("pointerdown", onPointerDown);
        return () => window.removeEventListener("pointerdown", onPointerDown);
    }, [selectionPopup]);

    useEffect(() => {
        parentRef.current?.scrollTo({ top: 0, left: 0 });
        virtualizer.scrollToOffset(0, { align: "start" });
        // Reset scroll position only when switching files — not when comments/virtual rows change.
        // eslint-disable-next-line react-hooks/exhaustive-deps -- intentional
    }, [path]);

    // Horizontal offsets belong to the columns on screen; start over when the columns change.
    useEffect(() => {
        setLeftScroll(0);
        setRightScroll(0);
        setUnifiedScroll(0);
        for (const strip of [leftScrollRef.current, rightScrollRef.current, unifiedScrollRef.current]) {
            if (strip) {
                strip.scrollLeft = 0;
            }
        }
    }, [path, layout, splitView, wrapLines]);

    // Wheel handling for the whole editor (rows, split handle, bottom scrollbars). Rows clip their
    // overflow (they are virtualized), so horizontal gestures are forwarded to the pane scrollbars.
    useEffect(() => {
        const root = rootRef.current;
        const scroller = parentRef.current;
        if (!root || !scroller) {
            return;
        }

        const paneForEvent = (event: WheelEvent, target: Element | null): HorizontalPane => {
            if (layout !== "split") {
                return "unified";
            }
            if (splitView !== "both") {
                return splitView === "old" ? "LEFT" : "RIGHT";
            }
            const pane = target?.closest<HTMLElement>("[data-diff-pane]")?.dataset.diffPane;
            if (pane === "LEFT" || pane === "RIGHT") {
                return pane;
            }
            // Hunk and gap rows span both columns: pick the side of the divider under the pointer.
            const divider = leftScrollRef.current?.getBoundingClientRect().right ?? Number.POSITIVE_INFINITY;
            return event.clientX < divider ? "LEFT" : "RIGHT";
        };

        const onWheel = (event: WheelEvent) => {
            const target = event.target instanceof Element ? event.target : null;
            const absX = Math.abs(event.deltaX);
            const absY = Math.abs(event.deltaY);
            const shiftAsHorizontal = event.shiftKey && absY > 0 && absX === 0;

            // Lock to the dominant axis: trackpad drift on a vertical swipe must not stall it.
            if (!shiftAsHorizontal && absX <= absY) {
                if (target?.closest("[data-diff-split-handle]")) {
                    // The split handle sits outside the scroller; keep scrolling the diff over it.
                    event.preventDefault();
                    scroller.scrollTop += wheelDeltaPx(
                        event.deltaY,
                        event.deltaMode,
                        lineHeight,
                        scroller.clientHeight,
                    );
                }
                return;
            }

            // Comment threads keep their own horizontal scrolling (wide code blocks, tables).
            if (wrapLines || target?.closest("[data-diff-annotation-row]")) {
                return;
            }

            const horizontal = horizontalScroller(paneForEvent(event, target));
            if (!horizontal) {
                return;
            }
            const { strip, setScroll } = horizontal;
            const max = strip.scrollWidth - strip.clientWidth;
            if (max <= 0) {
                return;
            }

            // Swallow the event even at an edge so a horizontal swipe never turns into
            // browser back/forward navigation while reading code.
            event.preventDefault();
            const delta = wheelDeltaPx(
                shiftAsHorizontal ? event.deltaY : event.deltaX,
                event.deltaMode,
                lineHeight,
                strip.clientWidth,
            );
            const next = Math.min(max, Math.max(0, strip.scrollLeft + delta));
            if (next !== strip.scrollLeft) {
                strip.scrollLeft = next;
                setScroll(next);
            }
        };

        root.addEventListener("wheel", onWheel, { passive: false });
        return () => root.removeEventListener("wheel", onWheel);
    }, [layout, splitView, wrapLines, lineHeight, horizontalScroller]);

    useEffect(() => {
        if (!focusKey) {
            return;
        }
        const index = virtualRows.findIndex((row) => row.kind === "compose" && lineTargetKey(row.target) === focusKey);
        if (index >= 0) {
            // Only scroll when the composer would open off-screen.
            virtualizer.scrollToIndex(index, { align: "auto" });
        }
        // Scroll once when the focused form changes; ignore virtualizer identity churn.
        // eslint-disable-next-line react-hooks/exhaustive-deps -- intentional
    }, [focusKey]);

    return (
        <div
            ref={rootRef}
            className="group/diff relative flex min-h-0 flex-1 flex-col font-mono text-xs"
            style={
                {
                    lineHeight: `${lineHeight}px`,
                    "--diff-scrollbar": `${scrollbarWidth}px`,
                    ...(bothColumns ? { "--diff-split-ratio": String(splitRatio) } : null),
                } as CSSProperties
            }
        >
            <div className="relative flex min-h-0 flex-1 flex-col">
                <div ref={parentRef} className="relative min-h-0 flex-1 overflow-x-hidden overflow-y-auto">
                    <div className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
                        {virtualizer.getVirtualItems().map((item) => {
                            const row = virtualRows[item.index]!;
                            const annotation = row.kind === "notes" || row.kind === "compose";
                            return (
                                <div
                                    key={item.key}
                                    data-index={item.index}
                                    {...(annotation ? { "data-diff-annotation-row": "" } : {})}
                                    ref={virtualizer.measureElement}
                                    className={cn(
                                        "absolute top-0 left-0 w-full",
                                        !wrapLines && "overflow-hidden",
                                        bothColumns && annotation && "z-[11]",
                                    )}
                                    style={{ transform: `translateY(${item.start}px)` }}
                                >
                                    {row.kind === "notes" ? (
                                        <InlineDiffComments
                                            side={row.notes.side}
                                            line={row.notes.line}
                                            lineText={row.notes.text}
                                            pending={row.notes.pending}
                                            threads={row.notes.threads}
                                            viewerLogin={viewerLogin}
                                            viewerAvatarUrl={viewerAvatarUrl}
                                            previewBaseUrl={previewBaseUrl}
                                            repository={repository}
                                            number={number}
                                            canApplySuggestions={canApplySuggestions}
                                            mentionUsers={mentionUsers}
                                            minimized={minimizeComments}
                                            onRemovePending={onRemovePending}
                                            onUpdatePending={onUpdatePending}
                                            onReply={onReplyToThread}
                                            textForRange={textForRange}
                                        />
                                    ) : row.kind === "compose" ? (
                                        <LineCommentComposer
                                            compose={row.target}
                                            noteValue={
                                                drafts.find(
                                                    (draft) =>
                                                        lineTargetKey(draft.target) === lineTargetKey(row.target),
                                                )?.body ?? ""
                                            }
                                            hasPendingReview={hasPendingReview}
                                            disabled={gate.blockedReason}
                                            autoFocus={focusKey === lineTargetKey(row.target)}
                                            previewBaseUrl={previewBaseUrl}
                                            repository={repository}
                                            number={number}
                                            mentionUsers={mentionUsers}
                                            viewerLogin={viewerLogin}
                                            viewerAvatarUrl={viewerAvatarUrl}
                                            onNoteChange={(body) => onDraftChange(lineTargetKey(row.target), body)}
                                            onCancel={() => onCancelDraft(lineTargetKey(row.target))}
                                            onSave={(mode) => onSaveDraft(lineTargetKey(row.target), mode)}
                                        />
                                    ) : row.kind === "split" ? (
                                        <SplitRowView
                                            row={row.row}
                                            path={path}
                                            splitView={splitView}
                                            lineHeight={lineHeight}
                                            wrapLines={wrapLines}
                                            syntax={syntax}
                                            pendingByLine={pendingByLine}
                                            selectedKeys={selectedKeys}
                                            leftScroll={leftScroll}
                                            rightScroll={rightScroll}
                                            searchMatches={searchMatches}
                                            activeMatchId={activeMatchId}
                                            onSelect={onSelectLine}
                                            onExpandGap={onExpandGap}
                                        />
                                    ) : (
                                        <UnifiedRow
                                            line={row.line}
                                            lineIndex={row.lineIndex}
                                            path={path}
                                            lineHeight={lineHeight}
                                            wrapLines={wrapLines}
                                            syntax={syntax}
                                            pendingByLine={pendingByLine}
                                            selectedKeys={selectedKeys}
                                            scroll={unifiedScroll}
                                            searchMatches={searchMatches}
                                            activeMatchId={activeMatchId}
                                            onSelect={onSelectLine}
                                            onExpandGap={onExpandGap}
                                        />
                                    )}
                                </div>
                            );
                        })}
                    </div>
                </div>
                {bothColumns ? (
                    <SplitResizeHandle ratio={splitRatio} rootRef={rootRef} onChange={onSplitRatioChange} />
                ) : null}
            </div>

            {!wrapLines ? (
                <div
                    className="grid shrink-0 border-t bg-muted/20"
                    style={{
                        gridTemplateColumns: layout === "split" ? splitColumns(splitView) : "minmax(0,1fr)",
                        // Keep the pane scrollbars under their columns, not under the vertical scrollbar.
                        paddingRight: "var(--diff-scrollbar)",
                    }}
                >
                    {layout === "split" ? (
                        <>
                            {showLeft ? (
                                <div
                                    ref={leftScrollRef}
                                    className={cn("h-3 overflow-x-scroll", bothColumns && "border-r border-border")}
                                    onScroll={(event) => setLeftScroll(event.currentTarget.scrollLeft)}
                                >
                                    <div aria-hidden="true" style={{ width: leftTrackWidth, height: 1 }} />
                                </div>
                            ) : null}
                            {showRight ? (
                                <div
                                    ref={rightScrollRef}
                                    className="h-3 overflow-x-scroll"
                                    onScroll={(event) => setRightScroll(event.currentTarget.scrollLeft)}
                                >
                                    <div aria-hidden="true" style={{ width: rightTrackWidth, height: 1 }} />
                                </div>
                            ) : null}
                        </>
                    ) : (
                        <div
                            ref={unifiedScrollRef}
                            className="h-3 overflow-x-scroll"
                            onScroll={(event) => setUnifiedScroll(event.currentTarget.scrollLeft)}
                        >
                            <div aria-hidden="true" style={{ width: unifiedTrackWidth, height: 1 }} />
                        </div>
                    )}
                </div>
            ) : null}

            {selectionPopup ? (
                <DiffSelectionCommentPopup
                    popup={selectionPopup}
                    onComment={(target) => {
                        onCommentSelection(target);
                        setSelectionPopup(null);
                        window.getSelection()?.removeAllRanges();
                    }}
                />
            ) : null}

            {!wrapLines ? (
                <div aria-hidden className="pointer-events-none fixed top-0 -left-[10000px] opacity-0">
                    {longestLeft ? (
                        <DiffLineWidthProbe text={longestLeft} lineHeight={lineHeight} probeRef={leftProbeRef} />
                    ) : null}
                    {longestRight ? (
                        <DiffLineWidthProbe text={longestRight} lineHeight={lineHeight} probeRef={rightProbeRef} />
                    ) : null}
                    {longestUnified ? (
                        <DiffLineWidthProbe
                            text={longestUnified}
                            unified
                            lineHeight={lineHeight}
                            probeRef={unifiedProbeRef}
                        />
                    ) : null}
                </div>
            ) : null}
        </div>
    );
}

/**
 * Column divider for the split layout. It lives outside the scroll container so it stays
 * grabbable at any scroll depth. Dragging only updates a CSS variable (no React render per
 * pointer move); the ratio is committed — and persisted — on release.
 */
function SplitResizeHandle({
    ratio,
    rootRef,
    onChange,
}: {
    ratio: number;
    rootRef: RefObject<HTMLDivElement | null>;
    onChange: (ratio: number) => void;
}) {
    const dragRef = useRef<{ startX: number; startRatio: number; ratio: number } | null>(null);

    function preview(next: number) {
        rootRef.current?.style.setProperty("--diff-split-ratio", String(next));
    }

    function finishDrag(commit: boolean) {
        const drag = dragRef.current;
        if (!drag) {
            return;
        }
        dragRef.current = null;
        if (commit && drag.ratio !== ratio) {
            onChange(drag.ratio);
        } else {
            preview(ratio);
        }
    }

    return (
        <div
            role="separator"
            data-diff-split-handle=""
            aria-orientation="vertical"
            aria-label="Resize diff panes"
            aria-valuenow={Math.round(ratio * 100)}
            aria-valuemin={Math.round(SPLIT_RATIO_MIN * 100)}
            aria-valuemax={Math.round(SPLIT_RATIO_MAX * 100)}
            tabIndex={0}
            className="group absolute inset-y-0 z-10 w-3 -translate-x-1/2 cursor-col-resize touch-none"
            style={{ left: "calc(var(--diff-split-ratio) * (100% - var(--diff-scrollbar)))" }}
            onPointerDown={(event) => {
                if (event.button !== 0) {
                    return;
                }
                event.preventDefault();
                // Track the delta from where the drag started so grabbing the edge of the
                // handle does not snap the divider under the pointer.
                dragRef.current = { startX: event.clientX, startRatio: ratio, ratio };
                event.currentTarget.setPointerCapture(event.pointerId);
            }}
            onPointerMove={(event) => {
                const drag = dragRef.current;
                const root = rootRef.current;
                const scrollbar = root ? Number.parseFloat(root.style.getPropertyValue("--diff-scrollbar")) || 0 : 0;
                const width = (root?.getBoundingClientRect().width ?? 0) - scrollbar;
                if (!drag || width <= 0) {
                    return;
                }
                drag.ratio = clampSplitRatio(drag.startRatio + (event.clientX - drag.startX) / width);
                preview(drag.ratio);
            }}
            onPointerUp={(event) => {
                finishDrag(true);
                if (event.currentTarget.hasPointerCapture(event.pointerId)) {
                    event.currentTarget.releasePointerCapture(event.pointerId);
                }
            }}
            onPointerCancel={() => finishDrag(false)}
            onLostPointerCapture={() => finishDrag(true)}
            onDoubleClick={() => onChange(SPLIT_RATIO_DEFAULT)}
            onKeyDown={(event) => {
                if (event.key === "ArrowLeft") {
                    event.preventDefault();
                    onChange(clampSplitRatio(ratio - 0.02));
                }
                if (event.key === "ArrowRight") {
                    event.preventDefault();
                    onChange(clampSplitRatio(ratio + 0.02));
                }
                if (event.key === "Home") {
                    event.preventDefault();
                    onChange(SPLIT_RATIO_DEFAULT);
                }
            }}
        >
            <div className="mx-auto h-full w-px bg-border transition-colors group-hover:w-0.5 group-hover:bg-sky-500 group-focus-visible:w-0.5 group-focus-visible:bg-sky-500 group-active:bg-sky-500" />
        </div>
    );
}

function GapBar({
    line,
    onExpandGap,
}: {
    line: DiffLine;
    onExpandGap: (gapId: string, direction: "up" | "down" | "all" | "full") => void;
}) {
    const gap = line.gap;
    if (!gap) {
        return null;
    }

    const hidden = gap.oldEnd - gap.oldStart + 1;

    return (
        <div className="flex h-full w-full items-center gap-2 bg-sky-500/10 px-2 text-[11px] text-sky-800 dark:text-sky-200">
            {gap.expandDown ? (
                <button
                    type="button"
                    className="inline-flex cursor-pointer items-center gap-1 rounded border border-sky-500/30 bg-background/80 px-1.5 py-0.5 hover:bg-background"
                    onClick={() => onExpandGap(gap.id, "down")}
                >
                    <ChevronDown className="size-3" aria-hidden="true" />
                    Expand {Math.min(DIFF_EXPAND_CHUNK, hidden)} lines
                </button>
            ) : null}
            {gap.expandUp ? (
                <button
                    type="button"
                    className="inline-flex cursor-pointer items-center gap-1 rounded border border-sky-500/30 bg-background/80 px-1.5 py-0.5 hover:bg-background"
                    onClick={() => onExpandGap(gap.id, "up")}
                >
                    <ChevronUp className="size-3" aria-hidden="true" />
                    Expand previous
                </button>
            ) : null}
            <button
                type="button"
                className="cursor-pointer rounded px-1.5 py-0.5 hover:underline"
                onClick={() => onExpandGap(gap.id, "all")}
            >
                Show all {hidden} lines
            </button>
            <button
                type="button"
                className="ml-auto cursor-pointer rounded px-1.5 py-0.5 hover:underline"
                onClick={() => onExpandGap(gap.id, "full")}
            >
                Full file
            </button>
        </div>
    );
}

function UnifiedRow({
    line,
    lineIndex,
    path,
    lineHeight,
    wrapLines,
    syntax,
    pendingByLine,
    selectedKeys,
    scroll,
    searchMatches,
    activeMatchId,
    onSelect,
    onExpandGap,
}: {
    line: DiffLine;
    lineIndex: number;
    path: string;
    lineHeight: number;
    wrapLines: boolean;
    syntax: FileSyntaxMaps;
    pendingByLine: Set<string>;
    selectedKeys: ReadonlySet<string>;
    scroll: number;
    searchMatches: ReadonlyArray<DiffSearchMatch>;
    activeMatchId: number;
    onSelect: (target: LineTarget, extend: boolean) => void;
    onExpandGap: (gapId: string, direction: "up" | "down" | "all" | "full") => void;
}) {
    if (line.kind === "gap") {
        return <GapBar line={line} onExpandGap={onExpandGap} />;
    }

    if (line.kind === "hunk") {
        return (
            <div className="flex h-full w-full items-center bg-sky-500/10 px-2 font-sans text-[11px] text-sky-800 dark:text-sky-200">
                <span className="truncate">{line.text}</span>
            </div>
        );
    }

    const target = targetForLine(path, line);
    const { left: leftTarget, right: rightTarget } = unifiedLineTargets(path, line);
    const isLeftSelected = leftTarget != null && selectedKeys.has(lineTargetKey(leftTarget));
    const isRightSelected = rightTarget != null && selectedKeys.has(lineTargetKey(rightTarget));
    const isRowSelected = isLeftSelected || isRightSelected;
    const hasPending =
        (leftTarget && pendingByLine.has(`${leftTarget.side}:${leftTarget.line}`)) ||
        (rightTarget && pendingByLine.has(`${rightTarget.side}:${rightTarget.line}`));
    const tokens = tokensForDiffLine(syntax, line.kind, line.oldNumber, line.newNumber);
    const wordSide = line.kind === "del" ? "del" : line.kind === "add" ? "add" : undefined;
    const searchHighlights = searchHighlightsForCell(searchMatches, activeMatchId, lineIndex, "unified");

    return (
        <DiffLineViewport
            line={line}
            pane="unified"
            scroll={scroll}
            lineHeight={lineHeight}
            wrapLines={wrapLines}
            isSelected={isRowSelected}
            hasPending={Boolean(hasPending)}
        >
            <div
                className={cn(
                    "grid h-full w-full",
                    wrapLines
                        ? "grid-cols-[3.5rem_3.5rem_minmax(0,1fr)] items-start"
                        : "grid-cols-[3.5rem_3.5rem_minmax(0,1fr)]",
                )}
                style={{ minHeight: lineHeight }}
            >
                <DiffLineNumber
                    number={line.oldNumber}
                    target={leftTarget}
                    primary={target?.side === "LEFT"}
                    selected={isLeftSelected}
                    onSelect={onSelect}
                />
                <DiffLineNumber
                    number={line.newNumber}
                    target={rightTarget}
                    primary={target?.side === "RIGHT"}
                    selected={isRightSelected}
                    onSelect={onSelect}
                />
                <DiffCodeCell path={path} target={target} wrapLines={wrapLines}>
                    {prefix(line)}
                    <DiffCodeText
                        text={line.text}
                        tokens={tokens}
                        side={wordSide}
                        searchHighlights={searchHighlights}
                    />
                </DiffCodeCell>
            </div>
        </DiffLineViewport>
    );
}

function SplitRowView({
    row,
    path,
    splitView,
    lineHeight,
    wrapLines,
    syntax,
    pendingByLine,
    selectedKeys,
    leftScroll,
    rightScroll,
    searchMatches,
    activeMatchId,
    onSelect,
    onExpandGap,
}: {
    row: SplitRow;
    path: string;
    splitView: SplitView;
    lineHeight: number;
    wrapLines: boolean;
    syntax: FileSyntaxMaps;
    pendingByLine: Set<string>;
    selectedKeys: ReadonlySet<string>;
    leftScroll: number;
    rightScroll: number;
    searchMatches: ReadonlyArray<DiffSearchMatch>;
    activeMatchId: number;
    onSelect: (target: LineTarget, extend: boolean) => void;
    onExpandGap: (gapId: string, direction: "up" | "down" | "all" | "full") => void;
}) {
    if (row.kind === "gap") {
        return <GapBar line={row.line} onExpandGap={onExpandGap} />;
    }

    const columns = splitColumns(splitView);
    const showLeft = splitView !== "new";
    const showRight = splitView !== "old";

    if (row.kind === "hunk") {
        return (
            <div
                className="grid h-full bg-sky-500/10 font-sans text-[11px] text-sky-800 dark:text-sky-200"
                style={{ gridTemplateColumns: columns }}
            >
                {showLeft ? (
                    <div
                        className={cn(
                            "flex items-center overflow-hidden px-2",
                            showRight && "border-r border-sky-500/20",
                        )}
                    >
                        <span className="truncate">{row.line.text}</span>
                    </div>
                ) : null}
                {showRight ? (
                    <div className="flex items-center overflow-hidden px-2">
                        <span className="truncate">{row.line.text}</span>
                    </div>
                ) : null}
            </div>
        );
    }

    const left = row.left;
    const right = row.right;
    const leftText = left?.text ?? "";
    const rightText = right?.text ?? "";
    const leftChrome = splitPaneChrome(path, left, "LEFT", pendingByLine, selectedKeys);
    const rightChrome = splitPaneChrome(path, right, "RIGHT", pendingByLine, selectedKeys);
    const wordDiff = left?.kind === "del" && right?.kind === "add" ? diffWords(leftText, rightText) : null;

    return (
        <div className="grid" style={{ minHeight: lineHeight, gridTemplateColumns: columns }}>
            {showLeft ? (
                <DiffLineViewport
                    line={left}
                    pane="LEFT"
                    scroll={leftScroll}
                    lineHeight={lineHeight}
                    wrapLines={wrapLines}
                    borderRight={showRight}
                    isSelected={leftChrome.isSelected}
                    hasPending={leftChrome.hasPending}
                >
                    <SplitCell
                        line={left}
                        lineIndex={row.leftLineIndex}
                        path={path}
                        side="LEFT"
                        wrapLines={wrapLines}
                        syntax={syntax}
                        wordDiff={wordDiff}
                        selectedKeys={selectedKeys}
                        searchMatches={searchMatches}
                        activeMatchId={activeMatchId}
                        onSelect={onSelect}
                    />
                </DiffLineViewport>
            ) : null}
            {showRight ? (
                <DiffLineViewport
                    line={right}
                    pane="RIGHT"
                    scroll={rightScroll}
                    lineHeight={lineHeight}
                    wrapLines={wrapLines}
                    isSelected={rightChrome.isSelected}
                    hasPending={rightChrome.hasPending}
                >
                    <SplitCell
                        line={right}
                        lineIndex={row.rightLineIndex}
                        path={path}
                        side="RIGHT"
                        wrapLines={wrapLines}
                        syntax={syntax}
                        wordDiff={wordDiff}
                        selectedKeys={selectedKeys}
                        searchMatches={searchMatches}
                        activeMatchId={activeMatchId}
                        onSelect={onSelect}
                    />
                </DiffLineViewport>
            ) : null}
        </div>
    );
}

function SplitCell({
    line,
    lineIndex,
    path,
    side,
    wrapLines,
    syntax,
    wordDiff,
    selectedKeys,
    searchMatches,
    activeMatchId,
    onSelect,
}: {
    line: DiffLine | null;
    lineIndex: number | null;
    path: string;
    side: DiffSide;
    wrapLines: boolean;
    syntax: FileSyntaxMaps;
    wordDiff: ReturnType<typeof diffWords> | null;
    selectedKeys: ReadonlySet<string>;
    searchMatches: ReadonlyArray<DiffSearchMatch>;
    activeMatchId: number;
    onSelect: (target: LineTarget, extend: boolean) => void;
}) {
    if (!line) {
        return <div className="h-full min-h-[inherit]" />;
    }

    const usableTarget = splitCellTarget(path, line, side);
    const isSelected = usableTarget !== null && selectedKeys.has(lineTargetKey(usableTarget));
    const number = side === "LEFT" ? line.oldNumber : line.newNumber;
    const tokens = tokensForDiffLine(syntax, line.kind, line.oldNumber, line.newNumber);
    const wordSide = side === "LEFT" ? "del" : "add";
    const searchHighlights =
        lineIndex === null ? [] : searchHighlightsForCell(searchMatches, activeMatchId, lineIndex, side);

    return (
        <div
            className={cn(
                "grid h-full w-full",
                wrapLines ? "grid-cols-[3rem_minmax(0,1fr)] items-start" : "grid-cols-[3rem_minmax(0,1fr)]",
            )}
        >
            <DiffLineNumber number={number} target={usableTarget} selected={isSelected} onSelect={onSelect} />
            <DiffCodeCell path={path} target={usableTarget} splitSide={side} wrapLines={wrapLines}>
                <DiffCodeText
                    text={line.text}
                    tokens={tokens}
                    wordParts={wordDiff}
                    side={wordDiff ? wordSide : line.kind === "del" ? "del" : line.kind === "add" ? "add" : undefined}
                    searchHighlights={searchHighlights}
                />
            </DiffCodeCell>
        </div>
    );
}

function prefix(line: DiffLine): string {
    switch (line.kind) {
        case "add":
            return "+";
        case "del":
            return "-";
        case "hunk":
        case "gap":
            return "";
        default:
            return " ";
    }
}

function lineClass(line: DiffLine): string {
    switch (line.kind) {
        case "add":
            return "bg-emerald-500/10";
        case "del":
            return "bg-red-500/10";
        case "hunk":
        case "gap":
            return "bg-sky-500/10 font-sans text-[11px] text-sky-800 dark:text-sky-200";
        default:
            return "";
    }
}

function diffLineSelectionClass(isSelected: boolean, hasPending: boolean): string {
    return cn(
        isSelected && "ring-1 ring-inset ring-sky-500",
        hasPending && "outline outline-1 -outline-offset-1 outline-amber-500/60",
    );
}

/** The line a split column cell comments on: its own side's number, never the other side's. */
function splitCellTarget(path: string, line: DiffLine, side: DiffSide): LineTarget | null {
    if (line.kind === "hunk" || line.kind === "gap") {
        return null;
    }
    const number = side === "LEFT" ? line.oldNumber : line.newNumber;
    const ownsSide = line.kind === "context" || (side === "LEFT" ? line.kind === "del" : line.kind === "add");
    return number !== null && ownsSide ? { path, line: number, side, text: line.text } : null;
}

function splitPaneChrome(
    path: string,
    line: DiffLine | null,
    side: DiffSide,
    pendingByLine: Set<string>,
    selectedKeys: ReadonlySet<string>,
): { isSelected: boolean; hasPending: boolean } {
    const target = line ? splitCellTarget(path, line, side) : null;
    if (!target) {
        return { isSelected: false, hasPending: false };
    }
    const key = lineTargetKey(target);
    return { isSelected: selectedKeys.has(key), hasPending: pendingByLine.has(key) };
}

function DiffLineViewport({
    line,
    pane,
    scroll,
    lineHeight,
    wrapLines = false,
    borderRight,
    isSelected = false,
    hasPending = false,
    children,
}: {
    line: DiffLine | null;
    /** Which horizontal scroller drives this cell; also scopes drag selection in split view. */
    pane: DiffSide | "unified";
    scroll: number;
    lineHeight: number;
    wrapLines?: boolean;
    borderRight?: boolean;
    isSelected?: boolean;
    hasPending?: boolean;
    children: ReactNode;
}) {
    return (
        <div
            data-diff-pane={pane}
            className={cn(
                "group/line relative min-w-0",
                wrapLines ? "overflow-visible" : "overflow-hidden",
                borderRight && "border-r border-border",
                !line && "bg-muted/20",
                line && diffLineSelectionClass(isSelected, hasPending),
            )}
            style={
                { minHeight: lineHeight, ...(wrapLines ? null : { "--diff-scroll-x": `${scroll}px` }) } as CSSProperties
            }
        >
            {line ? <div className={cn("pointer-events-none absolute inset-0", lineClass(line))} aria-hidden /> : null}
            <div className="relative w-full">{children}</div>
        </div>
    );
}

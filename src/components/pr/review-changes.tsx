import {
    ChevronDown,
    ChevronRight,
    CheckCircle2,
    FileCode2,
    FileDiff,
    FileMinus2,
    FilePlus2,
    FlaskConical,
    Folder,
    FolderOpen,
    List,
    ListTree,
    Maximize2,
    Minimize2,
    PanelLeftClose,
    PanelLeftOpen,
    RefreshCw,
    Search,
    X,
} from "lucide-react";
import { useDeferredValue, useEffect, useMemo, useRef, useState, lazy, Suspense, type CSSProperties } from "react";

import type { LineDraft } from "#/components/pr/file-diff-viewer.tsx";
import type { FileDiff as FileDiffPayload, PullRequestFile } from "#/lib/session/types.ts";

import { CommentUiStateProvider } from "#/components/pr/comment-ui-state.tsx";
import { CommitRangePicker, type CommitRangeValue } from "#/components/pr/commit-range-picker.tsx";
import { DiffSettingsMenu } from "#/components/pr/diff-settings-menu.tsx";
import { ReviewChangesMenu } from "#/components/pr/review-changes-menu.tsx";
import { Button } from "#/components/ui/button.tsx";
import { HelpTooltip } from "#/components/ui/help-tooltip.tsx";
import { Input } from "#/components/ui/input.tsx";
import { DiffLoadingSkeleton, FileListLoadingSkeleton } from "#/components/ui/loading.tsx";
import { useMediaQuery } from "#/hooks/use-media-query.ts";
import { mentionCandidatesFromPullRequest } from "#/lib/composer-commands.ts";
import {
    clampFileListWidth,
    FILE_LIST_WIDTH_MAX,
    FILE_LIST_WIDTH_MIN,
    fileViewState,
    mergeViewedFileMarksFromGithub,
    readViewedFileMarks,
    useDiffPreferences,
    writeViewedFileMarks,
    type FileViewState,
    type ViewedFileMarks,
} from "#/lib/diff-preferences.ts";
import {
    buildFileTree,
    defaultExpandedDirPaths,
    filePathsInDisplayOrder,
    filesToReview,
    firstUnviewedPathInDisplayOrder,
    type FileTreeDirNode,
    type FileTreeNode,
} from "#/lib/file-tree.ts";
import { useAuthViewer } from "#/lib/query/auth.ts";
import {
    useFileDiffQuery,
    usePullRequestCommitsQuery,
    usePullRequestFilesQuery,
    usePullRequestPage,
    useReviewThreadsQuery,
} from "#/lib/query/pull-request.ts";
import { useReviewDraftStaging } from "#/lib/query/review-draft.ts";
import { shouldConfirmLargeFile } from "#/lib/session/diff-policy.ts";
import { useSession } from "#/lib/session/provider.tsx";
import { notifyAction, notifyError, notifyOptimistic } from "#/lib/toast.ts";
import { cn } from "#/lib/utils.ts";

const FileDiffViewer = lazy(() =>
    import("#/components/pr/file-diff-viewer.tsx").then((module) => ({ default: module.FileDiffViewer })),
);

export function ReviewChanges({
    repository,
    number,
    initialPath,
    commitRange,
    onCommitRangeChange,
}: {
    repository: string;
    number: number;
    initialPath?: string;
    commitRange: CommitRangeValue;
    onCommitRangeChange: (range: CommitRangeValue) => void;
}) {
    const session = useSession();
    const page = usePullRequestPage(repository, number);
    const draft = useReviewDraftStaging(repository, number);
    const threads = useReviewThreadsQuery(repository, number);
    const commits = usePullRequestCommitsQuery(repository, number);
    const { files, refresh: refreshFiles } = usePullRequestFilesQuery(repository, number);
    const viewer = useAuthViewer();
    const [selectedPath, setSelectedPath] = useState<string | null>(initialPath ?? null);
    const [browsingViewedFile, setBrowsingViewedFile] = useState(Boolean(initialPath));
    const allViewedRef = useRef(false);
    const [preferences, setPreferences] = useDiffPreferences();
    // Two code columns do not fit a phone screen, so narrow viewports always get the unified diff.
    const narrowViewport = useMediaQuery("(max-width: 767px)");
    const headSha = page.detail?.headSha ?? "";
    const baseSha = page.detail?.baseSha ?? "";
    const mentionUsers = useMemo(() => mentionCandidatesFromPullRequest(page.detail), [page.detail]);
    const [viewedMarks, setViewedMarks] = useState<ViewedFileMarks>(() => ({}));
    const [resizingFileList, setResizingFileList] = useState(false);
    const fileListWidth = preferences.fileListWidth;
    const [confirmedLargePaths, setConfirmedLargePaths] = useState<Set<string>>(() => new Set());
    const [rangeFiles, setRangeFiles] = useState<Array<PullRequestFile> | null>(null);
    const [rangeFilesStatus, setRangeFilesStatus] = useState<"idle" | "loading" | "ready" | "error">("idle");
    const [rangeFilesError, setRangeFilesError] = useState<string | null>(null);
    const [rangeDiff, setRangeDiff] = useState<FileDiffPayload | null>(null);
    const [rangeDiffStatus, setRangeDiffStatus] = useState<"idle" | "loading" | "ready" | "error">("idle");
    const [rangeDiffError, setRangeDiffError] = useState<string | null>(null);
    const rangeLoadAttempt = useRef(0);
    const rangeDiffAttempt = useRef(0);
    const [scrollFileListToSelection, setScrollFileListToSelection] = useState(false);
    /** Comment forms open per file path; they outlive switching files, like on GitHub. */
    const [lineDrafts, setLineDrafts] = useState<Record<string, Array<LineDraft>>>({});
    const [discardingDraft, setDiscardingDraft] = useState(false);
    const hasUnsentText = Object.values(lineDrafts).some((drafts) => drafts.some((draft) => draft.body.trim()));

    useEffect(() => {
        setLineDrafts({});
    }, [repository, number]);

    useEffect(() => {
        if (!hasUnsentText) {
            return;
        }
        const onBeforeUnload = (event: BeforeUnloadEvent) => event.preventDefault();
        window.addEventListener("beforeunload", onBeforeUnload);
        return () => window.removeEventListener("beforeunload", onBeforeUnload);
    }, [hasUnsentText]);

    const isolatingRange = commitRange.mode === "range";
    const filesItems = isolatingRange ? (rangeFiles ?? []) : files.items;
    const filesStatus = isolatingRange ? (rangeFilesStatus === "idle" ? "loading" : rangeFilesStatus) : files.status;
    const filesError = isolatingRange ? rangeFilesError : (files.error?.message ?? null);
    const filesEpoch = isolatingRange
        ? `${commitRange.baseOid}:${commitRange.headOid}:${rangeFilesStatus}`
        : files.lastLoadedAt;
    const reviewedFiles = useMemo(
        () => filesToReview(filesItems, preferences.hideTestFiles),
        [filesItems, preferences.hideTestFiles],
    );

    const selectedFile = filesItems.find((file) => file.path === selectedPath) ?? null;
    const needsLargeConfirm =
        selectedFile !== null && shouldConfirmLargeFile(selectedFile) && !confirmedLargePaths.has(selectedFile.path);
    const selectedDiffQuery = useFileDiffQuery(repository, number, commitRange.mode === "range" ? null : selectedPath, {
        enabled: !needsLargeConfirm,
    });
    const selectedDiff = commitRange.mode === "range" ? null : selectedDiffQuery;

    const viewedCount = reviewedFiles.filter(
        (file) => fileViewState(viewedMarks, file.path, headSha) === "viewed",
    ).length;
    const allViewed = filesStatus === "ready" && reviewedFiles.length > 0 && viewedCount === reviewedFiles.length;
    const showFileDiff = selectedPath !== null && (!allViewed || browsingViewedFile);
    const fileListSelectedPath = showFileDiff ? selectedPath : null;

    useEffect(() => {
        setSelectedPath(null);
        setBrowsingViewedFile(false);
        setScrollFileListToSelection(false);
    }, [repository, number]);

    useEffect(() => {
        setConfirmedLargePaths(new Set());
    }, [repository, number]);

    useEffect(() => {
        const local = readViewedFileMarks(repository, number, headSha);
        if (isolatingRange || files.status !== "ready" || !headSha) {
            setViewedMarks(local);
            return;
        }

        const merged = mergeViewedFileMarksFromGithub(local, files.items, headSha, baseSha);
        setViewedMarks(merged);
        writeViewedFileMarks(repository, number, merged);
    }, [repository, number, headSha, baseSha, files.status, files.items, files.lastLoadedAt, isolatingRange]);

    useEffect(() => {
        if (commitRange.mode !== "range") {
            setRangeFiles(null);
            setRangeFilesStatus("idle");
            setRangeFilesError(null);
            return;
        }

        const attempt = ++rangeLoadAttempt.current;
        setRangeFilesStatus("loading");
        setRangeFilesError(null);

        void session
            .listComparedFiles(repository, commitRange.baseOid, commitRange.headOid)
            .then((items) => {
                if (attempt !== rangeLoadAttempt.current) {
                    return;
                }
                setRangeFiles(items);
                setRangeFilesStatus("ready");
                const reviewedItems = filesToReview(items, preferences.hideTestFiles);
                setSelectedPath((current) => {
                    if (current && reviewedItems.some((file) => file.path === current)) {
                        return current;
                    }
                    return firstUnviewedPathInDisplayOrder(reviewedItems, preferences.fileListLayout, () => false);
                });
            })
            .catch((cause) => {
                if (attempt !== rangeLoadAttempt.current) {
                    return;
                }
                setRangeFiles([]);
                setRangeFilesStatus("error");
                setRangeFilesError(cause instanceof Error ? cause.message : "Could not load that commit range.");
            });
    }, [session, repository, commitRange]);

    useEffect(() => {
        if (initialPath) {
            setSelectedPath(initialPath);
            setBrowsingViewedFile(true);
            setScrollFileListToSelection(true);
            return;
        }

        if (filesStatus !== "ready" || filesItems.length === 0 || allViewed) {
            return;
        }

        setSelectedPath((current) => {
            if (current && reviewedFiles.some((file) => file.path === current)) {
                return current;
            }

            return firstUnviewedPathInDisplayOrder(
                reviewedFiles,
                preferences.fileListLayout,
                (path) => fileViewState(viewedMarks, path, headSha) === "viewed",
            );
        });
        setBrowsingViewedFile(true);
    }, [
        filesItems,
        reviewedFiles,
        filesStatus,
        initialPath,
        allViewed,
        viewedMarks,
        headSha,
        preferences.fileListLayout,
    ]);

    useEffect(() => {
        if (allViewed && !allViewedRef.current) {
            setBrowsingViewedFile(false);
        }
        allViewedRef.current = allViewed;
    }, [allViewed]);

    function selectFile(path: string) {
        setScrollFileListToSelection(true);
        setSelectedPath(path);
        setBrowsingViewedFile(true);
    }

    useEffect(() => {
        if (!selectedPath || !showFileDiff || commitRange.mode !== "range" || needsLargeConfirm) {
            if (needsLargeConfirm) {
                setRangeDiff(null);
                setRangeDiffStatus("idle");
                setRangeDiffError(null);
            }
            return;
        }

        const file = filesItems.find((entry) => entry.path === selectedPath) ?? null;
        const attempt = ++rangeDiffAttempt.current;
        setRangeDiff(null);
        setRangeDiffStatus("loading");
        setRangeDiffError(null);

        void session
            .getFileDiffBetween(repository, number, selectedPath, {
                baseOid: commitRange.baseOid,
                headOid: commitRange.headOid,
                previousPath: file?.previousPath ?? null,
            })
            .then((diff) => {
                if (attempt !== rangeDiffAttempt.current) {
                    return;
                }
                setRangeDiff(diff);
                setRangeDiffStatus("ready");
            })
            .catch((cause) => {
                if (attempt !== rangeDiffAttempt.current) {
                    return;
                }
                setRangeDiff(null);
                setRangeDiffStatus("error");
                setRangeDiffError(cause instanceof Error ? cause.message : "Could not load the file.");
            });
    }, [
        session,
        repository,
        number,
        selectedPath,
        filesEpoch,
        commitRange,
        filesItems,
        showFileDiff,
        needsLargeConfirm,
    ]);

    // Comments only line up with the full pull request's diff, not with a commit range.
    const pendingOnFile = isolatingRange ? [] : draft.comments.filter((comment) => comment.path === selectedPath);
    const pendingGithubCommentIds = new Set(
        pendingOnFile.flatMap((comment) => (comment.githubCommentId === undefined ? [] : [comment.githubCommentId])),
    );
    // A pending comment already shows as a pending card; drop its GitHub thread only when the
    // pending comment starts it (a pending reply keeps the thread and everyone else's comments).
    const threadsOnFile =
        selectedPath && !isolatingRange
            ? threads.items.filter(
                  (thread) =>
                      thread.path === selectedPath &&
                      !pendingGithubCommentIds.has(thread.comments[0]?.databaseId ?? Number.NaN),
              )
            : [];
    const commentBlockedReason = isolatingRange
        ? "Comments can only be added on the full pull request diff. Switch back to all commits to comment."
        : null;

    async function discardStaleDraft() {
        setDiscardingDraft(true);
        try {
            await notifyAction(() => session.discardReviewDraft(repository, number), {
                loading: "Discarding pending review…",
                success: "Pending review discarded",
                error: "Could not discard the pending review.",
            });
        } finally {
            setDiscardingDraft(false);
        }
    }
    const fileCount = filesStatus === "ready" ? filesItems.length : null;
    const activeDiff = isolatingRange ? rangeDiff : (selectedDiff?.diff ?? null);
    const displayDiff = activeDiff && selectedPath && activeDiff.path === selectedPath ? activeDiff : null;
    const diffPending = needsLargeConfirm
        ? false
        : isolatingRange
          ? rangeDiffStatus === "idle" || rangeDiffStatus === "loading"
          : selectedDiff === null ||
            selectedDiff.status === "idle" ||
            selectedDiff.status === "loading" ||
            selectedDiff.refreshing === true;
    const activeDiffError = isolatingRange ? rangeDiffError : (selectedDiff?.error?.message ?? null);
    const selectedViewState = selectedPath ? fileViewState(viewedMarks, selectedPath, headSha) : "unseen";
    const selectionDiffStats = (() => {
        if (isolatingRange) {
            if (rangeFilesStatus !== "ready") {
                return null;
            }
            return filesItems.reduce(
                (totals, file) => ({
                    additions: totals.additions + file.additions,
                    deletions: totals.deletions + file.deletions,
                }),
                { additions: 0, deletions: 0 },
            );
        }
        if (page.detail) {
            return { additions: page.detail.additions, deletions: page.detail.deletions };
        }
        if (filesStatus !== "ready") {
            return null;
        }
        return filesItems.reduce(
            (totals, file) => ({
                additions: totals.additions + file.additions,
                deletions: totals.deletions + file.deletions,
            }),
            { additions: 0, deletions: 0 },
        );
    })();

    function setPathViewed(path: string, viewed: boolean) {
        const nextMarks = { ...viewedMarks };
        if (viewed && headSha) {
            nextMarks[path] = headSha;
        } else {
            delete nextMarks[path];
        }
        setViewedMarks(nextMarks);
        writeViewedFileMarks(repository, number, nextMarks);

        if (!isolatingRange) {
            void session.setPullRequestFileViewed(repository, number, path, viewed).catch(() => {
                notifyError("Could not sync viewed state with GitHub.");
            });
        }

        if (viewed) {
            const orderedPaths = filePathsInDisplayOrder(reviewedFiles, preferences.fileListLayout);
            const index = orderedPaths.indexOf(path);
            if (index === -1) {
                return;
            }
            const isViewed = (candidate: string) => fileViewState(nextMarks, candidate, headSha) === "viewed";
            const nextPath =
                orderedPaths.slice(index + 1).find((candidate) => !isViewed(candidate)) ??
                orderedPaths.slice(0, index).find((candidate) => !isViewed(candidate));
            if (nextPath) {
                setScrollFileListToSelection(true);
                setSelectedPath(nextPath);
                setBrowsingViewedFile(true);
            }
        }
    }

    async function loadSelectedFileForce() {
        if (!selectedPath) {
            return;
        }
        if (commitRange.mode === "range") {
            const file = filesItems.find((entry) => entry.path === selectedPath) ?? null;
            setRangeDiffStatus("loading");
            setRangeDiffError(null);
            try {
                const diff = await session.getFileDiffBetween(repository, number, selectedPath, {
                    baseOid: commitRange.baseOid,
                    headOid: commitRange.headOid,
                    previousPath: file?.previousPath ?? null,
                    force: true,
                });
                setRangeDiff(diff);
                setRangeDiffStatus("ready");
            } catch (cause) {
                setRangeDiffStatus("error");
                setRangeDiffError(cause instanceof Error ? cause.message : "Could not load the file.");
                throw cause;
            }
            return;
        }
        await selectedDiffQuery.refresh();
    }

    function confirmLargeFileLoad() {
        if (!selectedPath) {
            return;
        }
        setConfirmedLargePaths((current) => new Set(current).add(selectedPath));
    }

    return (
        <div className={cn(preferences.fullWidth && "relative left-1/2 w-screen max-w-[100vw] -translate-x-1/2 px-4")}>
            <CommentUiStateProvider>
                <section id="review" className="flex min-h-0 scroll-mt-20 flex-col overflow-hidden rounded-lg border">
                    <header className="flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b bg-muted/40 px-3 py-2">
                        <div className="flex min-w-0 flex-auto flex-wrap items-center gap-x-3 gap-y-1">
                            <h2 className="shrink-0 text-sm font-medium">
                                Files changed
                                {fileCount !== null ? (
                                    <span className="ml-2 text-xs font-normal text-muted-foreground tabular-nums">
                                        {fileCount}
                                    </span>
                                ) : null}
                            </h2>
                            {fileCount !== null && reviewedFiles.length > 0 ? (
                                <ViewedProgress viewed={viewedCount} total={reviewedFiles.length} />
                            ) : null}
                            <CommitRangePicker
                                commits={commits.items}
                                baseSha={baseSha}
                                range={commitRange}
                                disabled={commits.status !== "ready"}
                                onChange={onCommitRangeChange}
                            />
                            {selectionDiffStats ? (
                                <span
                                    className="flex shrink-0 items-center gap-1 text-xs tabular-nums"
                                    aria-label={`${selectionDiffStats.additions} additions, ${selectionDiffStats.deletions} deletions`}
                                >
                                    <span className="text-emerald-600 dark:text-emerald-400">
                                        +{selectionDiffStats.additions}
                                    </span>
                                    <span className="text-red-600 dark:text-red-400">
                                        −{selectionDiffStats.deletions}
                                    </span>
                                    <SelectionDiffStatBars
                                        additions={selectionDiffStats.additions}
                                        deletions={selectionDiffStats.deletions}
                                    />
                                </span>
                            ) : null}
                        </div>
                        <div className="ml-auto flex shrink-0 items-center gap-2">
                            <HelpTooltip
                                label={
                                    preferences.fullWidth
                                        ? "Constrain Files changed to the page width"
                                        : "Expand Files changed to full viewport width"
                                }
                            >
                                {/* The panel already spans the screen below md. */}
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    className="h-7 gap-1.5 px-2 text-xs max-md:hidden"
                                    aria-pressed={preferences.fullWidth}
                                    aria-label={preferences.fullWidth ? "Exit full width" : "Full width"}
                                    onClick={() => setPreferences({ fullWidth: !preferences.fullWidth })}
                                >
                                    {preferences.fullWidth ? (
                                        <Minimize2 className="size-3.5" aria-hidden="true" />
                                    ) : (
                                        <Maximize2 className="size-3.5" aria-hidden="true" />
                                    )}
                                    <span className="hidden sm:inline">
                                        {preferences.fullWidth ? "Exit full width" : "Full width"}
                                    </span>
                                </Button>
                            </HelpTooltip>
                            <HelpTooltip
                                label={
                                    preferences.showFileList ? "Hide file list for more review space" : "Show file list"
                                }
                            >
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    className="h-7 gap-1.5 px-2 text-xs"
                                    aria-pressed={preferences.showFileList}
                                    aria-label={preferences.showFileList ? "Hide file list" : "Show file list"}
                                    onClick={() => setPreferences({ showFileList: !preferences.showFileList })}
                                >
                                    <span className="relative size-3.5">
                                        <PanelLeftClose
                                            className={cn(
                                                "absolute inset-0 size-3.5 transition-[opacity,transform] duration-200 ease-out motion-reduce:transition-none",
                                                preferences.showFileList
                                                    ? "scale-100 opacity-100"
                                                    : "scale-75 opacity-0",
                                            )}
                                            aria-hidden="true"
                                        />
                                        <PanelLeftOpen
                                            className={cn(
                                                "absolute inset-0 size-3.5 transition-[opacity,transform] duration-200 ease-out motion-reduce:transition-none",
                                                preferences.showFileList
                                                    ? "scale-75 opacity-0"
                                                    : "scale-100 opacity-100",
                                            )}
                                            aria-hidden="true"
                                        />
                                    </span>
                                    <span className="hidden sm:inline">
                                        {preferences.showFileList ? "Hide files" : "Files"}
                                    </span>
                                </Button>
                            </HelpTooltip>
                            <HelpTooltip label="Reload the changed-files list from GitHub">
                                <Button
                                    variant="ghost"
                                    size="sm"
                                    className="h-7 px-2 text-xs"
                                    disabled={isolatingRange ? rangeFilesStatus === "loading" : files.refreshing}
                                    onClick={() => {
                                        if (commitRange.mode === "range") {
                                            onCommitRangeChange({ ...commitRange });
                                            return;
                                        }
                                        void notifyAction(() => refreshFiles(), {
                                            loading: "Refreshing files…",
                                            success: "File list refreshed",
                                            error: "Could not refresh files.",
                                        });
                                    }}
                                >
                                    <RefreshCw
                                        className={cn(
                                            "size-3.5",
                                            (isolatingRange ? rangeFilesStatus === "loading" : files.refreshing) &&
                                                "animate-spin",
                                        )}
                                    />
                                    <span className="max-sm:sr-only">Refresh</span>
                                </Button>
                            </HelpTooltip>
                            <ReviewChangesMenu repository={repository} number={number} />
                            <DiffSettingsMenu preferences={preferences} onChange={setPreferences} />
                        </div>
                    </header>

                    {filesError ? <p className="border-b px-3 py-2 text-sm text-destructive">{filesError}</p> : null}
                    {draft.stale && !isolatingRange ? (
                        <div
                            role="status"
                            className="flex flex-wrap items-center justify-between gap-2 border-b bg-amber-500/10 px-3 py-2 text-xs text-amber-900 dark:text-amber-100"
                        >
                            <p>
                                New commits were pushed since you started your pending review. You can keep commenting
                                and submit it; comments on lines that changed will show as outdated.
                            </p>
                            <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                className="h-7"
                                disabled={discardingDraft}
                                onClick={() => void discardStaleDraft()}
                            >
                                Discard pending review
                            </Button>
                        </div>
                    ) : null}

                    <div className="flex min-h-0 h-[calc(100svh-5rem)] flex-col md:h-[min(70svh,52rem)] md:flex-row">
                        <aside
                            className={cn(
                                "relative min-h-0 shrink-0 overflow-hidden border-border",
                                "max-md:border-b max-md:transition-[max-height,opacity,border-color] max-md:duration-300 max-md:ease-[cubic-bezier(0.32,0.72,0,1)]",
                                !resizingFileList &&
                                    "md:transition-[width,opacity,border-color] md:duration-300 md:ease-[cubic-bezier(0.32,0.72,0,1)]",
                                "motion-reduce:transition-none",
                                preferences.showFileList
                                    ? "max-md:max-h-48 max-md:w-full max-md:opacity-100 md:w-[var(--file-list-width)] md:opacity-100 md:border-r"
                                    : "max-md:max-h-0 max-md:border-b-transparent max-md:opacity-0 md:w-0 md:border-r-transparent md:opacity-0",
                            )}
                            style={
                                {
                                    ["--file-list-width" as string]: `${fileListWidth}px`,
                                } as CSSProperties
                            }
                            aria-hidden={!preferences.showFileList}
                            inert={!preferences.showFileList ? true : undefined}
                        >
                            <div className="h-full max-md:max-h-48 md:w-full">
                                <FileList
                                    files={reviewedFiles}
                                    hiddenTestFileCount={filesItems.length - reviewedFiles.length}
                                    hideTestFiles={preferences.hideTestFiles}
                                    onHideTestFilesChange={(hideTestFiles) => setPreferences({ hideTestFiles })}
                                    status={filesStatus}
                                    selectedPath={fileListSelectedPath}
                                    scrollSelectionIntoView={scrollFileListToSelection}
                                    viewedMarks={viewedMarks}
                                    headSha={headSha}
                                    pendingPaths={
                                        new Set([
                                            ...draft.comments.map((comment) => comment.path),
                                            ...Object.entries(lineDrafts).flatMap(([path, drafts]) =>
                                                drafts.some((entry) => entry.body.trim()) ? [path] : [],
                                            ),
                                        ])
                                    }
                                    layout={preferences.fileListLayout}
                                    onLayoutChange={(fileListLayout) => setPreferences({ fileListLayout })}
                                    onSelect={selectFile}
                                />
                            </div>
                            {preferences.showFileList ? (
                                <FileListResizeHandle
                                    width={fileListWidth}
                                    onChange={(next) => setPreferences({ fileListWidth: next })}
                                    onDraggingChange={setResizingFileList}
                                />
                            ) : null}
                        </aside>
                        <div className="flex min-h-0 min-w-0 flex-1 flex-col p-2 transition-[padding] duration-300 ease-out motion-reduce:transition-none">
                            {showFileDiff && selectedPath ? (
                                needsLargeConfirm && selectedFile ? (
                                    <LargeDiffConfirmPanel file={selectedFile} onLoad={confirmLargeFileLoad} />
                                ) : (
                                    <Suspense fallback={<DiffLoadingSkeleton path={selectedPath} />}>
                                        <FileDiffViewer
                                            key={selectedPath}
                                            path={selectedPath}
                                            file={selectedFile}
                                            diff={displayDiff}
                                            isLoading={diffPending}
                                            error={activeDiffError}
                                            pendingComments={pendingOnFile}
                                            hasPendingReview={draft.hasPendingReview}
                                            threads={threadsOnFile}
                                            viewerLogin={viewer?.login ?? null}
                                            viewerAvatarUrl={viewer?.avatarUrl ?? null}
                                            minimizeComments={preferences.minimizeComments}
                                            commentBlockedReason={commentBlockedReason}
                                            drafts={lineDrafts[selectedPath] ?? NO_DRAFTS}
                                            onDraftsChange={(next) =>
                                                setLineDrafts((current) => ({ ...current, [selectedPath]: next }))
                                            }
                                            repository={repository}
                                            number={number}
                                            canApplySuggestions={page.detail?.state === "open" && !isolatingRange}
                                            mentionUsers={mentionUsers}
                                            layout={narrowViewport ? "unified" : preferences.layout}
                                            splitView={preferences.splitView}
                                            splitRatio={preferences.splitRatio}
                                            onSplitViewChange={(splitView) => setPreferences({ splitView })}
                                            onSplitRatioChange={(splitRatio) => setPreferences({ splitRatio })}
                                            hideWhitespace={preferences.hideWhitespace}
                                            compactLineHeight={preferences.compactLineHeight}
                                            wrapLines={preferences.wrapLines}
                                            viewed={selectedViewState === "viewed"}
                                            onViewedChange={(viewed) => setPathViewed(selectedPath, viewed)}
                                            previewBaseUrl={
                                                page.detail
                                                    ? `https://github.com/${page.detail.repository}/blob/${page.detail.headRefName}/`
                                                    : `https://github.com/${repository}/`
                                            }
                                            onLoadAnyway={() =>
                                                void notifyAction(() => loadSelectedFileForce(), {
                                                    loading: "Loading file…",
                                                    success: "File loaded",
                                                    error: "Could not load the file.",
                                                })
                                            }
                                            onAddComment={(target, body) => {
                                                void notifyOptimistic(
                                                    () =>
                                                        session.addPendingComment(repository, number, {
                                                            path: target.path,
                                                            line: target.line,
                                                            side: target.side,
                                                            ...rangeStart(target),
                                                            body,
                                                        }),
                                                    {
                                                        error: "Could not stage the comment.",
                                                        pullRequest: `${repository}#${number}`,
                                                        copyText: body,
                                                    },
                                                );
                                            }}
                                            onAddSingleComment={(target, body) => {
                                                void notifyOptimistic(
                                                    () =>
                                                        session.addSingleLineComment(repository, number, {
                                                            path: target.path,
                                                            line: target.line,
                                                            side: target.side,
                                                            ...rangeStart(target),
                                                            body,
                                                        }),
                                                    {
                                                        error: "Could not post the comment.",
                                                        pullRequest: `${repository}#${number}`,
                                                        copyText: body,
                                                    },
                                                );
                                            }}
                                            onRemovePending={async (commentId) => {
                                                await session.removePendingComment(repository, number, commentId);
                                            }}
                                            onUpdatePending={async (commentId, body) => {
                                                await session.updatePendingComment(repository, number, commentId, body);
                                            }}
                                            onReplyToThread={async (threadId, body) => {
                                                await session.replyToReviewThread(repository, number, threadId, body);
                                            }}
                                        />
                                    </Suspense>
                                )
                            ) : allViewed ? (
                                <AllFilesViewedPanel />
                            ) : (
                                <p className="p-6 text-sm text-muted-foreground">Select a file to review its diff.</p>
                            )}
                        </div>
                    </div>

                    {draft.comments.length > 0 || draft.stale ? (
                        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t bg-muted/30 px-3 py-2 text-xs">
                            <p className="text-muted-foreground">
                                {draft.stale
                                    ? `${draft.comments.length} pending comment${draft.comments.length === 1 ? "" : "s"}, started before the latest push — submit from Review changes above.`
                                    : `${draft.comments.length} pending comment${draft.comments.length === 1 ? "" : "s"} — submit from Review changes above.`}
                            </p>
                        </div>
                    ) : null}
                </section>
            </CommentUiStateProvider>
        </div>
    );
}

const NO_DRAFTS: Array<LineDraft> = [];

function rangeStart(target: LineDraft["target"]) {
    return target.startLine === undefined ? {} : { startLine: target.startLine, startSide: target.side };
}

function AllFilesViewedPanel() {
    return (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-5 p-8 text-center">
            <div
                role="status"
                aria-label="All files viewed"
                className="relative grid size-20 place-items-center rounded-2xl border border-emerald-500/25 bg-gradient-to-b from-emerald-500/15 to-emerald-500/5 text-emerald-600 shadow-sm motion-safe:animate-in motion-safe:fade-in motion-safe:zoom-in-95 motion-safe:duration-500 dark:text-emerald-400"
            >
                <CheckCircle2 className="size-10 stroke-[1.5]" aria-hidden="true" />
                <span
                    className="pointer-events-none absolute -right-1 -top-1 grid size-6 place-items-center rounded-full bg-emerald-600 text-[10px] font-bold text-white motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-2 motion-safe:duration-500 motion-safe:delay-150 dark:bg-emerald-500"
                    aria-hidden="true"
                >
                    ✓
                </span>
            </div>
            <div className="flex max-w-sm flex-col gap-1.5">
                <p className="text-lg font-semibold tracking-tight">Job done!</p>
                <p className="text-sm text-muted-foreground">Nothing left to view — you've been through every file.</p>
                <p className="text-xs text-muted-foreground">Select a file anytime to open its diff again.</p>
            </div>
        </div>
    );
}

function ViewedProgress({ viewed, total }: { viewed: number; total: number }) {
    const progress = total === 0 ? 0 : viewed / total;
    const radius = 7;
    const circumference = 2 * Math.PI * radius;
    const offset = circumference * (1 - progress);

    return (
        <div
            className="flex shrink-0 items-center gap-2 text-xs whitespace-nowrap text-muted-foreground"
            aria-label={`${viewed} of ${total} viewed`}
        >
            <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true" className="shrink-0">
                <circle cx="9" cy="9" r={radius} fill="none" className="stroke-muted-foreground/25" strokeWidth="2" />
                <circle
                    cx="9"
                    cy="9"
                    r={radius}
                    fill="none"
                    className="stroke-emerald-600 dark:stroke-emerald-400"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeDasharray={circumference}
                    strokeDashoffset={offset}
                    transform="rotate(-90 9 9)"
                />
            </svg>
            <span>
                <span className="font-medium text-foreground tabular-nums">
                    {viewed} / {total}
                </span>{" "}
                viewed
            </span>
        </div>
    );
}

function SelectionDiffStatBars({ additions, deletions }: { additions: number; deletions: number }) {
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

/**
 * Dragging only rewrites the sidebar's `--file-list-width` (no React render or localStorage write
 * per pointer move); the width is committed — and persisted — on release.
 */
function FileListResizeHandle({
    width,
    onChange,
    onDraggingChange,
}: {
    width: number;
    onChange: (width: number) => void;
    onDraggingChange: (dragging: boolean) => void;
}) {
    const dragRef = useRef<{ x: number; startWidth: number; width: number; sidebar: HTMLElement | null } | null>(null);

    function finishDrag(commit: boolean) {
        const drag = dragRef.current;
        if (!drag) {
            return;
        }
        dragRef.current = null;
        onDraggingChange(false);
        if (commit && drag.width !== width) {
            onChange(drag.width);
        } else {
            drag.sidebar?.style.setProperty("--file-list-width", `${width}px`);
        }
    }

    return (
        <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize file list"
            aria-valuenow={width}
            aria-valuemin={FILE_LIST_WIDTH_MIN}
            aria-valuemax={FILE_LIST_WIDTH_MAX}
            tabIndex={0}
            className="group absolute inset-y-0 right-0 z-10 hidden w-3 translate-x-1/2 cursor-col-resize touch-none md:block"
            onPointerDown={(event) => {
                if (event.button !== 0) {
                    return;
                }
                event.preventDefault();
                dragRef.current = {
                    x: event.clientX,
                    startWidth: width,
                    width,
                    sidebar: event.currentTarget.parentElement,
                };
                onDraggingChange(true);
                event.currentTarget.setPointerCapture(event.pointerId);
            }}
            onPointerMove={(event) => {
                const drag = dragRef.current;
                if (!drag) {
                    return;
                }
                drag.width = clampFileListWidth(drag.startWidth + event.clientX - drag.x);
                drag.sidebar?.style.setProperty("--file-list-width", `${drag.width}px`);
            }}
            onPointerUp={(event) => {
                finishDrag(true);
                if (event.currentTarget.hasPointerCapture(event.pointerId)) {
                    event.currentTarget.releasePointerCapture(event.pointerId);
                }
            }}
            onPointerCancel={() => finishDrag(false)}
            onLostPointerCapture={() => finishDrag(true)}
            onKeyDown={(event) => {
                if (event.key === "ArrowLeft") {
                    event.preventDefault();
                    onChange(clampFileListWidth(width - 16));
                }
                if (event.key === "ArrowRight") {
                    event.preventDefault();
                    onChange(clampFileListWidth(width + 16));
                }
                if (event.key === "Home") {
                    event.preventDefault();
                    onChange(FILE_LIST_WIDTH_MIN);
                }
                if (event.key === "End") {
                    event.preventDefault();
                    onChange(FILE_LIST_WIDTH_MAX);
                }
            }}
        >
            <div className="mx-auto h-full w-px bg-border transition-colors group-hover:w-0.5 group-hover:bg-sky-500 group-focus-visible:w-0.5 group-focus-visible:bg-sky-500 group-active:bg-sky-500" />
        </div>
    );
}

function FileList({
    files,
    hiddenTestFileCount,
    hideTestFiles,
    onHideTestFilesChange,
    status,
    selectedPath,
    scrollSelectionIntoView,
    viewedMarks,
    headSha,
    pendingPaths,
    layout,
    onLayoutChange,
    onSelect,
}: {
    files: Array<PullRequestFile>;
    hiddenTestFileCount: number;
    hideTestFiles: boolean;
    onHideTestFilesChange: (hideTestFiles: boolean) => void;
    status: string;
    selectedPath: string | null;
    scrollSelectionIntoView: boolean;
    viewedMarks: ViewedFileMarks;
    headSha: string;
    pendingPaths: Set<string>;
    layout: "flat" | "tree";
    onLayoutChange: (layout: "flat" | "tree") => void;
    onSelect: (path: string) => void;
}) {
    const [query, setQuery] = useState("");
    const deferredQuery = useDeferredValue(query);
    const filter = deferredQuery.trim().toLowerCase();
    const listRef = useRef<HTMLElement>(null);

    const visibleFiles = useMemo(() => {
        if (!filter) {
            return files;
        }
        return files.filter((file) => fileMatchesFilter(file.path, filter));
    }, [files, filter]);

    const tree = useMemo(() => buildFileTree(visibleFiles), [visibleFiles]);
    const [expandedDirs, setExpandedDirs] = useState<Set<string>>(() => defaultExpandedDirPaths(tree));
    const revealedRef = useRef<{ list: HTMLElement; key: string } | null>(null);

    useEffect(() => {
        setExpandedDirs(defaultExpandedDirPaths(tree));
    }, [tree]);

    useEffect(() => {
        const list = listRef.current;
        if (!selectedPath || !list) {
            return;
        }

        // Reveal once per selection (or layout switch), so a background refresh of the file list
        // does not pull the list back while the reviewer is scrolling it.
        const revealKey = `${layout}\n${selectedPath}`;
        if (revealedRef.current?.list === list && revealedRef.current.key === revealKey) {
            return;
        }

        if (!scrollSelectionIntoView) {
            revealedRef.current = { list, key: revealKey };
            list.scrollTo({ top: 0 });
            return;
        }

        const selected = list.querySelector<HTMLElement>(`[data-file-path="${CSS.escape(selectedPath)}"]`);
        if (selected) {
            revealedRef.current = { list, key: revealKey };
            scrollIntoContainer(list, selected);
        }
    }, [selectedPath, scrollSelectionIntoView, visibleFiles, layout]);

    if (status === "loading" || status === "idle") {
        return <FileListLoadingSkeleton />;
    }

    if (files.length === 0 && hiddenTestFileCount === 0) {
        return <p className="p-3 text-sm text-muted-foreground">No files changed.</p>;
    }

    function toggleDir(path: string) {
        setExpandedDirs((current) => {
            const next = new Set(current);
            if (next.has(path)) {
                next.delete(path);
            } else {
                next.add(path);
            }
            return next;
        });
    }

    return (
        <div className="flex h-full min-h-0 flex-col">
            <div className="flex shrink-0 flex-col gap-1 border-b px-1.5 py-1.5">
                <div className="relative">
                    <Search
                        className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground"
                        aria-hidden="true"
                    />
                    <Input
                        value={query}
                        onChange={(event) => setQuery(event.target.value)}
                        onKeyDown={(event) => {
                            if (event.key === "Escape" && query) {
                                event.preventDefault();
                                setQuery("");
                            }
                        }}
                        placeholder="Filter by path or name"
                        aria-label="Filter files by path or name"
                        className="h-8 pr-8 pl-7 text-xs md:text-xs"
                    />
                    {query ? (
                        <button
                            type="button"
                            className="absolute top-1/2 right-1.5 inline-flex size-5 -translate-y-1/2 cursor-pointer items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground"
                            aria-label="Clear file filter"
                            onClick={() => setQuery("")}
                        >
                            <X className="size-3.5" aria-hidden="true" />
                        </button>
                    ) : null}
                </div>
                <div className="flex items-center justify-end gap-0.5">
                    {hiddenTestFileCount > 0 ? (
                        <p className="mr-auto min-w-0 truncate pl-1 text-xs text-muted-foreground tabular-nums">
                            {hiddenTestFileCount} test {hiddenTestFileCount === 1 ? "file" : "files"} hidden
                        </p>
                    ) : null}
                    <HelpTooltip label={hideTestFiles ? "Show test files" : "Hide test files"}>
                        <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            className={cn("size-7 shrink-0", hideTestFiles && "bg-accent")}
                            aria-pressed={hideTestFiles}
                            aria-label="Hide test files"
                            onClick={() => onHideTestFilesChange(!hideTestFiles)}
                        >
                            <FlaskConical className="size-3.5" aria-hidden="true" />
                        </Button>
                    </HelpTooltip>
                    <HelpTooltip label="Flat file list">
                        <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            className={cn("size-7", layout === "flat" && "bg-accent")}
                            aria-pressed={layout === "flat"}
                            aria-label="Flat file list"
                            onClick={() => onLayoutChange("flat")}
                        >
                            <List className="size-3.5" aria-hidden="true" />
                        </Button>
                    </HelpTooltip>
                    <HelpTooltip label="Directory tree">
                        <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            className={cn("size-7", layout === "tree" && "bg-accent")}
                            aria-pressed={layout === "tree"}
                            aria-label="Directory tree"
                            onClick={() => onLayoutChange("tree")}
                        >
                            <ListTree className="size-3.5" aria-hidden="true" />
                        </Button>
                    </HelpTooltip>
                </div>
            </div>
            <nav ref={listRef} aria-label="Changed files" className="min-h-0 flex-1 overflow-auto">
                {files.length === 0 ? (
                    <p className="p-3 text-sm text-muted-foreground">Only test files changed.</p>
                ) : visibleFiles.length === 0 ? (
                    <p className="p-3 text-sm text-muted-foreground">No files match “{deferredQuery.trim()}”.</p>
                ) : layout === "tree" ? (
                    <ul className="flex w-max min-w-full flex-col py-1">
                        {tree.map((node) => (
                            <FileTreeRows
                                key={node.kind === "dir" ? `dir:${node.path}` : node.file.path}
                                node={node}
                                depth={0}
                                expandedDirs={expandedDirs}
                                selectedPath={selectedPath}
                                viewedMarks={viewedMarks}
                                headSha={headSha}
                                pendingPaths={pendingPaths}
                                onToggleDir={toggleDir}
                                onSelect={onSelect}
                            />
                        ))}
                    </ul>
                ) : (
                    <ul className="flex w-max min-w-full flex-col py-1">
                        {visibleFiles.map((file) => (
                            <li key={file.path}>
                                <FileRow
                                    file={file}
                                    label={file.path}
                                    depth={0}
                                    selected={selectedPath === file.path}
                                    viewState={fileViewState(viewedMarks, file.path, headSha)}
                                    pending={pendingPaths.has(file.path)}
                                    onSelect={onSelect}
                                />
                            </li>
                        ))}
                    </ul>
                )}
            </nav>
        </div>
    );
}

/**
 * Vertical-only `scrollIntoView({ block: "nearest" })` limited to `container`: the native call also
 * scrolls every scrollable ancestor, which made the whole page jump when changing files.
 */
function scrollIntoContainer(container: HTMLElement, child: HTMLElement) {
    const containerRect = container.getBoundingClientRect();
    const childRect = child.getBoundingClientRect();
    if (childRect.top < containerRect.top) {
        container.scrollTop += childRect.top - containerRect.top;
    } else if (childRect.bottom > containerRect.bottom) {
        container.scrollTop += childRect.bottom - containerRect.bottom;
    }
}

function fileMatchesFilter(path: string, filter: string): boolean {
    return path.toLowerCase().includes(filter);
}

function FileTreeRows({
    node,
    depth,
    expandedDirs,
    selectedPath,
    viewedMarks,
    headSha,
    pendingPaths,
    onToggleDir,
    onSelect,
}: {
    node: FileTreeNode;
    depth: number;
    expandedDirs: Set<string>;
    selectedPath: string | null;
    viewedMarks: ViewedFileMarks;
    headSha: string;
    pendingPaths: Set<string>;
    onToggleDir: (path: string) => void;
    onSelect: (path: string) => void;
}) {
    if (node.kind === "file") {
        return (
            <li>
                <FileRow
                    file={node.file}
                    label={node.name}
                    depth={depth}
                    selected={selectedPath === node.file.path}
                    viewState={fileViewState(viewedMarks, node.file.path, headSha)}
                    pending={pendingPaths.has(node.file.path)}
                    onSelect={onSelect}
                />
            </li>
        );
    }

    return (
        <li>
            <DirRow dir={node} depth={depth} expanded={expandedDirs.has(node.path)} onToggle={onToggleDir} />
            {expandedDirs.has(node.path) ? (
                <ul className="flex w-max min-w-full flex-col">
                    {node.children.map((child) => (
                        <FileTreeRows
                            key={child.kind === "dir" ? `dir:${child.path}` : child.file.path}
                            node={child}
                            depth={depth + 1}
                            expandedDirs={expandedDirs}
                            selectedPath={selectedPath}
                            viewedMarks={viewedMarks}
                            headSha={headSha}
                            pendingPaths={pendingPaths}
                            onToggleDir={onToggleDir}
                            onSelect={onSelect}
                        />
                    ))}
                </ul>
            ) : null}
        </li>
    );
}

function DirRow({
    dir,
    depth,
    expanded,
    onToggle,
}: {
    dir: FileTreeDirNode;
    depth: number;
    expanded: boolean;
    onToggle: (path: string) => void;
}) {
    const Chevron = expanded ? ChevronDown : ChevronRight;
    const FolderIcon = expanded ? FolderOpen : Folder;

    return (
        <button
            type="button"
            onClick={() => onToggle(dir.path)}
            className="flex w-max min-w-full cursor-pointer items-center gap-1 py-1 pr-2 text-left text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
            style={{ paddingLeft: `${0.5 + depth * 0.75}rem` }}
            aria-expanded={expanded}
        >
            <Chevron className="size-3.5 shrink-0" aria-hidden="true" />
            <FolderIcon className="size-3.5 shrink-0" aria-hidden="true" />
            <span className="whitespace-nowrap font-mono">{dir.name}</span>
        </button>
    );
}

function FileRow({
    file,
    label,
    depth,
    selected,
    viewState,
    pending,
    onSelect,
}: {
    file: PullRequestFile;
    label: string;
    depth: number;
    selected: boolean;
    viewState: FileViewState;
    pending: boolean;
    onSelect: (path: string) => void;
}) {
    const viewed = viewState === "viewed";
    const updated = viewState === "updated";

    return (
        <button
            type="button"
            data-file-path={file.path}
            onClick={() => onSelect(file.path)}
            title={
                updated
                    ? `${file.path} — changed since you last viewed it`
                    : viewed
                      ? `${file.path} — viewed`
                      : file.path
            }
            className={cn(
                "flex w-max min-w-full cursor-pointer items-start gap-1.5 py-1.5 pr-2 text-left text-xs hover:bg-accent",
                selected && "bg-accent",
            )}
            style={{ paddingLeft: `${0.75 + depth * 0.75}rem` }}
        >
            <FileStatusIcon status={file.status} />
            <span className="min-w-0 shrink-0">
                <span
                    className={cn(
                        "block whitespace-nowrap font-mono",
                        file.status === "added" && "text-emerald-700 dark:text-emerald-400",
                        file.status === "removed" && "text-red-700 dark:text-red-400",
                        viewed && "text-muted-foreground",
                    )}
                >
                    {label}
                    {pending ? <span className="ml-1 text-amber-600">•</span> : null}
                </span>
                <span className="mt-0.5 flex flex-nowrap items-center gap-1.5 text-[10px] tabular-nums">
                    {file.additions > 0 ? (
                        <span className="text-emerald-600 dark:text-emerald-400">+{file.additions}</span>
                    ) : null}
                    {file.deletions > 0 ? (
                        <span className="text-red-600 dark:text-red-400">−{file.deletions}</span>
                    ) : null}
                    {file.stub ? (
                        <span className="uppercase tracking-wide text-muted-foreground">{file.stub}</span>
                    ) : null}
                    {shouldConfirmLargeFile(file) ? (
                        <span className="uppercase tracking-wide text-muted-foreground">large</span>
                    ) : null}
                    {viewed ? (
                        <span className="rounded bg-emerald-500/15 px-1 py-px font-medium tracking-wide text-emerald-700 uppercase dark:bg-emerald-400/15 dark:text-emerald-300">
                            viewed
                        </span>
                    ) : null}
                    {updated ? (
                        <span className="rounded bg-amber-500/20 px-1 py-px font-medium tracking-wide text-amber-800 uppercase dark:bg-amber-400/15 dark:text-amber-200">
                            updated
                        </span>
                    ) : null}
                </span>
            </span>
        </button>
    );
}

function LargeDiffConfirmPanel({ file, onLoad }: { file: PullRequestFile; onLoad: () => void }) {
    const changes = file.additions + file.deletions;

    return (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border bg-card">
            <header className="border-b px-4 py-3">
                <p className="truncate font-mono text-sm">{file.path}</p>
            </header>
            <div className="flex flex-1 flex-col items-start justify-center gap-4 p-8">
                <div className="max-w-lg">
                    <p className="text-sm font-medium">Large diff</p>
                    <p className="mt-1 text-sm text-muted-foreground">
                        This file has{" "}
                        <span className="tabular-nums">
                            {file.additions > 0 ? (
                                <span className="text-emerald-600 dark:text-emerald-400">+{file.additions}</span>
                            ) : null}
                            {file.additions > 0 && file.deletions > 0 ? " " : null}
                            {file.deletions > 0 ? (
                                <span className="text-red-600 dark:text-red-400">−{file.deletions}</span>
                            ) : null}
                        </span>{" "}
                        ({changes.toLocaleString()} changed lines). Loading it may slow the tab down.
                    </p>
                </div>
                <Button size="sm" onClick={onLoad}>
                    Load diff
                </Button>
            </div>
        </div>
    );
}

function FileStatusIcon({ status }: { status: PullRequestFile["status"] }) {
    const className = "mt-0.5 size-3.5 shrink-0 text-muted-foreground";

    switch (status) {
        case "added":
            return <FilePlus2 className={cn(className, "text-emerald-600")} aria-label="Added" />;
        case "removed":
            return <FileMinus2 className={cn(className, "text-red-600")} aria-label="Removed" />;
        case "renamed":
            return <FileDiff className={className} aria-label="Renamed" />;
        default:
            return <FileCode2 className={className} aria-label="Modified" />;
    }
}

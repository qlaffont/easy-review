import { ChevronDown, ChevronRight, Pencil, Trash2 } from "lucide-react";

import type { MentionCandidate } from "#/components/pr/composer-autocomplete.tsx";
import type { DiffSide, PendingLineComment, ReviewThread } from "#/lib/session/types.ts";

import { CommentActionsMenu, CommentSendingLabel, quoteMarkdown } from "#/components/pr/comment-actions.tsx";
import { useCommentUiState } from "#/components/pr/comment-ui-state.tsx";
import { suggestionOriginalFromHunk } from "#/components/pr/diff-hunk-preview.tsx";
import { EditableCommentBody } from "#/components/pr/editable-comment-body.tsx";
import { MarkdownComposer } from "#/components/pr/markdown-composer.tsx";
import { Markdown } from "#/components/pr/markdown.tsx";
import { ReviewThreadCommentReactions } from "#/components/pr/reaction-bar.tsx";
import { ReviewThreadStatusLabels } from "#/components/pr/review-thread-status.tsx";
import { Button } from "#/components/ui/button.tsx";
import { RelativeTime } from "#/components/ui/relative-time.tsx";
import { isThreadSending } from "#/lib/session/optimistic.ts";
import { useSession } from "#/lib/session/provider.tsx";
import { notifyOptimistic } from "#/lib/toast.ts";
import { cn } from "#/lib/utils.ts";

export function InlineDiffComments({
    side,
    line,
    lineText,
    pending,
    threads,
    viewerLogin,
    viewerAvatarUrl,
    previewBaseUrl,
    repository,
    number,
    mentionUsers,
    disabled,
    canApplySuggestions,
    minimized,
    onRemovePending,
    onUpdatePending,
    onReply,
    textForRange,
}: {
    side: DiffSide;
    /** 0 for threads that are not on a line of the diff (file comments, outdated). */
    line: number;
    lineText: string;
    /** Text of lines `start`–`end` on `side`, for multi-line suggestions. */
    textForRange?: (side: DiffSide, start: number, end: number) => string;
    pending: Array<PendingLineComment>;
    threads: Array<ReviewThread>;
    viewerLogin: string | null;
    viewerAvatarUrl: string | null;
    previewBaseUrl: string;
    repository: string;
    number: number;
    mentionUsers?: Array<MentionCandidate>;
    disabled?: boolean;
    canApplySuggestions?: boolean;
    /** Show each comment as its one-line header until opened. */
    minimized: boolean;
    onRemovePending: (commentId: string) => Promise<void>;
    onUpdatePending: (commentId: string, body: string) => Promise<void>;
    onReply: (threadId: string, body: string) => Promise<void>;
}) {
    if (pending.length === 0 && threads.length === 0) {
        return null;
    }

    return (
        <div className="border-y border-border/70 bg-muted px-3 py-2 font-sans text-sm">
            <div className="flex flex-col gap-2">
                {pending.map((comment) => (
                    <PendingCommentCard
                        key={comment.id}
                        label={
                            line === 0 || comment.outdated
                                ? `Outdated comment on line ${comment.line}`
                                : commentLabel(side, line, comment.startLine)
                        }
                        comment={comment}
                        viewerLogin={viewerLogin}
                        viewerAvatarUrl={viewerAvatarUrl}
                        previewBaseUrl={previewBaseUrl}
                        suggestionOriginal={
                            comment.startLine != null && textForRange
                                ? textForRange(side, comment.startLine, line)
                                : lineText
                        }
                        suggestionStartLine={comment.startLine}
                        suggestionLine={line}
                        repository={repository}
                        number={number}
                        disabled={disabled}
                        minimized={minimized}
                        onRemove={() => onRemovePending(comment.id)}
                        onUpdate={(body) => onUpdatePending(comment.id, body)}
                    />
                ))}
                {threads.map((thread) => (
                    <ThreadCommentCard
                        key={thread.id}
                        label={
                            line === 0
                                ? thread.isOutdated
                                    ? `Outdated comment${thread.line === null ? "" : ` on line ${thread.line}`}`
                                    : "Comment on file"
                                : commentLabel(side, line, thread.startLine)
                        }
                        thread={thread}
                        viewerLogin={viewerLogin}
                        previewBaseUrl={previewBaseUrl}
                        suggestionOriginal={
                            suggestionOriginalFromHunk(thread.diffHunk, thread.startLine, thread.line, thread.side) ??
                            lineText
                        }
                        suggestionStartLine={thread.startLine}
                        suggestionLine={thread.line ?? line}
                        repository={repository}
                        number={number}
                        canApplySuggestions={Boolean(canApplySuggestions) && side === "RIGHT"}
                        mentionUsers={mentionUsers}
                        disabled={disabled}
                        minimized={minimized}
                        onReply={(body) => onReply(thread.id, body)}
                    />
                ))}
            </div>
        </div>
    );
}

function commentLabel(side: DiffSide, line: number, startLine: number | null | undefined): string {
    const prefix = side === "RIGHT" ? "R" : "L";
    return startLine != null && startLine !== line
        ? `Comment on lines ${prefix}${startLine}–${prefix}${line}`
        : `Comment on line ${prefix}${line}`;
}

/** Open/closed state of a comment card, reset whenever the Minimize comments preference changes. */
function useCardOpen(key: string, openByDefault: boolean, minimized: boolean) {
    const [open, setOpen] = useCommentUiState(`${key}:open`, openByDefault && !minimized);
    const [appliedMinimized, setAppliedMinimized] = useCommentUiState(`${key}:minimized`, minimized);
    if (appliedMinimized !== minimized) {
        setAppliedMinimized(minimized);
        setOpen(openByDefault && !minimized);
    }
    return [open, setOpen] as const;
}

function PendingCommentCard({
    label,
    comment,
    viewerLogin,
    viewerAvatarUrl,
    previewBaseUrl,
    repository,
    number,
    suggestionOriginal,
    suggestionStartLine,
    suggestionLine,
    disabled,
    minimized,
    onRemove,
    onUpdate,
}: {
    label: string;
    comment: PendingLineComment;
    viewerLogin: string | null;
    viewerAvatarUrl: string | null;
    previewBaseUrl: string;
    repository: string;
    number: number;
    suggestionOriginal: string;
    suggestionStartLine: number | null | undefined;
    suggestionLine: number;
    disabled?: boolean;
    minimized: boolean;
    onRemove: () => Promise<void>;
    onUpdate: (body: string) => Promise<void>;
}) {
    const stateKey = `pending:${comment.id}`;
    const [open, setOpen] = useCardOpen(stateKey, true, minimized);
    const [editing, setEditing] = useCommentUiState(`${stateKey}:editing`, false);
    const [draft, setDraft] = useCommentUiState(`${stateKey}:draft`, comment.body);
    const pullRequest = `${repository}#${number}`;
    const author = viewerLogin ?? "you";

    return (
        <article className="overflow-hidden rounded-md border bg-background">
            <button
                type="button"
                className="flex w-full cursor-pointer items-center gap-1.5 border-b px-3 py-1.5 text-left text-xs text-muted-foreground hover:bg-muted/40"
                onClick={() => setOpen((value) => !value)}
            >
                {open ? (
                    <ChevronDown className="size-3.5 shrink-0" aria-hidden="true" />
                ) : (
                    <ChevronRight className="size-3.5 shrink-0" aria-hidden="true" />
                )}
                <span>
                    {label} <span className="text-amber-700 dark:text-amber-300">(pending review)</span>
                </span>
            </button>
            {open ? (
                <div className="px-3 py-2">
                    <header className="mb-2 flex flex-wrap items-start justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2">
                            <AvatarTiny login={author} avatarUrl={viewerAvatarUrl} />
                            <span className="truncate text-sm font-semibold">{author}</span>
                            <span className="text-xs text-muted-foreground">just now</span>
                        </div>
                        <div className="flex items-center gap-1.5">
                            <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
                                Pending
                            </span>
                            <Button
                                type="button"
                                size="icon-sm"
                                variant="ghost"
                                className="size-7 text-muted-foreground"
                                disabled={disabled}
                                aria-label="Edit pending comment"
                                onClick={() => setEditing(true)}
                            >
                                <Pencil className="size-3.5" aria-hidden="true" />
                            </Button>
                            <Button
                                type="button"
                                size="icon-sm"
                                variant="ghost"
                                className="size-7 text-muted-foreground"
                                disabled={disabled}
                                aria-label="Remove pending comment"
                                onClick={() => {
                                    void notifyOptimistic(onRemove, {
                                        error: "Could not remove the comment.",
                                        pullRequest,
                                    });
                                }}
                            >
                                <Trash2 className="size-3.5" aria-hidden="true" />
                            </Button>
                        </div>
                    </header>
                    <div className="text-sm">
                        {editing ? (
                            <MarkdownComposer
                                compact
                                autoFocus
                                value={draft}
                                onChange={setDraft}
                                rows={4}
                                disabled={disabled}
                                onEscapeKey={() => {
                                    setDraft(comment.body);
                                    setEditing(false);
                                }}
                                previewBaseUrl={previewBaseUrl}
                                repository={repository}
                                pullRequestNumber={number}
                                suggestionOriginal={suggestionOriginal}
                                suggestionLine={suggestionLine}
                                footer={
                                    <div className="flex justify-end gap-2">
                                        <Button
                                            type="button"
                                            size="sm"
                                            variant="outline"
                                            disabled={disabled}
                                            onClick={() => {
                                                setDraft(comment.body);
                                                setEditing(false);
                                            }}
                                        >
                                            Cancel
                                        </Button>
                                        <Button
                                            type="button"
                                            size="sm"
                                            disabled={disabled || !draft.trim()}
                                            onClick={() => {
                                                const next = draft.trim();
                                                setEditing(false);
                                                void notifyOptimistic(() => onUpdate(next), {
                                                    error: "Could not update the comment.",
                                                    pullRequest,
                                                    copyText: next,
                                                });
                                            }}
                                        >
                                            Save
                                        </Button>
                                    </div>
                                }
                            />
                        ) : (
                            <Markdown
                                source={comment.body}
                                baseUrl={previewBaseUrl}
                                suggestionOriginal={suggestionOriginal}
                                suggestionStartLine={suggestionStartLine ?? null}
                                suggestionLine={suggestionLine}
                            />
                        )}
                    </div>
                </div>
            ) : null}
        </article>
    );
}

function ThreadCommentCard({
    label,
    thread,
    viewerLogin,
    previewBaseUrl,
    suggestionOriginal,
    suggestionStartLine,
    suggestionLine,
    repository,
    number,
    canApplySuggestions,
    mentionUsers,
    disabled,
    minimized,
    onReply,
}: {
    label: string;
    thread: ReviewThread;
    viewerLogin: string | null;
    previewBaseUrl: string;
    suggestionOriginal: string;
    suggestionStartLine: number | null;
    suggestionLine: number;
    repository: string;
    number: number;
    canApplySuggestions: boolean;
    mentionUsers?: Array<MentionCandidate>;
    disabled?: boolean;
    minimized: boolean;
    onReply: (body: string) => Promise<void>;
}) {
    const session = useSession();
    const stateKey = `thread:${thread.id}`;
    const [open, setOpen] = useCardOpen(stateKey, !thread.isResolved, minimized);
    const [replyOpen, setReplyOpen] = useCommentUiState(`${stateKey}:replyOpen`, false);
    const [reply, setReply] = useCommentUiState(`${stateKey}:reply`, "");
    const root = thread.comments[0];
    const threadSending = isThreadSending(thread);
    const pullRequest = `${repository}#${number}`;

    if (!root) {
        return null;
    }

    function sendReply() {
        const body = reply.trim();
        if (!body || disabled) {
            return;
        }
        setReply("");
        setReplyOpen(false);
        void notifyOptimistic(() => onReply(body), {
            error: "Could not post the reply.",
            pullRequest,
            copyText: body,
        });
    }

    function toggleResolved() {
        if (disabled) {
            return;
        }
        const next = !thread.isResolved;
        setOpen(!next);
        if (next) {
            setReplyOpen(false);
        }
        void notifyOptimistic(() => session.setReviewThreadResolved(repository, number, thread.id, next), {
            error: next ? "Could not resolve the conversation." : "Could not unresolve the conversation.",
            pullRequest,
        });
    }

    return (
        <article
            className={cn(
                "overflow-hidden rounded-md border bg-background",
                (thread.isResolved || thread.isOutdated) && "opacity-80",
            )}
        >
            <button
                type="button"
                className="flex w-full cursor-pointer items-center gap-1.5 border-b px-3 py-1.5 text-left text-xs text-muted-foreground hover:bg-muted/40"
                onClick={() => setOpen((value) => !value)}
            >
                {open ? (
                    <ChevronDown className="size-3.5 shrink-0" aria-hidden="true" />
                ) : (
                    <ChevronRight className="size-3.5 shrink-0" aria-hidden="true" />
                )}
                <span className="inline-flex min-w-0 flex-wrap items-center gap-1.5">
                    <span>{label}</span>
                    <ReviewThreadStatusLabels thread={thread} />
                </span>
            </button>
            {open ? (
                <div className="px-3 pb-2">
                    {thread.comments.map((comment, index) => (
                        <ReviewThreadInlineComment
                            key={comment.id}
                            comment={comment}
                            index={index}
                            thread={thread}
                            viewerLogin={viewerLogin}
                            previewBaseUrl={previewBaseUrl}
                            suggestionOriginal={suggestionOriginal}
                            suggestionStartLine={suggestionStartLine}
                            suggestionLine={suggestionLine}
                            repository={repository}
                            number={number}
                            canApplySuggestions={canApplySuggestions && !threadSending}
                            disabled={disabled}
                            onQuote={(body) => {
                                setReply((current) => {
                                    const quoted = quoteMarkdown(body);
                                    return current.trim() ? `${current.replace(/\s*$/, "")}\n\n${quoted}` : quoted;
                                });
                                setReplyOpen(true);
                            }}
                        />
                    ))}
                    {!threadSending ? (
                        <div className="border-t pt-2">
                            {replyOpen ? (
                                <MarkdownComposer
                                    compact
                                    autoFocus
                                    value={reply}
                                    onChange={setReply}
                                    rows={2}
                                    placeholder="Reply — @mention or / for commands"
                                    disabled={disabled}
                                    previewBaseUrl={previewBaseUrl}
                                    suggestionOriginal={suggestionOriginal}
                                    suggestionLine={suggestionLine}
                                    repository={repository}
                                    mentionUsers={mentionUsers}
                                    pullRequestNumber={number}
                                    onSubmitKey={sendReply}
                                    onEscapeKey={() => {
                                        if (!reply.trim()) {
                                            setReplyOpen(false);
                                        }
                                    }}
                                    footer={
                                        <>
                                            <Button
                                                size="sm"
                                                variant="outline"
                                                onClick={() => {
                                                    setReply("");
                                                    setReplyOpen(false);
                                                }}
                                            >
                                                Cancel
                                            </Button>
                                            {thread.isResolved ? (
                                                <Button
                                                    size="sm"
                                                    variant="outline"
                                                    disabled={disabled}
                                                    onClick={toggleResolved}
                                                >
                                                    Unresolve
                                                </Button>
                                            ) : null}
                                            <Button
                                                size="sm"
                                                disabled={disabled || !reply.trim()}
                                                className="bg-[#1f883d] text-white hover:bg-[#1a7f37] dark:bg-[#238636] dark:hover:bg-[#2ea043]"
                                                onClick={sendReply}
                                            >
                                                Reply
                                            </Button>
                                        </>
                                    }
                                />
                            ) : (
                                <div className="flex flex-wrap items-center gap-2">
                                    <button
                                        type="button"
                                        disabled={disabled}
                                        className="flex min-w-0 flex-1 cursor-pointer items-center rounded-md border bg-muted/20 px-3 py-2 text-left text-sm text-muted-foreground transition-colors hover:bg-muted/40 hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
                                        onClick={() => setReplyOpen(true)}
                                    >
                                        Reply…
                                    </button>
                                    <Button
                                        type="button"
                                        size="sm"
                                        variant="outline"
                                        disabled={disabled}
                                        onClick={toggleResolved}
                                    >
                                        {thread.isResolved ? "Unresolve" : "Resolve"}
                                    </Button>
                                </div>
                            )}
                        </div>
                    ) : null}
                </div>
            ) : null}
        </article>
    );
}

function ReviewThreadInlineComment({
    comment,
    index,
    thread,
    viewerLogin,
    previewBaseUrl,
    suggestionOriginal,
    suggestionStartLine,
    suggestionLine,
    repository,
    number,
    canApplySuggestions,
    disabled,
    onQuote,
}: {
    comment: ReviewThread["comments"][number];
    index: number;
    thread: ReviewThread;
    viewerLogin: string | null;
    previewBaseUrl: string;
    suggestionOriginal: string;
    suggestionStartLine: number | null;
    suggestionLine: number;
    repository: string;
    number: number;
    canApplySuggestions: boolean;
    disabled?: boolean;
    onQuote: (body: string) => void;
}) {
    const session = useSession();
    const [editing, setEditing] = useCommentUiState(`comment:${comment.id}:editing`, false);
    const isAuthor = viewerLogin !== null && comment.author === viewerLogin;

    return (
        <div className={cn("py-3", index > 0 && "border-t border-border")}>
            <header className="mb-1.5 flex flex-wrap items-start justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                    <AvatarTiny login={comment.author} avatarUrl={comment.authorAvatarUrl} />
                    <span className="truncate text-sm font-semibold">{comment.author}</span>
                    {comment.sending ? (
                        <CommentSendingLabel />
                    ) : (
                        <RelativeTime iso={comment.createdAt} className="text-xs text-muted-foreground" />
                    )}
                    {isAuthor ? (
                        <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
                            Author
                        </span>
                    ) : null}
                </div>
                {comment.sending ? null : (
                    <CommentActionsMenu
                        url={comment.url}
                        body={comment.body}
                        canEdit={isAuthor}
                        onEdit={isAuthor ? () => setEditing(true) : undefined}
                        onQuote={!disabled && comment.body.trim() ? () => onQuote(comment.body) : undefined}
                    />
                )}
            </header>
            <div className="text-sm">
                <EditableCommentBody
                    body={comment.body}
                    baseUrl={previewBaseUrl}
                    repository={repository}
                    number={number}
                    canEdit={isAuthor && !comment.sending}
                    editing={editing}
                    onEditingChange={setEditing}
                    draftKey={`comment:${comment.id}:draft`}
                    onSave={(body) => session.updateReviewComment(repository, number, comment.id, body)}
                    markdownProps={{
                        suggestionOriginal,
                        suggestionStartLine,
                        suggestionLine,
                        suggestionApply: thread.path
                            ? {
                                  repository,
                                  number,
                                  path: thread.path,
                                  canApply: canApplySuggestions,
                              }
                            : null,
                    }}
                />
            </div>
            <ReviewThreadCommentReactions repository={repository} number={number} comment={comment} />
        </div>
    );
}

function AvatarTiny({ login, avatarUrl }: { login: string; avatarUrl: string | null }) {
    if (avatarUrl) {
        return <img src={avatarUrl} alt="" className="size-6 shrink-0 rounded-full" />;
    }

    return (
        <span
            aria-hidden="true"
            className="inline-flex size-6 shrink-0 items-center justify-center rounded-full bg-muted text-[10px] font-semibold uppercase"
        >
            {login.slice(0, 1)}
        </span>
    );
}

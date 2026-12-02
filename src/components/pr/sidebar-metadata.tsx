import {
    Check,
    CheckCircle2,
    CircleDashed,
    Ellipsis,
    Layers,
    MessageSquare,
    Pencil,
    RefreshCw,
    Settings2,
    ShieldOff,
    UserPlus,
    UsersRound,
    X,
    XCircle,
} from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";

import type {
    Label,
    PullRequestDetail,
    RepositoryLabel,
    RepositoryTeam,
    RepositoryUser,
    ReviewerStatus,
    ReviewState,
} from "#/lib/session/types.ts";

import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from "#/components/ui/alert-dialog.tsx";
import { Badge } from "#/components/ui/badge.tsx";
import { Button } from "#/components/ui/button.tsx";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "#/components/ui/dropdown-menu.tsx";
import { HelpTooltip } from "#/components/ui/help-tooltip.tsx";
import { Input } from "#/components/ui/input.tsx";
import { Popover, PopoverContent, PopoverTrigger } from "#/components/ui/popover.tsx";
import { Skeleton } from "#/components/ui/skeleton.tsx";
import { Textarea } from "#/components/ui/textarea.tsx";
import { useAuthViewer } from "#/lib/query/auth.ts";
import { useRepositoryMetadataQuery } from "#/lib/query/pull-request.ts";
import { useSession } from "#/lib/session/provider.tsx";
import { resolveGithubPullRequestStack } from "#/lib/session/pull-request-stacks.ts";
import {
    displayReviewState,
    excludeAuthorFromReviewRequests,
    excludeAuthorFromReviewers,
} from "#/lib/session/reviewer-status.ts";
import { planStackReviewers } from "#/lib/session/stack-reviewers.ts";
import { useStackPreferences } from "#/lib/stack-preferences.ts";
import { notifyAction } from "#/lib/toast.ts";
import { cn } from "#/lib/utils.ts";

const MAX_ASSIGNEES = 10;
const MAX_REVIEWERS = 15;

type ReviewerCandidate = { kind: "user"; user: RepositoryUser } | { kind: "team"; team: RepositoryTeam };

const REVIEW_STATE_META: Record<ReviewState, { label: string; className: string; icon: ReactNode }> = {
    approved: {
        label: "Approved",
        className: "text-[#1a7f37] dark:text-[#3fb950]",
        icon: <CheckCircle2 className="size-3.5" aria-hidden="true" />,
    },
    "changes-requested": {
        label: "Changes requested",
        className: "text-[#cf222e] dark:text-[#f85149]",
        icon: <XCircle className="size-3.5" aria-hidden="true" />,
    },
    commented: {
        label: "Commented",
        className: "text-muted-foreground",
        icon: <MessageSquare className="size-3.5" aria-hidden="true" />,
    },
    dismissed: {
        label: "Dismissed",
        className: "text-muted-foreground",
        icon: <ShieldOff className="size-3.5" aria-hidden="true" />,
    },
    pending: {
        label: "Pending",
        className: "text-muted-foreground",
        icon: <CircleDashed className="size-3.5" aria-hidden="true" />,
    },
};

function canDismissReview(state: ReviewState): boolean {
    return state === "approved" || state === "changes-requested";
}

/** GitHub-style Reviewers / Assignees / Labels sidebar with gear pickers. */
export function PullRequestSidebarMetadata({
    detail,
    reviewers,
}: {
    detail: PullRequestDetail;
    reviewers: Array<ReviewerStatus>;
}) {
    const { metadata: meta } = useRepositoryMetadataQuery(detail.repository);
    const canEdit = detail.state === "open";

    if (!meta) {
        return null;
    }

    const usersByLogin = useMemo(() => new Map(meta.users.map((user) => [user.login, user])), [meta.users]);

    return (
        <div className="flex flex-col divide-y text-sm">
            <ReviewersSection
                detail={detail}
                reviewers={reviewers}
                users={meta.users}
                teams={meta.teams}
                usersByLogin={usersByLogin}
                loading={meta.status === "loading" && meta.users.length === 0}
                canEdit={canEdit}
            />
            <AssigneesSection
                detail={detail}
                users={meta.users}
                usersByLogin={usersByLogin}
                loading={meta.status === "loading" && meta.users.length === 0}
                canEdit={canEdit}
            />
            <LabelsSection
                detail={detail}
                labels={meta.labels}
                loading={meta.status === "loading" && meta.labels.length === 0}
                canEdit={canEdit}
            />
            {meta.error ? <p className="px-0.5 py-2 text-xs text-destructive">{meta.error.message}</p> : null}
        </div>
    );
}

function ReviewersSection({
    detail,
    reviewers,
    users,
    teams,
    usersByLogin,
    loading,
    canEdit,
}: {
    detail: PullRequestDetail;
    reviewers: Array<ReviewerStatus>;
    users: Array<RepositoryUser>;
    teams: Array<RepositoryTeam>;
    usersByLogin: Map<string, RepositoryUser>;
    loading: boolean;
    canEdit: boolean;
}) {
    const session = useSession();
    const viewer = useAuthViewer();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const visibleReviewers = excludeAuthorFromReviewers(detail.author, reviewers);
    const visibleReviewRequests = excludeAuthorFromReviewRequests(detail.author, detail.reviewRequests);
    const requested = new Set(visibleReviewRequests);
    const reviewedLogins = new Set(visibleReviewers.map((reviewer) => reviewer.login));
    const candidates: Array<ReviewerCandidate> = [
        ...users.map((user) => ({ kind: "user" as const, user })),
        ...teams.map((team) => ({ kind: "team" as const, team })),
    ];
    const teamsByName = new Map(teams.map((team) => [team.name, team]));
    const selectedKeys = visibleReviewRequests.map((reviewer) => {
        const team = teamsByName.get(reviewer);
        return team ? `team:${team.slug}` : reviewer;
    });

    async function setRequests(next: Array<string>) {
        setBusy(true);
        setError(null);
        try {
            await notifyAction(() => session.setReviewRequests(detail.repository, detail.number, next), {
                loading: "Updating reviewers…",
                success: "Reviewers updated",
                error: "Could not update reviewers.",
            });
        } catch (cause) {
            setError(cause instanceof Error ? cause.message : "Could not update reviewers.");
        } finally {
            setBusy(false);
        }
    }

    async function toggle(login: string) {
        if (requested.has(login)) {
            await setRequests(visibleReviewRequests.filter((entry) => entry !== login));
            return;
        }

        if (visibleReviewRequests.length >= MAX_REVIEWERS) {
            setError(`You can request up to ${MAX_REVIEWERS} reviewers.`);
            return;
        }

        await setRequests([...visibleReviewRequests, login]);
    }

    async function addSelf() {
        const login = viewer?.login;
        if (!login || login === detail.author || requested.has(login)) {
            return;
        }

        if (visibleReviewRequests.length >= MAX_REVIEWERS) {
            setError(`You can request up to ${MAX_REVIEWERS} reviewers.`);
            return;
        }

        await setRequests([...visibleReviewRequests, login]);
    }

    async function toggleCandidate(candidate: ReviewerCandidate) {
        if (candidate.kind === "user") {
            await toggle(candidate.user.login);
            return;
        }

        if (requested.has(candidate.team.name)) {
            await toggle(candidate.team.name);
            return;
        }
        if (visibleReviewRequests.length >= MAX_REVIEWERS) {
            setError(`You can request up to ${MAX_REVIEWERS} reviewers.`);
            return;
        }

        setBusy(true);
        setError(null);
        try {
            await notifyAction(() => session.requestTeamReview(detail.repository, detail.number, candidate.team), {
                loading: "Updating reviewers…",
                success: "Reviewers updated",
                error: "Could not update reviewers.",
            });
        } catch (cause) {
            setError(cause instanceof Error ? cause.message : "Could not update reviewers.");
        } finally {
            setBusy(false);
        }
    }

    async function reRequest(login: string) {
        setBusy(true);
        setError(null);
        try {
            await notifyAction(() => session.reRequestReview(detail.repository, detail.number, [login]), {
                loading: "Re-requesting review…",
                success: `Re-requested review from ${login}`,
                error: "Could not re-request review.",
            });
        } catch (cause) {
            setError(cause instanceof Error ? cause.message : "Could not re-request review.");
        } finally {
            setBusy(false);
        }
    }

    async function dismiss(reviewId: number, login: string, message: string) {
        setBusy(true);
        setError(null);
        try {
            await notifyAction(() => session.dismissReview(detail.repository, detail.number, reviewId, message), {
                loading: "Dismissing review…",
                success: `Dismissed ${login}'s review`,
                error: "Could not dismiss the review.",
            });
        } catch (cause) {
            setError(cause instanceof Error ? cause.message : "Could not dismiss the review.");
        } finally {
            setBusy(false);
        }
    }

    const awaiting = visibleReviewRequests.filter((login) => !reviewedLogins.has(login));

    return (
        <MetadataSection
            title="Reviewers"
            canEdit={canEdit}
            pickerTitle={`Request up to ${MAX_REVIEWERS} reviewers`}
            searchPlaceholder="Type or choose a user or team"
            busy={busy}
            error={error}
            loading={loading}
            selectedKeys={selectedKeys}
            items={candidates.filter(
                (candidate) => candidate.kind === "team" || candidate.user.login !== detail.author,
            )}
            renderItem={(candidate, selected) =>
                candidate.kind === "user" ? (
                    <UserRow user={candidate.user} selected={selected} />
                ) : (
                    <TeamRow team={candidate.team} selected={selected} />
                )
            }
            getKey={(candidate) => (candidate.kind === "user" ? candidate.user.login : `team:${candidate.team.slug}`)}
            filterItem={(candidate, query) =>
                candidate.kind === "user" ? matchesUser(candidate.user, query) : matchesTeam(candidate.team, query)
            }
            onToggle={(candidate) => void toggleCandidate(candidate)}
            groupSelected="Requested"
            headerAction={
                <>
                    <StackReviewersButton detail={detail} busy={busy} onBusyChange={setBusy} onError={setError} />
                    {viewer && viewer.login !== detail.author ? (
                        <HelpTooltip
                            label={
                                requested.has(viewer.login)
                                    ? "You are already a requested reviewer"
                                    : "Add yourself as reviewer"
                            }
                        >
                            <Button
                                type="button"
                                size="icon-sm"
                                variant="ghost"
                                disabled={
                                    busy || requested.has(viewer.login) || visibleReviewRequests.length >= MAX_REVIEWERS
                                }
                                className="size-6 text-muted-foreground"
                                aria-label="Add yourself as reviewer"
                                onClick={() => void addSelf()}
                            >
                                <UserPlus aria-hidden="true" />
                            </Button>
                        </HelpTooltip>
                    ) : null}
                </>
            }
        >
            {visibleReviewers.length > 0 ? (
                <ul className="flex flex-col gap-1">
                    {visibleReviewers.map((reviewer) => (
                        <ReviewerRow
                            key={`${reviewer.login}-${reviewer.reviewId}`}
                            user={
                                usersByLogin.get(reviewer.login) ?? {
                                    login: reviewer.login,
                                    name: null,
                                    avatarUrl: null,
                                }
                            }
                            reviewer={reviewer}
                            displayState={displayReviewState(reviewer.login, visibleReviewers, visibleReviewRequests)}
                            reRequested={requested.has(reviewer.login)}
                            canEdit={canEdit}
                            busy={busy}
                            onReRequest={() => void reRequest(reviewer.login)}
                            onDismiss={(message) => void dismiss(reviewer.reviewId, reviewer.login, message)}
                        />
                    ))}
                </ul>
            ) : null}

            {awaiting.length > 0 ? (
                <ul className="flex flex-col gap-1">
                    {awaiting.map((login) => (
                        <AwaitingReviewerRow
                            key={login}
                            user={usersByLogin.get(login) ?? { login, name: null, avatarUrl: null }}
                            canEdit={canEdit}
                            busy={busy}
                            onRemove={() => void toggle(login)}
                            onReRequest={() => void reRequest(login)}
                        />
                    ))}
                </ul>
            ) : null}

            {visibleReviewers.length === 0 && visibleReviewRequests.length === 0 ? (
                loading ? (
                    <MetadataPeopleSkeleton />
                ) : (
                    <p className="text-muted-foreground">No reviews</p>
                )
            ) : null}
        </MetadataSection>
    );
}

/** Request every human reviewer of the stack on each open layer that lacks them. */
function StackReviewersButton({
    detail,
    busy,
    onBusyChange,
    onError,
}: {
    detail: PullRequestDetail;
    busy: boolean;
    onBusyChange: (busy: boolean) => void;
    onError: (message: string | null) => void;
}) {
    const session = useSession();
    const [stackPreferences] = useStackPreferences();
    const [confirmOpen, setConfirmOpen] = useState(false);
    const plan = useMemo(() => {
        if (!stackPreferences.enabled) {
            return null;
        }
        const stack = resolveGithubPullRequestStack({
            repository: detail.repository,
            number: detail.number,
            githubStack: detail.githubStack,
            pullRequests: detail.githubStackPullRequests,
            hideClosed: stackPreferences.hideClosed,
        });
        return stack ? planStackReviewers(stack.pullRequests) : null;
    }, [stackPreferences.enabled, stackPreferences.hideClosed, detail]);

    if (!plan || plan.reviewers.length === 0) {
        return null;
    }

    const upToDate = plan.updates.length === 0;
    const label = upToDate ? "Every stack pull request has these reviewers" : "Request reviewers across the stack";

    async function apply() {
        setConfirmOpen(false);
        onBusyChange(true);
        onError(null);
        try {
            await notifyAction(() => session.requestReviewersAcrossStack(detail.repository, detail.number), {
                loading: "Requesting reviewers across the stack…",
                success: "Stack reviewers updated",
                error: "Could not update stack reviewers.",
            });
        } catch (cause) {
            onError(cause instanceof Error ? cause.message : "Could not update stack reviewers.");
        } finally {
            onBusyChange(false);
        }
    }

    return (
        <>
            <HelpTooltip label={label}>
                <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost"
                    disabled={busy || upToDate}
                    className="size-6 text-muted-foreground"
                    aria-label={label}
                    onClick={() => setConfirmOpen(true)}
                >
                    <Layers aria-hidden="true" />
                </Button>
            </HelpTooltip>
            <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
                <AlertDialogContent>
                    <AlertDialogHeader>
                        <AlertDialogTitle>Request reviewers across the stack?</AlertDialogTitle>
                        <AlertDialogDescription>
                            Every human reviewer in the stack will be requested on the open pull requests that
                            don&apos;t have them yet. Bots and each pull request&apos;s author are skipped.
                        </AlertDialogDescription>
                    </AlertDialogHeader>
                    <ul className="flex min-w-0 flex-col gap-2 text-sm">
                        {plan.updates.map(({ pullRequest, missing }) => (
                            <li key={pullRequest.key} className="flex min-w-0 flex-col gap-0.5">
                                <span className="flex min-w-0 items-center gap-2">
                                    <span className="shrink-0 text-muted-foreground tabular-nums">
                                        #{pullRequest.number}
                                    </span>
                                    <span className="truncate font-medium">{pullRequest.title}</span>
                                </span>
                                <span className="text-xs text-muted-foreground">+ {missing.join(", ")}</span>
                            </li>
                        ))}
                    </ul>
                    <AlertDialogFooter>
                        <AlertDialogCancel>Cancel</AlertDialogCancel>
                        <AlertDialogAction
                            disabled={busy}
                            onClick={(event) => {
                                event.preventDefault();
                                void apply();
                            }}
                        >
                            Request reviewers
                        </AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
        </>
    );
}

function ReviewerRow({
    user,
    reviewer,
    displayState,
    reRequested,
    canEdit,
    busy,
    onReRequest,
    onDismiss,
}: {
    user: RepositoryUser;
    reviewer: ReviewerStatus;
    displayState: ReviewState;
    reRequested: boolean;
    canEdit: boolean;
    busy: boolean;
    onReRequest: () => void;
    onDismiss: (message: string) => void;
}) {
    const [confirmDismiss, setConfirmDismiss] = useState(false);
    const [dismissMessage, setDismissMessage] = useState("");
    const meta = REVIEW_STATE_META[displayState];
    const dismissable = canDismissReview(reviewer.state);
    const canSubmitDismiss = dismissMessage.trim().length > 0;

    function handleDismissOpenChange(open: boolean) {
        setConfirmDismiss(open);
        if (!open) {
            setDismissMessage("");
        }
    }

    function submitDismiss() {
        const message = dismissMessage.trim();
        if (!message) {
            return;
        }
        setConfirmDismiss(false);
        setDismissMessage("");
        onDismiss(message);
    }

    return (
        <li className="group flex items-center gap-2 rounded-md py-0.5">
            <UserChip user={user} />
            <HelpTooltip label={reRequested ? "Review re-requested" : meta.label}>
                <span
                    className={cn(
                        "ml-auto inline-flex shrink-0 items-center",
                        reRequested ? "text-muted-foreground" : meta.className,
                    )}
                    aria-label={reRequested ? "Review re-requested" : meta.label}
                >
                    {reRequested ? <RefreshCw className="size-3.5" aria-hidden="true" /> : meta.icon}
                </span>
            </HelpTooltip>
            {canEdit ? (
                <>
                    <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                            <Button
                                type="button"
                                size="icon-sm"
                                variant="ghost"
                                disabled={busy}
                                className="size-6 text-muted-foreground opacity-70 group-hover:opacity-100 data-[state=open]:opacity-100"
                                aria-label={`Actions for ${reviewer.login}`}
                            >
                                <Ellipsis className="size-3.5" aria-hidden="true" />
                            </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="w-48">
                            <DropdownMenuItem
                                disabled={busy}
                                onSelect={() => {
                                    onReRequest();
                                }}
                            >
                                <RefreshCw className="size-3.5" aria-hidden="true" />
                                Re-request review
                            </DropdownMenuItem>
                            {dismissable ? (
                                <>
                                    <DropdownMenuSeparator />
                                    <DropdownMenuItem
                                        variant="destructive"
                                        disabled={busy}
                                        onSelect={() => setConfirmDismiss(true)}
                                    >
                                        <ShieldOff className="size-3.5" aria-hidden="true" />
                                        Dismiss review
                                    </DropdownMenuItem>
                                </>
                            ) : null}
                        </DropdownMenuContent>
                    </DropdownMenu>
                    <AlertDialog open={confirmDismiss} onOpenChange={handleDismissOpenChange}>
                        <AlertDialogContent>
                            <AlertDialogHeader>
                                <AlertDialogTitle>Dismiss {reviewer.login}&apos;s review?</AlertDialogTitle>
                                <AlertDialogDescription>
                                    Their {meta.label.toLowerCase()} review will no longer count toward merge
                                    requirements. You can re-request a review afterward.
                                </AlertDialogDescription>
                            </AlertDialogHeader>
                            <Textarea
                                value={dismissMessage}
                                onChange={(event) => setDismissMessage(event.target.value)}
                                placeholder="Leave a comment explaining why this review is being dismissed"
                                rows={3}
                                disabled={busy}
                                aria-label="Dismiss review comment"
                            />
                            <AlertDialogFooter>
                                <AlertDialogCancel>Cancel</AlertDialogCancel>
                                <AlertDialogAction
                                    className="bg-destructive text-white hover:bg-destructive/90"
                                    disabled={!canSubmitDismiss || busy}
                                    onClick={(event) => {
                                        event.preventDefault();
                                        submitDismiss();
                                    }}
                                >
                                    Dismiss review
                                </AlertDialogAction>
                            </AlertDialogFooter>
                        </AlertDialogContent>
                    </AlertDialog>
                </>
            ) : null}
        </li>
    );
}

function AwaitingReviewerRow({
    user,
    canEdit,
    busy,
    onRemove,
    onReRequest,
}: {
    user: RepositoryUser;
    canEdit: boolean;
    busy: boolean;
    onRemove: () => void;
    onReRequest: () => void;
}) {
    return (
        <li className="group flex items-center gap-2 rounded-md py-0.5">
            <UserChip user={user} />
            <HelpTooltip label="Awaiting review">
                <span
                    className="ml-auto inline-flex shrink-0 items-center text-muted-foreground"
                    aria-label="Awaiting review"
                >
                    <CircleDashed className="size-3.5" aria-hidden="true" />
                </span>
            </HelpTooltip>
            {canEdit ? (
                <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                        <Button
                            type="button"
                            size="icon-sm"
                            variant="ghost"
                            disabled={busy}
                            className="size-6 text-muted-foreground opacity-70 group-hover:opacity-100 data-[state=open]:opacity-100"
                            aria-label={`Actions for ${user.login}`}
                        >
                            <Ellipsis className="size-3.5" aria-hidden="true" />
                        </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-48">
                        <DropdownMenuItem disabled={busy} onSelect={onReRequest}>
                            <RefreshCw className="size-3.5" aria-hidden="true" />
                            Re-request review
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem variant="destructive" disabled={busy} onSelect={onRemove}>
                            <X className="size-3.5" aria-hidden="true" />
                            Remove request
                        </DropdownMenuItem>
                    </DropdownMenuContent>
                </DropdownMenu>
            ) : null}
        </li>
    );
}

function AssigneesSection({
    detail,
    users,
    usersByLogin,
    loading,
    canEdit,
}: {
    detail: PullRequestDetail;
    users: Array<RepositoryUser>;
    usersByLogin: Map<string, RepositoryUser>;
    loading: boolean;
    canEdit: boolean;
}) {
    const session = useSession();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const assigned = new Set(detail.assignees);

    async function setAssignees(next: Array<string>) {
        setBusy(true);
        setError(null);
        try {
            await notifyAction(() => session.setPullRequestAssignees(detail.repository, detail.number, next), {
                loading: "Updating assignees…",
                success: "Assignees updated",
                error: "Could not update assignees.",
            });
        } catch (cause) {
            setError(cause instanceof Error ? cause.message : "Could not update assignees.");
        } finally {
            setBusy(false);
        }
    }

    async function toggle(login: string) {
        if (assigned.has(login)) {
            await setAssignees(detail.assignees.filter((entry) => entry !== login));
            return;
        }

        if (detail.assignees.length >= MAX_ASSIGNEES) {
            setError(`You can assign up to ${MAX_ASSIGNEES} people.`);
            return;
        }

        await setAssignees([...detail.assignees, login]);
    }

    return (
        <MetadataSection
            title="Assignees"
            canEdit={canEdit}
            pickerTitle={`Assign up to ${MAX_ASSIGNEES} people to this pull request`}
            searchPlaceholder="Type or choose a user"
            busy={busy}
            error={error}
            loading={loading}
            selectedKeys={detail.assignees}
            items={users}
            renderItem={(user, selected) => <UserRow user={user} selected={selected} />}
            getKey={(user) => user.login}
            filterItem={(user, query) => matchesUser(user, query)}
            onToggle={(user) => void toggle(user.login)}
            onClear={detail.assignees.length > 0 ? () => void setAssignees([]) : undefined}
            clearLabel="Clear assignees"
            groupSelected="Assigned"
        >
            {detail.assignees.length > 0 ? (
                <ul className="flex flex-col gap-1.5">
                    {detail.assignees.map((login) => (
                        <li key={login}>
                            <UserChip user={usersByLogin.get(login) ?? { login, name: null, avatarUrl: null }} />
                        </li>
                    ))}
                </ul>
            ) : loading ? (
                <MetadataPeopleSkeleton />
            ) : (
                <p className="text-muted-foreground">No one—assign someone</p>
            )}
        </MetadataSection>
    );
}

function LabelsSection({
    detail,
    labels,
    loading,
    canEdit,
}: {
    detail: PullRequestDetail;
    labels: Array<RepositoryLabel>;
    loading: boolean;
    canEdit: boolean;
}) {
    const session = useSession();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const selected = new Set(detail.labels.map((label) => label.name));

    // Merge applied labels that may no longer appear in the repository catalog.
    const catalog = useMemo(() => {
        const byName = new Map(labels.map((label) => [label.name, label]));
        for (const label of detail.labels) {
            if (!byName.has(label.name)) {
                byName.set(label.name, { ...label, description: null });
            }
        }
        return [...byName.values()];
    }, [labels, detail.labels]);

    async function setLabels(next: Array<Label>) {
        setBusy(true);
        setError(null);
        try {
            await notifyAction(
                () =>
                    session.setPullRequestLabels(
                        detail.repository,
                        detail.number,
                        next.map((label) => label.name),
                    ),
                {
                    loading: "Updating labels…",
                    success: "Labels updated",
                    error: "Could not update labels.",
                },
            );
        } catch (cause) {
            setError(cause instanceof Error ? cause.message : "Could not update labels.");
        } finally {
            setBusy(false);
        }
    }

    async function toggle(label: RepositoryLabel) {
        if (selected.has(label.name)) {
            await setLabels(detail.labels.filter((entry) => entry.name !== label.name));
            return;
        }

        await setLabels([...detail.labels, { name: label.name, color: label.color }]);
    }

    return (
        <MetadataSection
            title="Labels"
            canEdit={canEdit}
            pickerTitle="Apply labels to this pull request"
            searchPlaceholder="Filter labels"
            busy={busy}
            error={error}
            loading={loading}
            selectedKeys={[...selected]}
            items={catalog}
            renderItem={(label, isSelected) => <LabelRow label={label} selected={isSelected} />}
            getKey={(label) => label.name}
            filterItem={(label, query) =>
                label.name.toLowerCase().includes(query) || (label.description?.toLowerCase().includes(query) ?? false)
            }
            onToggle={(label) => void toggle(label)}
            footer={
                <a
                    href={`https://github.com/${detail.repository}/labels`}
                    target="_blank"
                    rel="noreferrer"
                    className="flex items-center gap-2 border-t px-3 py-2 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                >
                    <Pencil className="size-3.5" aria-hidden="true" />
                    Edit labels
                </a>
            }
        >
            {detail.labels.length > 0 ? (
                <ul className="flex flex-wrap gap-1.5">
                    {detail.labels.map((label) => (
                        <li key={label.name}>
                            <Badge
                                variant="outline"
                                className="font-normal"
                                style={{ borderColor: `#${label.color}`, color: `#${label.color}` }}
                            >
                                {label.name}
                            </Badge>
                        </li>
                    ))}
                </ul>
            ) : loading ? (
                <div className="flex flex-wrap gap-1.5" aria-hidden="true">
                    <Skeleton className="h-5 w-16 rounded-full" />
                    <Skeleton className="h-5 w-20 rounded-full" />
                </div>
            ) : (
                <p className="text-muted-foreground">None yet</p>
            )}
        </MetadataSection>
    );
}

function MetadataPeopleSkeleton() {
    return (
        <div className="flex flex-col gap-1.5" aria-hidden="true">
            <div className="flex items-center gap-2">
                <Skeleton className="size-5 shrink-0 rounded-full" />
                <Skeleton className="h-3 w-24" />
            </div>
            <div className="flex items-center gap-2">
                <Skeleton className="size-5 shrink-0 rounded-full" />
                <Skeleton className="h-3 w-20" />
            </div>
        </div>
    );
}

function MetadataSection<T>({
    title,
    canEdit,
    pickerTitle,
    searchPlaceholder,
    busy,
    error,
    loading,
    selectedKeys,
    items,
    renderItem,
    getKey,
    filterItem,
    onToggle,
    onClear,
    clearLabel,
    groupSelected,
    headerAction,
    footer,
    children,
}: {
    title: string;
    canEdit: boolean;
    pickerTitle: string;
    searchPlaceholder: string;
    busy: boolean;
    error: string | null;
    loading: boolean;
    selectedKeys: Array<string>;
    items: Array<T>;
    renderItem: (item: T, selected: boolean) => React.ReactNode;
    getKey: (item: T) => string;
    filterItem: (item: T, query: string) => boolean;
    onToggle: (item: T) => void;
    onClear?: () => void;
    clearLabel?: string;
    groupSelected?: string;
    headerAction?: ReactNode;
    footer?: ReactNode;
    children: ReactNode;
}) {
    const [open, setOpen] = useState(false);
    const [query, setQuery] = useState("");
    const selected = new Set(selectedKeys);
    const normalized = query.trim().toLowerCase();

    const filtered = items.filter((item) => (normalized ? filterItem(item, normalized) : true));
    const selectedItems = filtered.filter((item) => selected.has(getKey(item)));
    const otherItems = filtered.filter((item) => !selected.has(getKey(item)));

    return (
        <section className="flex flex-col gap-2 py-3 first:pt-0 last:pb-0">
            <div className="flex items-center justify-between gap-2">
                <h2 className="text-xs font-medium text-muted-foreground">{title}</h2>
                {canEdit ? (
                    <div className="flex items-center gap-0.5">
                        {headerAction}
                        <Popover
                            open={open}
                            onOpenChange={(next) => {
                                setOpen(next);
                                if (!next) {
                                    setQuery("");
                                }
                            }}
                        >
                            <HelpTooltip label={`Edit ${title.toLowerCase()}`}>
                                <PopoverTrigger asChild>
                                    <button
                                        type="button"
                                        disabled={busy}
                                        aria-label={`Edit ${title.toLowerCase()}`}
                                        className="cursor-pointer rounded-md p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50 pointer-coarse:p-3"
                                    >
                                        <Settings2 className="size-3.5" aria-hidden="true" />
                                    </button>
                                </PopoverTrigger>
                            </HelpTooltip>
                            <PopoverContent
                                align="end"
                                className="w-72 gap-0 overflow-hidden rounded-lg border p-0 shadow-md"
                            >
                                <div className="border-b px-3 py-2">
                                    <p className="text-xs font-medium text-muted-foreground">{pickerTitle}</p>
                                </div>
                                <div className="border-b px-2 py-2">
                                    <Input
                                        autoFocus
                                        value={query}
                                        placeholder={searchPlaceholder}
                                        className="h-8 rounded-md text-sm shadow-none"
                                        onChange={(event) => setQuery(event.target.value)}
                                    />
                                </div>
                                {onClear ? (
                                    <button
                                        type="button"
                                        disabled={busy}
                                        className="flex w-full cursor-pointer items-center gap-2 border-b px-3 py-1.5 text-left text-xs text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
                                        onClick={onClear}
                                    >
                                        <X className="size-3.5" aria-hidden="true" />
                                        {clearLabel ?? "Clear"}
                                    </button>
                                ) : null}
                                <div className="max-h-64 overflow-y-auto py-1">
                                    {loading && items.length === 0 ? (
                                        <p className="px-3 py-3 text-xs text-muted-foreground">Loading…</p>
                                    ) : filtered.length === 0 ? (
                                        <p className="px-3 py-3 text-xs text-muted-foreground">Nothing matched.</p>
                                    ) : (
                                        <>
                                            {selectedItems.length > 0 ? (
                                                <PickerGroup label={groupSelected}>
                                                    {selectedItems.map((item) => (
                                                        <PickerButton
                                                            key={getKey(item)}
                                                            disabled={busy}
                                                            onClick={() => onToggle(item)}
                                                        >
                                                            {renderItem(item, true)}
                                                        </PickerButton>
                                                    ))}
                                                </PickerGroup>
                                            ) : null}
                                            {otherItems.length > 0 ? (
                                                <PickerGroup>
                                                    {otherItems.map((item) => (
                                                        <PickerButton
                                                            key={getKey(item)}
                                                            disabled={busy}
                                                            onClick={() => onToggle(item)}
                                                        >
                                                            {renderItem(item, false)}
                                                        </PickerButton>
                                                    ))}
                                                </PickerGroup>
                                            ) : null}
                                        </>
                                    )}
                                </div>
                                {footer}
                            </PopoverContent>
                        </Popover>
                    </div>
                ) : null}
            </div>
            {children}
            {error ? <p className="text-xs text-destructive">{error}</p> : null}
        </section>
    );
}

function PickerGroup({ label, children }: { label?: string; children: ReactNode }) {
    return (
        <div className="flex flex-col">
            {label ? (
                <p className="px-3 pb-1 pt-1.5 text-[11px] font-medium tracking-wide text-muted-foreground">{label}</p>
            ) : null}
            <div className="flex flex-col">{children}</div>
        </div>
    );
}

function PickerButton({
    children,
    disabled,
    onClick,
}: {
    children: ReactNode;
    disabled?: boolean;
    onClick: () => void;
}) {
    return (
        <button
            type="button"
            disabled={disabled}
            className="flex w-full cursor-pointer items-center gap-2 px-3 py-1.5 text-left text-sm transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50"
            onClick={onClick}
        >
            {children}
        </button>
    );
}

function UserChip({ user }: { user: RepositoryUser }) {
    return (
        <span className="flex min-w-0 items-center gap-2">
            <UserAvatar user={user} />
            <span className="truncate text-sm">{user.login}</span>
        </span>
    );
}

function UserRow({ user, selected }: { user: RepositoryUser; selected: boolean }) {
    return (
        <>
            <span className="flex size-4 shrink-0 items-center justify-center text-muted-foreground">
                {selected ? <Check className="size-3.5" aria-hidden="true" /> : null}
            </span>
            <UserAvatar user={user} />
            <span className="min-w-0 flex-1 truncate">
                <span className="text-sm">{user.login}</span>
                {user.name ? <span className="ml-1.5 text-xs text-muted-foreground">{user.name}</span> : null}
            </span>
        </>
    );
}

function TeamRow({ team, selected }: { team: RepositoryTeam; selected: boolean }) {
    return (
        <>
            <span className="flex size-4 shrink-0 items-center justify-center text-muted-foreground">
                {selected ? <Check className="size-3.5" aria-hidden="true" /> : null}
            </span>
            <UsersRound className="size-5 shrink-0 text-muted-foreground" aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate text-sm">{team.name}</span>
        </>
    );
}

function LabelRow({ label, selected }: { label: RepositoryLabel; selected: boolean }) {
    return (
        <>
            <span className="flex size-4 shrink-0 items-center justify-center text-muted-foreground">
                {selected ? <Check className="size-3.5" aria-hidden="true" /> : null}
            </span>
            <span
                className="size-3 shrink-0 rounded-full border border-black/10 dark:border-white/10"
                style={{ backgroundColor: `#${label.color}` }}
                aria-hidden="true"
            />
            <span className="min-w-0 flex-1">
                <span className="block truncate text-sm">{label.name}</span>
                {label.description ? (
                    <span className="block truncate text-xs text-muted-foreground">{label.description}</span>
                ) : null}
            </span>
        </>
    );
}

function UserAvatar({ user }: { user: RepositoryUser }) {
    if (user.avatarUrl) {
        return <img src={user.avatarUrl} alt="" className="size-5 shrink-0 rounded-full" />;
    }

    return (
        <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-muted text-[10px] font-medium">
            {user.login.slice(0, 1).toUpperCase()}
        </span>
    );
}

function matchesUser(user: RepositoryUser, query: string): boolean {
    return user.login.toLowerCase().includes(query) || (user.name?.toLowerCase().includes(query) ?? false);
}

function matchesTeam(team: RepositoryTeam, query: string): boolean {
    const normalized = query.toLowerCase();
    return team.name.toLowerCase().includes(normalized) || team.slug.toLowerCase().includes(normalized);
}

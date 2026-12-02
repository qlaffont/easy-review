import type { QueryClient } from "@tanstack/react-query";

import { isGithubRateLimitLow } from "#/lib/github/rate-limit.ts";
import { CACHE_POLICY } from "#/lib/query/cache-policy.ts";
import { inboxSectionQueryPrefix } from "#/lib/query/inbox.ts";
import { queryKeys } from "#/lib/query/query-keys.ts";
import { pullRequestKey } from "#/lib/session/session.ts";

export type CacheInvalidationReason =
    | "page-reload"
    | "manual-refresh"
    | "mutation"
    | "visibility"
    | "navigation"
    | "check-poll"
    | "repo-selection";

/** After F5 — mark everything stale; active queries refetch with placeholderData. */
export function invalidateAllQueriesOnPageReload(queryClient: QueryClient): void {
    void queryClient.invalidateQueries({ refetchType: "active" });
}

/** User clicked Refresh or catalog action — force refetch visible data. */
export async function invalidateInboxForRefresh(queryClient: QueryClient, login: string): Promise<void> {
    await queryClient.invalidateQueries({ queryKey: inboxSectionQueryPrefix(login), refetchType: "active" });
}

/** User clicked a section refresh — refetch that bucket only. */
export async function invalidateInboxSectionForRefresh(
    queryClient: QueryClient,
    login: string,
    sectionId: string,
): Promise<void> {
    await queryClient.invalidateQueries({
        queryKey: queryKeys.inbox.section(login, sectionId),
        refetchType: "active",
    });
}

/** Repo allowlist changed — inbox classification may shift. */
export function invalidateInboxAfterRepoSelection(queryClient: QueryClient, login: string): void {
    void queryClient.invalidateQueries({ queryKey: inboxSectionQueryPrefix(login), refetchType: "active" });
}

/** Tab focus / quiet interval — refetch only when outside the background window and the GitHub budget allows. */
export function revalidateInboxInBackground(
    queryClient: QueryClient,
    login: string,
    lastLoadedAt: string | null | undefined,
): void {
    const { backgroundRevalidateMinMs } = CACHE_POLICY.inbox;
    if (lastLoadedAt && Date.now() - Date.parse(lastLoadedAt) < backgroundRevalidateMinMs) {
        return;
    }
    // Near GitHub's hourly limit: keep what is painted, manual Refresh still works.
    if (isGithubRateLimitLow()) {
        return;
    }
    void queryClient.invalidateQueries({ queryKey: inboxSectionQueryPrefix(login), refetchType: "active" });
}

/** Manual PR refresh — refetch every visible PR resource and drop inactive cached diffs. */
export async function invalidatePullRequestForManualRefresh(
    queryClient: QueryClient,
    repository: string,
    number: number,
): Promise<void> {
    const key = pullRequestKey(repository, number);
    queryClient.removeQueries({ queryKey: ["pullRequest", key, "diff"] });
    await queryClient.invalidateQueries({ queryKey: ["pullRequest", key], refetchType: "active" });
}

/**
 * Head each pull request's file list and diffs were last shown for. Kept per query client, not per
 * component, so re-entering a pull request after a push still notices the move.
 */
const shownHeads = new WeakMap<QueryClient, Map<string, string>>();

/**
 * Note the head the overview now shows; when it moved since last noted, reload the file list and
 * diffs together so they never pair with another commit's overview. The first sighting only notes it.
 */
export function reloadPullRequestIfHeadMoved(
    queryClient: QueryClient,
    repository: string,
    number: number,
    headSha: string,
): boolean {
    const key = pullRequestKey(repository, number);
    const heads = shownHeads.get(queryClient) ?? new Map<string, string>();
    shownHeads.set(queryClient, heads);
    const previous = heads.get(key);
    heads.set(key, headSha);
    const moved = previous !== undefined && previous !== headSha;
    if (moved) {
        void invalidatePullRequestForManualRefresh(queryClient, repository, number);
    }
    return moved;
}

/** CI check poll — detail only (cheap vs files/threads/conversation). */
export function invalidatePullRequestDetailForCheckPoll(
    queryClient: QueryClient,
    repository: string,
    number: number,
): void {
    const key = pullRequestKey(repository, number);
    void queryClient.invalidateQueries({ queryKey: queryKeys.pullRequest.detail(key), refetchType: "active" });
}

/** Tab focus on PR page — detail only, throttled. */
export function revalidatePullRequestDetailInBackground(
    queryClient: QueryClient,
    repository: string,
    number: number,
    lastLoadedAt: string | null | undefined,
): void {
    const { focusRevalidateMinMs } = CACHE_POLICY.pullRequest.detail;
    if (!shouldSkipDetailRevalidate(lastLoadedAt, focusRevalidateMinMs)) {
        invalidatePullRequestDetailForCheckPoll(queryClient, repository, number);
    }
}

/** CI check poll — detail only, throttled to the poll interval (avoids double-fetch after manual refresh). */
export function revalidatePullRequestDetailForCheckPoll(
    queryClient: QueryClient,
    repository: string,
    number: number,
    lastLoadedAt: string | null | undefined,
): void {
    const { checkPollIntervalMs } = CACHE_POLICY.pullRequest.detail;
    if (!shouldSkipDetailRevalidate(lastLoadedAt, checkPollIntervalMs)) {
        invalidatePullRequestDetailForCheckPoll(queryClient, repository, number);
    }
}

function shouldSkipDetailRevalidate(lastLoadedAt: string | null | undefined, minIntervalMs: number): boolean {
    if (!lastLoadedAt) {
        return false;
    }
    return Date.now() - Date.parse(lastLoadedAt) < minIntervalMs;
}

/** After merge / label / review / close — refresh timeline surfaces (detail often patched inline). */
export function invalidatePullRequestSecondaryAfterMutation(
    queryClient: QueryClient,
    login: string,
    repository: string,
    number: number,
    options?: { includeDetail?: boolean },
): void {
    const key = pullRequestKey(repository, number);
    if (options?.includeDetail) {
        void queryClient.invalidateQueries({ queryKey: queryKeys.pullRequest.detail(key), refetchType: "active" });
    }
    void queryClient.invalidateQueries({ queryKey: queryKeys.pullRequest.conversation(key), refetchType: "active" });
    if (queryClient.getQueryData(queryKeys.pullRequest.threads(key))) {
        void queryClient.invalidateQueries({ queryKey: queryKeys.pullRequest.threads(key), refetchType: "active" });
    }
    void queryClient.invalidateQueries({ queryKey: queryKeys.pullRequest.related(key), refetchType: "active" });
    void queryClient.invalidateQueries({ queryKey: inboxSectionQueryPrefix(login), refetchType: "active" });
}

/** After merge / label / review / close — refresh overview + timeline surfaces. */
export function invalidatePullRequestAfterMutation(
    queryClient: QueryClient,
    login: string,
    repository: string,
    number: number,
): void {
    invalidatePullRequestSecondaryAfterMutation(queryClient, login, repository, number, { includeDetail: true });
}

/** @deprecated Use invalidatePullRequestAfterMutation */
export function invalidatePullRequestQueries(
    queryClient: QueryClient,
    login: string,
    repository: string,
    number: number,
): void {
    invalidatePullRequestAfterMutation(queryClient, login, repository, number);
}

export function invalidateInboxQuery(queryClient: QueryClient, login: string): void {
    void invalidateInboxForRefresh(queryClient, login);
}

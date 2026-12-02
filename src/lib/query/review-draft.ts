import { useSelector } from "@tanstack/react-store";

import type { ReviewDraft } from "#/lib/session/types.ts";

import { useSession } from "#/lib/session/provider.tsx";

/** Staged review draft — client state, stays on the session store. */
export function useReviewDraft(repository: string, number: number): ReviewDraft {
    const session = useSession();
    return useSelector(session.state, () => session.getReviewDraft(repository, number));
}

/**
 * Files-changed surface: comments and staleness only. Changing the review event
 * (Comment / Approve / Request changes) must not re-render the diff viewer.
 * `hasPendingReview` is also true when GitHub holds a pending review with no comment in memory.
 */
export function useReviewDraftStaging(
    repository: string,
    number: number,
): Pick<ReviewDraft, "comments" | "stale"> & { hasPendingReview: boolean } {
    const session = useSession();
    return useSelector(
        session.state,
        () => {
            const draft = session.getReviewDraft(repository, number);
            return {
                comments: draft.comments,
                stale: draft.stale,
                hasPendingReview: draft.comments.length > 0 || draft.githubReviewId != null,
            };
        },
        {
            compare: (left, right) =>
                left.comments === right.comments &&
                left.stale === right.stale &&
                left.hasPendingReview === right.hasPendingReview,
        },
    );
}

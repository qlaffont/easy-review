import { beforeEach, describe, expect, it, vi } from "vitest";

import type { FakeGithub } from "#/lib/session/testing/fake-github.ts";
import type { MemoryStore } from "#/lib/session/testing/memory-store.ts";

import { setPullRequestDetailQueryData } from "#/lib/query/pull-request.ts";
import { queryKeys } from "#/lib/query/query-keys.ts";
import { createEasyReviewSession, pullRequestKey } from "#/lib/session/session.ts";
import { createFakeGithub } from "#/lib/session/testing/fake-github.ts";
import { createMemoryStore } from "#/lib/session/testing/memory-store.ts";
import { createTestQueryClient } from "#/lib/session/testing/test-query-client.ts";

const TOKEN = "test_cred_valid";

let github: FakeGithub;
let store: MemoryStore;

async function connectedWithPr() {
    const session = createEasyReviewSession({ github, queryClient: createTestQueryClient(), store });
    await session.connect(TOKEN);
    await session.loadPullRequest("acme/api", 1);
    return session;
}

beforeEach(() => {
    github = createFakeGithub();
    store = createMemoryStore();
    github.addAccount(TOKEN, { login: "quentin" });
    github.addPullRequest(TOKEN, {
        repository: "acme/api",
        number: 1,
        headSha: "sha-aaa",
        title: "Ship reviews",
    });
    github.setPullRequestFiles(TOKEN, "acme/api", 1, [
        { path: "src/a.ts", status: "modified", before: "one\n", after: "two\n" },
    ]);
    github.addReviewThread(TOKEN, "acme/api", 1, {
        id: "thread-1",
        path: "src/a.ts",
        startLine: null,
        line: 1,
        side: "RIGHT",
        isResolved: false,
        isOutdated: false,
        diffHunk: "@@ -1,1 +1,1 @@\n-one\n+two",
        comments: [
            {
                id: "c1",
                databaseId: 1,
                author: "hubot",
                authorAvatarUrl: null,
                body: "Please rename this.",
                createdAt: "2026-07-01T00:00:00.000Z",
                url: "https://github.com/acme/api/pull/1#discussion_r1",
                reactionGroups: [],
            },
        ],
    });
});

describe("staged review drafts", () => {
    it("keeps pending comments local until submit", async () => {
        const session = await connectedWithPr();

        await session.addPendingComment("acme/api", 1, {
            path: "src/a.ts",
            line: 1,
            side: "RIGHT",
            body: "nit: naming",
        });

        expect(github.submittedReviews).toEqual([]);
        expect(session.getReviewDraft("acme/api", 1).comments).toHaveLength(1);
    });

    it("persists the draft across a session reload", async () => {
        const session = await connectedWithPr();
        await session.addPendingComment("acme/api", 1, {
            path: "src/a.ts",
            line: 1,
            side: "RIGHT",
            body: "survives reload",
        });
        await session.setReviewEvent("acme/api", 1, "approve");

        const reloaded = createEasyReviewSession({ github, queryClient: createTestQueryClient(), store });
        await reloaded.connect(TOKEN);
        await reloaded.loadPullRequest("acme/api", 1);

        const draft = reloaded.getReviewDraft("acme/api", 1);
        expect(draft.event).toBe("approve");
        expect(draft.comments[0]?.body).toBe("survives reload");
        expect(draft.stale).toBe(false);
    });

    it("restores and edits a GitHub pending comment after refresh", async () => {
        const updates: Array<{ nodeId: string; body: string }> = [];
        github.getViewerPendingReview = async () => ({
            reviewId: 42,
            reviewNodeId: "PRR_pending",
            body: "",
            commitId: "sha-aaa",
        });
        github.listPendingReviewComments = async () => [
            {
                id: 7,
                nodeId: "PRRC_pending",
                path: "src/a.ts",
                line: 1,
                side: "RIGHT",
                startLine: null,
                startSide: null,
                body: "Still pending",
                outdated: false,
            },
        ];
        github.updatePendingReviewComment = async (_token, nodeId, body) => {
            updates.push({ nodeId, body });
        };

        const session = await connectedWithPr();
        const comment = session.getReviewDraft("acme/api", 1).comments[0];

        expect(comment).toMatchObject({
            id: "gh-7",
            body: "Still pending",
            githubCommentId: 7,
            githubCommentNodeId: "PRRC_pending",
        });

        await session.updatePendingComment("acme/api", 1, "gh-7", "Updated pending");

        expect(updates).toEqual([{ nodeId: "PRRC_pending", body: "Updated pending" }]);
        expect(session.getReviewDraft("acme/api", 1).comments[0]?.body).toBe("Updated pending");
    });

    it("marks the draft stale when the head SHA moves", async () => {
        const session = await connectedWithPr();
        await session.addPendingComment("acme/api", 1, {
            path: "src/a.ts",
            line: 1,
            side: "RIGHT",
            body: "aimed at old tip",
        });

        github.setPullRequestHead(TOKEN, "acme/api", 1, "sha-bbb");
        await session.refreshPullRequest("acme/api", 1);

        expect(session.getReviewDraft("acme/api", 1)).toMatchObject({ stale: true, headSha: "sha-aaa" });
    });

    it("still stages and submits a stale draft, as GitHub does after a push", async () => {
        const session = await connectedWithPr();
        await session.addPendingComment("acme/api", 1, {
            path: "src/a.ts",
            line: 1,
            side: "RIGHT",
            body: "aimed at old tip",
        });
        github.setPullRequestHead(TOKEN, "acme/api", 1, "sha-bbb");
        await session.refreshPullRequest("acme/api", 1);
        expect(session.getReviewDraft("acme/api", 1).stale).toBe(true);

        await session.addPendingComment("acme/api", 1, {
            path: "src/a.ts",
            line: 2,
            side: "RIGHT",
            body: "aimed at new tip",
        });
        expect(session.getReviewDraft("acme/api", 1).comments.map((comment) => comment.body)).toEqual([
            "aimed at old tip",
            "aimed at new tip",
        ]);
        expect(github.calls.filter((call) => call === "createPendingReview")).toHaveLength(1);
        await expect(session.getReviewBlockedReason("acme/api", 1)).resolves.toBeNull();

        await session.submitReview("acme/api", 1);

        expect(github.submittedReviews).toHaveLength(1);
        await expect(github.getViewerPendingReview(TOKEN, "acme/api", 1, "quentin")).resolves.toBeNull();
        expect(session.getReviewDraft("acme/api", 1)).toMatchObject({ stale: false, comments: [] });
    });

    it("rebinds a local-only draft to the live head and submits it there", async () => {
        await store.set(
            "review-draft:quentin:acme/api#1",
            JSON.stringify({
                repository: "acme/api",
                number: 1,
                headSha: "sha-old",
                event: "comment",
                body: "",
                stale: true,
                comments: [{ path: "src/a.ts", line: 1, side: "RIGHT", id: "local", body: "never uploaded" }],
            }),
        );
        const session = await connectedWithPr();

        expect(session.getReviewDraft("acme/api", 1)).toMatchObject({ stale: false, headSha: "sha-aaa" });
        await session.submitReview("acme/api", 1);
        expect(github.submittedReviews[0]).toMatchObject({ headSha: "sha-aaa" });
    });

    it("does not mark an empty draft stale when the head moves after submit", async () => {
        const session = await connectedWithPr();
        await session.addPendingComment("acme/api", 1, {
            path: "src/a.ts",
            line: 1,
            side: "RIGHT",
            body: "shipped",
        });
        await session.submitReview("acme/api", 1);

        github.setPullRequestHead(TOKEN, "acme/api", 1, "sha-bbb");
        await session.refreshPullRequest("acme/api", 1);

        const draft = session.getReviewDraft("acme/api", 1);
        expect(draft.stale).toBe(false);
        expect(draft.headSha).toBe("sha-bbb");
        expect(draft.comments).toEqual([]);
    });

    it("posts a single line comment immediately without touching the staged draft", async () => {
        const session = await connectedWithPr();
        await session.addPendingComment("acme/api", 1, {
            path: "src/a.ts",
            line: 1,
            side: "RIGHT",
            body: "staged",
        });

        await session.addSingleLineComment("acme/api", 1, {
            path: "src/a.ts",
            line: 2,
            side: "RIGHT",
            body: "ship it now",
        });

        expect(github.calls.filter((call) => call === "addPullRequestReviewThread")).toHaveLength(2);
        expect(github.submittedReviews).toEqual([]);
        expect(session.getReviewDraft("acme/api", 1).comments).toHaveLength(1);
        const threads = session.getReviewThreads("acme/api", 1).items;
        expect(threads).toHaveLength(3);
        expect(threads.some((thread) => thread.comments.some((comment) => comment.body === "ship it now"))).toBe(true);
    });

    it("edits a review thread comment by GraphQL node id", async () => {
        const session = await connectedWithPr();

        await session.updateReviewComment("acme/api", 1, "c1", "Updated body");

        expect(github.calls).toContain("updateReviewComment");
        expect(session.getReviewThreads("acme/api", 1).items[0]?.comments[0]?.body).toBe("Updated body");
    });

    it("selects a review event before GitHub pending-review sync finishes", async () => {
        const session = createEasyReviewSession({ github, queryClient: createTestQueryClient(), store });
        await session.connect(TOKEN);

        const detail = await github.getPullRequest(TOKEN, "acme/api", 1);
        setPullRequestDetailQueryData(session.queryClient, pullRequestKey("acme/api", 1), detail);

        const release = github.deferNext();
        const pending = session.setReviewEvent("acme/api", 1, "approve");
        await Promise.resolve();
        await Promise.resolve();

        expect(session.getReviewDraft("acme/api", 1).event).toBe("approve");

        release();
        await pending;
        expect(session.getReviewDraft("acme/api", 1).event).toBe("approve");
    });

    it("updates the in-memory review body before storage finishes", async () => {
        const session = await connectedWithPr();
        await session.setReviewEvent("acme/api", 1, "comment");

        const pending = session.setReviewBody("acme/api", 1, "Please fix naming.");
        expect(session.getReviewDraft("acme/api", 1).body).toBe("Please fix naming.");

        await pending;
        expect(session.getReviewDraft("acme/api", 1).body).toBe("Please fix naming.");
    });

    it("submits a review when detail lives only in the query cache", async () => {
        const session = createEasyReviewSession({ github, queryClient: createTestQueryClient(), store });
        await session.connect(TOKEN);

        const detail = await github.getPullRequest(TOKEN, "acme/api", 1);
        setPullRequestDetailQueryData(session.queryClient, pullRequestKey("acme/api", 1), detail);

        await session.setReviewEvent("acme/api", 1, "approve");
        await session.submitReview("acme/api", 1);

        expect(github.submittedReviews).toEqual([
            {
                repository: "acme/api",
                number: 1,
                headSha: "sha-aaa",
                event: "approve",
                body: "",
                comments: [],
            },
        ]);
    });

    it("submits one review with every pending comment and clears the draft", async () => {
        const session = await connectedWithPr();
        await session.setReviewEvent("acme/api", 1, "request-changes");
        await session.setReviewBody("acme/api", 1, "Please fix naming.");
        await session.addPendingComment("acme/api", 1, {
            path: "src/a.ts",
            line: 1,
            side: "RIGHT",
            body: "rename me",
        });

        await session.submitReview("acme/api", 1);

        expect(github.submittedReviews).toEqual([
            {
                repository: "acme/api",
                number: 1,
                headSha: "sha-aaa",
                event: "request-changes",
                body: "Please fix naming.",
                comments: [],
            },
        ]);
        expect(session.getReviewDraft("acme/api", 1).comments).toEqual([]);
    });

    it("can discard a stale draft and start clean on the new head", async () => {
        const session = await connectedWithPr();
        await session.addPendingComment("acme/api", 1, {
            path: "src/a.ts",
            line: 1,
            side: "RIGHT",
            body: "old",
        });
        github.setPullRequestHead(TOKEN, "acme/api", 1, "sha-bbb");
        await session.refreshPullRequest("acme/api", 1);

        await session.discardReviewDraft("acme/api", 1);

        const draft = session.getReviewDraft("acme/api", 1);
        expect(draft.stale).toBe(false);
        expect(draft.headSha).toBe("sha-bbb");
        expect(draft.comments).toEqual([]);
    });

    it("does not mark a draft stale when the first comment lands before the PR detail", async () => {
        const session = createEasyReviewSession({ github, queryClient: createTestQueryClient(), store });
        await session.connect(TOKEN);
        await session.addPendingComment("acme/api", 1, {
            path: "src/a.ts",
            line: 1,
            side: "RIGHT",
            body: "early note",
        });

        await session.loadPullRequest("acme/api", 1);

        const draft = session.getReviewDraft("acme/api", 1);
        expect(draft.stale).toBe(false);
        expect(draft.headSha).toBe("sha-aaa");
        expect(draft.comments[0]?.body).toBe("early note");
    });

    it("resolves threads when data lives only in the query cache", async () => {
        const session = createEasyReviewSession({ github, queryClient: createTestQueryClient(), store });
        await session.connect(TOKEN);
        github.addReviewThread(TOKEN, "acme/api", 1, {
            id: "thread-1",
            path: "src/a.ts",
            startLine: null,
            line: 1,
            side: "RIGHT",
            isResolved: false,
            isOutdated: false,
            diffHunk: "@@ -1,1 +1,1 @@\n-one\n+two",
            comments: [
                {
                    id: "c1",
                    databaseId: 1,
                    author: "hubot",
                    authorAvatarUrl: null,
                    body: "nit",
                    createdAt: "2026-07-01T00:00:00.000Z",
                    url: "https://example.com",
                    reactionGroups: [],
                },
            ],
        });

        const key = pullRequestKey("acme/api", 1);
        const items = await github.listReviewThreads(TOKEN, "acme/api", 1);
        session.queryClient.setQueryData(queryKeys.pullRequest.threads(key), { items });

        await session.setReviewThreadResolved("acme/api", 1, "thread-1", true);

        expect(session.getReviewThreads("acme/api", 1).items[0]?.isResolved).toBe(true);
    });

    it("forgets staged drafts when another account connects on the same browser", async () => {
        const session = await connectedWithPr();
        await session.addPendingComment("acme/api", 1, {
            path: "src/a.ts",
            line: 1,
            side: "RIGHT",
            body: "quentin's note",
        });

        github.addAccount("test_cred_other", { login: "hubot" });
        github.addPullRequest("test_cred_other", {
            repository: "acme/api",
            number: 1,
            headSha: "sha-aaa",
            title: "Ship reviews",
        });

        await session.connect("test_cred_other");
        await session.loadPullRequest("acme/api", 1);

        expect(session.getReviewDraft("acme/api", 1).comments).toEqual([]);
        expect(store.entries()["review-draft:quentin:acme/api#1"]).toBeUndefined();
    });
});

describe("draft sync with the head and GitHub's pending review", () => {
    const LINE = { path: "src/a.ts", line: 1, side: "RIGHT" as const };

    async function connectedOnly() {
        const session = createEasyReviewSession({ github, queryClient: createTestQueryClient(), store });
        await session.connect(TOKEN);
        return session;
    }

    it("syncs as soon as the overview is read, and again only when the head moves", async () => {
        const first = await connectedWithPr();
        await first.addPendingComment("acme/api", 1, { ...LINE, body: "staged yesterday" });
        github.setPullRequestHead(TOKEN, "acme/api", 1, "sha-bbb");

        const session = await connectedOnly();
        await session.readPullRequestDetail("acme/api", 1);
        await vi.waitFor(() => expect(session.getReviewDraft("acme/api", 1).stale).toBe(true));
        expect(session.getReviewDraft("acme/api", 1).comments.map((comment) => comment.body)).toEqual([
            "staged yesterday",
        ]);

        const lookups = () => github.calls.filter((call) => call === "getViewerPendingReview").length;
        const before = lookups();
        await session.readPullRequestDetail("acme/api", 1);
        await session.readPullRequestDetail("acme/api", 1);
        expect(lookups()).toBe(before);

        github.setPullRequestHead(TOKEN, "acme/api", 1, "sha-ccc");
        await session.readPullRequestDetail("acme/api", 1);
        await vi.waitFor(() => expect(lookups()).toBe(before + 1));
    });

    it("adopts the viewer's GitHub pending review on first read", async () => {
        const first = await connectedWithPr();
        await first.addPendingComment("acme/api", 1, { ...LINE, body: "from another device" });
        await store.remove("review-draft:quentin:acme/api#1");

        const session = await connectedOnly();
        await session.readPullRequestDetail("acme/api", 1);

        await vi.waitFor(() =>
            expect(session.getReviewDraft("acme/api", 1)).toMatchObject({
                githubReviewId: 1,
                stale: false,
                comments: [
                    expect.objectContaining({ body: "from another device", githubCommentId: expect.any(Number) }),
                ],
            }),
        );
    });

    it("rebinds a verdict-only draft to the new head without marking it stale", async () => {
        const session = await connectedWithPr();
        await session.setReviewEvent("acme/api", 1, "approve");
        await session.setReviewBody("acme/api", 1, "LGTM");

        github.setPullRequestHead(TOKEN, "acme/api", 1, "sha-bbb");
        await session.refreshPullRequest("acme/api", 1);

        expect(session.getReviewDraft("acme/api", 1)).toMatchObject({
            stale: false,
            headSha: "sha-bbb",
            event: "approve",
            body: "LGTM",
        });
        await expect(session.getReviewBlockedReason("acme/api", 1)).resolves.toBeNull();
    });

    it("discards a stale draft on GitHub too, so it does not come back", async () => {
        const session = await connectedWithPr();
        await session.addPendingComment("acme/api", 1, { ...LINE, body: "old" });
        github.setPullRequestHead(TOKEN, "acme/api", 1, "sha-bbb");
        await session.refreshPullRequest("acme/api", 1);
        expect(session.getReviewDraft("acme/api", 1).stale).toBe(true);

        await session.discardReviewDraft("acme/api", 1);

        expect(github.calls).toContain("deletePendingReview");
        await expect(github.getViewerPendingReview(TOKEN, "acme/api", 1, "quentin")).resolves.toBeNull();
        await session.refreshPullRequest("acme/api", 1);
        expect(session.getReviewDraft("acme/api", 1)).toMatchObject({ stale: false, comments: [] });
    });

    it("discards cleanly when GitHub has no pending review", async () => {
        const session = await connectedWithPr();
        await session.setReviewBody("acme/api", 1, "never mind");

        await session.discardReviewDraft("acme/api", 1);

        expect(github.calls).not.toContain("deletePendingReview");
        expect(session.getReviewDraft("acme/api", 1).body).toBe("");
    });

    it("drops synced comments once GitHub's pending review is gone, keeping ones never uploaded", async () => {
        const session = await connectedWithPr();
        await session.addPendingComment("acme/api", 1, { ...LINE, body: "submitted on github.com" });
        await github.deletePendingReview(TOKEN, "acme/api", 1, 1);

        await session.refreshPullRequest("acme/api", 1);

        expect(session.getReviewDraft("acme/api", 1).comments).toEqual([]);
        expect(session.getReviewDraft("acme/api", 1).githubReviewId).toBeUndefined();
    });

    it("does not bring back a comment deleted from the pending review on GitHub", async () => {
        const session = await connectedWithPr();
        await session.addPendingComment("acme/api", 1, { ...LINE, body: "deleted remotely" });
        const nodeId = session.getReviewDraft("acme/api", 1).comments[0]!.githubCommentNodeId!;
        await github.deletePendingReviewComment(TOKEN, nodeId);

        await session.refreshPullRequest("acme/api", 1);

        expect(session.getReviewDraft("acme/api", 1).comments).toEqual([]);
    });

    it("keeps a staged comment's id across the refresh that follows its upload", async () => {
        const session = await connectedWithPr();
        const staged = session.addPendingComment("acme/api", 1, { ...LINE, body: "first" });
        const { id } = session.getReviewDraft("acme/api", 1).comments[0]!;
        await staged;

        await session.refreshPullRequest("acme/api", 1);
        expect(session.getReviewDraft("acme/api", 1).comments[0]?.id).toBe(id);

        await session.updatePendingComment("acme/api", 1, id, "edited");
        expect(github.calls).toContain("updatePendingReviewComment");
        await session.refreshPullRequest("acme/api", 1);
        expect(session.getReviewDraft("acme/api", 1).comments.map((comment) => comment.body)).toEqual(["edited"]);
    });

    it("keeps a second local comment on a line that already has a GitHub one", async () => {
        github.getViewerPendingReview = async () => ({
            reviewId: 42,
            reviewNodeId: "PRR_pending",
            body: "",
            commitId: "sha-aaa",
        });
        github.listPendingReviewComments = async () => [
            { id: 7, nodeId: "N7", ...LINE, startLine: null, startSide: null, body: "on GitHub", outdated: false },
        ];
        await store.set(
            "review-draft:quentin:acme/api#1",
            JSON.stringify({
                repository: "acme/api",
                number: 1,
                headSha: "sha-aaa",
                event: "comment",
                body: "",
                stale: false,
                comments: [
                    { ...LINE, id: "a", body: "on GitHub" },
                    { ...LINE, id: "b", body: "second thought" },
                ],
            }),
        );

        const session = await connectedWithPr();

        expect(session.getReviewDraft("acme/api", 1).comments.map((comment) => comment.body)).toEqual([
            "on GitHub",
            "second thought",
        ]);
        // Saved before multi-line comments existed.
        expect(session.getReviewDraft("acme/api", 1).comments[1]).toMatchObject({ startLine: null, startSide: null });
    });

    it("shows each staged comment once while the review is being submitted", async () => {
        const session = await connectedWithPr();
        await session.addPendingComment("acme/api", 1, { ...LINE, body: "only once" });
        await session.loadReviewThreads("acme/api", 1);
        const release = github.deferNext();

        const submission = session.submitReview("acme/api", 1);
        await Promise.resolve();

        const shown = session
            .getReviewThreads("acme/api", 1)
            .items.filter((thread) => thread.comments.some((comment) => comment.body === "only once"));
        expect(shown).toHaveLength(1);
        expect(shown[0]!.comments[0]).toMatchObject({ sending: true });

        release();
        await submission;
    });

    it("stages, reloads and publishes multi-line comments", async () => {
        const inputs: Array<{ startLine?: number | null; startSide?: string | null }> = [];
        const upload = github.addPullRequestReviewThread.bind(github);
        github.addPullRequestReviewThread = (token, input) => {
            inputs.push(input);
            return upload(token, input);
        };
        const session = await connectedWithPr();

        await session.addPendingComment("acme/api", 1, { ...LINE, line: 3, startLine: 1, body: "range" });
        await session.addPendingComment("acme/api", 1, { ...LINE, startLine: 1, body: "same line" });
        await session.addSingleLineComment("acme/api", 1, {
            ...LINE,
            line: 4,
            startLine: 2,
            startSide: "LEFT",
            body: "now",
        });

        expect(inputs).toEqual([
            expect.objectContaining({ startLine: 1, startSide: "RIGHT" }),
            expect.objectContaining({ startLine: null, startSide: null }),
            expect.objectContaining({ startLine: 2, startSide: "LEFT" }),
        ]);

        const reloaded = await connectedWithPr();
        expect(
            reloaded.getReviewDraft("acme/api", 1).comments.map(({ startLine, startSide }) => [startLine, startSide]),
        ).toEqual([
            [1, "RIGHT"],
            [null, null],
        ]);
    });
});

describe("thread replies", () => {
    it("refreshes threads loaded through the query cache", async () => {
        const session = await connectedWithPr();
        const key = pullRequestKey("acme/api", 1);
        await session.queryClient.fetchQuery({
            queryKey: queryKeys.pullRequest.threads(key),
            queryFn: async () => ({ items: await github.listReviewThreads(TOKEN, "acme/api", 1) }),
        });

        expect(session.getReviewThreads("acme/api", 1).items[0]?.isResolved).toBe(false);
        expect(github.calls.filter((call) => call === "listReviewThreads")).toHaveLength(1);

        await github.setReviewThreadResolved(TOKEN, "thread-1", true);
        await session.refreshPullRequest("acme/api", 1);

        expect(github.calls.filter((call) => call === "listReviewThreads")).toHaveLength(2);
        expect(session.getReviewThreads("acme/api", 1).items[0]?.isResolved).toBe(true);
    });

    it("loads existing threads and appends a reply", async () => {
        const session = await connectedWithPr();
        await session.loadReviewThreads("acme/api", 1);

        expect(session.getReviewThreads("acme/api", 1).items[0]?.comments).toHaveLength(1);

        await session.replyToReviewThread("acme/api", 1, "thread-1", "Done in the next push.");

        expect(session.getReviewThreads("acme/api", 1).items[0]?.comments).toHaveLength(2);
        expect(session.getReviewThreads("acme/api", 1).items[0]?.comments.at(-1)?.body).toBe("Done in the next push.");
    });

    it("resolves and unresolves a review thread", async () => {
        const session = await connectedWithPr();
        await session.loadReviewThreads("acme/api", 1);

        expect(session.getReviewThreads("acme/api", 1).items[0]?.isResolved).toBe(false);

        await session.setReviewThreadResolved("acme/api", 1, "thread-1", true);
        expect(session.getReviewThreads("acme/api", 1).items[0]?.isResolved).toBe(true);

        await session.setReviewThreadResolved("acme/api", 1, "thread-1", false);
        expect(session.getReviewThreads("acme/api", 1).items[0]?.isResolved).toBe(false);
    });
});

describe("conversation comments", () => {
    it("loads and posts a pull request comment without starting a review", async () => {
        github.addConversationComment(TOKEN, "acme/api", 1, {
            id: "issue-1",
            databaseId: 1,
            author: "hubot",
            authorAvatarUrl: null,
            body: "Looks good overall.",
            createdAt: "2026-07-01T00:00:00.000Z",
            url: "https://github.com/acme/api/pull/1#issuecomment-1",
            lastEditedAt: null,
            editor: null,
            editCount: 0,
            edits: [],
            reactionGroups: [],
        });

        const session = await connectedWithPr();
        await session.loadConversationComments("acme/api", 1);

        expect(session.getConversationComments("acme/api", 1).items).toHaveLength(1);

        await session.addPullRequestComment("acme/api", 1, "Ship it.");

        const items = session.getConversationComments("acme/api", 1).items;
        expect(items).toHaveLength(2);
        expect(items.at(-1)).toMatchObject({ kind: "comment", body: "Ship it." });
        expect(session.getPullRequestPage("acme/api", 1).detail?.commentCount).toBe(1);
        expect(github.calls).toContain("listPullRequestTimeline");
        expect(github.calls).toContain("addPullRequestComment");
        expect(github.calls).not.toContain("submitReview");
    });
});

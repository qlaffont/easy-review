import { describe, expect, it } from "vitest";

import { createGithubHttpClient, resolveReviewRequestPayload } from "#/lib/session/adapters/github-http-client.ts";
import { EasyReviewError } from "#/lib/session/errors.ts";

type GraphqlBody = { data?: unknown; errors?: Array<{ type?: string; message: string }> };

function respondWith(body: GraphqlBody, init?: ResponseInit): typeof fetch {
    return (async () => new Response(JSON.stringify(body), { status: 200, ...init })) as unknown as typeof fetch;
}

function pullRequestNode(repository: string, number: number) {
    return {
        number,
        title: `Pull request ${number}`,
        url: `https://github.com/${repository}/pull/${number}`,
        state: "OPEN",
        isDraft: false,
        createdAt: "2026-07-01T00:00:00.000Z",
        updatedAt: "2026-07-02T00:00:00.000Z",
        mergedAt: null,
        headRefName: "feature",
        baseRefName: "main",
        additions: 1,
        deletions: 0,
        changedFiles: 1,
        reviewDecision: null,
        author: { login: "octocat", avatarUrl: null },
        repository: { nameWithOwner: repository },
        totalCommentsCount: 0,
        reviewRequests: { nodes: [] },
        reviews: { nodes: [] },
        commits: { nodes: [] },
        labels: { nodes: [] },
        assignees: { nodes: [] },
    };
}

function checkRun(name: string, startedAt: string, conclusion: "CANCELLED" | "FAILURE" | "SUCCESS") {
    return {
        __typename: "CheckRun",
        name,
        status: "COMPLETED",
        conclusion,
        detailsUrl: `https://github.com/acme/api/actions/jobs/${name}-${startedAt}`,
        startedAt,
        completedAt: startedAt,
        checkSuite: {
            workflowRun: {
                event: "pull_request",
                workflow: { name: "Pull Request CI" },
            },
        },
    };
}

describe("getPullRequest", () => {
    it("ignores superseded cancelled check runs when the latest attempts passed", async () => {
        const github = createGithubHttpClient(
            respondWith({
                data: {
                    repository: {
                        mergeCommitAllowed: true,
                        squashMergeAllowed: true,
                        rebaseMergeAllowed: true,
                        viewerDefaultMergeMethod: "SQUASH",
                        pullRequest: {
                            ...pullRequestNode("acme/api", 429),
                            body: "",
                            reactionGroups: [],
                            baseRefOid: "base",
                            headRefOid: "head",
                            mergeStateStatus: "BEHIND",
                            viewerCanMergeAsAdmin: false,
                            viewerCanUpdateBranch: false,
                            mergeable: "MERGEABLE",
                            baseRef: {
                                branchProtectionRule: {
                                    requiresApprovingReviews: true,
                                    requiredApprovingReviewCount: 1,
                                },
                            },
                            commits: {
                                totalCount: 1,
                                nodes: [
                                    {
                                        commit: {
                                            oid: "head",
                                            statusCheckRollup: {
                                                // GitHub keeps the superseded cancellation in this aggregate.
                                                state: "FAILURE",
                                                contexts: {
                                                    totalCount: 4,
                                                    nodes: [
                                                        checkRun("lint", "2026-09-16T08:01:23Z", "CANCELLED"),
                                                        checkRun("lint", "2026-09-16T08:02:49Z", "SUCCESS"),
                                                        checkRun("test", "2026-09-16T08:01:23Z", "CANCELLED"),
                                                        checkRun("test", "2026-09-16T08:02:49Z", "SUCCESS"),
                                                    ],
                                                },
                                            },
                                        },
                                    },
                                ],
                            },
                        },
                    },
                },
            }),
        );

        const detail = await github.getPullRequest("token", "acme/api", 429);

        expect(detail.checks).toBe("success");
        expect(detail.checkRuns).toHaveLength(2);
        expect(detail.checkRuns.every((run) => run.state === "success")).toBe(true);
    });

    it("keeps the pull request when CheckRun contexts are forbidden", async () => {
        const github = createGithubHttpClient(
            respondWith({
                data: {
                    repository: {
                        mergeCommitAllowed: true,
                        squashMergeAllowed: true,
                        rebaseMergeAllowed: false,
                        viewerDefaultMergeMethod: "SQUASH",
                        pullRequest: {
                            number: 278,
                            title: "Ship checks",
                            url: "https://github.com/latomate/medical-web/pull/278",
                            state: "OPEN",
                            isDraft: true,
                            createdAt: "2026-07-13T16:21:46Z",
                            updatedAt: "2026-07-13T17:22:16Z",
                            mergedAt: null,
                            headRefName: "feature",
                            baseRefName: "dev",
                            additions: 1,
                            deletions: 0,
                            changedFiles: 1,
                            reviewDecision: "REVIEW_REQUIRED",
                            author: { login: "qlaffont", avatarUrl: null },
                            repository: { nameWithOwner: "latomate/medical-web" },
                            totalCommentsCount: 7,
                            reviewRequests: { nodes: [] },
                            reviews: { nodes: [] },
                            body: "",
                            reactionGroups: [],
                            baseRefOid: "base",
                            headRefOid: "head",
                            mergeStateStatus: "BLOCKED",
                            viewerCanMergeAsAdmin: false,
                            mergeable: "CONFLICTING",
                            baseRef: {
                                branchProtectionRule: {
                                    requiresApprovingReviews: true,
                                    requiredApprovingReviewCount: 2,
                                },
                            },
                            labels: { nodes: [] },
                            assignees: { nodes: [{ login: "qlaffont" }] },
                            commits: {
                                totalCount: 3,
                                nodes: [
                                    {
                                        commit: {
                                            oid: "head",
                                            statusCheckRollup: {
                                                state: "FAILURE",
                                                contexts: {
                                                    totalCount: 7,
                                                    nodes: [
                                                        null,
                                                        null,
                                                        null,
                                                        null,
                                                        null,
                                                        null,
                                                        {
                                                            __typename: "StatusContext",
                                                            context: "CodeRabbit",
                                                            state: "SUCCESS",
                                                            targetUrl: null,
                                                        },
                                                    ],
                                                },
                                            },
                                        },
                                    },
                                ],
                            },
                        },
                    },
                },
                errors: [
                    {
                        type: "FORBIDDEN",
                        message: "Resource not accessible by personal access token",
                    },
                ],
            }),
        );

        const detail = await github.getPullRequest("token", "latomate/medical-web", 278);

        expect(detail.title).toBe("Ship checks");
        expect(detail.checks).toBe("failure");
        expect(detail.checkRuns).toEqual([{ name: "CodeRabbit", state: "success", url: null, summary: "Successful" }]);
        // Suite totals, not readable StatusContext-only nodes (forbidden CheckRuns strip out).
        expect(detail.checkCount).toBe(6);
        expect(detail.requiredApprovingReviewCount).toBe(2);
        expect(detail.allowedMergeMethods).toEqual(["merge", "squash"]);
        expect(detail.defaultMergeMethod).toBe("squash");
        expect(detail.commitCount).toBe(3);
        expect(detail.commentCount).toBe(7);
        expect(detail.githubStack).toBeNull();
        expect(detail.githubStackPullRequests).toEqual([]);
    });

    it("maps GitHub stacked pull request membership", async () => {
        const github = createGithubHttpClient(
            respondWith({
                data: {
                    repository: {
                        mergeCommitAllowed: true,
                        squashMergeAllowed: true,
                        rebaseMergeAllowed: true,
                        viewerDefaultMergeMethod: "SQUASH",
                        pullRequest: {
                            ...pullRequestNode("acme/api", 195),
                            body: "",
                            reactionGroups: [],
                            baseRefOid: "base",
                            headRefOid: "head",
                            mergeStateStatus: "CLEAN",
                            viewerCanMergeAsAdmin: false,
                            mergeable: "MERGEABLE",
                            id: "PR_195",
                            viewerCanUpdateBranch: false,
                            autoMergeRequest: null,
                            baseRef: {
                                branchProtectionRule: {
                                    requiresApprovingReviews: true,
                                    requiredApprovingReviewCount: 1,
                                },
                            },
                            userContentEdits: { totalCount: 0, nodes: [] },
                            includesCreatedEdit: false,
                            lastEditedAt: null,
                            editor: null,
                            headRepositoryOwner: { login: "acme" },
                            stackEntry: { position: 2 },
                            stack: {
                                number: 4,
                                size: 2,
                                baseRefName: "dev",
                                entries: {
                                    nodes: [
                                        {
                                            position: 1,
                                            pullRequest: {
                                                ...pullRequestNode("acme/api", 148),
                                                title: "Bottom",
                                                state: "MERGED",
                                                headRefName: "feat-a",
                                                baseRefName: "dev",
                                            },
                                        },
                                        {
                                            position: 2,
                                            pullRequest: {
                                                ...pullRequestNode("acme/api", 195),
                                                title: "Top",
                                                headRefName: "feat-b",
                                                baseRefName: "feat-a",
                                                commits: {
                                                    nodes: [
                                                        {
                                                            commit: {
                                                                statusCheckRollup: {
                                                                    state: "FAILURE",
                                                                    contexts: {
                                                                        nodes: [
                                                                            {
                                                                                __typename: "CheckRun",
                                                                                name: "build",
                                                                                status: "COMPLETED",
                                                                                conclusion: "CANCELLED",
                                                                                detailsUrl: null,
                                                                                startedAt: "2026-10-26T14:53:07Z",
                                                                                completedAt: "2026-10-26T14:54:00Z",
                                                                            },
                                                                            {
                                                                                __typename: "CheckRun",
                                                                                name: "build",
                                                                                status: "COMPLETED",
                                                                                conclusion: "SUCCESS",
                                                                                detailsUrl: null,
                                                                                startedAt: "2026-10-26T14:59:50Z",
                                                                                completedAt: "2026-10-26T15:05:00Z",
                                                                            },
                                                                        ],
                                                                    },
                                                                },
                                                            },
                                                        },
                                                    ],
                                                },
                                            },
                                        },
                                    ],
                                },
                            },
                            commits: { totalCount: 1, nodes: [] },
                        },
                    },
                },
            }),
        );

        const detail = await github.getPullRequest("token", "acme/api", 195);

        expect(detail.githubStack).toEqual({ number: 4, size: 2, position: 2, baseRefName: "dev" });
        expect(detail.githubStackPullRequests.map((entry) => entry.number)).toEqual([148, 195]);
        expect(detail.githubStackPullRequests[0]?.title).toBe("Bottom");
        // A cancelled attempt superseded by a green re-run must not keep the stack row red.
        expect(detail.githubStackPullRequests[1]?.checks).toBe("success");
    });

    it("maps a GitHub stack from entries when stackEntry is omitted", async () => {
        const github = createGithubHttpClient(
            respondWith({
                data: {
                    repository: {
                        mergeCommitAllowed: true,
                        squashMergeAllowed: true,
                        rebaseMergeAllowed: true,
                        viewerDefaultMergeMethod: "SQUASH",
                        pullRequest: {
                            ...pullRequestNode("acme/api", 195),
                            body: "",
                            reactionGroups: [],
                            baseRefOid: "base",
                            headRefOid: "head",
                            mergeStateStatus: "CLEAN",
                            viewerCanMergeAsAdmin: false,
                            mergeable: "MERGEABLE",
                            id: "PR_195",
                            viewerCanUpdateBranch: false,
                            autoMergeRequest: null,
                            baseRef: {
                                branchProtectionRule: {
                                    requiresApprovingReviews: true,
                                    requiredApprovingReviewCount: 1,
                                },
                            },
                            userContentEdits: { totalCount: 0, nodes: [] },
                            includesCreatedEdit: false,
                            lastEditedAt: null,
                            editor: null,
                            headRepositoryOwner: { login: "acme" },
                            stack: {
                                number: 4,
                                size: 2,
                                baseRefName: "dev",
                                entries: {
                                    nodes: [
                                        {
                                            position: 1,
                                            pullRequest: {
                                                ...pullRequestNode("acme/api", 148),
                                                title: "Bottom",
                                                state: "MERGED",
                                                headRefName: "feat-a",
                                                baseRefName: "dev",
                                            },
                                        },
                                        {
                                            position: 2,
                                            pullRequest: {
                                                ...pullRequestNode("acme/api", 195),
                                                title: "Top",
                                                headRefName: "feat-b",
                                                baseRefName: "feat-a",
                                            },
                                        },
                                    ],
                                },
                            },
                            commits: { totalCount: 1, nodes: [] },
                        },
                    },
                },
            }),
        );

        const detail = await github.getPullRequest("token", "acme/api", 195);

        expect(detail.githubStack).toEqual({ number: 4, size: 2, position: 2, baseRefName: "dev" });
        expect(detail.githubStackPullRequests.map((entry) => entry.number)).toEqual([148, 195]);
    });

    it("loads a GitHub Stacks CLI stack from the REST Stacks API when GraphQL omits membership", async () => {
        const overview = {
            mergeCommitAllowed: true,
            squashMergeAllowed: true,
            rebaseMergeAllowed: true,
            viewerDefaultMergeMethod: "SQUASH",
            pullRequest: {
                ...pullRequestNode("acme/api", 195),
                title: "Top",
                headRefName: "feat-b",
                baseRefName: "feat-a",
                body: "",
                reactionGroups: [],
                baseRefOid: "base",
                headRefOid: "head",
                mergeStateStatus: "CLEAN",
                viewerCanMergeAsAdmin: false,
                mergeable: "MERGEABLE",
                id: "PR_195",
                viewerCanUpdateBranch: false,
                autoMergeRequest: null,
                baseRef: {
                    branchProtectionRule: {
                        requiresApprovingReviews: true,
                        requiredApprovingReviewCount: 1,
                    },
                },
                userContentEdits: { totalCount: 0, nodes: [] },
                includesCreatedEdit: false,
                lastEditedAt: null,
                editor: null,
                headRepositoryOwner: { login: "acme" },
                commits: { totalCount: 1, nodes: [] },
            },
        };
        const github = createGithubHttpClient(async (input, init) => {
            const url = String(input);

            if (url.includes("/graphql")) {
                const body = JSON.parse(String(init?.body)) as { query?: string };
                if (body.query?.includes("EasyReviewStackLayers")) {
                    return new Response(
                        JSON.stringify({
                            data: {
                                repository: {
                                    layer0: {
                                        ...pullRequestNode("acme/api", 148),
                                        title: "Bottom",
                                        state: "MERGED",
                                        headRefName: "feat-a",
                                        baseRefName: "dev",
                                    },
                                    layer1: {
                                        ...pullRequestNode("acme/api", 195),
                                        title: "Top",
                                        headRefName: "feat-b",
                                        baseRefName: "feat-a",
                                    },
                                },
                            },
                        }),
                        { status: 200 },
                    );
                }

                return new Response(JSON.stringify({ data: { repository: overview } }), { status: 200 });
            }

            if (url.includes("/repos/acme/api/stacks?pull_request=195")) {
                expect(new Headers(init?.headers).get("x-github-api-version")).toBe("2026-03-10");
                return new Response(
                    JSON.stringify([
                        {
                            number: 4,
                            base: { ref: "dev" },
                            pull_requests: [
                                {
                                    number: 148,
                                    state: "closed",
                                    draft: false,
                                    merged_at: "2026-08-26T00:00:00Z",
                                    head: { ref: "feat-a", sha: "aaa" },
                                },
                                {
                                    number: 195,
                                    state: "open",
                                    draft: false,
                                    merged_at: null,
                                    head: { ref: "feat-b", sha: "bbb" },
                                },
                            ],
                        },
                    ]),
                    { status: 200 },
                );
            }

            throw new Error(`Unexpected URL: ${url}`);
        });

        const detail = await github.getPullRequest("token", "acme/api", 195);

        expect(detail.githubStack).toEqual({ number: 4, size: 2, position: 2, baseRefName: "dev" });
        expect(detail.githubStackPullRequests.map((entry) => entry.number)).toEqual([148, 195]);
        expect(detail.githubStackPullRequests[0]?.title).toBe("Bottom");
    });

    it("loads stack layers from REST when GraphQL has membership but no entries", async () => {
        const overview = {
            mergeCommitAllowed: true,
            squashMergeAllowed: true,
            rebaseMergeAllowed: true,
            viewerDefaultMergeMethod: "SQUASH",
            pullRequest: {
                ...pullRequestNode("acme/api", 195),
                title: "Top",
                headRefName: "feat-b",
                baseRefName: "feat-a",
                body: "",
                reactionGroups: [],
                baseRefOid: "base",
                headRefOid: "head",
                mergeStateStatus: "CLEAN",
                viewerCanMergeAsAdmin: false,
                mergeable: "MERGEABLE",
                id: "PR_195",
                viewerCanUpdateBranch: false,
                autoMergeRequest: null,
                baseRef: {
                    branchProtectionRule: {
                        requiresApprovingReviews: true,
                        requiredApprovingReviewCount: 1,
                    },
                },
                userContentEdits: { totalCount: 0, nodes: [] },
                includesCreatedEdit: false,
                lastEditedAt: null,
                editor: null,
                headRepositoryOwner: { login: "acme" },
                stackEntry: { position: 2 },
                stack: {
                    number: 4,
                    size: 2,
                    baseRefName: "dev",
                    entries: { nodes: [] },
                },
                commits: { totalCount: 1, nodes: [] },
            },
        };
        const github = createGithubHttpClient(async (input, init) => {
            const url = String(input);

            if (url.includes("/graphql")) {
                const body = JSON.parse(String(init?.body)) as { query?: string };
                if (body.query?.includes("EasyReviewStackLayers")) {
                    return new Response(
                        JSON.stringify({
                            data: {
                                repository: {
                                    layer0: {
                                        ...pullRequestNode("acme/api", 148),
                                        title: "Bottom",
                                        state: "MERGED",
                                        headRefName: "feat-a",
                                        baseRefName: "dev",
                                    },
                                    layer1: {
                                        ...pullRequestNode("acme/api", 195),
                                        title: "Top",
                                        headRefName: "feat-b",
                                        baseRefName: "feat-a",
                                    },
                                },
                            },
                        }),
                        { status: 200 },
                    );
                }

                return new Response(JSON.stringify({ data: { repository: overview } }), { status: 200 });
            }

            if (url.includes("/repos/acme/api/stacks?pull_request=195")) {
                return new Response(
                    JSON.stringify([
                        {
                            number: 4,
                            base: { ref: "dev" },
                            pull_requests: [
                                {
                                    number: 148,
                                    state: "closed",
                                    draft: false,
                                    merged_at: "2026-08-26T00:00:00Z",
                                    head: { ref: "feat-a", sha: "aaa" },
                                },
                                {
                                    number: 195,
                                    state: "open",
                                    draft: false,
                                    merged_at: null,
                                    head: { ref: "feat-b", sha: "bbb" },
                                },
                            ],
                        },
                    ]),
                    { status: 200 },
                );
            }

            throw new Error(`Unexpected URL: ${url}`);
        });

        const detail = await github.getPullRequest("token", "acme/api", 195);

        expect(detail.githubStack).toEqual({ number: 4, size: 2, position: 2, baseRefName: "dev" });
        expect(detail.githubStackPullRequests.map((entry) => entry.number)).toEqual([148, 195]);
        expect(detail.githubStackPullRequests[0]?.title).toBe("Bottom");
    });

    it("reads required approving reviews from branch rulesets when classic protection is absent", async () => {
        const github = createGithubHttpClient(async (input) => {
            const url = String(input);

            if (url.includes("/graphql")) {
                return new Response(
                    JSON.stringify({
                        data: {
                            repository: {
                                mergeCommitAllowed: true,
                                squashMergeAllowed: true,
                                rebaseMergeAllowed: true,
                                viewerDefaultMergeMethod: "MERGE",
                                pullRequest: {
                                    ...pullRequestNode("acme/api", 12),
                                    reviewDecision: "REVIEW_REQUIRED",
                                    body: "",
                                    baseRefOid: "base",
                                    headRefOid: "head",
                                    mergeStateStatus: "BLOCKED",
                                    viewerCanMergeAsAdmin: true,
                                    mergeable: "MERGEABLE",
                                    baseRef: { branchProtectionRule: null },
                                    labels: { nodes: [] },
                                    assignees: { nodes: [] },
                                    commits: { totalCount: 1, nodes: [] },
                                },
                            },
                        },
                    }),
                    { status: 200 },
                );
            }

            if (url.includes("/repos/acme/api/stacks")) {
                return new Response("[]", { status: 200 });
            }

            expect(url).toContain("/repos/acme/api/rules/branches/main");
            return new Response(
                JSON.stringify([
                    {
                        type: "pull_request",
                        parameters: { required_approving_review_count: 1 },
                    },
                ]),
                { status: 200 },
            );
        });

        const detail = await github.getPullRequest("token", "acme/api", 12);

        expect(detail.requiredApprovingReviewCount).toBe(1);
        expect(detail.reviewDecision).toBe("review-required");
    });
});

describe("listPullRequestTimeline", () => {
    it("shows the latest check attempt state on commit timeline items", async () => {
        const github = createGithubHttpClient(
            respondWith({
                data: {
                    repository: {
                        pullRequest: {
                            timelineItems: {
                                pageInfo: { hasNextPage: false, endCursor: null },
                                nodes: [
                                    {
                                        __typename: "PullRequestCommit",
                                        id: "commit-event",
                                        commit: {
                                            oid: "f32bbd4359c6ceeeac3b5dad27d9370ad3a94e1d",
                                            abbreviatedOid: "f32bbd4",
                                            messageHeadline: "fix(patient): handle identity validation failures",
                                            committedDate: "2026-09-16T08:00:08Z",
                                            url: "https://github.com/acme/api/commit/f32bbd4",
                                            author: null,
                                            signature: null,
                                            statusCheckRollup: {
                                                state: "FAILURE",
                                                contexts: {
                                                    nodes: [
                                                        checkRun("test", "2026-09-16T08:01:23Z", "CANCELLED"),
                                                        checkRun("test", "2026-09-16T08:02:49Z", "SUCCESS"),
                                                    ],
                                                },
                                            },
                                        },
                                    },
                                ],
                            },
                        },
                    },
                },
            }),
        );

        const [item] = await github.listPullRequestTimeline("token", "acme/api", 429);

        expect(item).toMatchObject({ kind: "commit", checkState: "success" });
        if (item?.kind !== "commit") {
            throw new Error("Expected a commit timeline item");
        }
        expect(item.checkRuns).toHaveLength(1);
        expect(item.checkRuns[0]?.state).toBe("success");
    });
});

describe("listRepositories", () => {
    it("lists repos from each GitHub App installation the user can access", async () => {
        const github = createGithubHttpClient(async (input) => {
            const url = String(input);

            if (url.includes("/user/installations?") || url.endsWith("/user/installations")) {
                return new Response(
                    JSON.stringify({
                        installations: [{ id: 11 }, { id: 22 }],
                    }),
                    { status: 200, headers: { "content-type": "application/json" } },
                );
            }

            if (url.includes("/user/installations/11/repositories")) {
                return new Response(
                    JSON.stringify({
                        repositories: [
                            {
                                full_name: "latomate/medical-web",
                                name: "medical-web",
                                private: true,
                                archived: false,
                                pushed_at: "2026-07-20T00:00:00Z",
                                owner: { login: "latomate" },
                            },
                        ],
                    }),
                    { status: 200, headers: { "content-type": "application/json" } },
                );
            }

            if (url.includes("/user/installations/22/repositories")) {
                return new Response(
                    JSON.stringify({
                        repositories: [
                            {
                                full_name: "acme/platform",
                                name: "platform",
                                private: true,
                                archived: false,
                                pushed_at: "2026-07-21T00:00:00Z",
                                owner: { login: "acme" },
                            },
                            {
                                full_name: "qlaffont/raycast-extensions",
                                name: "raycast-extensions",
                                private: false,
                                archived: false,
                                pushed_at: "2026-07-19T00:00:00Z",
                                owner: { login: "qlaffont" },
                            },
                        ],
                    }),
                    { status: 200, headers: { "content-type": "application/json" } },
                );
            }

            throw new Error(`Unexpected URL: ${url}`);
        });

        const repositories = await github.listRepositories("token");

        expect(repositories.map((repository) => repository.nameWithOwner)).toEqual([
            "acme/platform",
            "latomate/medical-web",
            "qlaffont/raycast-extensions",
        ]);
    });
});

describe("listPullRequests", () => {
    it("keeps the repositories that resolved when one of them is unreadable", async () => {
        const github = createGithubHttpClient(
            respondWith({
                data: {
                    repo0: {
                        open: {
                            pageInfo: { hasNextPage: false, endCursor: null },
                            nodes: [pullRequestNode("acme/api", 1)],
                        },
                        merged: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
                    },
                    repo1: null,
                },
                errors: [{ type: "NOT_FOUND", message: "Could not resolve to a Repository." }],
            }),
        );

        const { pullRequests } = await github.listPullRequests("token", ["acme/api", "acme/gone"]);

        expect(pullRequests.map((pullRequest) => pullRequest.key)).toEqual(["acme/api#1"]);
    });

    it("fails the whole load when the token itself is rate limited", async () => {
        const github = createGithubHttpClient(
            respondWith({
                data: { repo0: null },
                errors: [{ type: "RATE_LIMITED", message: "API rate limit exceeded." }],
            }),
        );

        await expect(github.listPullRequests("token", ["acme/api"])).rejects.toMatchObject({
            kind: "rate-limited",
        });
    });

    function failingRollupNode(repository: string, number: number) {
        return {
            ...pullRequestNode(repository, number),
            commits: { nodes: [{ commit: { statusCheckRollup: { state: "FAILURE" } } }] },
        };
    }

    function inboxThenLatestChecks(latestChecks: GraphqlBody) {
        const queries: Array<string> = [];
        const fetchImpl = (async (_url: string, init: RequestInit) => {
            const { query } = JSON.parse(String(init.body)) as { query: string };
            queries.push(query);
            const body: GraphqlBody = query.includes("EasyReviewLatestChecks")
                ? latestChecks
                : {
                      data: {
                          repo0: {
                              open: {
                                  pageInfo: { hasNextPage: false, endCursor: null },
                                  nodes: [failingRollupNode("acme/api", 457), pullRequestNode("acme/api", 1)],
                              },
                              merged: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
                          },
                      },
                  };
            return new Response(JSON.stringify(body), { status: 200 });
        }) as unknown as typeof fetch;
        return { fetchImpl, queries };
    }

    function latestChecksFor(nodes: Array<unknown>, totalCount = nodes.length): GraphqlBody {
        return {
            data: {
                pr0: {
                    pullRequest: {
                        commits: {
                            nodes: [
                                {
                                    commit: {
                                        statusCheckRollup: { state: "FAILURE", contexts: { totalCount, nodes } },
                                    },
                                },
                            ],
                        },
                    },
                },
            },
        };
    }

    it("clears a red rollup kept only by superseded cancelled runs", async () => {
        const { fetchImpl, queries } = inboxThenLatestChecks(
            latestChecksFor([
                checkRun("build", "2026-11-10T09:42:12Z", "CANCELLED"),
                checkRun("build", "2026-11-10T09:51:30Z", "SUCCESS"),
            ]),
        );
        const github = createGithubHttpClient(fetchImpl);

        const { pullRequests } = await github.listPullRequests("token", ["acme/api"]);

        expect(pullRequests.find((pullRequest) => pullRequest.number === 457)?.checks).toBe("success");
        expect(queries).toHaveLength(2);
        expect(queries[1]).toContain("pullRequest(number: 457)");
        expect(queries[1]).not.toContain("pullRequest(number: 1)");
    });

    it("keeps the row red when the latest attempt failed", async () => {
        const { fetchImpl } = inboxThenLatestChecks(
            latestChecksFor([
                checkRun("build", "2026-11-10T09:42:12Z", "SUCCESS"),
                checkRun("build", "2026-11-10T09:51:30Z", "FAILURE"),
            ]),
        );
        const github = createGithubHttpClient(fetchImpl);

        const { pullRequests } = await github.listPullRequests("token", ["acme/api"]);

        expect(pullRequests.find((pullRequest) => pullRequest.number === 457)?.checks).toBe("failure");
    });

    it("marks the row cancelled when the latest attempt was cancelled", async () => {
        const { fetchImpl } = inboxThenLatestChecks(
            latestChecksFor([
                checkRun("lint", "2026-11-10T09:42:12Z", "SUCCESS"),
                checkRun("build", "2026-11-10T09:51:30Z", "CANCELLED"),
            ]),
        );
        const github = createGithubHttpClient(fetchImpl);

        const { pullRequests } = await github.listPullRequests("token", ["acme/api"]);

        expect(pullRequests.find((pullRequest) => pullRequest.number === 457)?.checks).toBe("cancelled");
    });

    it("keeps the rollup when GitHub returned only part of the contexts", async () => {
        const { fetchImpl } = inboxThenLatestChecks(
            latestChecksFor([checkRun("build", "2026-11-10T09:51:30Z", "SUCCESS")], 150),
        );
        const github = createGithubHttpClient(fetchImpl);

        const { pullRequests } = await github.listPullRequests("token", ["acme/api"]);

        expect(pullRequests.find((pullRequest) => pullRequest.number === 457)?.checks).toBe("failure");
    });

    it("still loads the Inbox when the recheck fails", async () => {
        const { fetchImpl } = inboxThenLatestChecks({ errors: [{ message: "Something went wrong." }] });
        const github = createGithubHttpClient(fetchImpl);

        const { pullRequests } = await github.listPullRequests("token", ["acme/api"]);

        expect(pullRequests.find((pullRequest) => pullRequest.number === 457)?.checks).toBe("failure");
    });

    it("surfaces the error when nothing at all resolved", async () => {
        const github = createGithubHttpClient(
            respondWith({ errors: [{ type: "NOT_FOUND", message: "Could not resolve to a Repository." }] }),
        );

        await expect(github.listPullRequests("token", ["acme/gone"])).rejects.toBeInstanceOf(EasyReviewError);
    });
});

describe("searchPullRequests", () => {
    it("maps GraphQL search hits and skips non-PR nodes", async () => {
        const hit = pullRequestNode("latomate/medical-web", 158);
        hit.title = "feat(vsm): revert VSM IPS 2024 till DMP is ready";

        const github = createGithubHttpClient(
            respondWith({
                data: {
                    search: {
                        nodes: [hit, {}],
                    },
                },
            }),
        );

        const pullRequests = await github.searchPullRequests("token", {
            query: "vsm",
            repositories: ["latomate/medical-web"],
        });

        expect(pullRequests.map((pullRequest) => pullRequest.key)).toEqual(["latomate/medical-web#158"]);
        expect(pullRequests[0]?.title).toContain("vsm");
    });

    it("returns an empty list when no repositories are selected", async () => {
        let calls = 0;
        const github = createGithubHttpClient(async () => {
            calls += 1;
            return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
        });

        await expect(github.searchPullRequests("token", { query: "vsm", repositories: [] })).resolves.toEqual([]);
        expect(calls).toBe(0);
    });

    it("returns an empty list for a blank query without calling GitHub", async () => {
        let calls = 0;
        const github = createGithubHttpClient(async () => {
            calls += 1;
            return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
        });

        await expect(github.searchPullRequests("token", { query: "   ", repositories: ["acme/api"] })).resolves.toEqual(
            [],
        );
        expect(calls).toBe(0);
    });

    it("looks up a pasted GitHub pull request URL", async () => {
        const hit = pullRequestNode("latomate/medical-web", 196);
        hit.title = "feat(medication): ajouter une mention libre";
        hit.state = "MERGED";

        const github = createGithubHttpClient(
            respondWith({
                data: {
                    repo0: { pullRequest: hit },
                },
            }),
        );

        const pullRequests = await github.searchPullRequests("token", {
            query: "https://github.com/latomate/medical-web/pull/196",
            repositories: [],
        });

        expect(pullRequests.map((pullRequest) => pullRequest.key)).toEqual(["latomate/medical-web#196"]);
    });

    it("looks up a pasted Graphite pull request URL", async () => {
        const hit = pullRequestNode("latomate/medical-web", 329);
        hit.title = "feat: add invoice badge in patient search";

        const github = createGithubHttpClient(
            respondWith({
                data: {
                    repo0: { pullRequest: hit },
                },
            }),
        );

        const pullRequests = await github.searchPullRequests("token", {
            query: "https://app.graphite.com/github/pr/latomate/medical-web/329/feat-add-invoice-badge-in-patient-search-CU-869e61rq2",
            repositories: [],
        });

        expect(pullRequests.map((pullRequest) => pullRequest.key)).toEqual(["latomate/medical-web#329"]);
    });

    it("looks up bare PR numbers across selected repositories", async () => {
        const hit = pullRequestNode("latomate/medical-web", 196);
        hit.title = "feat(medication): ajouter une mention libre";
        hit.state = "MERGED";

        const github = createGithubHttpClient(
            respondWith({
                data: {
                    repo0: { pullRequest: hit },
                    repo1: { pullRequest: null },
                },
            }),
        );

        const pullRequests = await github.searchPullRequests("token", {
            query: "#196",
            repositories: ["latomate/medical-web", "latomate/medical-service"],
        });

        expect(pullRequests.map((pullRequest) => pullRequest.key)).toEqual(["latomate/medical-web#196"]);
        expect(pullRequests[0]?.state).toBe("merged");
    });

    it("keeps only title or head-branch substring matches, newest first", async () => {
        const titleHit = pullRequestNode("acme/api", 1);
        titleHit.title = "feat(vsm): add import";
        titleHit.headRefName = "feature/other";
        titleHit.updatedAt = "2026-07-01T00:00:00.000Z";

        const branchHit = pullRequestNode("acme/api", 2);
        branchHit.title = "unrelated title";
        branchHit.headRefName = "feature/vsm-import";
        branchHit.updatedAt = "2026-07-20T00:00:00.000Z";

        const miss = pullRequestNode("acme/api", 3);
        miss.title = "docs: readme";
        miss.headRefName = "docs/readme";
        miss.updatedAt = "2026-07-25T00:00:00.000Z";

        const github = createGithubHttpClient(
            respondWith({
                data: {
                    search: {
                        nodes: [titleHit, branchHit, miss],
                    },
                },
            }),
        );

        const pullRequests = await github.searchPullRequests("token", {
            query: "vsm",
            repositories: ["acme/api"],
        });

        expect(pullRequests.map((pullRequest) => pullRequest.key)).toEqual(["acme/api#2", "acme/api#1"]);
    });
});

describe("listRelatedPullRequests", () => {
    it("returns open and merged siblings that match head and base refs via search", async () => {
        const matching = pullRequestNode("acme/web", 2);
        matching.headRefName = "feature/foo";
        matching.baseRefName = "main";
        matching.updatedAt = "2026-07-20T00:00:00.000Z";

        const wrongBranch = pullRequestNode("acme/web", 3);
        wrongBranch.headRefName = "other";
        wrongBranch.baseRefName = "main";

        const staleMerged = pullRequestNode("acme/docs", 115);
        staleMerged.headRefName = "feature/foo";
        staleMerged.baseRefName = "main";
        staleMerged.state = "MERGED";
        staleMerged.updatedAt = "2024-06-19T00:00:00.000Z";

        const github = createGithubHttpClient(
            respondWith({
                data: {
                    search: {
                        nodes: [matching, wrongBranch, staleMerged],
                    },
                },
            }),
        );

        const pullRequests = await github.listRelatedPullRequests("token", {
            repositories: ["acme/web", "acme/docs"],
            headRefName: "feature/foo",
            baseRefName: "main",
        });

        expect(pullRequests.map((pullRequest) => pullRequest.key)).toEqual(["acme/web#2", "acme/docs#115"]);
    });

    it("keeps successful batches when a later batch gets a gateway error", async () => {
        let calls = 0;
        const matching = pullRequestNode("acme/web", 2);
        matching.headRefName = "feature/foo";
        matching.baseRefName = "main";
        matching.updatedAt = "2026-07-20T00:00:00.000Z";

        const github = createGithubHttpClient(async () => {
            calls += 1;
            if (calls === 1) {
                return new Response(
                    JSON.stringify({
                        data: {
                            search: {
                                nodes: [matching],
                            },
                        },
                    }),
                    { status: 200, headers: { "content-type": "application/json" } },
                );
            }

            return new Response("bad gateway", { status: 502 });
        });

        const pullRequests = await github.listRelatedPullRequests("token", {
            repositories: [
                "acme/web",
                "acme/a",
                "acme/b",
                "acme/c",
                "acme/d",
                "acme/e",
                "acme/f",
                "acme/g",
                "acme/h",
                "acme/i",
                "acme/j",
            ],
            headRefName: "feature/foo",
            baseRefName: "main",
        });

        expect(pullRequests.map((pullRequest) => pullRequest.key)).toEqual(["acme/web#2"]);
        expect(calls).toBeGreaterThan(1);
    });
});

describe("getPullRequestFileDiff", () => {
    it("reads the head side via refs/pull/N/head so fork PR commits resolve", async () => {
        const requests: Array<string> = [];
        const github = createGithubHttpClient(async (input, init) => {
            const url = String(input);
            requests.push(url);

            if (init?.method === "POST" || url.includes("/graphql")) {
                return new Response(
                    JSON.stringify({
                        data: {
                            repository: {
                                pullRequest: { baseRefOid: "baseoid", headRefOid: "headoid" },
                            },
                        },
                    }),
                    { status: 200, headers: { "content-type": "application/json" } },
                );
            }

            if (url.includes("ref=headoid")) {
                return new Response("{}", { status: 404 });
            }

            if (url.includes(`ref=${encodeURIComponent("refs/pull/278/head")}`)) {
                return new Response(
                    JSON.stringify({
                        type: "file",
                        encoding: "base64",
                        size: 6,
                        content: btoa("a\nb\nc\n"),
                    }),
                    { status: 200, headers: { "content-type": "application/json" } },
                );
            }

            if (url.includes("ref=baseoid")) {
                return new Response("{}", { status: 404 });
            }

            throw new Error(`unexpected request: ${url}`);
        });

        const diff = await github.getPullRequestFileDiff(
            "token",
            "latomate/medical-web",
            278,
            "app/features/Prescriptions/Prescriptions.tsx",
        );

        expect(requests.some((url) => url.includes(encodeURIComponent("refs/pull/278/head")))).toBe(true);
        expect(diff.stub).toBeNull();
        expect(diff.lines.some((line) => line.kind === "add" && line.text === "a")).toBe(true);
        expect(diff.lines.filter((line) => line.kind === "add")).toHaveLength(3);
    });

    it("percent-encodes dots in content paths so the same-origin proxy is not stolen by Vite", async () => {
        const requests: Array<string> = [];
        const github = createGithubHttpClient(
            async (input, init) => {
                const url = String(input);
                requests.push(url);

                if (init?.method === "POST" || url.includes("/graphql")) {
                    return new Response(
                        JSON.stringify({
                            data: {
                                repository: {
                                    pullRequest: { baseRefOid: "baseoid", headRefOid: "headoid" },
                                },
                            },
                        }),
                        { status: 200, headers: { "content-type": "application/json" } },
                    );
                }

                if (url.includes("useAutoInsRetrieval%2Ets") && url.includes("ref=baseoid")) {
                    return new Response("{}", { status: 404 });
                }

                if (url.includes("useAutoInsRetrieval%2Ets")) {
                    return new Response(
                        JSON.stringify({
                            type: "file",
                            encoding: "base64",
                            size: 4,
                            content: btoa("ok\n"),
                        }),
                        { status: 200, headers: { "content-type": "application/json" } },
                    );
                }

                throw new Error(`unexpected request: ${url}`);
            },
            { restBaseUrl: "/api/github" },
        );

        const diff = await github.getPullRequestFileDiff(
            "token",
            "latomate/medical-web",
            278,
            "app/features/Messaging/hooks/useAutoInsRetrieval.ts",
        );

        expect(requests.some((url) => /useAutoInsRetrieval\.ts(?:\?|$)/.test(url))).toBe(false);
        expect(requests.some((url) => url.includes("useAutoInsRetrieval%2Ets"))).toBe(true);
        expect(diff.lines.some((line) => line.kind === "add" && line.text === "ok")).toBe(true);
    });

    it("reads the old side at the merge base, not the moved base branch tip", async () => {
        const file = (text: string) =>
            Response.json({ type: "file", encoding: "base64", size: text.length, content: btoa(text) });
        const github = createGithubHttpClient(async (input) => {
            const url = String(input);
            if (url.includes("/graphql")) {
                return Response.json({
                    data: { repository: { pullRequest: { baseRefOid: "maintip", headRefOid: "headoid" } } },
                });
            }
            if (url.includes("/compare/maintip...headoid")) {
                return Response.json({ merge_base_commit: { sha: "forkpoint" } });
            }
            if (url.includes("ref=forkpoint")) {
                return file("tag: 622\n");
            }
            if (url.includes("ref=maintip")) {
                return file("tag: 634\n");
            }
            return file("tag: 622\nadded\n");
        });

        const diff = await github.getPullRequestFileDiff("token", "acme/api", 26, "kustomization.yaml");

        expect(diff.lines.filter((line) => line.kind === "add" || line.kind === "del")).toEqual([
            { kind: "add", text: "added", oldNumber: null, newNumber: 2 },
        ]);
    });
});

describe("resolveReviewRequestPayload", () => {
    const current = {
        users: [{ login: "hubot" }],
        teams: [{ name: "Justice League", slug: "justice-league" }],
    };

    it("routes pending users and teams to the correct REST fields", () => {
        expect(resolveReviewRequestPayload(["hubot", "Justice League"], current)).toEqual({
            all: { reviewers: ["hubot"], team_reviewers: ["justice-league"] },
            pending: { reviewers: ["hubot"], team_reviewers: ["justice-league"] },
        });
    });

    it("treats unknown identifiers as user logins when re-requesting after a review", () => {
        expect(resolveReviewRequestPayload(["mona"], current, { treatUnknownAsUserLogins: true })).toEqual({
            all: { reviewers: ["mona"], team_reviewers: [] },
            pending: { reviewers: [], team_reviewers: [] },
        });
    });
});

describe("REST validation errors", () => {
    it("surfaces GitHub validation details on 422 instead of a generic search message", async () => {
        const github = createGithubHttpClient(
            async () =>
                new Response(
                    JSON.stringify({
                        message: "Validation Failed",
                        errors: [{ message: "Line could not be resolved" }],
                    }),
                    { status: 422, headers: { "content-type": "application/json" } },
                ),
        );

        await expect(
            github.addPendingReviewComment("token", "acme/api", 1, {
                reviewId: 1,
                headSha: "abc123",
                path: "src/foo.ts",
                line: 12,
                side: "RIGHT",
                body: "test",
            }),
        ).rejects.toMatchObject({
            message: "Validation Failed Line could not be resolved",
        });
    });

    it("surfaces string and field/code details GitHub sends without a message", async () => {
        const github = createGithubHttpClient(async () =>
            Response.json(
                {
                    message: "Validation Failed",
                    errors: [
                        "Review cannot be submitted",
                        { resource: "PullRequestReview", field: "body", code: "missing_field" },
                    ],
                },
                { status: 422 },
            ),
        );

        await expect(
            github.submitPendingReview("token", "acme/api", 1, 42, "request-changes", ""),
        ).rejects.toMatchObject({ message: "Validation Failed Review cannot be submitted body missing field" });
    });

    it("rewrites bare Unprocessable Entity into actionable guidance", async () => {
        const github = createGithubHttpClient(
            async () =>
                new Response(JSON.stringify({ message: "Unprocessable Entity" }), {
                    status: 422,
                    headers: { "content-type": "application/json" },
                }),
        );

        await expect(
            github.addPendingReviewComment("token", "acme/api", 1, {
                reviewId: 1,
                headSha: "abc123",
                path: "src/foo.ts",
                line: 12,
                side: "RIGHT",
                body: "test",
            }),
        ).rejects.toMatchObject({
            message: expect.stringContaining("outside the reviewable diff"),
        });
    });
});

describe("commentable lines", () => {
    it("attaches GitHub's patch hunk ranges to the file list", async () => {
        const github = createGithubHttpClient(async (input) => {
            const url = String(input);
            if (url.endsWith("/graphql")) {
                return Response.json({
                    data: {
                        repository: {
                            pullRequest: {
                                files: {
                                    nodes: [
                                        { path: "a.yaml", additions: 1, deletions: 0, changeType: "MODIFIED" },
                                        { path: "huge.json", additions: 9000, deletions: 0, changeType: "ADDED" },
                                    ],
                                    pageInfo: { hasNextPage: false, endCursor: null },
                                },
                            },
                        },
                    },
                });
            }
            expect(url).toBe("https://api.github.com/repos/acme/api/pulls/1/files?per_page=100");
            return Response.json([{ filename: "a.yaml", patch: "@@ -6,6 +6,7 @@\n+  - b" }, { filename: "huge.json" }]);
        });

        const files = await github.listPullRequestFiles("token", "acme/api", 1);

        expect(files.map((file) => [file.path, file.commentableLines, file.patch])).toEqual([
            ["a.yaml", { left: [[6, 11]], right: [[6, 12]] }, "@@ -6,6 +6,7 @@\n+  - b"],
            ["huge.json", undefined, undefined],
        ]);
    });

    it("explains a thread GitHub silently refused", async () => {
        const github = createGithubHttpClient(async () =>
            Response.json({ data: { addPullRequestReviewThread: { thread: null } } }),
        );

        await expect(
            github.addPullRequestReviewThread("token", {
                pullRequestNodeId: "PR_1",
                pullRequestReviewNodeId: "PRR_1",
                path: "a.yaml",
                line: 1,
                side: "RIGHT",
                body: "test",
            }),
        ).rejects.toMatchObject({ message: expect.stringContaining("outside the pull request's diff") });
    });
});

describe("pending review comments", () => {
    function threadNode(
        databaseIds: Array<number>,
        place: {
            line: number | null;
            originalLine: number;
            side: "LEFT" | "RIGHT";
            startLine?: number;
            outdated?: boolean;
        },
    ) {
        return {
            id: `T${databaseIds[0]}`,
            isResolved: false,
            isOutdated: place.outdated ?? false,
            path: "a.ts",
            subjectType: "LINE",
            startLine: place.startLine ?? null,
            startDiffSide: place.startLine ? place.side : null,
            line: place.line,
            originalLine: place.originalLine,
            diffSide: place.side,
            comments: {
                nodes: databaseIds.map((databaseId) => ({
                    id: `C${databaseId}`,
                    databaseId,
                    url: "u",
                    body: "b",
                    createdAt: "2026-01-01T00:00:00Z",
                    author: { login: "hubot", avatarUrl: null },
                    reactionGroups: [],
                })),
            },
        };
    }

    it("places comments from their threads, since the review-scoped REST rows carry no line", async () => {
        const github = createGithubHttpClient(async (input) => {
            const url = String(input);
            if (url.includes("/graphql")) {
                return Response.json({
                    data: {
                        repository: {
                            pullRequest: {
                                reviewThreads: {
                                    nodes: [
                                        threadNode([1], { line: 9, originalLine: 9, side: "RIGHT", startLine: 5 }),
                                        threadNode([50, 2], { line: 9, originalLine: 9, side: "RIGHT" }),
                                        threadNode([3], { line: null, originalLine: 4, side: "LEFT", outdated: true }),
                                    ],
                                    pageInfo: { hasNextPage: false, endCursor: null },
                                },
                            },
                        },
                    },
                });
            }
            // GitHub's real shape: position fields only, no line/side/start_line.
            const row = (id: number) => ({ id, node_id: `N${id}`, path: "a.ts", position: 7, body: `c${id}` });
            if (!url.includes("page=2")) {
                return Response.json([row(1), row(2)], { headers: { link: `<${url}&page=2>; rel="next"` } });
            }
            return Response.json([row(3)]);
        });

        const comments = await github.listPendingReviewComments("token", "acme/api", 1, 42);

        expect(comments).toEqual([
            {
                id: 1,
                nodeId: "N1",
                path: "a.ts",
                line: 9,
                side: "RIGHT",
                startLine: 5,
                startSide: "RIGHT",
                body: "c1",
                outdated: false,
            },
            {
                id: 3,
                nodeId: "N3",
                path: "a.ts",
                line: 4,
                side: "LEFT",
                startLine: null,
                startSide: null,
                body: "c3",
                outdated: true,
            },
        ]);
    });

    it("finds the viewer's pending review past the first page of reviews", async () => {
        const github = createGithubHttpClient(async (input) => {
            const url = String(input);
            if (!url.includes("page=2")) {
                return Response.json(
                    [{ id: 1, node_id: "R1", user: { login: "hubot" }, state: "PENDING", body: "", commit_id: "a" }],
                    { headers: { link: `<${url}&page=2>; rel="next"` } },
                );
            }
            return Response.json([
                { id: 2, node_id: "R2", user: { login: "quentin" }, state: "PENDING", body: "b", commit_id: "c" },
            ]);
        });

        await expect(github.getViewerPendingReview("token", "acme/api", 1, "quentin")).resolves.toEqual({
            reviewId: 2,
            reviewNodeId: "R2",
            body: "b",
            commitId: "c",
        });
    });

    it("deletes the pending review, and treats one already gone as deleted", async () => {
        const requests: Array<{ url: string; method: string | undefined }> = [];
        const statuses = [204, 404];
        const github = createGithubHttpClient(async (input, init) => {
            requests.push({ url: String(input), method: init?.method });
            return new Response(null, { status: statuses.shift() });
        });

        await github.deletePendingReview("token", "acme/api", 1, 42);
        await github.deletePendingReview("token", "acme/api", 1, 42);

        expect(requests).toEqual([
            { url: "https://api.github.com/repos/acme/api/pulls/1/reviews/42", method: "DELETE" },
            { url: "https://api.github.com/repos/acme/api/pulls/1/reviews/42", method: "DELETE" },
        ]);
    });

    it("edits and deletes pending comments by GraphQL node id", async () => {
        const requests: Array<{ query: string; variables: Record<string, unknown> }> = [];
        const github = createGithubHttpClient(async (_input, init) => {
            requests.push(JSON.parse(String(init?.body)) as (typeof requests)[number]);
            return new Response(JSON.stringify({ data: {} }), {
                status: 200,
                headers: { "content-type": "application/json" },
            });
        });

        await github.updatePendingReviewComment("token", "PRRC_pending", "Updated");
        await github.deletePendingReviewComment("token", "PRRC_pending");

        expect(requests[0]?.query).toContain("updatePullRequestReviewComment");
        expect(requests[0]?.variables).toEqual({
            pullRequestReviewCommentId: "PRRC_pending",
            body: "Updated",
        });
        expect(requests[1]?.query).toContain("deletePullRequestReviewComment");
        expect(requests[1]?.variables).toEqual({
            pullRequestReviewCommentId: "PRRC_pending",
        });
    });
});

describe("addPullRequestReviewThread", () => {
    it("publishes a single comment as a submitted COMMENT review", async () => {
        const requests: Array<{ query: string; variables: Record<string, unknown> }> = [];
        const github = createGithubHttpClient(async (_input, init) => {
            requests.push(JSON.parse(String(init?.body)) as (typeof requests)[number]);
            return new Response(
                JSON.stringify({
                    data: {
                        addPullRequestReview: {
                            pullRequestReview: {
                                id: "PRR_1",
                                comments: { nodes: [{ id: "PRRC_1", databaseId: 99 }] },
                            },
                        },
                    },
                }),
                { status: 200, headers: { "content-type": "application/json" } },
            );
        });

        const result = await github.addPullRequestReviewThread("token", {
            pullRequestNodeId: "PR_1",
            body: "ship it",
            path: "src/a.ts",
            line: 10,
            side: "RIGHT",
        });

        expect(requests[0]?.query).toContain("EasyReviewPublishSingleComment");
        expect(requests[0]?.query).toContain("addPullRequestReview");
        expect(requests[0]?.variables).toEqual({
            input: {
                pullRequestId: "PR_1",
                event: "COMMENT",
                threads: [{ path: "src/a.ts", line: 10, side: "RIGHT", body: "ship it" }],
            },
        });
        expect(result).toEqual({ commentId: 99, commentNodeId: "PRRC_1" });
    });

    it("attaches a thread to an existing pending review", async () => {
        const requests: Array<{ query: string; variables: Record<string, unknown> }> = [];
        const github = createGithubHttpClient(async (_input, init) => {
            requests.push(JSON.parse(String(init?.body)) as (typeof requests)[number]);
            return new Response(
                JSON.stringify({
                    data: {
                        addPullRequestReviewThread: {
                            thread: {
                                comments: { nodes: [{ id: "PRRC_pending", databaseId: 7 }] },
                            },
                        },
                    },
                }),
                { status: 200, headers: { "content-type": "application/json" } },
            );
        });

        const result = await github.addPullRequestReviewThread("token", {
            pullRequestNodeId: "PR_1",
            pullRequestReviewNodeId: "PRR_pending",
            body: "staged",
            path: "src/a.ts",
            line: 10,
            side: "RIGHT",
            startLine: 10,
            startSide: "RIGHT",
        });

        expect(requests[0]?.query).toContain("EasyReviewAddReviewThread");
        expect(requests[0]?.variables).toEqual({
            input: {
                pullRequestId: "PR_1",
                pullRequestReviewId: "PRR_pending",
                body: "staged",
                path: "src/a.ts",
                line: 10,
                side: "RIGHT",
            },
        });
        expect(result).toEqual({ commentId: 7, commentNodeId: "PRRC_pending" });
    });

    it("sends a multi-line range on every comment path", async () => {
        const bodies: Array<Record<string, unknown>> = [];
        const github = createGithubHttpClient(async (_input, init) => {
            bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
            return Response.json({
                id: 1,
                data: {
                    addPullRequestReview: {
                        pullRequestReview: { id: "PRR_1", comments: { nodes: [{ id: "C", databaseId: 1 }] } },
                    },
                    addPullRequestReviewThread: { thread: { comments: { nodes: [{ id: "C", databaseId: 1 }] } } },
                },
            });
        });
        const range = { path: "a.ts", line: 9, side: "RIGHT" as const, startLine: 5, startSide: "RIGHT" as const };

        await github.addPullRequestReviewThread("token", { pullRequestNodeId: "PR_1", body: "x", ...range });
        await github.addPullRequestReviewThread("token", {
            pullRequestNodeId: "PR_1",
            pullRequestReviewNodeId: "PRR_1",
            body: "x",
            ...range,
        });
        await github.addPendingReviewComment("token", "acme/api", 1, {
            reviewId: 1,
            headSha: "s",
            body: "x",
            ...range,
        });
        await github.submitReview("token", {
            repository: "acme/api",
            number: 1,
            headSha: "s",
            event: "comment",
            body: "",
            comments: [{ ...range, body: "x" }],
        });

        const graphqlInput = (index: number) => (bodies[index]!.variables as { input: Record<string, unknown> }).input;
        expect((graphqlInput(0).threads as Array<unknown>)[0]).toMatchObject({ startLine: 5, startSide: "RIGHT" });
        expect(graphqlInput(1)).toMatchObject({ startLine: 5, startSide: "RIGHT" });
        expect(bodies[2]).toMatchObject({ start_line: 5, start_side: "RIGHT" });
        expect((bodies[3]!.comments as Array<unknown>)[0]).toMatchObject({ start_line: 5, start_side: "RIGHT" });
    });
});

describe("listReviewThreads", () => {
    it("reads the subject type, original line and range start side", async () => {
        const github = createGithubHttpClient(async () =>
            Response.json({
                data: {
                    repository: {
                        pullRequest: {
                            reviewThreads: {
                                nodes: [
                                    {
                                        id: "T1",
                                        isResolved: false,
                                        isOutdated: true,
                                        path: "a.ts",
                                        subjectType: "FILE",
                                        startLine: null,
                                        startDiffSide: null,
                                        line: null,
                                        originalLine: 3,
                                        diffSide: "RIGHT",
                                        comments: {
                                            nodes: [
                                                {
                                                    id: "C1",
                                                    databaseId: 1,
                                                    url: "u",
                                                    body: "b",
                                                    createdAt: "2026-01-01T00:00:00Z",
                                                    author: { login: "hubot", avatarUrl: null },
                                                    reactionGroups: [],
                                                },
                                            ],
                                        },
                                    },
                                ],
                                pageInfo: { hasNextPage: false, endCursor: null },
                            },
                        },
                    },
                },
            }),
        );

        const [thread] = await github.listReviewThreads("token", "acme/api", 1);

        expect(thread).toMatchObject({ subjectType: "file", originalLine: 3, startSide: null, line: null });
    });
});

describe("updateReviewComment", () => {
    it("edits a review comment by GraphQL node id", async () => {
        const requests: Array<{ query: string; variables: Record<string, unknown> }> = [];
        const github = createGithubHttpClient(async (_input, init) => {
            requests.push(JSON.parse(String(init?.body)) as (typeof requests)[number]);
            return new Response(
                JSON.stringify({
                    data: {
                        updatePullRequestReviewComment: {
                            pullRequestReviewComment: {
                                id: "PRRC_1",
                                databaseId: 42,
                                url: "https://github.com/acme/api/pull/1#discussion_r42",
                                body: "Updated",
                                bodyHTML: "<p>Updated</p>",
                                createdAt: "2026-09-03T00:00:00.000Z",
                                author: { login: "quentin", avatarUrl: null },
                                reactionGroups: [],
                            },
                        },
                    },
                }),
                { status: 200, headers: { "content-type": "application/json" } },
            );
        });

        const result = await github.updateReviewComment("token", "acme/api", "PRRC_1", "Updated");

        expect(requests[0]?.query).toContain("EasyReviewUpdateReviewComment");
        expect(requests[0]?.variables).toEqual({
            pullRequestReviewCommentId: "PRRC_1",
            body: "Updated",
        });
        expect(result).toMatchObject({
            id: "PRRC_1",
            databaseId: 42,
            body: "Updated",
            author: "quentin",
        });
    });
});

describe("section searches over a long allowlist", () => {
    const repositories = Array.from({ length: 12 }, (_, index) => `latomate/medical-service-${index}`);

    function recordingFetch(respond: (body: { query: string; variables: Record<string, unknown> }) => unknown) {
        const requests: Array<{ query: string; variables: Record<string, unknown> }> = [];
        const fetchImpl = (async (_url: string, init: RequestInit) => {
            const body = JSON.parse(String(init.body)) as { query: string; variables: Record<string, unknown> };
            requests.push(body);
            return new Response(JSON.stringify({ data: respond(body) }), { status: 200 });
        }) as unknown as typeof fetch;
        return { requests, fetchImpl };
    }

    it("sends every repository batch of a section search as one request", async () => {
        const { requests, fetchImpl } = recordingFetch((body) =>
            Object.fromEntries(
                Object.keys(body.variables)
                    .filter((name) => name.startsWith("q"))
                    .map((_, index) => [
                        `b${index}`,
                        {
                            issueCount: 1,
                            pageInfo: { hasNextPage: false, endCursor: null },
                            nodes: [pullRequestNode(repositories[index]!, index + 1)],
                        },
                    ]),
            ),
        );
        const github = createGithubHttpClient(fetchImpl);

        const page = await github.fetchSectionPullRequests("token", {
            query: "is:pr is:open review-requested:quentin",
            repositories,
            limit: 10,
        });

        expect(requests).toHaveLength(1);
        expect(requests[0]!.query).toContain("query EasyReviewSectionPullRequestsBatched");
        const batches = Object.keys(requests[0]!.variables).filter((name) => name.startsWith("q")).length;
        expect(batches).toBeGreaterThan(1);
        expect(page.totalCount).toBe(batches);
        expect(page.pullRequests).toHaveLength(batches);
    });

    it("searches every repository in one request when asked to ignore the allowlist", async () => {
        const { requests, fetchImpl } = recordingFetch(() => ({
            search: { issueCount: 0, pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
        }));
        const github = createGithubHttpClient(fetchImpl);

        await github.fetchSectionPullRequests("token", {
            query: "is:pr author:quentin is:open",
            repositories,
            allRepositories: true,
            limit: 39,
        });

        expect(requests).toHaveLength(1);
        expect(requests[0]!.variables.query).toBe("is:pr author:quentin is:open sort:updated-desc");
    });

    it("counts several sections over every repository batch in one request", async () => {
        const { requests, fetchImpl } = recordingFetch((body) =>
            Object.fromEntries(Object.keys(body.variables).map((name) => [`c${name.slice(1)}`, { issueCount: 2 }])),
        );
        const github = createGithubHttpClient(fetchImpl);

        const counts = await github.countPullRequestsByQuery("token", {
            queries: ["is:pr is:open draft:true author:quentin", "is:pr is:merged merged:>2026-11-06"],
            repositories,
        });

        expect(requests).toHaveLength(1);
        const searches = Object.keys(requests[0]!.variables).length;
        expect(searches).toBeGreaterThan(2);
        expect(counts["is:pr is:open draft:true author:quentin"]! + counts["is:pr is:merged merged:>2026-11-06"]!).toBe(
            searches * 2,
        );
    });
});

describe("GitHub stacks", () => {
    function recording(body: unknown, status = 200) {
        const requests: Array<{ url: string; init: RequestInit }> = [];
        const fetchImpl = (async (url: string, init: RequestInit) => {
            requests.push({ url, init });
            return new Response(JSON.stringify(body), { status });
        }) as unknown as typeof fetch;
        return { requests, github: createGithubHttpClient(fetchImpl) };
    }

    it("reads the open pull requests below and their stack membership", async () => {
        const { requests, github } = recording({
            data: {
                repository: {
                    pullRequest: { isCrossRepository: false },
                    pullRequests: {
                        nodes: [
                            {
                                number: 677,
                                title: "List DMP documents",
                                url: "https://github.com/acme/api/pull/677",
                                isDraft: false,
                                isCrossRepository: false,
                                headRefName: "feat/list",
                                baseRefName: "main",
                                author: { login: "qlaffont" },
                                stackEntry: { position: 2 },
                                stack: { number: 4, size: 2 },
                            },
                        ],
                    },
                },
            },
        });

        const lookup = await github.findPullRequestsBelow("token", "acme/api", 682, "feat/list");

        expect(JSON.parse(String(requests[0]!.init.body)).variables).toEqual({
            owner: "acme",
            name: "api",
            number: 682,
            base: "feat/list",
        });
        expect(lookup).toEqual({
            currentIsCrossRepository: false,
            candidates: [
                expect.objectContaining({
                    number: 677,
                    author: "qlaffont",
                    stack: { number: 4, size: 2, position: 2 },
                }),
            ],
        });
    });

    it("creates a stack bottom to top on the Stacks API version", async () => {
        const { requests, github } = recording({ number: 5 }, 201);

        await github.createPullRequestStack("token", "acme/api", [677, 682]);

        expect(requests[0]!.url).toBe("https://api.github.com/repos/acme/api/stacks");
        expect(requests[0]!.init.method).toBe("POST");
        expect(JSON.parse(String(requests[0]!.init.body))).toEqual({ pull_requests: [677, 682] });
        expect((requests[0]!.init.headers as Record<string, string>)["x-github-api-version"]).toBe("2026-03-10");
    });

    it("appends on top of an existing stack", async () => {
        const { requests, github } = recording({ number: 4 });

        await github.addPullRequestsToStack("token", "acme/api", 4, [682]);

        expect(requests[0]!.url).toBe("https://api.github.com/repos/acme/api/stacks/4/add");
        expect(JSON.parse(String(requests[0]!.init.body))).toEqual({ pull_requests: [682] });
    });
});

import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("#/lib/github/auth-cookies.server.ts", () => ({
    ensureGithubAccessToken: async () => "gh-token",
    forceRefreshGithubAccessToken: async () => undefined,
}));

import { proxyGithubRequest } from "#/lib/github/proxy.server.ts";

afterEach(() => {
    vi.unstubAllGlobals();
});

describe("proxyGithubRequest", () => {
    it("forwards only the headers GitHub needs, not the host's own", async () => {
        const fetchMock = vi.fn(async () => Response.json({ id: 1 }, { status: 201 }));
        vi.stubGlobal("fetch", fetchMock);

        await proxyGithubRequest(
            new Request("https://review.example.com/api/github/repos/acme/web/issues/1/comments", {
                method: "POST",
                headers: {
                    accept: "application/vnd.github+json",
                    "content-type": "application/json",
                    cookie: "easy-review-gh-token=secret",
                    "x-vercel-oidc-token": "a".repeat(2000),
                    "x-forwarded-for": "1.2.3.4",
                },
                body: JSON.stringify({ body: "hi" }),
            }),
            "/repos/acme/web/issues/1/comments",
        );

        const headers = (fetchMock.mock.calls[0] as unknown as [URL, RequestInit])[1].headers as Headers;
        expect([...headers.keys()].sort()).toEqual(["accept", "authorization", "content-type", "user-agent"]);
        expect(headers.get("authorization")).toBe("Bearer gh-token");
    });
});

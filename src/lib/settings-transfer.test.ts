import { beforeEach, describe, expect, it, vi } from "vitest";

import { getDiffPreferences, importDiffPreferences } from "#/lib/diff-preferences.ts";
import { getInboxPreferences, importInboxPreferences } from "#/lib/inbox-preferences.ts";
import { createEasyReviewSession } from "#/lib/session/session.ts";
import { createFakeGithub } from "#/lib/session/testing/fake-github.ts";
import { createMemoryStore } from "#/lib/session/testing/memory-store.ts";
import { createTestQueryClient } from "#/lib/session/testing/test-query-client.ts";
import { applySettings, parseSettings, serializeSettings } from "#/lib/settings-transfer.ts";
import { getStackPreferences, importStackPreferences } from "#/lib/stack-preferences.ts";

function newBrowser() {
    importInboxPreferences({ openInEasyReview: false });
    importDiffPreferences({ layout: "split", fileListWidth: 256 });
    importStackPreferences({ enabled: false });
    return createEasyReviewSession({
        github: createFakeGithub(),
        queryClient: createTestQueryClient(),
        store: createMemoryStore(),
    });
}

describe("settings transfer", () => {
    const setTheme = vi.fn();

    beforeEach(() => {
        setTheme.mockClear();
    });

    it("restores every setting in another browser", async () => {
        const source = newBrowser();
        await source.setSectionLabel("approved", "Ship it");
        await source.setSelectedRepositories(["acme/api", "quentin/easy-review"]);
        importInboxPreferences({ openInEasyReview: true });
        importDiffPreferences({ layout: "unified", fileListWidth: 300 });
        importStackPreferences({ enabled: true });
        const text = serializeSettings(source, "matrix");

        const target = newBrowser();
        await applySettings(parseSettings(text), target, setTheme);

        expect(target.getSectionLayout()).toEqual(source.getSectionLayout());
        expect(target.state.state.repos.selected).toEqual(["acme/api", "quentin/easy-review"]);
        expect(getInboxPreferences().openInEasyReview).toBe(true);
        expect(getDiffPreferences()).toMatchObject({ layout: "unified", fileListWidth: 300 });
        expect(getStackPreferences().enabled).toBe(true);
        expect(setTheme).toHaveBeenCalledWith("matrix");
    });

    it.each(["hello", "null", "[]", '{"version":2,"sectionLayout":[]}'])("refuses other clipboard text: %s", (text) => {
        expect(() => parseSettings(text)).toThrow("The clipboard does not contain Easy Review settings.");
    });

    it("changes nothing when the sections are refused", async () => {
        const settings = parseSettings(
            '{"type":"easy-review-settings","theme":"dark","inbox":{"version":99},"stackPreferences":{"enabled":true}}',
        );

        await expect(applySettings(settings, newBrowser(), setTheme)).rejects.toThrow(/Unsupported Inbox settings/);

        expect(getStackPreferences().enabled).toBe(false);
        expect(setTheme).not.toHaveBeenCalled();
    });

    it("sanitizes invalid values and keeps the current value of missing ones", async () => {
        const target = newBrowser();
        const settings = parseSettings(
            '{"type":"easy-review-settings","theme":"nope","inbox":{"version":2},"diffPreferences":{"fileListWidth":99999}}',
        );

        await applySettings(settings, target, setTheme);

        expect(getDiffPreferences()).toMatchObject({ layout: "split", fileListWidth: 520 });
        expect(setTheme).not.toHaveBeenCalled();
    });

    it("drops invalid repository names and keeps the selection when the list is missing", async () => {
        const target = newBrowser();
        const apply = (repositories: string) =>
            applySettings(
                parseSettings(`{"type":"easy-review-settings","inbox":{"version":2}${repositories}}`),
                target,
                setTheme,
            );

        await apply(',"repositories":["acme/api",42,"acme/api is:closed"]');
        expect(target.state.state.repos.selected).toEqual(["acme/api"]);

        await apply("");
        expect(target.state.state.repos.selected).toEqual(["acme/api"]);
    });
});

import type { InboxSettings } from "#/lib/session/inbox-sections.ts";
import type { EasyReviewSession } from "#/lib/session/session.ts";

import { getDiffPreferences, importDiffPreferences, type DiffPreferences } from "#/lib/diff-preferences.ts";
import { getInboxPreferences, importInboxPreferences, type InboxPreferences } from "#/lib/inbox-preferences.ts";
import { getStackPreferences, importStackPreferences, type StackPreferences } from "#/lib/stack-preferences.ts";
import { isThemeId } from "#/lib/theme.ts";

const SETTINGS_TYPE = "easy-review-settings";
/** `owner/repo`: these names end up in GitHub search queries. */
const REPOSITORY_PATTERN = /^[\w.-]+\/[\w.-]+$/;

type SettingsDocument = {
    type: typeof SETTINGS_TYPE;
    theme: string;
    repositories: Array<string>;
    inbox: InboxSettings;
    inboxPreferences: InboxPreferences;
    diffPreferences: DiffPreferences;
    stackPreferences: StackPreferences;
};

export function serializeSettings(session: EasyReviewSession, theme = "system"): string {
    return JSON.stringify(
        {
            type: SETTINGS_TYPE,
            theme,
            repositories: session.state.state.repos.selected,
            inbox: session.getInboxSettings(),
            inboxPreferences: getInboxPreferences(),
            diffPreferences: getDiffPreferences(),
            stackPreferences: getStackPreferences(),
        } satisfies SettingsDocument,
        null,
        2,
    );
}

/** Only recognizes the document; {@link applySettings} validates each part. */
export function parseSettings(text: string): Partial<SettingsDocument> {
    let document: Partial<SettingsDocument> | null = null;
    try {
        document = JSON.parse(text) as Partial<SettingsDocument> | null;
    } catch {
        // Not JSON: reported below.
    }
    if (document?.type !== SETTINGS_TYPE) {
        throw new Error("The clipboard does not contain Easy Review settings.");
    }
    return document;
}

export async function applySettings(
    settings: Partial<SettingsDocument>,
    session: EasyReviewSession,
    setTheme: (theme: string) => void,
): Promise<void> {
    // First, because it is the only part that can throw: a refused document then changes nothing.
    await session.importInboxSettings(settings.inbox);
    importInboxPreferences(settings.inboxPreferences);
    importDiffPreferences(settings.diffPreferences);
    importStackPreferences(settings.stackPreferences);
    if (settings.theme === "system" || isThemeId(settings.theme)) {
        setTheme(settings.theme);
    }
    const repositories = Array.isArray(settings.repositories)
        ? settings.repositories.filter((name) => typeof name === "string" && REPOSITORY_PATTERN.test(name))
        : session.state.state.repos.selected;
    const saved = session.setSelectedRepositories(repositories);
    // Loaded rows belong to the previous filters. Before the await, so the board does not start its own refresh too.
    void session.refreshInbox();
    await saved;
}

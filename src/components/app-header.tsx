import { ClipboardCopy, ClipboardPaste, FileDiff, Inbox, Layers, LogOut, Settings2 } from "lucide-react";
import { useTheme } from "next-themes";
import { lazy, Suspense, useState } from "react";

import { RepoPickerTrigger } from "#/components/repos/repo-picker.tsx";
import { ThemeMenuSub } from "#/components/theme-menu.tsx";
import { Button } from "#/components/ui/button.tsx";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "#/components/ui/dropdown-menu.tsx";
import { LazyChunkFallback } from "#/components/ui/loading.tsx";
import { useInboxPreferences } from "#/lib/inbox-preferences.ts";
import { useSession, useSessionState } from "#/lib/session/provider.tsx";
import { applySettings, parseSettings, serializeSettings } from "#/lib/settings-transfer.ts";
import { notifyCopied, notifyError, notifySuccess } from "#/lib/toast.ts";

const SectionLayoutEditor = lazy(() =>
    import("#/components/inbox/section-layout-editor.tsx").then((module) => ({ default: module.SectionLayoutEditor })),
);

const PrSettingsEditor = lazy(() =>
    import("#/components/pr/pr-settings-editor.tsx").then((module) => ({ default: module.PrSettingsEditor })),
);

const StackSettingsEditor = lazy(() =>
    import("#/components/stack/stack-settings-editor.tsx").then((module) => ({
        default: module.StackSettingsEditor,
    })),
);

function preloadInboxSettings() {
    void import("#/components/inbox/section-layout-editor.tsx");
}

function preloadPrSettings() {
    void import("#/components/pr/pr-settings-editor.tsx");
}

function preloadStackSettings() {
    void import("#/components/stack/stack-settings-editor.tsx");
}

export function AppHeader() {
    const session = useSession();
    const viewer = useSessionState((state) => state.auth.viewer);
    const [inboxPreferences] = useInboxPreferences();
    const { theme, setTheme } = useTheme();
    const [inboxSettingsOpen, setInboxSettingsOpen] = useState(false);
    const [prSettingsOpen, setPrSettingsOpen] = useState(false);
    const [stackSettingsOpen, setStackSettingsOpen] = useState(false);
    const showPrSettings = inboxPreferences.openInEasyReview;

    async function copySettings() {
        try {
            await navigator.clipboard.writeText(serializeSettings(session, theme));
            notifyCopied("settings to clipboard");
        } catch {
            notifyError("Could not copy to clipboard");
        }
    }

    async function pasteSettings() {
        let text: string;
        try {
            text = await navigator.clipboard.readText();
        } catch {
            notifyError("Could not read the clipboard. Allow clipboard access for this site, then try again.");
            return;
        }

        try {
            const settings = parseSettings(text);
            if (
                !window.confirm(
                    "Replace all your settings, selected repositories included, with the ones from the clipboard?",
                )
            ) {
                return;
            }
            await applySettings(settings, session, setTheme);
            notifySuccess("Settings imported");
        } catch (cause) {
            notifyError(cause instanceof Error ? cause.message : "Could not import settings.");
        }
    }

    return (
        <header className="flex h-12 items-center justify-between gap-4 bg-background px-4">
            <div className="flex items-center gap-3">
                <span className="flex items-center gap-2">
                    <span className="grid size-7 place-items-center rounded-md border border-sky-500/35 bg-sky-500/15 text-sky-700 dark:border-sky-400/40 dark:text-sky-300">
                        <Inbox className="size-3.5" aria-hidden="true" />
                    </span>
                    <span className="text-sm font-semibold tracking-tight whitespace-nowrap max-sm:sr-only">
                        Easy Review
                    </span>
                </span>
                <RepoPickerTrigger />
            </div>

            <DropdownMenu>
                <DropdownMenuTrigger asChild>
                    <Button variant="ghost" size="sm" className="gap-2 pl-1.5">
                        {viewer?.avatarUrl ? (
                            <img src={viewer.avatarUrl} alt="" className="size-5 rounded-full" />
                        ) : (
                            <span className="grid size-5 place-items-center rounded-full bg-muted text-[10px] font-semibold uppercase">
                                {viewer?.login.slice(0, 1)}
                            </span>
                        )}
                        <span className="max-sm:sr-only">{viewer?.login}</span>
                    </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-56">
                    <DropdownMenuItem
                        onSelect={() => setInboxSettingsOpen(true)}
                        onPointerEnter={preloadInboxSettings}
                        onFocus={preloadInboxSettings}
                    >
                        <Settings2 aria-hidden="true" />
                        Inbox Settings
                    </DropdownMenuItem>
                    {showPrSettings ? (
                        <DropdownMenuItem
                            onSelect={() => setPrSettingsOpen(true)}
                            onPointerEnter={preloadPrSettings}
                            onFocus={preloadPrSettings}
                        >
                            <FileDiff aria-hidden="true" />
                            PR Settings
                        </DropdownMenuItem>
                    ) : null}
                    <DropdownMenuItem
                        onSelect={() => setStackSettingsOpen(true)}
                        onPointerEnter={preloadStackSettings}
                        onFocus={preloadStackSettings}
                    >
                        <Layers aria-hidden="true" />
                        Stack Settings
                    </DropdownMenuItem>
                    <ThemeMenuSub />
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onSelect={() => void copySettings()}>
                        <ClipboardCopy aria-hidden="true" />
                        Copy all settings
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => void pasteSettings()}>
                        <ClipboardPaste aria-hidden="true" />
                        Paste all settings
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                        variant="destructive"
                        onSelect={() => {
                            void session.disconnect().then(() => notifySuccess("Signed out"));
                        }}
                    >
                        <LogOut aria-hidden="true" />
                        Sign out
                    </DropdownMenuItem>
                </DropdownMenuContent>
            </DropdownMenu>

            {inboxSettingsOpen ? (
                <Suspense fallback={<LazyChunkFallback label="Loading inbox settings…" />}>
                    <SectionLayoutEditor open={inboxSettingsOpen} onOpenChange={setInboxSettingsOpen} />
                </Suspense>
            ) : null}
            {showPrSettings && prSettingsOpen ? (
                <Suspense fallback={<LazyChunkFallback label="Loading PR settings…" />}>
                    <PrSettingsEditor open={prSettingsOpen} onOpenChange={setPrSettingsOpen} />
                </Suspense>
            ) : null}
            {stackSettingsOpen ? (
                <Suspense fallback={<LazyChunkFallback label="Loading stack settings…" />}>
                    <StackSettingsEditor open={stackSettingsOpen} onOpenChange={setStackSettingsOpen} />
                </Suspense>
            ) : null}
        </header>
    );
}

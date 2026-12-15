# Inbox

Graphite-like triage board over the selected repository allowlist.

## Sections

Default presets include **Needs your review**, **Returned to you**, **Waiting for reviewers (me)**, **Approved**, **Drafts**, and others. Classification is GitHub-derived (`src/lib/session/section-filters.ts`); filters are editable per section in **Inbox settings**.

Notable flows:

- **Needs your review** — an open, non-draft PR currently requested of you, including when the author re-requested you after you already approved or requested changes.
- **Returned to you** — your open PR has changes requested and at least one reviewer who requested them has not been re-requested (other pending reviewers don’t count). Comment reviews alone don’t return a PR.
- **Waiting for reviewers (me)** — your open PR has no active approval and is awaiting review, including after you re-request validation from a reviewer who requested changes.
- **Approved** — your open PR has at least one active approval, even while other reviewers are still requested.
- **Waiting for author** — you already reviewed someone else’s PR and there is no outstanding request of you.

## Opening a pull request

**Default:** clicking a row opens the pull request on **GitHub** in a new tab.

**In-app review:** **Inbox settings → Navigation → Open pull requests in Easy Review**. Also applies to **Enter** and the command palette action “Open selected pull request”.

**Open all in new tabs:** the external-link button in a section header opens every pull request of that section in its own tab, following the same GitHub / Easy Review setting. Rows not loaded yet are fetched first, and sections with more than 20 pull requests ask for confirmation. When Easy Review opens the pull requests and **Open next pull request in stack after review** is on, each stack opens only at its lowest layer in the section, since reviewing it opens the next layer; the confirmation then shows “up to” while stacked rows are still unloaded. Browsers allow only one tab per click by default: allow pop-ups for the site to open them all (a toast says when tabs were blocked).

**Close tab after review:** with this PR setting on, submitting a review closes the Easy Review tab if the pull request is the only page in its history. The tab waits for the submission to succeed, so a failure stays visible. A tab with other history entries stays open and follows the usual settings. Opening the next pull request in a stack takes priority over closing.

## Refresh behavior

| Trigger | Behavior |
| --- | --- |
| First paint | Cached inbox data from the browser when available |
| Tab focus / window focus | Background revalidate (respects minimum interval) |
| Tab visible, idle | Quiet revalidate about every 3 minutes |
| Manual **Refresh** | Full inbox refetch |
| After review / merge | Inbox marked stale and reloaded when returning to the board |
| Tab hidden or not focused + notifications on | One tab refetches about every 5 minutes and shares the result with the others |
| Another tab just loaded the inbox | Its data is adopted as is, without a GitHub call |
| GitHub budget under 10 % | Automatic refreshes and background sync pause until GitHub's hourly window resets; the header says until when. Manual **Refresh** still works |

### What a refresh loads

- **Returned to you**, **Waiting for reviewers (me)** and **Approved** share one search of your open pull requests across every repository, loaded in full (up to 117) and narrowed to the selected repositories locally, so their rows and counts are exact. A section whose filter you change away from your own open pull requests uses its own search again. Beyond 117 open pull requests they fall back to their own searches, whose count is then an upper bound until **Load more** reaches the end.
- A **collapsed** section without **Notify** loads only its count, when GitHub search applies its filter exactly. All such counts go out in one request. When GitHub cannot apply the filter exactly (for instance **At least one approval**), the collapsed section reads its search in pages of 10 instead of 39, enough for its count at a quarter of the cost. Opening the section loads its rows; **Open all in new tabs** loads them first too. Its rows are then also missing from the ⌘K list until it opens (typing still searches GitHub).
- Other sections load their first page. With many selected repositories, GitHub needs several searches per section (each query is capped at 256 characters); they go out as one request.

## Background notifications (optional)

**Inbox settings → Background updates → Notify when a pull request appears**

- Requires browser notification permission.
- Only while Easy Review is open in a tab the browser keeps running (no web push). One tab syncs at a time (the tab you are looking at hands that job to a background tab) and shares the result; every tab not in use then notifies.
- Notifies when a PR enters a section with **Notify** on (per section, expanded or not). Changes to a PR already in the section don't notify.
- **Notify** is on by default for Needs your review, Returned to you, and Approved.
- Sections load one page at a time. In a section with more rows than loaded, a new row only counts when the section total grew, so an old PR moving up doesn't notify.
- More than three new PRs in one sync → one summary notification.
- Easy Review plays its own four-note chime on top of whatever sound the OS or browser adds, so you can tell it apart from other apps. It plays once per PR across open tabs, and only from a tab you have clicked or typed in since it loaded: browsers block sound before that.
- On the Inbox page, the favicon also gets a red dot until you come back to the tab. The dot does not need browser notification permission, but it does need the main switch on, since that is what runs the background refresh.

The main switch is stored in `localStorage` (`easy-review:inbox-prefs:v1`). **Notify** is part of the section layout, so it is included in Export / Import and restored by Reset.

## Move settings to another browser

**Account menu → Copy all settings** puts the selected repositories, Inbox sections and preferences, PR settings, Stack settings and theme on the clipboard as JSON. **Paste all settings**, in the other browser, replaces them after a confirmation. Desktop notifications still need that browser's permission. Review drafts, viewed files and queued auto-merges are work in progress, not settings, and stay behind. **Export / Import** in Inbox settings handles the sections alone, as a file.

## Keyboard

On the inbox: **↑/↓** move selection, **Enter** open (GitHub or Easy Review per setting), **⌘K** command palette.

## Measuring GitHub cost

To see what the Inbox really spends, open the browser console on Easy Review:

```js
easyReviewGithubCost.start()   // measure GraphQL queries from now on (this tab)
// click Refresh, open sections, …
easyReviewGithubCost.report()  // points and calls per operation, plus the total
easyReviewGithubCost.stop()
```

While on, each GraphQL query also asks GitHub for its own `rateLimit { cost }`, which costs nothing. The setting survives reloads until `stop()`.

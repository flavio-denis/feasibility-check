# UI and UX audit: issues, results table design and fix plan

Audit date: 2026-12-01. Branch at audit time: `feas-007-dm-stores-browseros-default` (commit `aca2589`).
Status: **U1-U27 fixed on 2026-12-01, not committed.** Section 5 was settled as: 1A (table on screen, one line per page in the copied report), 2A (four states), 3A (page cards kept as folded evidence), 4C (everything). 5A is still open: no live check has been run, so the "Your turn" card (U11) and the running screen are verified from code only. The flags in section 6 were not touched.

## How to use this file

- Work through section 4 (fix plan) in order. Each step names the issue IDs it closes; the details for each ID are in section 1.
- Line numbers refer to commit `aca2589`. They will drift as you edit, so search for the quoted text when a line no longer matches.
- Scope is the UI, its wording and the report layout. Do not change the SOP rules, `prompt.md`, or how verdicts are decided. Items outside scope are listed in section 6 as flags only.
- Starting a new check uses the owner's Claude plan and drives a real browser. Ask before starting one. Use the saved runs in `runs/` (open them from the History screen) to see finished results.
- Do not commit unless asked.

## What was checked, and what was not

Checked in a real browser at 1512px wide, at 390px wide, and in light and dark theme:
New check form (empty, validation errors, name suggestion), History (filters, search, empty result), finished runs for Feasible, Not feasible, Needs CSM, Manual check needed and Incomplete, the setup popover, the screenshot viewer, and the copied report text.

Not seen live (read from code only): the running-check screen, the "Your turn" cards, and toasts. The Incomplete run was read as text, not screenshotted. Issues U11, U15, U24 and U25 come from the code and should be confirmed during a live check.

Saved runs used as examples:

| Verdict | Run id |
|---|---|
| Feasible, with Banners feasible and Store pages not feasible | `2026-12-01T06-31-37_gurkerl-at` |
| Not feasible | `2026-12-01T06-28-53_markant` |
| Needs CSM | `2026-11-08T04-03-46_bidfood-uk` |
| Manual check needed | `2026-11-07T18-41-08_bite-lt` |
| Incomplete (cancelled) | `2026-12-01T06-30-52_bipa-at` |
| Old run with a broken reason sentence | `2026-11-07T20-16-00_bite-lt` |

## 1. Issues

Severity: High = hides a result or blocks a user; Medium = slows or confuses; Low = polish.

### High

| ID | Screen | Issue | Why it matters | Proposed fix | Where |
|---|---|---|---|---|---|
| U1 | Finished run | "Store pages: Not feasible" is small grey text at the right of a big green "Feasible" heading (Gurkerl-AT). | Visual hierarchy: a failed asked-for check is easy to miss. | Show Banners and Store pages as rows in the results table (section 2) and remove the corner text. | `public/app.js:576` (`opts-inline`) |
| U2 | Finished run | There is no per-page summary. The evidence sits behind 4 to 6 collapsed cards, and cards that passed start closed. | Recognition over recall: reading the result takes many clicks. | Results table (section 2). | `public/app.js:604` (`renderJourney`) |
| U3 | Finished run, History | Keyboard focus drops to the top of the page after opening or closing a page card, and after pressing a History filter. Confirmed in the browser: `document.activeElement` is `body` after the click, because the list is rebuilt with `innerHTML`. | WCAG 2.4.3 Focus Order: keyboard users lose their place on every press. | After the redraw, put focus back on the same control (find it again by `data-toggle` or `data-f`). | `public/app.js:437` (filters), `public/app.js:611` (journey) |
| U4 | All screens, light theme | The grey used for hints, times, placeholders and small text, `--ink-3: #8b8ba1`, has a contrast of 3.33:1 on white, 3.11:1 on the page background and 3.05:1 on `--fill-2`. | WCAG AA 1.4.3 needs 4.5:1 for text this small (11.5 to 13px). | Darken `--ink-3` in the light theme to about `#6b6b80` (about 5.2:1 on white, 4.75:1 on `--fill-2`). In the dark theme `#7c7c92` is 4.38:1 on the card; lighten it slightly to reach 4.5:1. | `public/app.css:5`, `public/app.css:17` |
| U5 | All screens, dark theme | White text on the purple primary button (`#a35bff`) is 3.82:1. | Same AA rule; button text is 13px. | In the dark theme set `--primary-ink` to a dark colour (`#17171e` on `#a35bff` is 4.67:1), or use a darker button fill. | `public/app.css:18` |
| U6 | Copied report | Internal codes reach the ticket: "Login (detail)", "Store pages (store)", "Not checked: login:category, dom:category", "Content not reachable in any browser: open:site", and test URLs labelled "detail:". | Plain language: ticket readers do not know these codes. | Use the page names from `PAGE_NAME` ("product page", "category page") in every line, for both the HTML and the plain-text version. | `report.js:110`, `:111`, `:115`, `:116`, and the matching plain-text lines `:134`, `:135`, `:139`, `:141` |

### Medium

| ID | Screen | Issue | Why it matters | Proposed fix | Where |
|---|---|---|---|---|---|
| U7 | New check | The intro paragraph: "Paste the retailer's website. We open it, check each page the way the SOP describes and give you a verdict with evidence. You only step in if the site asks to prove you are human." The owner finds it not required. | It repeats what the field labels and hints already say, and it is also incomplete (the user also steps in for a VPN or a login). | Remove the paragraph. Nothing is needed in its place: the heading "Check a retailer" plus the labels are enough, and the "Your turn" card explains the step-in at the moment it happens. Keep the `.lede` style; `public/app.js:465` still uses it. | `public/app.js:335` |
| U8 | Copied report | The checks are 8 to 10 bullets grouped by check type, not by page. Bidfood-UK says "no prices" six times. Bot and store facts appear in two or three separate lines ("Bot protection", "Bot vendors seen"; "Store", "Store pages", and the bullet). | Scannability and redundancy. | One entry per page, in page order, each with the result and a short note (see section 2 and question 1). Remove the duplicate lines. | `report.js:109`-`122` and `:133`-`146` |
| U9 | All screens and report | One thing has several names: "Store pages" / "Pickup stores" / "Store pages (multi-store)" / "Store selection" / "Store"; "Product page" / "detail"; "Home Page" (capitalised by CSS) / "Home page"; "Manual check needed" / "Manual check". | Consistency: users cannot tell whether two names mean two things. | Keep one label map and use it on screen and in the report. | `public/app.js:125` (`AREA`, `mla: 'Pickup stores'`), `public/app.js:598` (`text-transform:capitalize`), `report.js:5` (`AREA_LABEL`) |
| U10 | Finished run | The activity log ("What's happening") keeps a third of the page width after the check has ended. | Low-value content competes with the result. | On finished runs, collapse the log into a closed "Activity log" section and let the evidence use the full width. Keep today's two-column layout while a check is running. | `public/app.js:471`, `public/app.css:180` |
| U11 | Your turn card | When the card appears, focus jumps onto the first answer button ("Done, it's solved"). The card is marked `role="alertdialog"` but is not a modal dialog. Read from code, not seen live. | A stray Enter or Space answers wrongly; the role tells screen readers something that is not true. | Use a plain labelled region, announce it through the existing `announce()` live region, and move focus to the card heading (`tabindex="-1"`), not to a button. | `public/app.js:503`, `:543` |
| U12 | Forms | Input, option-card and filter borders use `--border: #e2e2ea`, which is 1.29:1 against white (1.31:1 in the dark theme). | WCAG 1.4.11 Non-text Contrast wants 3:1 for the edge of an input. | Use a stronger border for inputs and the checkbox cards only (not for plain cards and dividers). | `public/app.css:4`, `:16`, `:97`, `:105` |
| U13 | History | Each row is its own grid, so the verdict and time columns start at a different x on every row. There are no column headers. The Banners and Store pages results are not shown. The third column shows long bot-vendor text ("Bot protection: Akamai (cookies only, no challenge), TrustArc cookie banner, reCAPTCHA badge"). | Scanning and comparing rows; a hidden result. | Fixed column widths (or a real table) with headers; show the asked-for results next to the verdict; drop or shorten the vendor text. | `public/app.js:430`, `public/app.css:234` |
| U14 | New check | "Recent checks" has the same ragged columns, and its rows are not clickable while History rows are. | Consistency between two lists of the same things. | Reuse the History row. | `public/app.js:373`, `public/app.css:129` |
| U15 | All screens | Every toast disappears after 2 seconds, including "Copy failed" and failed answers or cancels. Read from code. | Errors vanish before they can be read (WCAG 2.2.1 Timing Adjustable). | About 4 seconds for confirmations; errors stay until dismissed, or show as an inline notice. | `public/app.js:33` |
| U16 | Finished run | The warning "Possibly already onboarded: retailer/Gurkerl-AT (same name)" uses an internal path and gives no next step. | Clarity; a duplicate onboarding is costly. | Reword, for example: "A retailer named Gurkerl-AT already exists. Check it is not a duplicate before onboarding." Wording only; do not change how the match is found. | `server.js:373` (text), shown at `public/app.js:580` |
| U17 | Finished run | An old run shows the broken sentence "The CSM needs to confirm: ." An Incomplete run with no checks offers "Preview the report" for an empty report and shows two "Run again" buttons. | Broken text; controls that lead nowhere. | Add a fallback sentence when there is nothing to list; hide the preview when no checks were recorded; keep one "Run again". | `report.js:64`, `public/app.js:600` |
| U18 | Manual check | The "Check these by hand" tick boxes are not saved (lost on reload or redraw) and never reach the report. | Lost work. | Save the ticks per run in `localStorage`, or show the items as a plain list without boxes. | `public/app.js:599` |

### Low

| ID | Screen | Issue | Proposed fix | Where |
|---|---|---|---|---|
| U19 | New check | Two purple primary buttons on one screen: "New check" in the header and "Start check" in the form. | Use the quiet button style for the header button while on the New check screen. | `public/index.html:26` |
| U20 | New check | The form card is 872px wide and the form is 560px, so the right half is empty. | Cap the card to the form width. | `public/app.css:103` |
| U21 | New check | Only the first validation error is shown. "not a website" passes the browser check, becomes "https://not a website" on blur, and is only rejected by the server. | Show both errors at once; try to parse the address before calling the server. | `public/app.js:393`-`399` |
| U22 | Setup popover | It is marked `role="dialog"`, but it holds nothing focusable and focus does not move into it. | Make it a plain status region and drop `aria-haspopup="dialog"`. | `public/index.html:24`, `:28` |
| U23 | Routing | The "This check doesn't exist any more" page keeps the previous tab title. On every screen change, focus stays on a removed link. | Set the title; move focus to the page heading after a route change. | `public/app.js:459`, `:301` |
| U24 | Your turn card | The "Play a sound" setting is only reachable inside a CAPTCHA card. | Move it to the setup popover. | `public/app.js:512` |
| U25 | New check | The browser's notification permission prompt appears on the first "Start check" with no explanation. | Add one line beside the Start button that says why. | `public/app.js:401` |
| U26 | Report preview | A scroll box inside a scrolling page (552px of content in a 358px box). | Remove the height cap. | `public/app.css:177` |
| U27 | Narrow window | The two sticky bars take 154 of 844px. The setup chip becomes a colour-only dot. | Do not stick the run header under 720px; show the status icon in the chip. | `public/app.css:136`, `:263` |

### What already works well (keep it)

- A status is never shown by colour alone: every status has an icon and a word.
- Every field has a label; hints and errors are linked with `aria-describedby`.
- No sideways scroll at 390px.
- `prefers-reduced-motion` is respected.
- Cancelling a check asks for confirmation inline.

## 2. Results table design

The owner wants the final results as a table: one row per page type, with the columns page type, feasibility (tick or cross) and notes.

### Rows

In this order: Home page, Category page, Search page, Product page, then Banners and Store pages only when they were asked for.

### How several checks become one result per page (no second verdict logic)

- **Home page** uses the checks `open:site` and `bot:*`.
- **Category, Search, Product** each use that page's `login:<page>` and `dom:<page>` checks.
- **Banners** and **Store pages** take the value `computeVerdict` already returns in `verdict.optional` (`Feasible`, `Not feasible`, `Needs CSM`, `Manual check needed`, `Not checked`). No new rule.
- Core rows use the same order as `computeVerdict` in `verdict.js`: any `fail` gives a cross; else `blocked` gives "Check by hand"; else `needs_csm` or `unknown` gives "Ask CSM"; else a missing required check gives "Not checked"; else a tick.
- Rules that must carry over from `verdict.js`: a bot check never gives a cross (an old `fail` on a bot check reads as "bypass needed"); `bypass_needed` and `account_needed` are a tick with a note.
- When the team decided "Onboard without prices" (`verdict.withoutPrices`), the price-only rows show a tick with the note "without prices".
- Put this in one small helper next to the verdict rules (reusing `CORE_PAGES` and the pass-with-note list), compute it on the server, send it with the run, and render the same rows on screen and in the report. `buildStages` in `public/app.js` keeps its own status only for live progress.
- Guard against drift with a self-check in `check.js` that runs over every saved run in `runs/`: all core rows are a tick exactly when the core verdict is "Feasible", and at least one core row is a cross exactly when it is "Not feasible".

### States

Every state is a symbol plus a word, so colour is never the only signal and a plain-text copy still reads correctly.

| State | Shown as | When |
|---|---|---|
| Feasible | ✓ Yes | All checks for the page pass, including pass-with-note |
| Not feasible | ✗ No | A check for the page failed |
| Needs a person | ! Ask CSM | A check needs the CSM (for example no login account, data partly hidden) |
| Needs a person | ! Check by hand | No browser could reach the page |
| No result | – Not checked | The check did not run (site failed earlier, cancelled, incomplete) |

On screen, reuse the existing icons (`SVG.check`, `SVG.x`, `SVG.bang`, `SVG.slash`, `SVG.dash`) and status colour classes, with the word next to the icon and the icon `aria-hidden`.

### Notes column

Built from evidence that is already recorded; nothing new is asked of the agent. For a passing page: the product-data evidence, then the login phrase. For a problem: the phrase of the worst check, then its evidence. For the home page: the site evidence, then any bot or country-block note.

### Mock-up: Gurkerl-AT (run `2026-12-01T06-31-37_gurkerl-at`, verdict Feasible)

| Page type | Feasible | Notes |
|---|---|---|
| Home page | ✓ Yes | Opens as an online grocery shop. Cloudflare bot check: onboarding needs a bypass. |
| Category page | ✓ Yes | About 36 product tiles with name, price, image, link. No login needed. |
| Search page | ✓ Yes | "HiPP" gives 99 products with name, price, image, link. No login needed. |
| Product page | ✓ Yes | Name, brand, price, old price, unit price, image, description, stock. No ratings seen. No login needed. |
| Banners | ✓ Yes | Home carousel with about 5 hero banners with images and links. |
| Store pages | ✗ No | Only a delivery address can be set; there are no pickup stores to choose. |

### Mock-up: Bidfood-UK (run `2026-11-08T04-03-46_bidfood-uk`, verdict Needs CSM)

| Page type | Feasible | Notes |
|---|---|---|
| Home page | ✓ Yes | Opens straight to a sign-in page (trade shop). No bot challenge. |
| Category page | ! Ask CSM | Signed in, but this account shows no prices. Name, brand, code, size, stock and image are present. |
| Search page | ! Ask CSM | Signed in, but no prices. 15 results with name, brand, code, size, stock. |
| Product page | ! Ask CSM | Signed in, but no prices. Name, brand, image, description and stock are present. |

### Placement

- The table goes in the result card, under the verdict heading and the reason sentence. It replaces the corner text "Banners: … Store pages: …".
- The page name links to that page's test URL when it is a real web address.
- The page cards stay below the table as collapsed "Evidence" (screenshots and per-check detail). See question 3.
- "Preview the report" stays, without the inner scroll box.
- Use a real `<table>` with `<th scope="col">` headers and a caption or `aria-label`.

## 3. The copied report

Today `jiraSection` in `report.js` builds an HTML version and a plain-text version. Both must still paste cleanly into a Jira ticket.

The owner's Jira comment style says: no headings, no tables, no emoji. That conflicts with putting the same table into the copied report, so this is question 1. The recommended option keeps the table on screen and writes one line per page in the report, with the result as a word:

```
Checks:
- Home page: Yes. Opens as an online grocery shop. Cloudflare bot check: onboarding needs a bypass.
- Category page: Yes. About 36 product tiles with name, price, image, link. No login needed.
- Search page: Yes. "HiPP" gives 99 products with name, price, image, link. No login needed.
- Product page: Yes. Name, brand, price, old price, unit price, image, description, stock. No login needed.
- Banners: Yes. Home carousel with about 5 hero banners with images and links.
- Store pages: No. Only a delivery address can be set; there are no pickup stores to choose.
```

Whichever option is chosen, fix U6 (page names, no internal codes) and U8 (no repeated lines). Reports already saved as `runs/<id>/report.html` keep the old layout.

## 4. Fix plan

Smallest changes first. Run `node check.js` after every step that touches `verdict.js`, `report.js` or `server.js`.

| Step | Files | Change | Closes | Check after |
|---|---|---|---|---|
| 1 | `public/app.js` | Remove the intro paragraph. | U7 | Open the New check screen; the heading is followed directly by the form. |
| 2 | `public/app.css` | Contrast: `--ink-3` in both themes, dark-theme `--primary-ink`, stronger border for inputs and checkbox cards. | U4, U5, U12 | Recompute the ratios: text at least 4.5:1, input edges at least 3:1, in both themes. |
| 3 | `verdict.js`, `check.js` | Add the per-page result helper and its assertions. The verdict rules themselves stay untouched. | groundwork for U1, U2 | `node check.js` passes; the helper agrees with the stored verdict for every saved run. |
| 4 | `report.js`, `server.js` | Send the page rows with the run. Report: one entry per page, page names instead of codes, no duplicate lines, fallback sentence. | U6, U8, U17 | `node check.js`; compare the report of the five example runs before and after. The owner pastes one into a Jira ticket to confirm it pastes cleanly. |
| 5 | `public/app.js`, `public/app.css` | Render the results table in `renderResult`; remove the corner text; evidence cards collapsed and activity log collapsed on finished runs. | U1, U2, U10 | Open the five example runs in light theme, dark theme and at 390px. |
| 6 | `public/app.js` | Focus restore after redraw, Your turn card role and focus, toast timing, one label map, wording of the "already onboarded" notice, manual checklist. | U3, U9, U11, U15, U16, U18 | Walk each screen with the keyboard only; focus never drops to the page top. |
| 7 | `public/app.js`, `public/app.css` | History and Recent checks rows: aligned columns, headers, asked-for results, clickable rows. | U13, U14 | History with filter and search; New check screen. |
| 8 | mixed | The Low items. | U19-U27 | Same walk as above, new screenshots. |

When everything is done: `node check.js`, then repeat the screen walk in light, dark and 390px and take new screenshots. Do not commit until asked.

## 5. Open questions for the owner (not answered yet)

1. **Format of the copied Jira report.**
   - A (recommended): table on screen; the copied report has one line per page ("Category page: Yes. …"). Follows the Jira comment style.
   - B: a real table in the copied report too, which overrides the style rule for this report.
   - C: leave the copied report as it is; table on screen only.
2. **Results that are neither yes nor no.**
   - A (recommended): the four states in section 2.
   - B: strict tick or cross; anything unclear shows a cross with the reason in the notes. This makes "Needs CSM" look like a failure.
3. **Page cards under the table.**
   - A (recommended): keep them as collapsed "Evidence".
   - B: remove the cards and put screenshot thumbnails in the table rows.
   - C: keep them as they are today.
4. **Size of this round.**
   - A (recommended): High and Medium (U1-U18) now, Low later.
   - B: only U7 and the results table, plus the other High items.
   - C: everything.
5. **Live screens.**
   - A (recommended): after the fixes, the owner starts one check on a site with a CAPTCHA so the "Your turn" card and the running screen can be verified. This uses the owner's Claude plan.
   - B: skip; those screens stay reviewed from code only.

## 6. Flags outside scope (do not fix without asking)

- `README.md:5` has a similar intro sentence to the one removed in U7.
- `server.js:337` returns only the newest 50 runs and says nothing about the rest. There are 36 runs today. Since 2026-12-01 History asks for all runs (`/api/runs?all=1`) and pages them 10 retailers at a time; the 5-second poll and Recent checks still use the 50 limit.
- The search test URL is saved as `https://www.gurkerl.at/ (search box, term HiPP)`, so "Open page" opens a broken address. This text comes from the agent's output, so the cause is on the `prompt.md` side.
- Evidence screenshots are 900px wide, so small text cannot be read in the viewer. This is decided where the screenshot is captured, not in the UI.
- Clicking the dark area around the screenshot viewer does not close it (Escape and the Close button do).
- `buildStages` in `public/app.js` has its own status ranking (`RANK`), a second copy of the verdict ordering. Step 3 removes the need to rely on it for finished runs.

## 7. Measured contrast ratios

| Pair | Ratio | Needed |
|---|---|---|
| Light: `--ink-3` `#8b8ba1` on card `#fff` | 3.33 | 4.5 |
| Light: `--ink-3` on page `#f7f7fa` | 3.11 | 4.5 |
| Light: `--ink-3` on `--fill-2` `#f4f5f8` | 3.05 | 4.5 |
| Light: `--ink-3` on warning background `#fffaf0` | 3.20 | 4.5 |
| Light: `--ink-2` `#57576e` on card | 7.01 | 4.5 |
| Light: `--primary` `#7800f2` on card, and white on it | 6.82 | 4.5 |
| Light: `--ok` `#0b7f7f` on card | 4.82 | 4.5 |
| Light: `--bad` `#c62828` on card | 5.62 | 4.5 |
| Light: `--warn` `#a14a06` on warning background | 5.77 | 4.5 |
| Light: `--border` `#e2e2ea` against card (input edge) | 1.29 | 3.0 |
| Dark: `--ink-3` `#7c7c92` on card `#17171e` | 4.38 | 4.5 |
| Dark: `--ink-3` on `--fill-2` `#1c1c24` | 4.15 | 4.5 |
| Dark: `--primary` `#a35bff` on card | 4.67 | 4.5 |
| Dark: white on `--primary` `#a35bff` (button text) | 3.82 | 4.5 |
| Dark: `--border` `#2d2d38` against card (input edge) | 1.31 | 3.0 |

## 8. Before-screenshots

Taken on 2026-12-01 during the audit. They live in a session folder and may be cleaned up later; copy them somewhere durable if they are needed for a before-and-after comparison.

Folder: `/Users/denis/.claude-ar/projects/-Users-denis-feasibility-check/2474f5ce-280d-4226-a0bd-496000d76199/tool-results/`

| Screen | File |
|---|---|
| New check | `mcp-browseros-neo-blob-1796146051908-sqi97l.jpg` |
| Validation error and name suggestion | `mcp-browseros-neo-blob-1796146075972-um113r.jpg` |
| History | `mcp-browseros-neo-blob-1796146085463-jk252o.jpg` |
| Feasible run (Gurkerl-AT) | `mcp-browseros-neo-blob-1796146103735-w21295.jpg` |
| Dark theme and setup popover | `mcp-browseros-neo-blob-1796146128639-86gpta.jpg` |
| 390px window | `mcp-browseros-neo-blob-1796146140853-kfxsgu.jpg` |
| Screenshot viewer | `mcp-browseros-neo-blob-1796146152902-16g4j0.jpg` |
| Needs CSM and report preview (Bidfood-UK) | `mcp-browseros-neo-blob-1796146174275-2c6oj2.jpg` |
| Manual check needed (Bite-LT) | `mcp-browseros-neo-blob-1796146175764-hnvdk3.jpg` |
| Not feasible (Markant) | `mcp-browseros-neo-blob-1796146176456-jr1b24.jpg` |

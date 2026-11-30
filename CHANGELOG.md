# Changelog

Tool version is stamped into every `report.json` as `toolVersion` and printed by
`--version`. Connected projects run a shared checkout: `git pull` in the tool
directory updates all of them at once; check what a given report was produced
with via its `toolVersion`.

## 0.10.0 - 2026-12-01

**agent-contract v1** — the shared agent loop contract with the desktop sibling
[wtf-desktop-ui-audit](https://github.com/wtfsoftware/wtf-desktop-ui-audit)
(design: `docs/plans/2026-12-01-agent-contract-design.md`, schema carried here
in `contract/`):

- `report.json` now carries an additive `contract` block: every finding gets a
  stable `findingKey` (sha256 over `rule|locIdentity|stabilized-message`,
  digits>=4 collapsed to `#`), normalized severity, `fixable` flag, per-file
  `nextActions` and an overall `outcome`. MCP `format: "json"` carries the same
  block. The cross-language key vector is pinned in both suites
  (`b3820ddc...4c98`), and `contract/examples/` holds fixtures vendored both
  directions (the desktop example ships real computed keys).
- Every baseline re-pin appends a JSONL line (timestamp, note, sha256 of the
  baseline bytes) to `baseline.log` next to the baseline; `--update-baseline`
  takes `--note "<why>"` (`<none>` when omitted), and the MCP re-pin path
  requires a note.
- `$GITHUB_STEP_SUMMARY` (and the action's `note` input) receives a markdown
  table of the contract findings + fenced contract json, capped at 50 rows
  with the skip stated; full list stays in report.json.

## 0.9.0 - 2026-11-30

Renamed to **wtf-web-ui-audit**: the tool family is split by the UI it audits —
this tool gates web, its sibling
[wtf-desktop-ui-audit](https://github.com/wtfsoftware/wtf-desktop-ui-audit) gates
.NET desktop apps; both stamp the same report identity style.

- **Breaking**: command and bins `wtf-ui-audit`/`wtf-ui-audit-mcp` →
  `wtf-web-ui-audit`/`wtf-web-ui-audit-mcp`, npm package `wtf-ui-audit` → `wtf-web-ui-audit`,
  MCP server name `wtf-ui-audit` → `wtf-web-ui-audit`, MCP tool names `ui_audit_*` →
  `web_ui_audit_*`, env `UI_AUDIT_MCP_TIMEOUT_MS` → `WEB_UI_AUDIT_MCP_TIMEOUT_MS`, and the
  SARIF driver / JUnit classname / console / HTML identity is the kebab brand.
- **Kept for consumers**: every file contract — `ui-audit.config.json`, `ui-audit-report/`,
  `ui-audit.baseline.json`, `.ui-audit-auth.json` — existing reports and baselines stay valid.
- README cross-links the desktop sibling.

## 0.8.0 - 2026-11-30

Third- and fourth-pass review fixes — gate precision, honest CI output, an agent-safe
MCP transport, and iframe coverage:

- **Net signal stops lying** (red-proofed): `net::ERR_ABORTED` (deliberate cancels — SPA
  unmounts, navigation with in-flight requests) is no longer a finding; the generic
  URL-less `Failed to load resource… 404` console line is dropped (one 404 counted
  twice, inflating `net=`), and nested iframe documents now report their own 404 **with
  the url** — previously every `document` response was skipped, so a broken embed was
  invisible or anonymous.
- **The MCP transport behaves under an agent**: tool calls **serialize** (two
  concurrent runs fought over one `--serve` port — and the loser silently audited the
  other run's server); `notifications/cancelled` kills the running child's whole
  process tree, including a request cancelled while still queued; a call with
  `_meta.progressToken` receives `notifications/progress` while the audit streams.
- **axe audits every iframe**, not just the main frame — an unlabeled input inside a
  widget embed was invisible while heuristics already saw it. Findings carry an
  `[iframe <url>]` tag; gone or restricted frames are skipped.
- **Atomic publication**: `report.json/html/junit/sarif`, the baseline and goldens are
  written to a temp file and renamed — a crash mid-write no longer corrupts the
  ratchet file in your repository.
- **Target-scan caps**: `small-target`/`target-spacing` cap at 1000 targets per frame
  (like the focus scan): overflow is declared via `targetSkipped` in `report.json` and
  `targets unchecked=N` in the HTML instead of turning a hypermarket page into a
  page-error on evaluate timeout.
- **`--fail-on perf`** (contract change): perf-budget breaches are their own kind, no
  longer folded into `heur`. Baseline note: keys `heur|perf-budget…` move to `perf|…`,
  so perf findings can resurface once after upgrading — re-run with `--update-baseline`
  deliberately.
- **Honest CI outputs**: GitHub annotations announce truncation (`annotations capped at
  N of M`), and the JUnit `<testsuite>` carries a `skipped=` attribute for
  Maven-style consumers.
- Golden capture waits for images inside **open shadow roots** (the decode pass pierces
  shadow DOM), removing a flake for shadow components.

## 0.7.1 - 2026-11-30

- **GitHub Action `fail-on` input documented the real categories**: it advertised
  `all|...|perf`, but the CLI rejects anything outside `axe|heur|net|golden|page`
  with exit 2 — the advertised values were phantom controls. The CLI, MCP and npm
  package behavior is unchanged; the tag exists so the corrected action can be
  pinned (`uses: wtfsoftware/wtf-ui-audit@v0.7.1`).

## 0.7.0 - 2026-11-30

Second-pass review fixes (all red-proofed in the self-test) plus the action surface:

- **`-webkit-line-clamp` is no longer `clipped-text`** (F1): the clamp truncates on
  purpose; only plain `overflow: hidden|clip` vertical overflow is flagged now.
- **Visibility walks the ancestor chain** (F2): `vis()` uses `checkVisibility` with
  `checkOpacity`/`checkVisibilityCSS`, so content under an `opacity: 0` or
  `visibility: hidden` ancestor is no longer audited (it read fully visible before).
- **`--serve` readiness probes carry a 2 s per-attempt timeout** (D3): a server that
  accepts TCP but never answers HTTP tripped the 30 s budget instead of parking the
  probe on the undici default (~300 s).
- **`document.fonts.ready` / image decode wait inside `evaluateTimeoutMs`** (D4): a
  page with forever-pending fonts becomes a page error, not a hung pipeline.
- **MCP child timeout kills the whole process tree** (D5): detached spawn on POSIX
  plus `taskkill /T` / group SIGKILL, so a wedged audit cannot leave a server holding
  the port; `UI_AUDIT_MCP_TIMEOUT_MS` overrides the 10-minute budget.
- **`--validate` checks referenced files**: a configured `storageState` or a file-mode
  page source that does not exist is exit 2 at validate time, not a browser-time surprise.
- **`axeExclude` page key**: CSS selectors of third-party subtrees excluded from the
  axe run; the rest of the page stays audited.
- **Focus scan caps at 1000 elements per frame and reports the overflow**
  (`focusSkipped` in `report.json`, `focus unchecked=N` in the HTML) instead of
  silently auditing less than it claims.
- **Net baseline keys normalize digit runs of 4+** (`stabilizeNetKey`): volatile ports
  and timestamps stop re-flagging after every restart.
- **Report honesty**: `screenshot` flag per page in `report.json`; the HTML links only
  files that exist (`no screenshot` fallback) and links each axe rule id to its
  `helpUrl`; warn findings appear in JUnit as `skipped` cases (parity with SARIF).
- **`--crawl` no longer re-audits a config page unselected via `--pages`** under a slug
  name; every configured page URL counts as done.
- **Caps**: `actions.wait` and `settleMs` must be integers 0..120000.
- **MCP `ui_audit_run` gained `out` and `concurrency`**; no `headless` on purpose -
  audits are always headless, exposing the flag would be a phantom control.
- **GitHub composite action** (`action.yml`): `uses: wtfsoftware/wtf-ui-audit@main`
  with inputs mapped to the CLI through env (no script injection); CI gained workflow
  concurrency, cancel-in-progress and per-job timeouts.

## 0.6.0 - 2026-11-30

The three deferred capabilities - an agent surface, crawling, and full-page capture:

- **MCP server** (`wtf-ui-audit-mcp`, or `node mcp-server.mjs`): stdio
  newline-delimited JSON-RPC exposing `ui_audit_run` and `ui_audit_validate`.
  Each tool spawns this tool's own CLI, so an agent reads exactly what a human
  reads on the terminal; unknown tool arguments are refused, never dropped.
- **`--crawl <1..200>`**: breadth-first audits same-origin links discovered on the
  audited pages after hydration, hash routes (`/#/settings`) included - the SPA
  case file-based page lists cannot cover. Off-origin links and non-http schemes
  are never followed; an http(s) baseUrl is required (exit 2 otherwise).
- **`fullPage: true` page key**: scrolls the page first (lazy/IntersectionObserver
  content materializes into axe, heuristics and the report), then captures with
  `fullPage`. The golden key gains a `+fp` suffix so a full-page screenshot never
  collides with the viewport golden of the same page; enabling it is a deliberate
  re-pin (`--update`).

- **Checkout folder renamed to `wtf-ui-audit`** (was `ui-audit`) — update sibling
  path references (`../wtf-ui-audit/index.mjs`). File contracts are unchanged:
  `ui-audit.config.json`, `ui-audit-report/`, `ui-audit.baseline.json`,
  `.ui-audit-auth.json`.

## 0.5.0 - 2026-11-30

Signal honesty, a closed config surface, and CI ergonomics:

- **Baseline pins error findings only.** `--update-baseline` used to store warn-level
  findings too, while the ratchet reads error keys - every warn finding then read as
  permanently `fixed` on the next run (verified: run1 "BASELINE updated 9 entries",
  run2 "fixed=9" with nothing changed). Red-proof in the self-test.
- **Strict config keys**: unknown top-level/page keys, wrong-typed knobs, non-http
  `baseUrl` and invalid page names are exit-2 config errors, never silent no-ops.
  Actions now require exactly one command key; `waitFor` gained `state`
  (`attached|detached|visible|hidden`).
- **Unmeasurable perf is never a silent pass**: `lcp`/`ttfb`/`load` report `null`
  (rendered `-`) when the browser produced no entry, and a set budget over a missing
  metric becomes an `unmeasurable` finding.
- **4xx/5xx subresources** (missing image/font/script - invisible in Chromium's
  console as findings) now land in `net`; `checkLinks` sends the audited context's
  cookies, so authed routes read as authed.
- **Heuristics pierce open shadow roots** and run in every iframe (tagged with the
  frame url); previously both were silent blind spots.
- New CLI: `--fail-on <axe|heur|net|golden|page>` (subset gating of the exit code)
  and `--validate` (config contract check without a browser). The dead `--mcp` flag
  is gone (it was accepted and ignored).
- `--capture-login` refuses to save on closed/piped stdin (exit 2) instead of saving
  an unconfirmed empty state; Ctrl+C now kills the browser and the `--serve` child
  and exits 130.
- `evaluateTimeoutMs` (default 30000) bounds axe/metrics evaluations.
- `size-mismatch` golden diffs save a side-by-side `golden | current` composite;
  `GITHUB_ACTIONS` runs also write `report.sarif.json` (SARIF 2.1.0).
- HTML report renders missing perf values as `-` instead of dropping the field
  (absent reads as "nothing to worry about", a dash reads as "no data").
- `LICENSE` added (MIT, referenced by `package.json` since 0.1.0).
- Project renamed to **wtf-ui-audit** (GitHub repo `wtfsoftware/wtf-ui-audit`, npm
  package and bin name, SARIF/JUnit/GH-annotation/HTML tool strings). File contracts
  are unchanged: `ui-audit.config.json`, `ui-audit-report/`, `ui-audit.baseline.json`,
  `.ui-audit-auth.json` — connected projects keep working; the old GitHub URL redirects.

## 0.4.3 - 2026-11-29

- `--serve` cleanup on Linux/macOS: dash (`/bin/sh`) forks for `sh -c`, so SIGKILL
  of the shell pid left the dev-server grandchild alive holding the port (verified:
  CI self-test FAIL "the serve process is killed after capture", and a shell-level
  repro where sleep survives `kill -9` of the sh pid). The serve child now spawns
  `detached` and `killTree` SIGKILLs the whole process group - which also covers a
  group leader that already exited.

## 0.4.2 - 2026-11-29

`--capture-login` became a one-command flow for cold apps:

- `--serve` is now honored by `--capture-login`: the app is started, waited for,
  and the login page opens against it (before, capture ignored `--serve` and hit
  the cold port with ERR_CONNECTION_REFUSED - verified by a red self-test).
- A full `http(s)` URL passed to `--capture-login` needs no config file - the
  state saves to `.ui-audit-auth.json` in the current directory.

## 0.4.1 - 2026-11-29

CI flake fix + a fail-fast knob for stuck selectors:

- Fixed a non-deterministic self-test assertion: `error.png` was asserted on a
  connection-refused page, where Chromium may not have a frame to capture (flaky on
  Linux runners). Now asserted on a page that renders then fails an action, where
  the screenshot is reliable; the connection-refused path still asserts `status:error`
  and no abort-all.
- `actionTimeoutMs` config (default 15000, 100..120000): bounds every `actions` step,
  so a stuck selector fails fast and still saves `<variant>.error.png`.

## 0.4.0 - 2026-11-29

Pages behind a login, and animated pages that diff deterministically:

- Auth: `storageState` config (cookies + localStorage applied to every audited
  context) and `--capture-login <url|path>` — opens a visible browser to log in
  by hand, saves the state on Enter; `--headless` for scripted capture. A
  configured path that does not exist is a tool error (exit 2); the default
  `.ui-audit-auth.json` is used only when present, so anonymous audits are
  unaffected.
- Golden screenshots disable CSS *and* Web Animations API animations and hide the
  caret, so animated pages diff 0 run to run (the previous `addStyleTag` could not
  reach `element.animate()` runs — proved red, drift 0.067%).

## 0.3.0 - 2026-11-29

Public-tool onboarding ("downloaded - it works") plus engine depth:

- Zero-config: `ui-audit http://localhost:5173` audits `/` as page "home"
  with no config file; a bare token that is not an `http(s)` URL and a
  positional URL conflicting with `--base-url` are tool errors (exit 2).
- `--init` writes a `ui-audit.config.json` template, guessing the dev port
  from `package.json` scripts (`--port N`, a localhost URL, then
  vite/next/react-scripts/ng defaults); refuses to overwrite.
- Browser auto-detection: installed Chrome -> installed Edge -> bundled
  chromium (`npx playwright-core install chromium`); the launched browser is
  printed (`BROWSER <name>`). Explicit `channel`/`executablePath` skips the
  chain and fails loud.
- CLS as a third perf budget: `budget.cls` (0..1), collected from a buffered
  `layout-shift` observer with input-caused shifts excluded. Browsers that flush
  layout-shift delivery only on a later shift (verified: Chrome 158 stable) are
  probed with a forced canary shift; if the engine reports nothing at all, `cls`
  is `null` ("unmeasurable" finding) instead of a false-green 0. `perf.cls` in
  `report.json`, `cls=` in `report.html`.
- `checkLinks` (default off): same-origin `<a href>` targets are GET-ed and
  404s reported as `broken-link`; external, mailto/tel/hash links are never
  fetched, `maxLinks` caps the set (default 30).
- Failed pages save `<variant>.error.png` and `report.html` links it
  (`errorShot: true` in `report.json`).
- CI: GitHub Actions workflow (ubuntu, node 20/22) running unit tests and
  the e2e self-test.

## 0.2.0 - 2026-11-29

- Strict CLI: documented `--base-url` actually honored (was silently ignored),
  unknown flags are a tool error (exit 2) instead of being swallowed;
  `--version` added.
- Per-page error isolation: an exception on one page no longer aborts the run;
  the page is recorded with `status:"error"` and the run continues.
- `bad-status` finding: HTTP responses >= 400 are reported (previously a 404
  could only surface incidentally via a Chromium console message).
- Duplicate `pages[].name` rejected (goldens collided silently).
- Severity map `rules: {id|"*": "off"|"warn"|"error"}` (legacy `ignoreRules`
  still works); warn findings are reported but exit 0.
- Baseline ratchet: `--update-baseline` pins current per-rule counts, the gate
  fails only above them, disappeared findings are reported as `fixed`.
- Variant matrix page x viewports x colorScheme x reducedMotion; golden files
  re-keyed `<name>@<W>x<H>-<scheme>[+rm].<os>.png` (Windows/Linux coexist).
- Deterministic launch args (srgb color profile, no LCD text, hidden
  scrollbars, fixed deviceScaleFactor) for stable pixel diffs.
- Actions DSL: `wait/click/clickText/fill/press/waitFor/scroll/check/uncheck/hover`
  with strict unknown-key validation.
- New heuristics: `target-spacing` (WCAG 2.2 SC 2.5.8), `focus-invisible`,
  `text-overlap` (opt-in `checkOverlap`), vertical `clipped-text`.
- Perf budgets (`budget: {lcpMs, ttfbMs, loadMs}`).
- `ignoreConsole` / `ignoreRequests` regex filters with config-time validation.
- Reports: `report.html` (self-contained, screenshots + diff overlay),
  `report.junit.xml`, `::error` annotations under `GITHUB_ACTIONS` (cap 50).
- `--concurrency N` (1..8) with per-variant isolation.
- `report.json` records `toolVersion`.
- Dev: pure logic extracted to `lib.mjs` with unit tests and a Stryker
  mutation gate (100%).

## 0.1.0

- Initial release: axe-core WCAG 2.2 AA, layout heuristics (overflow, clipped
  text, tiny fonts, small tap targets), golden-screenshot diff, console/net
  errors, `--serve`, `--pages`, `--update`.

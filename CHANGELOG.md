# Changelog

Tool version is stamped into every `report.json` as `toolVersion` and printed by
`--version`. Connected projects run a shared checkout: `git pull` in the tool
directory updates all of them at once; check what a given report was produced
with via its `toolVersion`.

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

# wtf-web-ui-audit

Headless UI quality gate for any web UI. One CLI, zero deps in the host project:
a11y (axe-core WCAG 2.2 AA), layout heuristics, HTTP status and broken-link
checks, perf budgets (LCP/TTFB/load/CLS), and golden-screenshot regression via
playwright-core + any installed Chromium-family browser.

Desktop UIs (.NET WinForms, WPF, Avalonia) are gated by the sibling
[wtf-desktop-ui-audit](https://github.com/wtfsoftware/wtf-desktop-ui-audit); both report the same
way, for the same kind of gate.

## Quick start

```
git clone https://github.com/wtfsoftware/wtf-web-ui-audit && cd wtf-web-ui-audit && npm ci

node index.mjs http://localhost:5173    # zero-config: audits "/" as page "home"
node index.mjs --init                   # or scaffold ui-audit.config.json from package.json
node index.mjs                          # then run with the config
```

No config and no URL is a tool error that tells you both of the above. Not on
npm yet (account pending) — clone or `npx github:wtfsoftware/wtf-web-ui-audit`.

## Use from a project

```jsonc
// package.json (tool lives next to the project)
{ "scripts": { "ui-audit": "node ../wtf-web-ui-audit/index.mjs" } }
```

```jsonc
// ui-audit.config.json (in the project)
{
  "baseUrl": "http://127.0.0.1:4173",
  "viewports": [{ "width": 1280, "height": 800 }, { "width": 375, "height": 667 }],
  "colorScheme": "light",
  "channel": "chrome",
  "settleMs": 300,
  "actionTimeoutMs": 15000,
  "evaluateTimeoutMs": 30000,
  "axeTags": ["wcag2a", "wcag2aa", "wcag22aa"],
  "rules": { "*": "error", "tiny-font": "warn", "color-contrast": "error" },
  "minTapSize": 24,
  "minFontSize": 12,
  "checkOverlap": false,
  "checkFocus": true,
  "concurrency": 1,
  "budget": { "lcpMs": 2500, "ttfbMs": 800, "cls": 0.1 },
  "checkLinks": false,
  "maxLinks": 30,
  "storageState": ".ui-audit-auth.json",
  "diff": { "maxDiffRatio": 0.002, "pixelThreshold": 0.1 },
  "ignoreConsole": ["some-third-party-widget\\.com"],
  "ignoreRequests": ["^https://fonts\\.g"],
  "goldenDir": "goldens",
  "outDir": "ui-audit-report",
  "baseline": "ui-audit.baseline.json",
  "pages": [
    { "name": "home", "path": "/" },
    {
      "name": "free-play", "path": "/",
      "actions": [{ "fill": "#user", "text": "qa" }, { "clickText": "Sign in" }, { "waitFor": "#lobby" }],
      "ignore": ["canvas"]
    },
    { "name": "landing", "path": "site/index.html", "viewports": [{ "width": 1280, "height": 800 }] }
  ]
}
```

- A run target is **page x viewport x colorScheme x reducedMotion**. Per-page
  `viewports`/`colorScheme`/`reducedMotion` override the global ones.
- `fullPage: true` (page key) scrolls the page once so lazy/IntersectionObserver
  content materializes before the audit, then captures the screenshot full-page. The
  golden key gains a `+fp` suffix, so the full-page golden never collides with the
  viewport golden of the same page; turning it on is a deliberate re-pin (`--update`).
- The config surface is **closed**: an unknown top-level or page key, a wrong-typed
  knob or a malformed `baseUrl` is a config error (exit 2), never a silently ignored
  line. Page `name`s match `[A-Za-z0-9._-]+` because they become file names.
- `pages[].path` — relative to `baseUrl`; if no `baseUrl`, a file path relative to
  the config, audited via `file://` (static landing pages).
- `actions` run before the audit: `wait` (ms), `click`, `clickText`, `fill` (+`text`),
  `press`, `waitFor` (+`state`: `attached|detached|visible|hidden`, default `visible`),
  `scroll`, `check`, `uncheck`, `hover`. Exactly one command key per action object —
  a second command or an unknown key is a config error (exit 2), never a silently
  dropped control. Each honors
  `actionTimeoutMs` (default 15000, 100..120000) — a low value fails fast on a stuck
  selector and still saves `<variant>.error.png` for triage. `evaluateTimeoutMs`
  (default 30000, >= 1000) bounds each in-page evaluation (axe run, metrics read) —
  a hung page becomes a page error, not a hung pipeline.
- `ignore` — CSS selectors masked (painted over) in the golden diff. The mask follows
  the element's *current* bounding box: if it moves, the diff at its new location is
  no longer masked (known trade-off of region masks).
- `axeExclude` (page key) — CSS selectors of third-party subtrees (embeds, badges, chat
  widgets) excluded from the axe run; the rest of the page stays audited. A non-array
  value is a config error (exit 2), never a silently dropped control.
- `rules` sets severity per rule id (`off` | `warn` | `error`, `"*"` wildcard,
  default error). Warn findings are reported but exit 0. Legacy `ignoreRules: [id]`
  still works (maps to `off`).
- `ignoreConsole`/`ignoreRequests` — case-insensitive regex strings for third-party
  noise (favicon failures are always ignored).
- `budget` — perf budgets from the Performance API: `lcpMs`, `ttfbMs`, `loadMs`,
  `cls` (0..1; input-caused layout shifts excluded). CLS is measured per-entry and
  cross-checked with a forced canary shift on engines that never flush layout-shift
  delivery (some Chrome builds): such browsers report `cls: null` plus an
  `unmeasurable` finding rather than a fake 0.
- `checkLinks` (default `false`) — GET every same-origin `<a href>` (hash stripped,
  deduped, capped at `maxLinks`, default 30) and report `status >= 400` as
  `broken-link`. Cookies from the audited context (including a captured login state)
  ride along, so cookie-authenticated routes are not read as 401. Off by default: a
  client-routed SPA behind a history-fallback dev server answers 200 for everything,
  so the check pays off on static exports and SSR/multi-page routes. Never fetches
  off-origin or non-http links, so it is safe offline.
- `storageState` — path (relative to the config) to a Playwright storage state
  (cookies + localStorage) applied to every audited context, so pages behind a
  login pass the gate. Create it with `--capture-login`; a configured path that
  does not exist is a tool error (exit 2). The default name `.ui-audit-auth.json`
  is picked up automatically only when present, so anonymous audits are unaffected.
  Add it to `.gitignore` - it holds your session, not source.

## Browser

Auto-detected, in order: installed **Chrome** -> installed **Edge** -> the
playwright-core **chromium** (install once with `npx playwright-core install
chromium`). Each run prints `BROWSER <name>`. To pin one explicitly set
`"channel": "chrome" | "msedge"` or `"executablePath": "..."` in the config —
that skips the fallback chain and fails loudly if the path is wrong.

## CLI

```
node ../wtf-web-ui-audit/index.mjs http://localhost:5173   # zero-config: one page "/"
node ../wtf-web-ui-audit/index.mjs --init                  # scaffold config from package.json
node ../wtf-web-ui-audit/index.mjs                         # audit with config, exit 1 on findings
node ../wtf-web-ui-audit/index.mjs --update                # re-pin goldens (intentional redesign)
node ../wtf-web-ui-audit/index.mjs --update-baseline       # pin current findings as the baseline
node ../wtf-web-ui-audit/index.mjs --update --note "new hero design (ticket UI-42)"   # journaled re-pin
node ../wtf-web-ui-audit/index.mjs --pages a,b             # subset by page name
node ../wtf-web-ui-audit/index.mjs --serve "npx vite preview --port 4173"
node ../wtf-web-ui-audit/index.mjs --base-url http://h     # overrides config baseUrl
node ../wtf-web-ui-audit/index.mjs --out dir --concurrency 4
node ../wtf-web-ui-audit/index.mjs --fail-on axe,net     # only listed kinds can fail the run
node ../wtf-web-ui-audit/index.mjs --crawl 20            # also audit same-origin links found on the pages
node ../wtf-web-ui-audit/index.mjs --validate            # validate config (incl. referenced files), no browser
node ../wtf-web-ui-audit/index.mjs --version               # print tool version
node ../wtf-web-ui-audit/index.mjs --capture-login /login   # log in once, save storage state
node ../wtf-web-ui-audit/index.mjs --capture-login http://localhost:3000/login --serve "npm run dev"
```

A single bare argument is the URL under audit (same as `--base-url`; giving both
with different values is an error).

`--fail-on <categories>` (comma-separated `axe|heur|perf|net|golden|page`) restricts which
kinds can flip the exit code — e.g. `--fail-on axe,golden` gates contrast and pixels
while a team burns down console noise. Perf-budget breaches are their own `perf` kind
(not `heur`): layout quality and capacity can be gated independently.
`report.json`'s `newFindings` reports the gated
number, so the report always matches the verdict. `--validate` resolves the config,
checks that a configured `storageState` file and every file-mode page source exist, and
prints the page/variant counts without starting a browser — a cheap CI check that the
config itself is a contract, not a runtime surprise.

`--crawl <1..200>` breadth-first audits same-origin links found on the audited pages:
round N+1 audits the links round N revealed, until the budget or a fixed point. Links
are collected **after hydration**, so a client-rendered nav is discovered, and hash
routes (`/#/settings`) are first-class targets — that is the SPA case file-based page
lists cannot cover. Discovered pages get the global config (viewports, rules, goldens,
baseline) but no per-page `actions`/`ignore`; their names are slugs of the route.
Off-origin links, non-http schemes and already-queued URLs are never followed, so the
run stays local; an http(s) base url is required (file:// has no origin).

Unknown flags are a tool error (exit 2), never silently swallowed.

## Agent integration (MCP server)

`wtf-web-ui-audit-mcp` (or `node ../wtf-web-ui-audit/mcp-server.mjs`) serves the Model Context
Protocol over stdio (newline-delimited JSON-RPC). It exposes `web_ui_audit_run` and
`web_ui_audit_validate`, and each tool just spawns this tool's own CLI — the agent reads
exactly what a human reads on the terminal, and one contract stays the source of
truth. The server inherits its working directory, so configs with relative paths and
goldens resolve like a local run. Register it in any MCP client:

```jsonc
{ "mcpServers": { "wtf-web-ui-audit": { "command": "node", "args": ["../wtf-web-ui-audit/mcp-server.mjs"] } } }
```

A tool call spawns the CLI as a child and kills its whole process tree after
`WEB_UI_AUDIT_MCP_TIMEOUT_MS` (default 600000) — a wedged audit cannot hold the server.
Audits **serialize**: two concurrent runs would fight over one `--serve` port and
interleave writes into the same `outDir`, so tool calls queue while lightweight
requests (`initialize`, `tools/list`, `ping`) keep answering immediately. A call sent
with `_meta.progressToken` gets `notifications/progress` while the audit streams, and
`notifications/cancelled` kills the running audit's process tree and answers the request
as an error. The audit always runs headless (`--headless` only affects `--capture-login`),
so the tool surface carries no headless knob. Through MCP a re-pin is never silent:
`update`/`updateBaseline` **require** `note` — the reason goes into the tracked
`ui-audit.goldens.log` journal an agent must justify itself in.

`--capture-login <url|path>` opens the page in a **visible** browser so you can log
in by hand, then saves the resulting cookies/localStorage to the config's
`storageState` file (default `.ui-audit-auth.json`) when you press Enter in the
terminal. Enter must be a real keypress: a closed or piped stdin (CI, `cmd <nul`)
is a tool error (exit 2) rather than a silently saved empty state. Audits then run
authenticated. `--headless` runs the capture without a
window (for scripted logins); a `path` is resolved against `baseUrl`, or pass a full
`http(s)` URL — with a full URL no config file is needed at all. `--serve` works
here too: one command boots a cold dev server and captures against it.

Unknown flags are a tool error (exit 2), never silently swallowed.

## Versioning and updates

Connected projects run a **shared checkout** (`node ../wtf-web-ui-audit/index.mjs`), so an
update lands in every project the moment the checkout changes — there is nothing to
re-wire, and no automatic network check (the tool stays offline by design). To make
"which build produced this report" answerable:

- every `report.json` carries `toolVersion`;
- `--version` prints the version of the checkout you are about to run;
- `CHANGELOG.md` lists what changed per version;
- config is backward-compatible across versions (legacy `viewport`/`ignoreRules`
  keep working), so updating the tool never breaks an existing project config.

To update: `git pull` in the tool directory (then `npm ci`). Pin intentionally by
checking out a tag; the report tells you later what ran.

## Checks per page variant

axe-core violations; `bad-status` (goto response >= 400); `page-overflow-x`;
`clipped-text` (hidden overflow, horizontal and vertical, without ellipsis);
`tiny-font` (< 12px); `small-target` (tap targets < 24x24, WCAG 2.2 inline
exception); `target-spacing` (WCAG 2.2 SC 2.5.8 24px spacing box — axe covers only
the AAA 44px rule); `focus-invisible` (`:focus-visible` outline removed with no
replacement); `text-overlap` (opt-in `checkOverlap`: covered by another element via
hit-testing); console/page errors, failed requests and **4xx/5xx subresources**
(a missing image/font/script answers HTTP 404 without firing any console event; the
URL-less Chromium summary line is dropped so one failure never counts twice, and a
**404 iframe document** is reported with its URL — a broken embed must stay visible) —
severity via `rules.net`; `broken-link` (opt-in `checkLinks`); perf budgets
(`lcpMs`, `ttfbMs`, `loadMs`, `cls`); golden screenshot diff. Layout heuristics
pierce **open shadow roots** (lit/stencil components are not a blind spot) and run
in every **iframe** (findings tagged with the frame url). The **axe** engine runs
in every frame too — an unlabeled input inside an embed is caught where a
main-frame-only audit saw nothing (gone or restricted frames are skipped). The
focus scan covers up
to 1000 elements per frame; a capped scan reports `focus unchecked=N` instead of
passing as complete. The tap-target scans (size and spacing) are capped at 1000
elements per frame the same way — an uncapped O(n²) spacing scan on a target-heavy
page would burn the evaluate timeout and turn the whole variant into a page-error;
a capped scan reports `targets unchecked=N`. Deliberate request cancellations (`net::ERR_ABORTED` — an SPA
unmounting mid-fetch) are normal teardown and never flagged.

## Goldens and determinism

Deterministic launch args (`--force-color-profile=srgb`, `--disable-lcd-text`,
`--hide-scrollbars`, `--font-render-hinting=none`, fixed `deviceScaleFactor`) keep
pixel diffs stable. Screenshots disable CSS **and** Web Animations API animations and
hide the caret, so an animated page still diffs 0 run to run. A page error isolates to
that page (`status:"error"` in the report); the run continues.

Golden files are keyed by variant and OS — font rendering differs per platform, so
Windows and Linux do not fight over one file:

```
<name>@<width>x<height>-<scheme>[+rm].<os>.png     e.g. home@1280x800-light.win.png
```

Commit goldens; re-pin with `--update` only after a deliberate redesign. Every re-pin of an
existing golden appends a line to the tracked `ui-audit.goldens.log` (timestamp, variant,
`--note` reason, sha256 of the new golden) — overwriting the gate must leave a reviewable
trail; a reason-less re-pin shows up as `<none>` in the PR diff.

## Baseline ratchet

Legacy UI with hundreds of findings: `--update-baseline` writes
`ui-audit.baseline.json` (`{ version, entries: { "variant|kind|rule": count } }`).
The gate then fails only on counts *above* the pinned per-rule counts; disappeared
findings are reported as `fixed` (re-run `--update-baseline` to shrink the baseline
back). Warn-severity findings never enter the baseline.

## Reports and CI

`<outDir>/report.json` (full detail, UTF-8), `report.html` (self-contained page; a
screenshot is linked only when it was actually captured — a page that died before the
shot reads `no screenshot` — and each axe rule id links to its help page),
`report.junit.xml` (one testcase per finding + golden check; warn findings render as
skipped cases). A page that errors mid-run also saves `<variant>.error.png`
(`errorShot: true` in the report, linked from the HTML). A `size-mismatch` golden
diff saves a side-by-side `golden | current` composite as `<variant>.diff.png`
for triage. With `GITHUB_ACTIONS` set, error-level findings are additionally
emitted as `::error` annotations (capped at 50) and `report.sarif.json` (SARIF
2.1.0) is written for the code-scanning tab. With `GITHUB_STEP_SUMMARY` set, the run also
appends its job-summary section: a verdict line, a findings table (capped at 50 rows, the
cap is stated) and the machine-readable contract block in fenced `json`.

Exit codes: **0** clean (or only warn findings, or findings outside `--fail-on`),
**1** findings, **2** tool error, **130** interrupted (Ctrl+C kills the browser and
the `--serve` child before exiting).
Console output is ASCII-only (cp1251 safe).

## Agent contract (v1)

Every `report.json` carries an additive `contract` block conforming to
`contract/agent-contract-v1.schema.json` — the normalized envelope the whole audit line of
this product emits, so a coding agent parses one schema across tools and runs:

- `findings[].key` — sha256 of rule + location + message template (digit runs of 4+ masked),
  so the same finding keeps the same key across runs: the loop can distinguish
  "still broken" from "newly broken" and prove convergence.
- `findings[].action` — what closes this finding: `manual`, `re-pin`, `config-ignore`,
  `investigate` (`apply-fix` is reserved for tools with a fixer; web findings honestly
  carry `fixable: false`).
- `nextActions[]` — the machine next step after this run (e.g. the `--update --note` re-pin
  command when goldens failed).

The schema canon lives in this repo; `wtf-desktop-ui-audit` vendors a copy pinned by
sha256 test, and both sides validate their output against shared examples
(`contract/examples/`). Evolution is additive only.

## GitHub Actions

One composite action wraps the CLI for CI:

```yaml
- uses: wtfsoftware/wtf-web-ui-audit@main # floats on main; pin a release tag (vX.Y.Z) in real pipelines
  with:
    serve: npm run preview            # boots the app; the gate waits for the URL to answer
    config: ui-audit.config.json      # or: url: http://localhost:4173 for zero-config
```

The action runs `npm ci --omit=dev` inside its own checkout — the audited project is
untouched. Runner images ship Chrome, so no browser install step is needed (if you
want the bundled chromium instead, run `npx playwright-core install chromium` in a
step before). Findings appear as `::error` annotations, and `report.json` /
`report.html` land in the audited workspace under `outDir`, ready for an artifact
upload step. Goldens live in the audited repo; a golden diff fails the step.

## Development

```
npm test          # e2e self-test: bad fixture must trigger every rule (red-proof),
                  # good fixture must pass twice with a stable golden
npm run test:unit # pure-logic unit tests (vitest) for lib.mjs
npm run mutate    # Stryker mutation gate on lib.mjs (break: 70)
```

`lib.mjs` holds all pure logic (args, config, baseline, reports) and is unit- and
mutation-tested; `index.mjs` is the playwright harness covered by the e2e self-test.
`.github/workflows/ci.yml` runs both suites on ubuntu and windows (node 20/22) —
Chrome is preinstalled on both runner images, which exercises browser
auto-detection — plus the Stryker mutation gate as a separate job.

## Known limitations

- Region masks follow current bounding boxes (see `ignore` above).
- `checkLinks` needs the server to answer dead routes with a real 4xx; a dev
  server with history fallback answers 200 for everything.
- `checkLinks` fetches as a plain Node GET: cookies ride, localStorage does not. A route
  guarded by a client-read token (Authorization header built in JS) can read as
  logged-out and report `broken-link` where the browser would render fine.
- Crawled page names are route slugs deduped against the pages of the run at discovery
  time: adding a config page can change a discovered page's slug and orphan its golden
  (it is re-created on the next `--update`).
- Net baseline keys normalize digit runs of 4+ (`stabilizeNetKey`) so volatile ports and
  timestamps stop re-flagging; the trade-off is that two genuinely different errors
  differing only in a long number share one baseline slot.
- `minimatch` advisory (GHSA-g3hv-75wg-m249) in the dev-only stryker chain has no
  upstream fix; not shipped, globs are local-only.

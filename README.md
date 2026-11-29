# ui-audit

Headless UI quality gate for any web UI. One CLI, zero deps in the host project:
a11y (axe-core WCAG 2.2 AA), layout heuristics, HTTP status checks, perf budgets,
and golden-screenshot regression via playwright-core + your installed Chrome.

## Use from a project

```jsonc
// package.json (tool lives next to the project)
{ "scripts": { "ui-audit": "node ../ui-audit/index.mjs" } }
```

```jsonc
// ui-audit.config.json (in the project)
{
  "baseUrl": "http://127.0.0.1:4173",
  "viewports": [{ "width": 1280, "height": 800 }, { "width": 375, "height": 667 }],
  "colorScheme": "light",
  "channel": "chrome",
  "settleMs": 300,
  "axeTags": ["wcag2a", "wcag2aa", "wcag22aa"],
  "rules": { "*": "error", "tiny-font": "warn", "color-contrast": "error" },
  "minTapSize": 24,
  "minFontSize": 12,
  "checkOverlap": false,
  "checkFocus": true,
  "concurrency": 1,
  "budget": { "lcpMs": 2500, "ttfbMs": 800 },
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
- `pages[].path` — relative to `baseUrl`; if no `baseUrl`, a file path relative to
  the config, audited via `file://` (static landing pages).
- `actions` run before the audit: `wait` (ms), `click`, `clickText`, `fill` (+`text`),
  `press`, `waitFor`, `scroll`, `check`, `uncheck`, `hover`.
- `ignore` — CSS selectors masked (painted over) in the golden diff. The mask follows
  the element's *current* bounding box: if it moves, the diff at its new location is
  no longer masked (known trade-off of region masks).
- `rules` sets severity per rule id (`off` | `warn` | `error`, `"*"` wildcard,
  default error). Warn findings are reported but exit 0. Legacy `ignoreRules: [id]`
  still works (maps to `off`).
- `ignoreConsole`/`ignoreRequests` — case-insensitive regex strings for third-party
  noise (favicon failures are always ignored).
- `budget` — perf budgets from the Performance API: `lcpMs`, `ttfbMs`, `loadMs`.

## CLI

```
node ../ui-audit/index.mjs                      # audit, exit 1 on findings
node ../ui-audit/index.mjs --update             # re-pin goldens (intentional redesign)
node ../ui-audit/index.mjs --update-baseline    # pin current findings as the baseline
node ../ui-audit/index.mjs --pages a,b          # subset by page name
node ../ui-audit/index.mjs --serve "npx vite preview --port 4173"
node ../ui-audit/index.mjs --base-url http://h  # overrides config baseUrl
node ../ui-audit/index.mjs --out dir --concurrency 4
node ../ui-audit/index.mjs --version           # print tool version
```

Unknown flags are a tool error (exit 2), never silently swallowed.

## Versioning and updates

Connected projects run a **shared checkout** (`node ../ui-audit/index.mjs`), so an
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
hit-testing); console/page errors and failed requests (severity via `rules.net`);
perf budgets; golden screenshot diff.

## Goldens and determinism

Deterministic launch args (`--force-color-profile=srgb`, `--disable-lcd-text`,
`--hide-scrollbars`, `--font-render-hinting=none`, fixed `deviceScaleFactor`) keep
pixel diffs stable. A page error isolates to that page (`status:"error"` in the
report); the run continues.

Golden files are keyed by variant and OS — font rendering differs per platform, so
Windows and Linux do not fight over one file:

```
<name>@<width>x<height>-<scheme>[+rm].<os>.png     e.g. home@1280x800-light.win.png
```

Commit goldens; re-pin with `--update` only after a deliberate redesign.

## Baseline ratchet

Legacy UI with hundreds of findings: `--update-baseline` writes
`ui-audit.baseline.json` (`{ version, entries: { "variant|kind|rule": count } }`).
The gate then fails only on counts *above* the pinned per-rule counts; disappeared
findings are reported as `fixed` (re-run `--update-baseline` to shrink the baseline
back). Warn-severity findings never enter the baseline.

## Reports and CI

`<outDir>/report.json` (full detail, UTF-8), `report.html` (self-contained page
with screenshots and diff overlay), `report.junit.xml` (one testcase per finding +
golden check). With `GITHUB_ACTIONS` set, error-level findings are additionally
emitted as `::error` annotations (capped at 50).

Exit codes: **0** clean (or only warn findings), **1** findings, **2** tool error.
Console output is ASCII-only (cp1251 safe).

## Development

```
npm test          # e2e self-test: bad fixture must trigger every rule (red-proof),
                  # good fixture must pass twice with a stable golden
npm run test:unit # pure-logic unit tests (vitest) for lib.mjs
npm run mutate    # Stryker mutation gate on lib.mjs (break: 70)
```

`lib.mjs` holds all pure logic (args, config, baseline, reports) and is unit- and
mutation-tested; `index.mjs` is the playwright harness covered by the e2e self-test.

## Known limitations

- Region masks follow current bounding boxes (see `ignore` above).
- `minimatch` advisory (GHSA-g3hv-75wg-m249) in the dev-only stryker chain has no
  upstream fix; not shipped, globs are local-only.

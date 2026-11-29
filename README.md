# ui-audit

Headless UI quality gate for any web UI. One CLI, zero deps in the host project:
a11y (axe-core WCAG 2.2 AA), layout heuristics, and golden-screenshot regression
via playwright-core + your installed Chrome.

## Use from a project

```jsonc
// package.json (tool lives next to the project)
{ "scripts": { "ui-audit": "node ../ui-audit/index.mjs" } }
```

```jsonc
// ui-audit.config.json (in the project)
{
  "baseUrl": "http://127.0.0.1:4173",
  "viewport": { "width": 1280, "height": 800 },
  "colorScheme": "light",
  "channel": "chrome",
  "settleMs": 300,
  "axeTags": ["wcag2a", "wcag2aa", "wcag22aa"],
  "ignoreRules": [],
  "minTapSize": 24,
  "minFontSize": 12,
  "diff": { "maxDiffRatio": 0.002, "pixelThreshold": 0.1 },
  "goldenDir": "goldens",
  "outDir": "ui-audit-report",
  "pages": [
    { "name": "home", "path": "/" },
    { "name": "free-play", "path": "/", "actions": [{ "clickText": "Free Play" }], "ignore": ["canvas"] }
  ]
}
```

- `pages[].path` — relative to `baseUrl`; if no `baseUrl`, a file path relative to
  the config, audited via `file://` (static landing pages).
- `actions` before audit: `{ "click": "css" }`, `{ "clickText": "label" }`, `{ "wait": ms }`.
- `ignore` — CSS selectors masked out of the golden diff (animated canvases).

```
node ../ui-audit/index.mjs                 # audit, exit 1 on findings
node ../ui-audit/index.mjs --update        # re-pin goldens (intentional redesign)
node ../ui-audit/index.mjs --pages a,b     # subset
node ../ui-audit/index.mjs --serve "npx vite preview --port 4173"
```

Checks per page: axe-core violations; `page-overflow-x` (horizontal scrollbar);
`clipped-text` (hidden overflow without ellipsis); `tiny-font` (< 12px);
`small-target` (tap targets < 24x24, WCAG 2.2 size exception for inline links);
console/page errors and failed requests; golden screenshot diff.

Exit codes: 0 clean, 1 findings, 2 tool error. Console is ASCII-only (cp1251
safe); full findings with original text in `<outDir>/report.json`.
Goldens are per-OS (font rendering); commit them, re-pin with `--update`
after deliberate redesigns.

Tool self-test: `npm test` (bad fixture must trigger every rule, good fixture
must pass twice with a stable golden).

// lib.mjs — pure ui-audit logic: CLI args, config normalization, variant keys,
// baseline ratchet, JUnit/HTML/GitHub reports. No browser, no playwright here:
// this module is unit- and mutation-tested directly (tests/lib.test.mjs).

const FLAG_SPEC = {
  config: 'value',
  pages: 'value',
  update: 'flag',
  'update-baseline': 'flag',
  serve: 'value',
  'base-url': 'value',
  out: 'value',
  concurrency: 'value',
  help: 'flag',
  version: 'flag',
  init: 'flag',
  'capture-login': 'value',
  headless: 'flag',
};

const camel = (s) => s.replace(/-([a-z])/g, (_, c) => c.toUpperCase());

// Strict flag parsing: every flag is declared, unknown ones are a tool error.
// One bare positional token is the url under audit; a second one is an error.
// Hyphenated flags also get a camelCase alias (args['base-url'] === args.baseUrl).
export function parseArgs(argv) {
  const a = { update: false, 'update-baseline': false, help: false, version: false, init: false };
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (!t.startsWith('--')) {
      // one bare token = the site under audit: `ui-audit http://localhost:5173`
      if (a.url !== undefined) throw new Error(`unexpected argument: ${t}`);
      a.url = t;
      continue;
    }
    const name = t.slice(2);
    const spec = FLAG_SPEC[name];
    if (!spec) throw new Error(`unknown flag: --${name} (see --help)`);
    if (spec === 'flag') a[name] = true;
    else {
      const v = argv[++i];
      if (v === undefined) throw new Error(`--${name} requires a value`);
      a[name] = v;
    }
  }
  // derive aliases from the flag spec, unconditionally: self-assign for non-hyphen keys is a no-op,
  // and this keeps the directive-free (no equivalent mutants on this line)
  for (const name of Object.keys(FLAG_SPEC)) a[camel(name)] = a[name];
  if (a.url !== undefined && a.baseUrl !== undefined && a.url !== a.baseUrl)
    throw new Error(`url given twice: "${a.url}" and --base-url "${a.baseUrl}"`);
  return a;
}

export const USAGE =
  'usage: ui-audit [url] [--config ui-audit.config.json] [--pages a,b] [--update] [--update-baseline] ' +
  '[--serve "<start cmd>"] [--base-url <url>] [--out <dir>] [--concurrency N] [--init] ' +
  '[--capture-login <url|path>] [--headless] [--version]';

// --init template: port guessed from package.json scripts (explicit --port or a
// localhost URL win, then framework defaults, then vite's 5173); everything else
// stays at tool defaults so the config reads as little as possible.
export function scaffoldConfig(pkg) {
  const s = pkg?.scripts ?? {};
  // Stryker disable next-line StringLiteral: the injected marker has no digits and no framework token, so the port regexes cannot observe it
  const text = `${s.dev ?? ''} ${s.start ?? ''}`;
  const port =
    (text.match(/--port[= ](\d{2,5})/) ?? text.match(/(?:localhost|127\.0\.0\.1):(\d{4,5})/))?.[1] ??
    (/\bnext\b/.test(text) ? '3000' : /react-scripts|\bng serve\b|\bng start\b/.test(text) ? '4200' : '5173');
  return {
    baseUrl: `http://localhost:${port}`,
    viewports: [
      { width: 1280, height: 800 },
      { width: 375, height: 812 },
    ],
    pages: [{ name: 'home', path: '/' }],
  };
}

const isInt = (n) => Number.isInteger(n);
const fail = (msg) => {
  throw new Error(`config: ${msg}`);
};

export const ACTION_KEYS = new Set(['wait', 'click', 'clickText', 'fill', 'press', 'waitFor', 'scroll', 'check', 'uncheck', 'hover']);

function validateAction(pageName, a) {
  if (!a || typeof a !== 'object' || Array.isArray(a)) fail(`page ${pageName}: action must be an object, got ${JSON.stringify(a)}`);
  // every (not some): a typo'd key next to a valid one must not slip through silently
  if (!Object.keys(a).every((k) => ACTION_KEYS.has(k) || k === 'text')) fail(`page ${pageName}: unknown action ${JSON.stringify(a)}`);
  if ('fill' in a && typeof a.text !== 'string') fail(`page ${pageName}: fill needs a string "text"`);
  if ('wait' in a && !(isInt(a.wait) && a.wait >= 0)) fail(`page ${pageName}: wait must be a non-negative integer`);
}

// Compiles ignoreConsole/ignoreRequests string patterns; bad regex = config error.
export function compileFilters(list, what) {
  return (list ?? []).map((p) => {
    if (typeof p !== 'string') fail(`${what}: pattern must be a string, got ${JSON.stringify(p)}`);
    try {
      return new RegExp(p, 'i');
    } catch (e) {
      fail(`${what}: invalid regex ${JSON.stringify(p)} (${e.message})`);
    }
  });
}

// Same-origin navigable targets for the link checker: absolute http(s) URLs with
// the hash stripped, deduped, capped at max; other schemes are never fetched.
export function extractLinks(baseHref, hrefs, max) {
  const out = [];
  const seen = new Set();
  const base = new URL(baseHref);
  for (const h of hrefs) {
    let u;
    try {
      u = new URL(h, baseHref);
    } catch {
      continue;
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') continue;
    u.hash = '';
    if (u.origin !== base.origin || seen.has(u.href) || u.href === base.href) continue;
    seen.add(u.href);
    out.push(u.href);
    if (out.length >= max) break;
  }
  return out;
}

// Applies defaults + backward compat (viewport->viewports, colorScheme list,
// ignoreRules->rules severity map) and validates everything. Throws Error('config: ...').
export function normalizeConfig(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) fail('must be a JSON object');
  const cfg = { ...raw };

  if (!Array.isArray(cfg.pages) || cfg.pages.length === 0) fail('pages must be a non-empty array');
  const seen = new Set();
  for (const p of cfg.pages) {
    if (!p || typeof p !== 'object') fail(`page entry must be an object: ${JSON.stringify(p)}`);
    if (typeof p.name !== 'string' || !p.name.trim()) fail(`page needs a non-empty "name": ${JSON.stringify(p)}`);
    if (seen.has(p.name)) fail(`duplicate page name "${p.name}" (goldens and report entries would collide)`);
    seen.add(p.name);
    if (typeof p.path !== 'string' || !p.path) fail(`page ${p.name} needs a "path"`);
    if (p.actions !== undefined) {
      if (!Array.isArray(p.actions)) fail(`page ${p.name}: actions must be an array`);
      for (const a of p.actions) validateAction(p.name, a);
    }
    if (p.ignore !== undefined && (!Array.isArray(p.ignore) || p.ignore.some((s) => typeof s !== 'string')))
      fail(`page ${p.name}: ignore must be an array of CSS selectors`);
    if (p.viewports !== undefined) validateViewports(p.viewports, `page ${p.name}.viewports`);
  }

  if (cfg.viewports === undefined) cfg.viewports = cfg.viewport !== undefined ? [cfg.viewport] : [{ width: 1280, height: 800 }];
  validateViewports(cfg.viewports, 'viewports');

  if (cfg.colorScheme !== undefined && !['light', 'dark', 'no-preference'].includes(cfg.colorScheme))
    fail(`colorScheme must be light|dark|no-preference, got ${JSON.stringify(cfg.colorScheme)}`);
  if (cfg.reducedMotion !== undefined && typeof cfg.reducedMotion !== 'boolean') fail('reducedMotion must be a boolean');

  const rules = { ...(cfg.rules ?? {}) };
  for (const id of cfg.ignoreRules ?? []) rules[id] = 'off'; // backward compat
  for (const [id, sev] of Object.entries(rules))
    if (!['off', 'warn', 'error'].includes(sev)) fail(`rules["${id}"] must be "off"|"warn"|"error", got ${JSON.stringify(sev)}`);
  cfg.rules = rules;

  cfg.ignoreConsoleRe = compileFilters(cfg.ignoreConsole, 'ignoreConsole');
  cfg.ignoreRequestsRe = compileFilters(cfg.ignoreRequests, 'ignoreRequests');

  cfg.diff = { maxDiffRatio: 0.002, pixelThreshold: 0.1, ...(cfg.diff ?? {}) };
  if (!(cfg.diff.maxDiffRatio >= 0 && cfg.diff.maxDiffRatio <= 1)) fail('diff.maxDiffRatio must be within 0..1');
  if (!(cfg.diff.pixelThreshold >= 0 && cfg.diff.pixelThreshold <= 1)) fail('diff.pixelThreshold must be within 0..1');

  cfg.concurrency = cfg.concurrency ?? 1;
  if (!isInt(cfg.concurrency) || cfg.concurrency < 1 || cfg.concurrency > 8) fail('concurrency must be an integer 1..8');

  if (cfg.budget !== undefined) {
    if (cfg.budget === null || typeof cfg.budget !== 'object') fail('budget must be an object');
    for (const [k, v] of Object.entries(cfg.budget)) {
      if (!['lcpMs', 'ttfbMs', 'loadMs', 'cls'].includes(k)) fail(`budget: unknown key "${k}" (lcpMs|ttfbMs|loadMs|cls)`);
      if (!(typeof v === 'number' && v >= 0)) fail(`budget.${k} must be a non-negative number`);
      if (k === 'cls' && v > 1) fail('budget.cls must be within 0..1');
    }
  }

  if (cfg.checkLinks !== undefined && typeof cfg.checkLinks !== 'boolean') fail('checkLinks must be a boolean');
  cfg.checkLinks = cfg.checkLinks ?? false;
  if (cfg.maxLinks !== undefined && !(isInt(cfg.maxLinks) && cfg.maxLinks >= 1 && cfg.maxLinks <= 500))
    fail('maxLinks must be an integer 1..500');
  cfg.maxLinks = cfg.maxLinks ?? 30;

  if (cfg.storageState !== undefined && !(typeof cfg.storageState === 'string' && cfg.storageState.trim()))
    fail('storageState must be a non-empty path string (captured with --capture-login)');

  if (cfg.settleMs !== undefined && !(isInt(cfg.settleMs) && cfg.settleMs >= 0)) fail('settleMs must be a non-negative integer');
  if (cfg.actionTimeoutMs !== undefined && !(isInt(cfg.actionTimeoutMs) && cfg.actionTimeoutMs >= 100 && cfg.actionTimeoutMs <= 120000))
    fail('actionTimeoutMs must be an integer 100..120000');
  return cfg;
}

function validateViewports(vps, where) {
  if (!Array.isArray(vps) || vps.length === 0) fail(`${where} must be a non-empty array`);
  for (const v of vps)
    if (!v || !isInt(v.width) || !isInt(v.height) || v.width < 120 || v.height < 120)
      fail(`${where}: each viewport needs integer width/height >= 120, got ${JSON.stringify(v)}`);
}

// Rule severity: exact id, then "*" wildcard, default error.
export function resolveSeverity(rules, id) {
  return (rules && (rules[id] ?? rules['*'])) || 'error';
}

// A run target is page x viewport x colorScheme x reducedMotion.
export function variantKey(name, vp, scheme, rm) {
  return `${name}@${vp.width}x${vp.height}-${scheme}${rm ? '+rm' : ''}`;
}

export function osTag(platform) {
  return { win32: 'win', darwin: 'mac', linux: 'linux' }[platform] ?? (String(platform).replace(/[^a-z0-9]/gi, '') || 'other');
}

// Goldens are keyed by variant + OS: font rendering differs per OS, the
// committed golden must not make Windows and Linux fight over one file.
export function goldenName(key, platform) {
  return `${key}.${osTag(platform)}.png`;
}

export function baselineKey(vkey, kind, rule) {
  return `${vkey}|${kind}|${rule}`;
}

// Ratchet: findings <= baseline count per key pass; above it are regressions.
// keys: array of baselineKey strings (error severity only).
export function applyBaseline(entries, keys) {
  const newFindings = [];
  const cur = {};
  for (const k of keys) {
    cur[k] = (cur[k] ?? 0) + 1;
    if (cur[k] > (entries?.[k] ?? 0)) newFindings.push(k);
  }
  let fixed = 0;
  for (const [k, n] of Object.entries(entries ?? {})) if ((cur[k] ?? 0) < n) fixed++;
  return { newFindings, fixed };
}

export function buildBaseline(keys) {
  const entries = {};
  for (const k of keys) entries[k] = (entries[k] ?? 0) + 1;
  return { version: 1, entries };
}

export function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const xmlSafe = (s) =>
  String(s)
    // eslint-disable-next-line no-control-regex
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

// JUnit XML: one testcase per finding plus the golden-diff check per variant.
export function buildJUnit(report) {
  const parts = [];
  let total = 0;
  let failures = 0;
  for (const p of report.pages) {
    const cases = [];
    const add = (name, finding) => {
      total++;
      cases.push(
        finding
          ? `    <testcase classname="${xmlSafe(p.name)}" name="${xmlSafe(name)}"><failure message="${xmlSafe(finding)}">${xmlSafe(finding)}</failure></testcase>`
          : `    <testcase classname="${xmlSafe(p.name)}" name="${xmlSafe(name)}"/>`,
      );
    };
    for (const v of p.axe) if (v.level !== 'warn') add(`axe:${v.id}`, v.nodes.join(' ; ').slice(0, 500));
    for (const h of p.heuristics) if (h.level !== 'warn') add(`heur:${h.rule}`, `${h.selector} ${h.detail ?? ''}`.slice(0, 500));
    for (const c of p.consoleErrors) if (c.level !== 'warn') add('net', c.message);
    const diffBad = p.diff.status === 'fail' || p.diff.status === 'size-mismatch';
    add(`golden:${p.diff.status}`, diffBad ? `diff ${p.diff.status} ratio=${p.diff.ratio}` : null);
    if (p.status === 'error') add('page-error', p.error);
    const suiteFail = cases.filter((c) => c.includes('<failure')).length;
    failures += suiteFail;
    parts.push(`  <testsuite name="${xmlSafe(p.name)}" tests="${cases.length}" failures="${suiteFail}">\n${cases.join('\n')}\n  </testsuite>`);
  }
  return `<?xml version="1.0" encoding="UTF-8"?>\n<testsuites name="ui-audit" tests="${total}" failures="${failures}">\n${parts.join('\n')}\n</testsuites>\n`;
}

// GitHub Actions workflow commands (only emitted when GITHUB_ACTIONS is set).
export function ghLines(report, cap = 50) {
  const esc = (s) => String(s).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
  const lines = [];
  for (const p of report.pages) {
    const push = (rule, msg) => {
      if (lines.length < cap) lines.push(`::error title=ui-audit ${esc(p.name)} [${esc(rule)}]::${esc(msg)}`);
    };
    for (const v of p.axe) if (v.level !== 'warn') push(v.id, v.nodes.join(' ; '));
    for (const h of p.heuristics) if (h.level !== 'warn') push(h.rule, `${h.selector} ${h.detail ?? ''}`);
    for (const c of p.consoleErrors) if (c.level !== 'warn') push('net', c.message);
    if (p.diff.status === 'fail' || p.diff.status === 'size-mismatch') push('golden', `diff ${p.diff.status} ratio=${p.diff.ratio}`);
    if (p.status === 'error') push('page-error', p.error ?? '');
  }
  return lines;
}

// Self-contained HTML report (no JS, links to screenshots next to it).
export function buildHtmlReport(report) {
  const findingRow = (kind, id, extra) => `<li><b>${escapeHtml(kind)}:${escapeHtml(id)}</b> ${escapeHtml(extra)}</li>`;
  const pages = report.pages
    .map((p) => {
      const bad = p.newFindings > 0 || p.diff.status === 'fail' || p.diff.status === 'size-mismatch' || p.status === 'error';
      const warn = (a) => a.filter((x) => x.level === 'warn').length;
      const shots = [`<a href="${encodeURIComponent(p.name)}.current.png">screenshot</a>`];
      if (p.diff.status === 'fail') shots.push(`<a href="${encodeURIComponent(p.name)}.diff.png">diff overlay</a>`);
      if (p.errorShot) shots.push(`<a href="${encodeURIComponent(p.name)}.error.png">failure screenshot</a>`);
      return `<section class="${bad ? 'fail' : 'pass'}">
<h2>${escapeHtml(p.name)} — ${p.status === 'error' ? 'ERROR' : bad ? 'FAIL' : 'PASS'}</h2>
<p>url: <code>${escapeHtml(p.url)}</code> · golden: ${escapeHtml(p.diff.status)} (${(p.diff.ratio * 100).toFixed(3)}%) · new=${p.newFindings} warn=${warn(p.axe) + warn(p.heuristics) + warn(p.consoleErrors)} fixed=${p.baselineFixed}${p.perf ? ` · lcp=${p.perf.lcp}ms ttfb=${p.perf.ttfb}ms load=${p.perf.loadMs}ms${p.perf.cls != null ? ` cls=${p.perf.cls}` : ''}` : ''}</p>
<p>${shots.join(' · ')}</p>
${p.error ? `<pre>${escapeHtml(p.error)}</pre>` : ''}
<ul>${p.axe.map((v) => findingRow('axe', v.id, `(${v.impact}${v.level === 'warn' ? ', warn' : ''}) ${v.nodes.join(' ; ')}`)).join('')}
${p.heuristics.map((h) => findingRow('heur', h.rule, `${h.selector} "${h.text}" ${h.detail ?? ''}${h.level === 'warn' ? ' (warn)' : ''}`)).join('')}
${p.consoleErrors.map((c) => findingRow('net', 'console/request', c.message + (c.level === 'warn' ? ' (warn)' : ''))).join('')}</ul>
</section>`;
    })
    .join('\n');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>ui-audit report</title>
<style>body{font-family:system-ui,sans-serif;margin:24px;max-width:1080px}section{border:1px solid #ccc;border-radius:8px;padding:8px 16px;margin:12px 0}section.fail{border-color:#c33}section.pass{border-color:#3a3}h1,h2{margin:.4em 0}code{background:#f4f4f4;padding:1px 4px}ul{margin:.3em 0}</style>
</head><body>
<h1>ui-audit — ${new Date(report.generatedAt).toISOString()}</h1>
<p>${report.pages.length} page variants · base url <code>${escapeHtml(report.baseUrl || '(file mode)')}</code>${report.baseline ? ` · baseline: ${escapeHtml(report.baseline)}` : ''}</p>
${pages}
</body></html>
`;
}

// lib.mjs — pure wtf-web-ui-audit logic: CLI args, config normalization, variant keys,
// baseline ratchet, JUnit/HTML/GitHub reports. No browser, no playwright here:
// this module is unit- and mutation-tested directly (tests/lib.test.mjs).
// The single IO exception is writeAtomic below (fs injectable, so tests stay pure).
import defaultFs from 'node:fs';
import { createHash } from 'node:crypto';

// Published files are atomic: write a tmp sibling, then rename (same volume, so a
// concurrent reader sees old or new content, never a half-written baseline/report).
// On failure the tmp sibling is removed and the last good file stays in place.
export function writeAtomic(file, data, f = defaultFs) {
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    f.writeFileSync(tmp, data);
    f.renameSync(tmp, file);
  } catch (e) {
    try {
      f.unlinkSync(tmp);
    } catch {
      /* tmp never created or already gone */
    }
    throw e;
  }
}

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
  'fail-on': 'value',
  validate: 'flag',
  note: 'value',
  crawl: 'value',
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
      // one bare token = the site under audit: `wtf-web-ui-audit http://localhost:5173`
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

// --fail-on categories: which failure kinds actually flip the exit code.
// 'perf' is separate from 'heur': budget breaches are capacity signals, teams
// gate layout findings and perf budgets independently.
export const FAIL_KINDS = ['axe', 'heur', 'perf', 'net', 'golden', 'page'];
export function parseFailOn(value) {
  const kinds = String(value ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  if (kinds.length === 0) throw new Error(`--fail-on needs at least one of ${FAIL_KINDS.join('|')}`);
  for (const k of kinds) if (!FAIL_KINDS.includes(k)) throw new Error(`--fail-on: unknown category "${k}" (${FAIL_KINDS.join('|')})`);
  return new Set(kinds);
}

export const USAGE =
  'usage: wtf-web-ui-audit [url] [--config ui-audit.config.json] [--pages a,b] [--update] [--update-baseline] ' +
  '[--serve "<start cmd>"] [--base-url <url>] [--out <dir>] [--concurrency N] [--init] ' +
  '[--capture-login <url|path>] [--headless] [--fail-on <axe|heur|perf|net|golden|page>] [--validate] [--version]\n' +
  '       --note "<reason>" accompanies --update/--update-baseline; every re-pin is journaled to ui-audit.goldens.log\n' +
  '       wtf-web-ui-audit [url] --crawl <1..200>    # also audit same-origin links found on the pages\n' +
  '       wtf-web-ui-audit-mcp                       # MCP server (stdio): web_ui_audit_run / web_ui_audit_validate';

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

// Command keys: exactly one per action (the executor if-chains, so extra
// command keys would be phantom controls the executor silently drops).
export const ACTION_CMDS = new Set(['wait', 'click', 'clickText', 'fill', 'press', 'waitFor', 'scroll', 'check', 'uncheck', 'hover']);
// 'state' is a modifier valid only on waitFor (index.mjs runActions reads it there).
export const ACTION_KEYS = new Set([...ACTION_CMDS, 'state']);

function validateAction(pageName, a) {
  if (!a || typeof a !== 'object' || Array.isArray(a)) fail(`page ${pageName}: action must be an object, got ${JSON.stringify(a)}`);
  const keys = Object.keys(a);
  // every (not some): a typo'd key next to a valid one must not slip through silently
  if (!keys.every((k) => ACTION_KEYS.has(k) || k === 'text')) fail(`page ${pageName}: unknown action ${JSON.stringify(a)}`);
  if (keys.filter((k) => ACTION_CMDS.has(k)).length !== 1) fail(`page ${pageName}: action needs exactly one command key, got ${JSON.stringify(a)}`);
  if ('state' in a) {
    if (!('waitFor' in a)) fail(`page ${pageName}: "state" is only valid on a waitFor action`);
    if (!['attached', 'detached', 'visible', 'hidden'].includes(a.state))
      fail(`page ${pageName}: waitFor state must be attached|detached|visible|hidden, got ${JSON.stringify(a.state)}`);
  }
  if ('fill' in a && typeof a.text !== 'string') fail(`page ${pageName}: fill needs a string "text"`);
  if ('wait' in a && !(isInt(a.wait) && a.wait >= 0 && a.wait <= 120000)) fail(`page ${pageName}: wait must be an integer 0..120000`);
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

// --crawl <max>: how many discovered same-origin pages may join the run.
export function parseCrawl(value) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 200) throw new Error(`--crawl must be an integer 1..200, got "${value}"`);
  return n;
}

// Crawl frontier: same-origin http(s) hrefs (hash routes kept — for an SPA the
// hash IS the route), minus pages already queued, deduped, capped at max.
// Unlike extractLinks the hash is NOT stripped: `/#/settings` is a target here.
export function crawlFrontier(baseUrl, queued, hrefs, max) {
  const out = [];
  const seen = new Set(queued);
  const base = new URL(baseUrl);
  for (const h of hrefs) {
    let u;
    try {
      u = new URL(h, baseUrl);
    } catch {
      continue;
    }
    // no scheme guard: any non-http(s) URL has an opaque 'null' origin and can
    // never equal an http(s) base origin — the origin check is the scheme gate.
    u.hash = u.hash.split('?')[0]; // a query inside the hash would only fork routes by tracking params
    if (u.origin !== base.origin || seen.has(u.href)) continue;
    seen.add(u.href);
    out.push(u.href);
    if (out.length >= max) break;
  }
  return out;
}

// Page name for a discovered URL: route (path+hash) sanitized to the golden-safe
// [A-Za-z0-9._-]+ charset, lowercased (Windows file names are case-insensitive),
// uniquified against `taken` with a numeric suffix.
export function crawlName(href, taken) {
  const u = new URL(href);
  // slice(1) drops the leading '/' the sanitizer would only turn into a dash.
  // Stryker disable next-line MethodExpression: dropping slice(1) is unobservable — '/' sanitizes to '-' and the leading strip below removes it
  const path = u.pathname.slice(1);
  const route = `${path}${u.hash}`
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[-.]+/, '') // trailing runs are trimmed after the slice below — before it they would be redundant
    .slice(0, 60)
    .replace(/[-.]+$/g, '');
  const base = route || 'root';
  if (!taken.has(base)) {
    taken.add(base);
    return base;
  }
  for (let i = 2; ; i++) {
    const cand = `${base}-${i}`;
    if (taken.has(cand)) continue;
    taken.add(cand);
    return cand;
  }
}

// Declared config surface: anything else is a typo (or a stale key) and would
// silently do nothing — the phantom-control class this tool rejects for actions.
const TOP_LEVEL_KEYS = new Set([
  'baseUrl', 'pages', 'viewport', 'viewports', 'colorScheme', 'reducedMotion',
  'outDir', 'goldenDir', 'baseline', 'storageState', 'rules', 'ignoreRules',
  'ignoreConsole', 'ignoreRequests', 'diff', 'concurrency', 'budget',
  'checkLinks', 'maxLinks', 'settleMs', 'actionTimeoutMs', 'idleTimeoutMs', 'evaluateTimeoutMs',
  'axeTags', 'minTapSize', 'minFontSize', 'checkOverlap', 'checkFocus',
  'deviceScaleFactor', 'locale', 'channel', 'executablePath', 'launchArgs',
]);
const PAGE_KEYS = new Set(['name', 'path', 'actions', 'ignore', 'axeExclude', 'viewports', 'colorScheme', 'reducedMotion', 'fullPage']);

// Applies defaults + backward compat (viewport->viewports, colorScheme list,
// ignoreRules->rules severity map) and validates everything. Throws Error('config: ...').
export function normalizeConfig(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) fail('must be a JSON object');
  const cfg = { ...raw };

  for (const k of Object.keys(cfg)) if (!TOP_LEVEL_KEYS.has(k)) fail(`unknown top-level key "${k}" (see README config reference)`);
  if (!Array.isArray(cfg.pages) || cfg.pages.length === 0) fail('pages must be a non-empty array');
  const seen = new Set();
  for (const p of cfg.pages) {
    if (!p || typeof p !== 'object') fail(`page entry must be an object: ${JSON.stringify(p)}`);
    if (typeof p.name !== 'string' || !p.name.trim()) fail(`page needs a non-empty "name": ${JSON.stringify(p)}`);
    // names land in file names (goldens, screenshots): no separators, no traversal
    if (!/^[A-Za-z0-9._-]+$/.test(p.name)) fail(`page name must match [A-Za-z0-9._-]+ (used in file names): ${JSON.stringify(p.name)}`);
    if (seen.has(p.name)) fail(`duplicate page name "${p.name}" (goldens and report entries would collide)`);
    seen.add(p.name);
    for (const k of Object.keys(p)) if (!PAGE_KEYS.has(k)) fail(`page ${p.name}: unknown key "${k}"`);
    if (typeof p.path !== 'string' || !p.path) fail(`page ${p.name} needs a "path"`);
    if (p.actions !== undefined) {
      if (!Array.isArray(p.actions)) fail(`page ${p.name}: actions must be an array`);
      for (const a of p.actions) validateAction(p.name, a);
    }
    if (p.ignore !== undefined && (!Array.isArray(p.ignore) || p.ignore.some((s) => typeof s !== 'string')))
      fail(`page ${p.name}: ignore must be an array of CSS selectors`);
    if (p.axeExclude !== undefined && (!Array.isArray(p.axeExclude) || p.axeExclude.some((s) => typeof s !== 'string')))
      fail(`page ${p.name}: axeExclude must be an array of CSS selectors`);
    if (p.viewports !== undefined) validateViewports(p.viewports, `page ${p.name}.viewports`);
    if (p.fullPage !== undefined && typeof p.fullPage !== 'boolean') fail(`page ${p.name}: fullPage must be a boolean`);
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

  if (cfg.settleMs !== undefined && !(isInt(cfg.settleMs) && cfg.settleMs >= 0 && cfg.settleMs <= 120000)) fail('settleMs must be an integer 0..120000');
  if (cfg.actionTimeoutMs !== undefined && !(isInt(cfg.actionTimeoutMs) && cfg.actionTimeoutMs >= 100 && cfg.actionTimeoutMs <= 120000))
    fail('actionTimeoutMs must be an integer 100..120000');
  if (cfg.idleTimeoutMs !== undefined && !(isInt(cfg.idleTimeoutMs) && cfg.idleTimeoutMs >= 0)) fail('idleTimeoutMs must be a non-negative integer');
  if (cfg.evaluateTimeoutMs !== undefined && !(isInt(cfg.evaluateTimeoutMs) && cfg.evaluateTimeoutMs >= 1000))
    fail('evaluateTimeoutMs must be an integer >= 1000');

  // types for everything index.mjs resolves into paths/URLs/options at runtime:
  // wrong types must be exit-2 config errors, not TypeErrors mid-run
  for (const k of ['outDir', 'goldenDir', 'baseline'])
    if (cfg[k] !== undefined && !(typeof cfg[k] === 'string' && cfg[k].trim())) fail(`${k} must be a non-empty path string`);
  if (cfg.baseUrl !== undefined) {
    if (typeof cfg.baseUrl !== 'string') fail('baseUrl must be a string');
    if (cfg.baseUrl && !/^https?:\/\//i.test(cfg.baseUrl)) fail(`baseUrl must be an http(s) URL, got ${JSON.stringify(cfg.baseUrl)}`);
  }
  if (cfg.axeTags !== undefined && (!Array.isArray(cfg.axeTags) || cfg.axeTags.some((t) => typeof t !== 'string'))) fail('axeTags must be an array of strings');
  if (cfg.launchArgs !== undefined && (!Array.isArray(cfg.launchArgs) || cfg.launchArgs.some((t) => typeof t !== 'string'))) fail('launchArgs must be an array of strings');
  if (cfg.minTapSize !== undefined && !(typeof cfg.minTapSize === 'number' && cfg.minTapSize >= 0)) fail('minTapSize must be a number >= 0 (0 disables)');
  if (cfg.minFontSize !== undefined && !(typeof cfg.minFontSize === 'number' && cfg.minFontSize > 0)) fail('minFontSize must be a number > 0');
  for (const k of ['checkOverlap', 'checkFocus']) if (cfg[k] !== undefined && typeof cfg[k] !== 'boolean') fail(`${k} must be a boolean`);
  if (cfg.deviceScaleFactor !== undefined && !(typeof cfg.deviceScaleFactor === 'number' && cfg.deviceScaleFactor > 0)) fail('deviceScaleFactor must be a positive number');
  for (const k of ['locale', 'channel', 'executablePath']) if (cfg[k] !== undefined && typeof cfg[k] !== 'string') fail(`${k} must be a string`);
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

// A run target is page x viewport x colorScheme x reducedMotion (x fullPage:
// a full-page capture has different pixel dimensions, so it gets its own golden).
export function variantKey(name, vp, scheme, rm, fp) {
  return `${name}@${vp.width}x${vp.height}-${scheme}${rm ? '+rm' : ''}${fp ? '+fp' : ''}`;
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

// Net messages embed volatile parts (ports, timestamps, request ids), which make
// the ratchet un-pinnable: mask digit runs of 4+ so the key survives machine
// moves. HTTP statuses are 3 digits and stay distinguishable.
export function stabilizeNetKey(rule) {
  return String(rule).replace(/\d{4,}/g, '#');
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

// ---- agent-contract v1 (contract/agent-contract-v1.schema.json) ----
// Normalized finding envelope both audit tools of this product line emit, so an
// agent coding loop reads one schema across runs and tools. Additive: the
// tool-native report.json fields stay untouched next to the contract block.

export function sha256(data) {
  return createHash('sha256').update(data).digest('hex');
}

// Stable identity of one finding: same finding -> same key in any later run, so
// the loop distinguishes "still broken" from "newly broken". Message digits are
// masked by the net-key rule (ports/timings churn, HTTP statuses stay distinct).
export function findingKey(rule, locIdentity, message) {
  return sha256(`${rule}|${locIdentity}|${stabilizeNetKey(message)}`);
}

export function buildContract(report, exitCode) {
  const findings = [];
  const push = (p, rule, severity, message, selector, helpUrl, action) =>
    findings.push({
      key: findingKey(rule, `${p.name}|${selector}`, message),
      rule,
      severity,
      message,
      helpUrl: helpUrl || null,
      loc: { url: p.url || '', selector, variant: p.name },
      // web has no autofixer in v1: an honest fixable:false beats a fake apply-fix
      fixable: false,
      fixId: null,
      action,
    });
  for (const p of report.pages) {
    const lvl = (f) => (f.level === 'warn' ? 'warn' : 'error');
    for (const v of p.axe) push(p, `axe/${v.id}`, lvl(v), v.nodes.join(' ; '), v.nodes[0] ?? '', v.helpUrl, 'manual');
    for (const h of p.heuristics) push(p, `heur/${h.rule}`, lvl(h), `${h.selector} ${h.detail ?? ''}`.trim(), h.selector, null, 'manual');
    for (const c of p.consoleErrors) push(p, 'net/console', lvl(c), c.message, '', null, 'investigate');
    if (p.diff.status === 'fail' || p.diff.status === 'size-mismatch') push(p, 'golden/diff', 'error', `diff ${p.diff.status} ratio=${p.diff.ratio}`, '', null, 're-pin');
    if (p.status === 'error') push(p, 'page/error', 'error', p.error ?? '', '', null, 'investigate');
  }
  const nextActions = [];
  if (findings.some((f) => f.action === 're-pin'))
    nextActions.push({ action: 're-pin', command: 'wtf-web-ui-audit --update --note "<why this redesign is intentional>"' });
  if (findings.some((f) => f.action === 'investigate'))
    nextActions.push({ action: 'investigate', command: null });
  return {
    contractVersion: '1',
    tool: 'wtf-web-ui-audit',
    toolVersion: report.toolVersion,
    outcome: exitCode === 0 ? 'pass' : exitCode === 1 ? 'fail' : 'error',
    counts: {
      error: findings.filter((f) => f.severity === 'error').length,
      warn: findings.filter((f) => f.severity === 'warn').length,
      // Stryker disable next-line ArrowFunction: web v1 has no fixer — every finding is
      // fixable:false, so this filter can only ever return 0 (verified equivalent mutant)
      fixable: findings.filter((f) => f.fixable).length,
    },
    findings,
    nextActions,
  };
}

// GitHub Actions job summary: a human-readable table plus the compact contract
// block in fenced json, so the agent triages straight off the run page while
// report.json stays the full machine source.
export function buildStepSummary(contract, cap = 50) {
  const esc = (s) => String(s).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
  const lines = [
    `## wtf-web-ui-audit — ${contract.outcome.toUpperCase()}`,
    '',
    `findings=${contract.findings.length} error=${contract.counts.error} warn=${contract.counts.warn} fixable=${contract.counts.fixable}`,
    '',
  ];
  if (contract.findings.length) {
    lines.push('| variant | rule | severity | where | message |', '| --- | --- | --- | --- | --- |');
    for (const f of contract.findings.slice(0, cap))
      lines.push(`| ${esc(f.loc.variant)} | ${esc(f.rule)} | ${f.severity} | ${esc(f.loc.selector || f.loc.url)} | ${esc(f.message)} |`);
    if (contract.findings.length > cap) lines.push('', `_table capped at ${cap} of ${contract.findings.length}; full list in report.json_`);
    lines.push('');
  }
  lines.push('```json', JSON.stringify(contract), '```', '');
  return lines.join('\n');
}

// Every deliberate loosening of the gate (golden re-pin, baseline update) is
// journaled as a tracked JSONL line: who re-pinned what, and why. A note-less
// CLI re-pin is visible as "<none>" in the PR diff; the MCP channel makes the
// note mandatory (mcpArgv rejects update without note).
export function journalEntry(at, type, variant, note, digest) {
  return { at: at.toISOString(), type, variant, note: note || '<none>', sha256: digest };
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
    // warn findings are not failures but must be visible: SARIF shows them as
    // "warning", JUnit shows them as skipped cases (JUnit has no warn level).
    const skip = (name, msg) => {
      total++;
      cases.push(`    <testcase classname="${xmlSafe(p.name)}" name="${xmlSafe(name)}"><skipped message="${xmlSafe(msg)}"/></testcase>`);
    };
    for (const v of p.axe) {
      const m = v.nodes.join(' ; ').slice(0, 500);
      if (v.level === 'warn') skip(`axe:${v.id}`, m);
      else add(`axe:${v.id}`, m);
    }
    for (const h of p.heuristics) {
      const m = `${h.selector} ${h.detail ?? ''}`.slice(0, 500);
      if (h.level === 'warn') skip(`heur:${h.rule}`, m);
      else add(`heur:${h.rule}`, m);
    }
    for (const c of p.consoleErrors) {
      if (c.level === 'warn') skip('net', c.message);
      else add('net', c.message);
    }
    const diffBad = p.diff.status === 'fail' || p.diff.status === 'size-mismatch';
    add(`golden:${p.diff.status}`, diffBad ? `diff ${p.diff.status} ratio=${p.diff.ratio}` : null);
    if (p.status === 'error') add('page-error', p.error);
    const suiteFail = cases.filter((c) => c.includes('<failure')).length;
    failures += suiteFail;
    const suiteSkip = cases.filter((c) => c.includes('<skipped')).length;
    parts.push(`  <testsuite name="${xmlSafe(p.name)}" tests="${cases.length}" failures="${suiteFail}" skipped="${suiteSkip}">\n${cases.join('\n')}\n  </testsuite>`);
  }
  return `<?xml version="1.0" encoding="UTF-8"?>\n<testsuites name="wtf-web-ui-audit" tests="${total}" failures="${failures}">\n${parts.join('\n')}\n</testsuites>\n`;
}

// SARIF 2.1.0 for GitHub code-scanning tabs. Warn findings map to level
// "warning"; 'off' findings are already absent from the report.
export function buildSarif(report) {
  const results = [];
  for (const p of report.pages) {
    const push = (ruleId, msg, level) => {
      results.push({
        ruleId,
        level,
        message: { text: String(msg) },
        locations: [{ physicalLocation: { uri: p.url || p.name } }],
      });
    };
    const lvl = (f) => (f.level === 'warn' ? 'warning' : 'error');
    for (const v of p.axe) push(`axe/${v.id}`, `${v.nodes.join(' ; ')}`, lvl(v));
    for (const h of p.heuristics) push(`heur/${h.rule}`, `${h.selector} ${h.detail ?? ''}`.trim(), lvl(h));
    for (const c of p.consoleErrors) push('net/console', c.message, lvl(c));
    if (p.diff.status === 'fail' || p.diff.status === 'size-mismatch') push('golden/diff', `diff ${p.diff.status} ratio=${p.diff.ratio}`, 'error');
    if (p.status === 'error') push('page-error', p.error ?? '', 'error');
  }
  return {
    $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
    version: '2.1.0',
    runs: [{ tool: { driver: { name: 'wtf-web-ui-audit', version: report.toolVersion, informationUri: 'https://github.com/wtfsoftware/wtf-web-ui-audit' } }, results }],
  };
}

// GitHub Actions workflow commands (only emitted when GITHUB_ACTIONS is set).
// Capped annotations say so: a silently truncated CI log hides findings.
export function ghLines(report, cap = 50) {
  const esc = (s) => String(s).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
  const lines = [];
  let total = 0;
  const push = (page, rule, msg) => {
    total++;
    if (lines.length < cap) lines.push(`::error title=wtf-web-ui-audit ${esc(page.name)} [${esc(rule)}]::${esc(msg)}`);
  };
  for (const p of report.pages) {
    for (const v of p.axe) if (v.level !== 'warn') push(p, v.id, v.nodes.join(' ; '));
    for (const h of p.heuristics) if (h.level !== 'warn') push(p, h.rule, `${h.selector} ${h.detail ?? ''}`);
    for (const c of p.consoleErrors) if (c.level !== 'warn') push(p, 'net', c.message);
    if (p.diff.status === 'fail' || p.diff.status === 'size-mismatch') push(p, 'golden', `diff ${p.diff.status} ratio=${p.diff.ratio}`);
    if (p.status === 'error') push(p, 'page-error', p.error ?? '');
  }
  if (total > cap) lines.push(`::warning title=wtf-web-ui-audit::annotations capped at ${cap} of ${total}`);
  return lines;
}

// Self-contained HTML report (no JS, links to screenshots next to it).
export function buildHtmlReport(report) {
  const findingRow = (kind, id, extra) => `<li><b>${escapeHtml(kind)}:${escapeHtml(id)}</b> ${escapeHtml(extra)}</li>`;
  // axe ships a helpUrl per rule: link the id so triage opens the explanation directly.
  const axeRow = (v) => `<li><b>axe:${v.helpUrl ? `<a href="${escapeHtml(v.helpUrl)}">${escapeHtml(v.id)}</a>` : escapeHtml(v.id)}</b> ${escapeHtml(`(${v.impact}${v.level === 'warn' ? ', warn' : ''}) ${v.nodes.join(' ; ')}`)}</li>`;
  const pages = report.pages
    .map((p) => {
      const bad = p.newFindings > 0 || p.diff.status === 'fail' || p.diff.status === 'size-mismatch' || p.status === 'error';
      const warn = (a) => a.filter((x) => x.level === 'warn').length;
      // the variant may have died before the screenshot: never link a missing file
      const shots = [];
      if (p.screenshot) shots.push(`<a href="${encodeURIComponent(p.name)}.current.png">screenshot</a>`);
      if (p.diff.status === 'fail' || p.diff.status === 'size-mismatch') shots.push(`<a href="${encodeURIComponent(p.name)}.diff.png">${p.diff.status === 'fail' ? 'diff overlay' : 'golden vs current'}</a>`);
      if (p.errorShot) shots.push(`<a href="${encodeURIComponent(p.name)}.error.png">failure screenshot</a>`);
      return `<section class="${bad ? 'fail' : 'pass'}">
<h2>${escapeHtml(p.name)} — ${p.status === 'error' ? 'ERROR' : bad ? 'FAIL' : 'PASS'}</h2>
<p>url: <code>${escapeHtml(p.url)}</code> · golden: ${escapeHtml(p.diff.status)} (${(p.diff.ratio * 100).toFixed(3)}%) · new=${p.newFindings} warn=${warn(p.axe) + warn(p.heuristics) + warn(p.consoleErrors)} fixed=${p.baselineFixed}${p.perf ? ` · lcp=${p.perf.lcp ?? '-'}ms ttfb=${p.perf.ttfb ?? '-'}ms load=${p.perf.loadMs ?? '-'}ms cls=${p.perf.cls ?? '-'}` : ''}${p.focusSkipped ? ` · focus unchecked=${p.focusSkipped}` : ''}${p.targetSkipped ? ` · targets unchecked=${p.targetSkipped}` : ''}</p>
<p>${shots.length ? shots.join(' · ') : 'no screenshot'}</p>
${p.error ? `<pre>${escapeHtml(p.error)}</pre>` : ''}
<ul>${p.axe.map(axeRow).join('')}
${p.heuristics.map((h) => findingRow('heur', h.rule, `${h.selector} "${h.text}" ${h.detail ?? ''}${h.level === 'warn' ? ' (warn)' : ''}`)).join('')}
${p.consoleErrors.map((c) => findingRow('net', 'console/request', c.message + (c.level === 'warn' ? ' (warn)' : ''))).join('')}</ul>
</section>`;
    })
    .join('\n');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>wtf-web-ui-audit report</title>
<style>body{font-family:system-ui,sans-serif;margin:24px;max-width:1080px}section{border:1px solid #ccc;border-radius:8px;padding:8px 16px;margin:12px 0}section.fail{border-color:#c33}section.pass{border-color:#3a3}h1,h2{margin:.4em 0}code{background:#f4f4f4;padding:1px 4px}ul{margin:.3em 0}</style>
</head><body>
<h1>wtf-web-ui-audit — ${new Date(report.generatedAt).toISOString()}</h1>
<p>${report.pages.length} page variants · base url <code>${escapeHtml(report.baseUrl || '(file mode)')}</code>${report.baseline ? ` · baseline: ${escapeHtml(report.baseline)}` : ''}</p>
${pages}
</body></html>
`;
}

// ---- MCP server surface ----
// The server is a thin wrapper over the CLI contract: tools spawn this tool's own
// index.mjs, so one source of truth defines the behavior and the agent-visible
// text is exactly what a human on the terminal reads. Protocol logic below is
// pure (dependency-injected spawner) and unit/mutation-tested; mcp-server.mjs is
// the stdio newline-delimited JSON-RPC transport only.

export const MCP_TOOLS = [
  {
    name: 'web_ui_audit_run',
    description:
      'Run the wtf-web-ui-audit UI quality gate against a URL or config and return the tool output ' +
      '(findings, verdict and report paths). exit=0 clean, exit=1 findings, exit=2 tool error.',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Site under audit, e.g. http://localhost:5173 (same as the bare CLI argument)' },
        config: { type: 'string', description: 'Path to ui-audit.config.json (default: ./ui-audit.config.json)' },
        pages: { type: 'string', description: 'Comma-separated page names to audit (subset)' },
        serve: { type: 'string', description: 'Command that starts the dev/preview server to audit' },
        failOn: { type: 'string', description: 'Comma-separated kinds that can fail the run: axe|heur|perf|net|golden|page' },
        crawl: { type: 'integer', description: 'Also audit same-origin links found on the pages (1..200)', minimum: 1, maximum: 200 },
        out: { type: 'string', description: 'Directory for the report and screenshots (default: outDir from config)' },
        concurrency: { type: 'integer', description: 'Browser contexts in parallel (1..8)', minimum: 1, maximum: 8 },
        update: { type: 'boolean', description: 'Re-pin golden screenshots (intentional redesign only; requires note)' },
        updateBaseline: { type: 'boolean', description: 'Pin current findings as the baseline ratchet (requires note)' },
        note: { type: 'string', description: 'Why this re-pin is legitimate. Mandatory with update/updateBaseline; journaled to ui-audit.goldens.log' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'web_ui_audit_validate',
    description: 'Validate a ui-audit config file and report page/variant counts without starting a browser.',
    inputSchema: {
      type: 'object',
      properties: {
        config: { type: 'string', description: 'Path to ui-audit.config.json (default: ./ui-audit.config.json)' },
      },
      additionalProperties: false,
    },
  },
];

// Args -> CLI argv. Every property is declared in the tool schemas above;
// anything else reaching here would be a phantom control, so it throws.
export function mcpArgv(tool, args) {
  const a = args ?? {};
  const known = tool === 'web_ui_audit_run' ? ['url', 'config', 'pages', 'serve', 'failOn', 'crawl', 'out', 'concurrency', 'update', 'updateBaseline', 'note'] : ['config'];
  for (const k of Object.keys(a)) if (!known.includes(k)) throw new Error(`unknown argument "${k}" for ${tool}`);
  if ((a.update || a.updateBaseline) && !a.note) throw new Error('update/updateBaseline need note: state why this re-pin is legitimate');
  const argv = [];
  if (a.config !== undefined) argv.push('--config', String(a.config));
  if (tool === 'web_ui_audit_run') {
    if (a.url !== undefined) argv.push(String(a.url));
    if (a.pages !== undefined) argv.push('--pages', String(a.pages));
    if (a.serve !== undefined) argv.push('--serve', String(a.serve));
    if (a.failOn !== undefined) argv.push('--fail-on', String(a.failOn));
    if (a.crawl !== undefined) argv.push('--crawl', String(a.crawl));
    if (a.out !== undefined) argv.push('--out', String(a.out));
    if (a.concurrency !== undefined) argv.push('--concurrency', String(a.concurrency));
    if (a.update) argv.push('--update');
    if (a.updateBaseline) argv.push('--update-baseline');
    if (a.note !== undefined) argv.push('--note', String(a.note));
  } else {
    argv.push('--validate');
  }
  return argv;
}

// One JSON-RPC message -> response object (null for notifications).
// deps: { version, runCli(argv) -> Promise<{ stdout, stderr, code }> }
export async function mcpHandle(msg, deps) {
  const { id, method, params } = msg ?? {};
  if (typeof method !== 'string') return { jsonrpc: '2.0', id: id ?? null, error: { code: -32600, message: 'invalid request: method must be a string' } };
  if (method.startsWith('notifications/')) return null;
  if (id === undefined || id === null) return { jsonrpc: '2.0', id: null, error: { code: -32600, message: `${method} needs an id` } };
  const err = (code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });
  const ok = (result) => ({ jsonrpc: '2.0', id, result });
  if (method === 'initialize') {
    if (!params || typeof params.protocolVersion !== 'string') return err(-32602, 'initialize needs params.protocolVersion');
    return ok({ protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'wtf-web-ui-audit', version: deps.version } });
  }
  if (method === 'ping') return ok({});
  if (method === 'tools/list') return ok({ tools: MCP_TOOLS });
  if (method === 'tools/call') {
    const name = params && params.name;
    if (!MCP_TOOLS.some((t) => t.name === name)) return err(-32602, `unknown tool ${JSON.stringify(name)}`);
    const toolArgs = params.arguments ?? {};
    const textRes = (text, isError) => ok({ content: [{ type: 'text', text }], isError });
    try {
      const res = await deps.runCli(mcpArgv(name, toolArgs));
      const text = `exit=${res.code}\n${res.stdout}${res.stderr ? `\nstderr:\n${res.stderr}` : ''}`;
      return textRes(text, res.code !== 0);
    } catch (e) {
      return textRes(`TOOL ERROR ${String((e && e.message) || e)}`, true);
    }
  }
  return err(-32601, `method not found: ${method}`);
}

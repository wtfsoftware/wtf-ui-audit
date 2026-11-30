import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';
import {
  parseArgs, normalizeConfig, resolveSeverity, variantKey, goldenName, osTag,
  baselineKey, applyBaseline, buildBaseline, stabilizeNetKey, escapeHtml, buildJUnit, buildHtmlReport, ghLines,
  USAGE, compileFilters, extractLinks, scaffoldConfig, parseFailOn, FAIL_KINDS, buildSarif,
  ACTION_CMDS, parseCrawl, crawlFrontier, crawlName, MCP_TOOLS, mcpArgv, mcpHandle, writeAtomic,
  buildContract, buildStepSummary, findingKey, journalEntry, sha256,
} from '../lib.mjs';

describe('parseArgs', () => {
  it('maps hyphenated flags to both spellings (regression: --base-url was silently ignored)', () => {
    const a = parseArgs(['--base-url', 'http://x', '--config', 'c.json']);
    expect(a.baseUrl).toBe('http://x');
    expect(a['base-url']).toBe('http://x');
    expect(a.config).toBe('c.json');
  });
  it('rejects unknown flags instead of swallowing typos', () => {
    expect(() => parseArgs(['--baseurl', 'x'])).toThrow(/unknown flag: --baseurl/);
  });
  it('rejects flag without value; takes one bare token as url, rejects a second', () => {
    expect(() => parseArgs(['--serve'])).toThrow(/--serve requires a value/);
    expect(parseArgs(['http://a']).url).toBe('http://a');
    expect(() => parseArgs(['oops', 'again'])).toThrow(/unexpected argument: again/);
  });
  it('positional url and --base-url must not disagree', () => {
    expect(parseArgs(['http://a', '--base-url', 'http://a']).url).toBe('http://a');
    expect(() => parseArgs(['http://a', '--base-url', 'http://b'])).toThrow(/^url given twice: "http:\/\/a" and --base-url "http:\/\/b"$/);
  });
  it('boolean flags default false and camel alias exists for update-baseline', () => {
    expect(parseArgs([]).updateBaseline).toBe(false);
    expect(parseArgs(['--update-baseline']).updateBaseline).toBe(true);
  });
  it('--note takes the re-pin reason value only', () => {
    expect(parseArgs(['--update', '--note', 'hero redesign']).note).toBe('hero redesign');
    expect(() => parseArgs(['--update', '--note'])).toThrow('--note requires a value');
  });
});

describe('normalizeConfig', () => {
  const base = () => ({ pages: [{ name: 'a', path: '/' }] });
  it('fills defaults', () => {
    const c = normalizeConfig(base());
    expect(c.viewports).toEqual([{ width: 1280, height: 800 }]);
    expect(c.diff).toEqual({ maxDiffRatio: 0.002, pixelThreshold: 0.1 });
    expect(c.concurrency).toBe(1);
    expect(c.checkLinks).toBe(false);
    expect(c.maxLinks).toBe(30);
  });
  it('keeps legacy singular viewport via viewports', () => {
    expect(normalizeConfig({ ...base(), viewport: { width: 800, height: 600 } }).viewports).toEqual([{ width: 800, height: 600 }]);
  });
  it('legacy ignoreRules maps to rules off', () => {
    const c = normalizeConfig({ ...base(), ignoreRules: ['tiny-font'] });
    expect(resolveSeverity(c.rules, 'tiny-font')).toBe('off');
  });
  it('rejects duplicate page names (golden collision)', () => {
    expect(() => normalizeConfig({ pages: [{ name: 'a', path: '/' }, { name: 'a', path: '/x' }] })).toThrow(/duplicate page name "a"/);
  });
  it('rejects unknown action keys', () => {
    expect(() => normalizeConfig({ pages: [{ name: 'a', path: '/', actions: [{ teleport: 'x' }] }] })).toThrow(/unknown action/);
  });
  it('rejects invalid regex, severity, viewport, concurrency, budget, colorScheme', () => {
    expect(() => normalizeConfig({ ...base(), ignoreConsole: ['[unclosed'] })).toThrow(/invalid regex/);
    expect(() => normalizeConfig({ ...base(), rules: { x: 'maybe' } })).toThrow(/rules\["x"\]/);
    expect(() => normalizeConfig({ ...base(), viewports: [{ width: 5, height: 5 }] })).toThrow(/viewport/);
    expect(() => normalizeConfig({ ...base(), concurrency: 99 })).toThrow(/concurrency/);
    expect(() => normalizeConfig({ ...base(), budget: { nope: 1 } })).toThrow(/budget: unknown key/);
    expect(() => normalizeConfig({ ...base(), colorScheme: 'neon' })).toThrow(/colorScheme/);
  });
});

describe('severity and keys', () => {
  it('exact id wins over wildcard, default error', () => {
    const rules = { 'tiny-font': 'warn', '*': 'off' };
    expect(resolveSeverity(rules, 'tiny-font')).toBe('warn');
    expect(resolveSeverity(rules, 'other')).toBe('off');
    expect(resolveSeverity(undefined, 'other')).toBe('error');
  });
  it('variant and golden keys are stable and OS-tagged', () => {
    const vp = { width: 375, height: 667 };
    expect(variantKey('home', vp, 'dark', false)).toBe('home@375x667-dark');
    expect(variantKey('home', vp, 'light', true)).toBe('home@375x667-light+rm');
    expect(goldenName('home@375x667-dark', 'win32')).toBe('home@375x667-dark.win.png');
    expect(osTag('darwin')).toBe('mac');
    expect(osTag('linux')).toBe('linux');
    expect(baselineKey('v', 'axe', 'x')).toBe('v|axe|x');
  });
});

describe('baseline ratchet', () => {
  const k = (s) => `p|heur|${s}`;
  it('tolerates up to the pinned count, flags the excess as regression', () => {
    const entries = { [k('tiny-font')]: 2 };
    const r = applyBaseline(entries, [k('tiny-font'), k('tiny-font'), k('tiny-font')]);
    expect(r.newFindings).toHaveLength(1);
  });
  it('counts disappeared rules as fixed and unknown rules as new', () => {
    const entries = { [k('old')]: 1 };
    const r = applyBaseline(entries, [k('new')]);
    expect(r.newFindings).toEqual([k('new')]);
    expect(r.fixed).toBe(1);
  });
  it('buildBaseline counts keys', () => {
    expect(buildBaseline([k('a'), k('a'), k('b')]).entries).toEqual({ [k('a')]: 2, [k('b')]: 1 });
  });
  it('stabilizeNetKey masks volatile digit runs and keeps HTTP statuses', () => {
    expect(stabilizeNetKey('GET http://localhost:5173/api/items 500 at 1732000000000')).toBe('GET http://localhost:#/api/items 500 at #');
    expect(stabilizeNetKey('Failed to load resource: the server responded with a status of 404')).toBe('Failed to load resource: the server responded with a status of 404');
    expect(stabilizeNetKey('12345678')).toBe('#');
  });
});

const fakePage = (over = {}) => ({
  name: 'v1', url: 'http://x', axe: [], heuristics: [], consoleErrors: [],
  perf: null, diff: { status: 'ok', ratio: 0 }, status: 'ok', error: null,
  newFindings: 0, baselineFixed: 0, screenshot: true, ...over,
});

describe('reports', () => {
  const report = {
    generatedAt: '2026-01-01T00:00:00.000Z',
    baseUrl: 'http://x',
    pages: [
      fakePage({
        axe: [{ id: 'color-contrast', impact: 'serious', nodes: ['p.a'], level: 'error' }],
        heuristics: [
          { rule: 'bad-status', selector: '', detail: 'HTTP 404', level: 'error' },
          { rule: 'tiny-font', selector: 'p.b', detail: '8px', level: 'warn' },
        ],
        consoleErrors: [{ message: 'boom <&"> ', level: 'error' }],
        diff: { status: 'fail', ratio: 0.5 },
      }),
      fakePage({ name: 'v2' }),
    ],
  };
  it('escapeHtml neutralizes markup', () => {
    expect(escapeHtml(`<a href="x">&'</a>`)).toBe('&lt;a href=&quot;x&quot;&gt;&amp;&#39;&lt;/a&gt;');
  });
  it('junit counts only non-warn findings as failures and escapes attributes', () => {
    const xml = buildJUnit(report);
    expect(xml).toContain('<testsuites name="wtf-web-ui-audit"');
    expect(xml).toContain('axe:color-contrast');
    expect(xml).toContain('heur:bad-status');
    expect(xml).toContain('name="net"');
    expect(xml).toContain('golden:fail');
    expect(xml).toContain('boom &lt;&amp;&quot;&gt;');
    expect(xml.match(/<failure/g)).toHaveLength(4);
    expect(xml).toMatch(/tests="6" failures="4"/);
  });
  it('junit renders warn findings as skipped cases (parity with SARIF warnings)', () => {
    const xml = buildJUnit(report);
    expect(xml).toContain('<testcase classname="v1" name="heur:tiny-font"><skipped message="p.b 8px"/></testcase>');
    // Maven-style consumers read the suite-level skipped attribute, not only the children
    expect(xml).toMatch(/<testsuite name="v1"[^>]*skipped="1"/);
    // every warn kind keeps its own testcase name: an unnamed skipped case is untraceable
    const warned = buildJUnit({
      ...report,
      pages: [fakePage({
        axe: [{ id: 'color-contrast', impact: 'serious', nodes: ['p.a'], level: 'warn' }],
        consoleErrors: [{ message: 'GET /x.png 500', level: 'warn' }],
      })],
    });
    expect(warned).toContain('<testcase classname="v1" name="axe:color-contrast"><skipped message="p.a"/></testcase>');
    expect(warned).toContain('<testcase classname="v1" name="net"><skipped message="GET /x.png 500"/></testcase>');
  });
  it('junit marks page errors', () => {
    const xml = buildJUnit({ generatedAt: '2026-01-01T00:00:00.000Z', baseUrl: '', pages: [fakePage({ name: 'b', status: 'error', error: 'goto died' })] });
    expect(xml).toContain('page-error');
    expect(xml).toContain('goto died');
  });
  it('gh lines: escaped, capped with a visible truncation marker, warn excluded', () => {
    const many = { ...report, pages: [fakePage({ heuristics: Array.from({ length: 60 }, (_, i) => ({ rule: 'r' + i, selector: 's', detail: 'd %x', level: 'error' })) })] };
    const lines = ghLines(many, 5);
    expect(lines).toHaveLength(6);
    expect(lines[0]).toMatch(/^::error title=wtf-web-ui-audit v1 \[r0\]::s d %25x$/);
    expect(lines[5]).toBe('::warning title=wtf-web-ui-audit::annotations capped at 5 of 60');
    expect(ghLines(report).some((l) => l.includes('[tiny-font]'))).toBe(false);
    expect(ghLines(report).some((l) => l.includes('capped at'))).toBe(false);
    // boundary: exactly cap findings are not truncated — nothing was dropped
    const exact = { ...report, pages: [fakePage({ heuristics: Array.from({ length: 5 }, (_, i) => ({ rule: 'r' + i, selector: 's', detail: 'd', level: 'error' })) })] };
    expect(ghLines(exact, 5)).toHaveLength(5);
    expect(ghLines(exact, 5).some((l) => l.includes('capped at'))).toBe(false);
  });
  it('writeAtomic publishes content and leaves no tmp sibling', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ua-wa-'));
    const f = join(dir, 'report.json');
    writeAtomic(f, '{"a":1}');
    expect(readFileSync(f, 'utf8')).toBe('{"a":1}');
    writeAtomic(f, '{"a":2}');
    expect(readFileSync(f, 'utf8')).toBe('{"a":2}');
    expect(readdirSync(dir)).toEqual(['report.json']);
  });
  it('writeAtomic keeps the last good file and removes the tmp sibling when publishing fails', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ua-wa-'));
    const f = join(dir, 'baseline.json');
    writeAtomic(f, 'v1');
    const files = new Map();
    const fake = {
      writeFileSync: (p, d) => files.set(p, d),
      renameSync: () => {
        throw new Error('rename died');
      },
      unlinkSync: (p) => files.delete(p),
    };
    expect(() => writeAtomic(f, 'v2', fake)).toThrow('rename died');
    expect(files.size).toBe(0);
    expect(readFileSync(f, 'utf8')).toBe('v1');
  });
  it('html report is self-contained, escaped and shows state', () => {
    const html = buildHtmlReport(report);
    expect(html).toContain('<!doctype html>');
    expect(html).toContain('v1 — FAIL');
    expect(html).toContain('v2 — PASS');
    expect(html).toContain('HTTP 404');
    expect(html).toContain('boom &lt;&amp;&quot;&gt;');
    expect(html).toContain('v1.diff.png');
  });
  it('html report: no current.png link when the variant never captured one', () => {
    const html = buildHtmlReport({ ...report, pages: [fakePage({ status: 'error', error: 'goto died', screenshot: false })] });
    expect(html).not.toContain('v1.current.png');
    expect(html).toContain('v1 — ERROR');
    expect(html).toContain('no screenshot');
  });
  it('html report: axe rule id links to its helpUrl', () => {
    const html = buildHtmlReport({
      ...report,
      pages: [fakePage({ axe: [{ id: 'color-contrast', impact: 'serious', nodes: ['p.a'], level: 'error', helpUrl: 'https://dequeuniversity.com/rules/axe/4.11/color-contrast' }] })],
    });
    expect(html).toContain('<a href="https://dequeuniversity.com/rules/axe/4.11/color-contrast">color-contrast</a>');
  });
  it('html report: shows focus-scan truncation instead of hiding it', () => {
    const html = buildHtmlReport({ ...report, pages: [fakePage({ focusSkipped: 250 })] });
    expect(html).toContain('focus unchecked=250');
    expect(buildHtmlReport(report)).not.toContain('focus unchecked');
  });
  it('html report: shows target-scan truncation instead of hiding it', () => {
    const html = buildHtmlReport({ ...report, pages: [fakePage({ targetSkipped: 200 })] });
    expect(html).toContain('targets unchecked=200');
    expect(buildHtmlReport(report)).not.toContain('targets unchecked');
  });
});

describe('normalizeConfig full branch coverage', () => {
  const base = () => ({ pages: [{ name: 'a', path: '/' }] });
  it('rejects non-object config', () => {
    expect(() => normalizeConfig(null)).toThrow(/must be a JSON object/);
    expect(() => normalizeConfig([1])).toThrow(/must be a JSON object/);
    expect(() => normalizeConfig('x')).toThrow(/must be a JSON object/);
  });
  it('rejects bad pages shape', () => {
    expect(() => normalizeConfig({ pages: 'x' })).toThrow(/non-empty array/);
    expect(() => normalizeConfig({ pages: [] })).toThrow(/non-empty array/);
    expect(() => normalizeConfig({ pages: ['x'] })).toThrow(/page entry must be an object/);
    expect(() => normalizeConfig({ pages: [{ name: ' ', path: '/' }] })).toThrow(/non-empty "name"/);
    expect(() => normalizeConfig({ pages: [{ name: 'a' }] })).toThrow(/needs a "path"/);
  });
  it('rejects malformed actions', () => {
    expect(() => normalizeConfig({ pages: [{ name: 'a', path: '/', actions: 'x' }] })).toThrow(/actions must be an array/);
    expect(() => normalizeConfig({ pages: [{ name: 'a', path: '/', actions: ['click'] }] })).toThrow(/action must be an object/);
    expect(() => normalizeConfig({ pages: [{ name: 'a', path: '/', actions: [{ fill: 'x' }] }] })).toThrow(/fill needs a string "text"/);
    expect(() => normalizeConfig({ pages: [{ name: 'a', path: '/', actions: [{ wait: -5 }] }] })).toThrow(/^config: page a: wait must be an integer 0\.\.120000$/);
    expect(() => normalizeConfig({ pages: [{ name: 'a', path: '/', actions: [{ wait: 1.5 }] }] })).toThrow(/^config: page a: wait must be an integer 0\.\.120000$/);
    expect(() => normalizeConfig({ pages: [{ name: 'a', path: '/', actions: [{ wait: 120001 }] }] })).toThrow(/^config: page a: wait must be an integer 0\.\.120000$/);
    expect(() => normalizeConfig({ pages: [{ name: 'a', path: '/', actions: [{ wait: 120000 }] }] })).not.toThrow();
  });
  it('rejects malformed ignore and per-page viewports', () => {
    expect(() => normalizeConfig({ pages: [{ name: 'a', path: '/', ignore: 'body' }] })).toThrow(/ignore must be an array/);
    expect(() => normalizeConfig({ pages: [{ name: 'a', path: '/', ignore: [3] }] })).toThrow(/ignore must be an array/);
    expect(() => normalizeConfig({ pages: [{ name: 'a', path: '/', viewports: [] }] })).toThrow(/page a.viewports must be a non-empty array/);
    expect(() => normalizeConfig({ pages: [{ name: 'a', path: '/', viewports: [null] }] })).toThrow(/each viewport needs integer/);
  });
  it('rejects empty or non-integer global viewports', () => {
    expect(() => normalizeConfig({ ...base(), viewports: [] })).toThrow(/viewports must be a non-empty array/);
    expect(() => normalizeConfig({ ...base(), viewports: [{ width: 800.5, height: 600 }] })).toThrow(/each viewport needs integer/);
  });
  it('rejects bad reducedMotion, filters, diff bounds, budget values, settleMs', () => {
    expect(() => normalizeConfig({ ...base(), reducedMotion: 'yes' })).toThrow(/reducedMotion must be a boolean/);
    expect(() => normalizeConfig({ ...base(), ignoreConsole: [42] })).toThrow(/^config: ignoreConsole: pattern must be a string, got 42$/);
    expect(() => normalizeConfig({ ...base(), ignoreRequests: ['[bad'] })).toThrow(/ignoreRequests: invalid regex/);
    expect(() => normalizeConfig({ ...base(), diff: { maxDiffRatio: 2 } })).toThrow(/maxDiffRatio must be within 0..1/);
    expect(() => normalizeConfig({ ...base(), diff: { pixelThreshold: -1 } })).toThrow(/pixelThreshold must be within 0..1/);
    expect(() => normalizeConfig({ ...base(), budget: 'x' })).toThrow(/budget must be an object/);
    expect(() => normalizeConfig({ ...base(), budget: { lcpMs: -1 } })).toThrow(/budget.lcpMs must be a non-negative number/);
    expect(() => normalizeConfig({ ...base(), budget: { ttfbMs: 'x' } })).toThrow(/budget.ttfbMs must be a non-negative number/);
    expect(() => normalizeConfig({ ...base(), budget: { cls: 1.5 } })).toThrow(/^config: budget.cls must be within 0\.\.1$/);
    expect(() => normalizeConfig({ ...base(), budget: { cls: -0.1 } })).toThrow(/budget.cls must be a non-negative number/);
    expect(() => normalizeConfig({ ...base(), checkLinks: 'yes' })).toThrow(/^config: checkLinks must be a boolean$/);
    expect(() => normalizeConfig({ ...base(), maxLinks: 0 })).toThrow(/^config: maxLinks must be an integer 1\.\.500$/);
    expect(() => normalizeConfig({ ...base(), maxLinks: 501 })).toThrow(/maxLinks/);
    expect(() => normalizeConfig({ ...base(), maxLinks: 2.5 })).toThrow(/maxLinks/);
    expect(() => normalizeConfig({ ...base(), storageState: 42 })).toThrow(/storageState must be a non-empty path string/);
    expect(() => normalizeConfig({ ...base(), storageState: '  ' })).toThrow(/storageState must be a non-empty path string/);
    expect(normalizeConfig({ ...base(), storageState: 'auth-state.json' }).storageState).toBe('auth-state.json');
    expect(() => normalizeConfig({ ...base(), actionTimeoutMs: 99 })).toThrow(/actionTimeoutMs must be an integer 100\.\.120000/);
    expect(() => normalizeConfig({ ...base(), actionTimeoutMs: 120001 })).toThrow(/actionTimeoutMs/);
    expect(normalizeConfig({ ...base(), actionTimeoutMs: 400 }).actionTimeoutMs).toBe(400);
    expect(normalizeConfig({ ...base(), actionTimeoutMs: 100 }).actionTimeoutMs).toBe(100);
    expect(normalizeConfig({ ...base(), actionTimeoutMs: 120000 }).actionTimeoutMs).toBe(120000);
    expect(() => normalizeConfig({ ...base(), settleMs: -1 })).toThrow(/^config: settleMs must be an integer 0\.\.120000$/);
    expect(() => normalizeConfig({ ...base(), settleMs: 120001 })).toThrow(/^config: settleMs must be an integer 0\.\.120000$/);
    expect(normalizeConfig({ ...base(), settleMs: 120000 }).settleMs).toBe(120000);
  });
});

describe('keys edge cases', () => {
  it('osTag falls back for unknown platforms', () => {
    expect(osTag('freebsd')).toBe('freebsd');
    expect(osTag('win 95')).toBe('win95');
    expect(osTag('')).toBe('other');
  });
});

describe('baseline edge cases', () => {
  it('null entries: every key new, nothing fixed', () => {
    const r = applyBaseline(null, ['a', 'b']);
    expect(r.newFindings).toEqual(['a', 'b']);
    expect(r.fixed).toBe(0);
  });
  it('empty keys with entries: everything fixed', () => {
    expect(applyBaseline({ a: 1 }, []).fixed).toBe(1);
  });
});

describe('reports second layer', () => {
  const page = (over) => fakePage(over);
  it('junit: warn-only findings produce zero failures', () => {
    const xml = buildJUnit({
      generatedAt: '2026-01-01T00:00:00.000Z', baseUrl: '',
      pages: [page({ axe: [{ id: 'x', impact: 'minor', nodes: ['n'], level: 'warn' }] })],
    });
    expect(xml).not.toContain('<failure');
    expect(xml).toMatch(/failures="0"/);
    expect(xml).toContain('<skipped message=');
  });
  it('junit: size-mismatch golden is a failure, ok golden is not', () => {
    const xml = buildJUnit({ generatedAt: '2026-01-01T00:00:00.000Z', baseUrl: '', pages: [page({ name: 's', diff: { status: 'size-mismatch', ratio: 1 } })] });
    expect(xml).toContain('golden:size-mismatch');
    expect(xml).toContain('<failure');
  });
  it('junit escapes classname', () => {
    const xml = buildJUnit({ generatedAt: '2026-01-01T00:00:00.000Z', baseUrl: '', pages: [page({ name: 'a"b<c', diff: { status: 'ok', ratio: 0 } })] });
    expect(xml).toContain('a&quot;b&lt;c');
  });
  it('gh lines include net, golden and page-error annotations', () => {
    const lines = ghLines({
      generatedAt: '2026-01-01T00:00:00.000Z', baseUrl: '',
      pages: [
        page({ name: 'n', consoleErrors: [{ message: 'dead req', level: 'error' }] }),
        page({ name: 'd', diff: { status: 'fail', ratio: 0.2 } }),
        page({ name: 'e', status: 'error', error: 'nav failed' }),
      ],
    });
    expect(lines.some((l) => l.includes('[net]') && l.includes('dead req'))).toBe(true);
    expect(lines.some((l) => l.includes('[golden]') && l.includes('diff fail'))).toBe(true);
    expect(lines.some((l) => l.includes('[page-error]') && l.includes('nav failed'))).toBe(true);
  });
  it('html report: error page, perf line, warn net tag, no overlay link unless fail', () => {
    const errHtml = buildHtmlReport({ generatedAt: '2026-01-01T00:00:00.000Z', baseUrl: '', baseline: 'b.json', pages: [page({ name: 'e', status: 'error', error: 'boom&co' })] });
    expect(errHtml).toContain('e — ERROR');
    expect(errHtml).toContain('boom&amp;co');
    expect(errHtml).toContain('baseline: b.json');
    const okHtml = buildHtmlReport({ generatedAt: '2026-01-01T00:00:00.000Z', baseUrl: '', pages: [page({ name: 'p', perf: { lcp: 12, ttfb: 3, loadMs: 40 } })] });
    expect(okHtml).toContain('lcp=12ms ttfb=3ms load=40ms');
    expect(okHtml).not.toContain('p.diff.png');
    expect(okHtml).toContain('(file mode)');
    const warnHtml = buildHtmlReport({
      generatedAt: '2026-01-01T00:00:00.000Z', baseUrl: 'http://z',
      pages: [page({ name: 'w', consoleErrors: [{ message: 'meh', level: 'warn' }] })],
    });
    expect(warnHtml).toContain('meh (warn)');
  });
  it('html: cls shown when present, "-" when absent; errorShot links failure screenshot', () => {
    const rep = (over) => ({ generatedAt: '2026-01-01T00:00:00.000Z', baseUrl: 'http://b', pages: [page(over)] });
    const withCls = buildHtmlReport(rep({ name: 'p', perf: { lcp: 1, ttfb: 2, loadMs: 3, cls: 0.17 } }));
    expect(withCls).toContain('url: <code>http://x</code> · golden: ok (0.000%) · new=0 warn=0 fixed=0 · lcp=1ms ttfb=2ms load=3ms cls=0.17</p>');
    // unmeasured values render "-", never silently disappear (an absent field
    // reads like "nothing to worry about", a dash reads like "no data")
    const legacy = buildHtmlReport(rep({ name: 'p', perf: { lcp: 1, ttfb: 2, loadMs: 3 } }));
    expect(legacy).toContain('lcp=1ms ttfb=2ms load=3ms cls=-</p>');
    const shotHtml = buildHtmlReport(rep({ name: 'e', status: 'error', error: 'nav died', errorShot: true }));
    expect(shotHtml).toContain('e.error.png');
    expect(shotHtml).toContain('failure screenshot');
    expect(buildHtmlReport(rep({ name: 'e', status: 'error', error: 'nav died' }))).not.toContain('error.png');
  });
});

// ---- third layer: kill the Stryker survivors (reports/mutation/mutation.json triage) ----

describe('mutant killers: args and usage', () => {
  it('exercises every declared flag by name (kills FLAG_SPEC string mutants)', () => {
    const a = parseArgs(['--config', 'c', '--pages', 'a,b', '--update', '--update-baseline',
      '--serve', 'npm run dev', '--base-url', 'http://h', '--out', 'o', '--concurrency', '2', '--help', '--version', '--init',
      '--capture-login', '/login', '--headless']);
    expect([a.config, a.pages, a.serve, a.baseUrl, a.out, a.concurrency, a.captureLogin]).toEqual(['c', 'a,b', 'npm run dev', 'http://h', 'o', '2', '/login']);
    expect([a.update, a.updateBaseline, a.help, a.version, a.init, a.headless]).toEqual([true, true, true, true, true, true]);
  });
  it('defaults every boolean flag to false', () => {
    expect(parseArgs([])).toEqual({ update: false, 'update-baseline': false, help: false, version: false, init: false, updateBaseline: false });
  });
  it('USAGE text lists every flag', () => {
    for (const f of ['usage: wtf-web-ui-audit', '[url]', '--config', '--pages', '--update-baseline', '--serve', '--base-url', '--out', '--concurrency', '--init', '--capture-login', '--headless', '--version']) {
      expect(USAGE).toContain(f);
    }
  });
});

describe('scaffoldConfig (--init)', () => {
  it('prefers explicit --port, then a localhost URL port', () => {
    expect(scaffoldConfig({ scripts: { dev: 'vite --port 8123' } }).baseUrl).toBe('http://localhost:8123');
    expect(scaffoldConfig({ scripts: { dev: 'node server.js --port=9000' } }).baseUrl).toBe('http://localhost:9000');
    expect(scaffoldConfig({ scripts: { start: 'open http://localhost:1234 && serve' } }).baseUrl).toBe('http://localhost:1234');
  });
  it('falls back to framework defaults, then vite', () => {
    expect(scaffoldConfig({ scripts: { dev: 'next dev' } }).baseUrl).toBe('http://localhost:3000');
    expect(scaffoldConfig({ scripts: { start: 'react-scripts start' } }).baseUrl).toBe('http://localhost:4200');
    expect(scaffoldConfig({ scripts: { start: 'ng serve' } }).baseUrl).toBe('http://localhost:4200');
    expect(scaffoldConfig({ scripts: { dev: 'vite' } }).baseUrl).toBe('http://localhost:5173');
    expect(scaffoldConfig(null).baseUrl).toBe('http://localhost:5173');
    expect(scaffoldConfig({}).baseUrl).toBe('http://localhost:5173');
    expect(scaffoldConfig({ scripts: {} }).baseUrl).toBe('http://localhost:5173');
  });
  it('template shape passes normalizeConfig with desktop+mobile', () => {
    const cfg = scaffoldConfig(null);
    expect(cfg.pages).toEqual([{ name: 'home', path: '/' }]);
    expect(() => normalizeConfig(cfg)).not.toThrow();
    expect(cfg.viewports).toEqual([{ width: 1280, height: 800 }, { width: 375, height: 812 }]);
  });
});

describe('extractLinks', () => {
  const base = 'http://h:8080/app/page?x=1';
  it('keeps same-origin http(s) targets, resolves relative ones', () => {
    expect(extractLinks(base, ['/other', 'sub/page.html', '/p?a=1#z'], 30)).toEqual([
      'http://h:8080/other',
      'http://h:8080/app/sub/page.html',
      'http://h:8080/p?a=1',
    ]);
  });
  it('drops other schemes, foreign origins (incl. scheme change), hash-only and self links, and unparseable hrefs', () => {
    expect(extractLinks(base, ['mailto:a@b.c', 'tel:+1', 'javascript:void(0)', 'data:text/html,x',
      'http://[::1', 'https://evil.example/x', 'https://h:8080/tls', '#frag', '?x=1', base, ''], 30)).toEqual([]);
  });
  it('dedupes hash and duplicate targets, keeps query strings, caps at max', () => {
    expect(extractLinks(base, ['/p#a', '/p', '/p?x=2', '/q', '/r'], 2)).toEqual(['http://h:8080/p', 'http://h:8080/p?x=2']);
  });
  it('invalid base throws (callers pass a real page url, so fail loudly)', () => {
    expect(() => extractLinks('not a url', ['/x', 'http://h:8080/x'], 30)).toThrow(TypeError);
  });
  it('keeps https links on an https base (the protocol guard allows both schemes)', () => {
    expect(extractLinks('https://site.test/a', ['https://site.test/b'], 30)).toEqual(['https://site.test/b']);
  });
  it('drops other schemes even when the base has an opaque origin (protocol guard, not origin guard)', () => {
    expect(extractLinks('file:///home/x/index.html', ['javascript:void(0)', 'mailto:a@b.c'], 30)).toEqual([]);
  });
});

describe('mutant killers: action validation', () => {
  const withActions = (actions) => normalizeConfig({ pages: [{ name: 'a', path: '/', actions }] });
  it('accepts one of every action key plus fill text and wait 0', () => {
    expect(() => withActions([
      { wait: 0 }, { click: '#c' }, { clickText: 'Go' }, { fill: '#f', text: 't' }, { press: 'End' },
      { waitFor: '#w' }, { scroll: '#s' }, { check: '#k' }, { uncheck: '#u' }, { hover: '#h' },
    ])).not.toThrow();
  });
  it('rejects a typo key mixed with a valid one (no silent phantom control)', () => {
    expect(() => withActions([{ click: '#c', clickTex: 'x' }])).toThrow(/^config: page a: unknown action \{"click":"#c","clickTex":"x"\}$/);
  });
  it('exact rejection messages', () => {
    expect(() => withActions(['click'])).toThrow(new Error('config: page a: action must be an object, got "click"'));
    expect(() => withActions([{ fill: '#f' }])).toThrow(new Error('config: page a: fill needs a string "text"'));
    expect(() => withActions([{ wait: 1.5 }])).toThrow(new Error('config: page a: wait must be an integer 0..120000'));
    expect(() => withActions([{ wait: -5 }])).toThrow(new Error('config: page a: wait must be an integer 0..120000'));
  });
});

describe('mutant killers: compileFilters', () => {
  it('empty input compiles to no filters', () => {
    expect(compileFilters(undefined, 'x')).toEqual([]);
    expect(compileFilters(null, 'x')).toEqual([]);
  });
  it('patterns match case-insensitively', () => {
    const [re] = compileFilters(['BooM'], 'x');
    expect(re.test('a boom here')).toBe(true);
    expect(re.flags).toContain('i');
  });
  it('exact messages for non-string and bad regex', () => {
    expect(() => compileFilters([42], 'ignoreConsole')).toThrow(new Error('config: ignoreConsole: pattern must be a string, got 42'));
    expect(() => compileFilters(['[bad'], 'ignoreRequests')).toThrow(/^config: ignoreRequests: invalid regex "\[bad"/);
  });
});

describe('mutant killers: accepted boundaries', () => {
  const base = () => ({ pages: [{ name: 'a', path: '/' }] });
  it('accepts edge values that mutants would reject', () => {
    expect(() => normalizeConfig({ ...base(), concurrency: 8 })).not.toThrow();
    expect(() => normalizeConfig({ ...base(), concurrency: 1 })).not.toThrow();
    expect(() => normalizeConfig({ ...base(), diff: { maxDiffRatio: 0, pixelThreshold: 1 } })).not.toThrow();
    expect(() => normalizeConfig({ ...base(), diff: { maxDiffRatio: 1, pixelThreshold: 0 } })).not.toThrow();
    expect(() => normalizeConfig({ ...base(), viewports: [{ width: 120, height: 120 }] })).not.toThrow();
    expect(() => normalizeConfig({ ...base(), budget: { lcpMs: 2500, ttfbMs: 800, loadMs: 3000, cls: 0 } })).not.toThrow();
    expect(() => normalizeConfig({ ...base(), budget: { cls: 1 } })).not.toThrow();
    expect(() => normalizeConfig({ ...base(), checkLinks: true, maxLinks: 1 })).not.toThrow();
    expect(() => normalizeConfig({ ...base(), maxLinks: 500 })).not.toThrow();
    expect(() => normalizeConfig({ ...base(), settleMs: 0 })).not.toThrow();
    expect(() => normalizeConfig({ ...base(), reducedMotion: false })).not.toThrow();
    expect(() => normalizeConfig({ ...base(), pages: [{ name: 'a', path: '/', ignore: ['body'] }] })).not.toThrow();
  });
  it('accepts every declared enum value', () => {
    for (const cs of ['light', 'dark', 'no-preference']) expect(normalizeConfig({ ...base(), colorScheme: cs }).colorScheme).toBe(cs);
    const r = normalizeConfig({ ...base(), rules: { x: 'off', y: 'warn', z: 'error' } }).rules;
    expect([r.x, r.y, r.z]).toEqual(['off', 'warn', 'error']);
  });
  it('default run leaves no junk keys in rules and filters', () => {
    const c = normalizeConfig(base());
    expect(c.rules).toEqual({});
    expect(c.ignoreConsoleRe).toEqual([]);
    expect(c.ignoreRequestsRe).toEqual([]);
  });
  it('rejects non-integer concurrency and null budget with exact messages', () => {
    expect(() => normalizeConfig({ ...base(), concurrency: 2.5 })).toThrow(/^config: concurrency must be an integer 1\.\.8$/);
    expect(() => normalizeConfig({ ...base(), budget: null })).toThrow(new Error('config: budget must be an object'));
  });
  it('exact page-level rejection messages', () => {
    expect(() => normalizeConfig({ pages: ['x'] })).toThrow(new Error('config: page entry must be an object: "x"'));
    expect(() => normalizeConfig({ pages: [{ name: ' ', path: '/' }] })).toThrow(/^config: page needs a non-empty "name": \{/);
    expect(() => normalizeConfig({ pages: [{ name: 'a' }] })).toThrow(new Error('config: page a needs a "path"'));
    expect(() => normalizeConfig({ pages: [{ name: 'a', path: '/', ignore: 'body' }] })).toThrow(new Error('config: page a: ignore must be an array of CSS selectors'));
    expect(() => normalizeConfig({ pages: [{ name: 'a', path: '/', ignore: ['body', 3] }] })).toThrow(/^config: page a: ignore must be an array of CSS selectors$/);
    expect(() => normalizeConfig({ pages: [{ name: 'a', path: '/', axeExclude: 'body' }] })).toThrow(new Error('config: page a: axeExclude must be an array of CSS selectors'));
    expect(() => normalizeConfig({ pages: [{ name: 'a', path: '/', axeExclude: ['#w', 3] }] })).toThrow(/^config: page a: axeExclude must be an array of CSS selectors$/);
    expect(normalizeConfig({ pages: [{ name: 'a', path: '/', axeExclude: ['#widget'] }] }).pages[0].axeExclude).toEqual(['#widget']);
  });
});

describe('mutant killers: baseline equality edge', () => {
  it('count equal to pinned is neither new nor fixed', () => {
    expect(applyBaseline({ a: 2 }, ['a', 'a'])).toEqual({ newFindings: [], fixed: 0 });
    expect(applyBaseline({ a: 2 }, ['a'])).toEqual({ newFindings: [], fixed: 1 });
    expect(applyBaseline({ a: 1 }, ['a', 'a', 'a'])).toEqual({ newFindings: ['a', 'a'], fixed: 0 });
  });
});

describe('mutant killers: report content', () => {
  const mk = (over) => ({ generatedAt: '2026-01-01T00:00:00.000Z', baseUrl: 'http://b', pages: [fakePage(over)] });
  it('junit: prefixes, ; join, suite counts, warn skipped, no template junk', () => {
    const xml = buildJUnit(mk({
      name: 'v',
      axe: [{ id: 'c1', impact: 'serious', nodes: ['n1', 'n2'] }],
      heuristics: [{ rule: 'tiny-font', selector: '#t', text: 'x', detail: '10px', level: 'error' }],
      consoleErrors: [{ message: 'warn-meh', level: 'warn' }],
    }));
    expect(xml).toContain('name="axe:c1"');
    expect(xml).toContain('n1 ; n2');
    expect(xml).toContain('name="heur:tiny-font"');
    expect(xml).toContain('#t 10px');
    expect(xml).toContain('<skipped message="warn-meh"/>');
    expect(xml).toContain('tests="4" failures="2"');
    expect(xml).toContain('<testsuites name="wtf-web-ui-audit" tests="4" failures="2">');
    expect(xml).not.toContain('Stryker was here');
  });
  it('junit: golden fail message with ratio; control chars stripped', () => {
    const xml = buildJUnit(mk({ name: 'g', diff: { status: 'fail', ratio: 0.5 }, axe: [{ id: 'a\x01b', impact: 'x', nodes: [] }] }));
    expect(xml).toContain('diff fail ratio=0.5');
    expect(xml).toContain('name="axe:ab"');
    expect(xml).not.toContain('\x01');
  });
  it('gh: escaping per GitHub spec and annotation cap', () => {
    const rep = mk({ name: 'p', consoleErrors: [{ message: '100%\nline2\r', level: 'error' }], diff: { status: 'size-mismatch', ratio: 1 } });
    const one = ghLines(rep, 1);
    expect(one).toHaveLength(2);
    expect(one[0]).toContain('[net]');
    expect(one[0]).toContain('100%25%0Aline2%0D');
    expect(one[1]).toBe('::warning title=wtf-web-ui-audit::annotations capped at 1 of 2');
    const all = ghLines(rep);
    expect(all.some((l) => l.includes('[golden]') && l.includes('size-mismatch'))).toBe(true);
  });
  it('html: fail class, warn sum, ratio format, overlay link, warn suffixes, node list', () => {
    const html = buildHtmlReport(mk({
      name: 'w', newFindings: 1, diff: { status: 'fail', ratio: 0.005 },
      axe: [{ id: 'a1', impact: 'minor', nodes: ['q1', 'q2'], level: 'warn' }],
      heuristics: [{ rule: 'hf', selector: '#s', text: 'txt', detail: 'det', level: 'warn' }],
      consoleErrors: [{ message: 'meh', level: 'warn' }],
    }));
    expect(html).toContain('<section class="fail">');
    expect(html).toContain('warn=3');
    expect(html).toContain('0.500%');
    expect(html).toContain('screenshot</a> · <a');
    expect(html).toContain('diff overlay');
    expect(html).toContain('(minor, warn)');
    expect(html).toContain('#s &quot;txt&quot; det (warn)');
    expect(html).toContain('q1 ; q2');
    expect(html).toContain('1 page variants · base url');
    expect(html).toContain('new=1');
  });
  it('html: clean page passes with no overlay link', () => {
    const html = buildHtmlReport(mk({}));
    expect(html).toContain('<section class="pass">');
    expect(html).not.toContain('diff overlay');
    expect(html).toContain('golden: ok (0.000%)');
    expect(html).toContain('fixed=0</p>');
  });
  it('html: size-mismatch marks section fail', () => {
    expect(buildHtmlReport(mk({ diff: { status: 'size-mismatch', ratio: 1 } }))).toContain('<section class="fail">');
  });
});

describe('mutant killers: fourth layer (survivor-killing boundaries)', () => {
  const base = () => ({ pages: [{ name: 'a', path: '/' }] });
  const mk = (over) => ({ generatedAt: '2026-01-01T00:00:00.000Z', baseUrl: 'http://b', pages: [fakePage(over)] });

  it('rejects non-string name and path (typeof branches, not just empty)', () => {
    expect(() => normalizeConfig({ pages: [{ name: 123, path: '/' }] })).toThrow(/page needs a non-empty "name"/);
    expect(() => normalizeConfig({ pages: [{ name: 'a', path: 123 }] })).toThrow(/needs a "path"/);
  });
  it('rejects out-of-range values on BOTH sides of every range check', () => {
    expect(() => normalizeConfig({ ...base(), diff: { maxDiffRatio: -1 } })).toThrow(/^config: diff.maxDiffRatio must be within 0\.\.1$/);
    expect(() => normalizeConfig({ ...base(), diff: { pixelThreshold: 2 } })).toThrow(/^config: diff.pixelThreshold must be within 0\.\.1$/);
    expect(() => normalizeConfig({ ...base(), concurrency: 0 })).toThrow(/^config: concurrency must be an integer 1\.\.8$/);
    expect(() => normalizeConfig({ ...base(), budget: { lcpMs: '100' } })).toThrow(/^config: budget.lcpMs must be a non-negative number$/);
    expect(() => normalizeConfig({ ...base(), viewports: [{ width: 100, height: 200 }] })).toThrow(/each viewport needs integer/);
    expect(() => normalizeConfig({ ...base(), viewports: [{ width: 200, height: 100 }] })).toThrow(/each viewport needs integer/);
  });
  it('junit truncates long messages to 500 chars (axe and heuristic rows)', () => {
    const long = 'x'.repeat(600);
    const xml = buildJUnit(mk({
      name: 't',
      axe: [{ id: 'a', impact: 'critical', nodes: [long], level: 'error' }],
      heuristics: [{ rule: 'h', selector: 'sel', text: '', detail: long, level: 'error' }],
    }));
    expect(xml).toContain(long.slice(0, 500));
    expect(xml).not.toContain(long);
  });
  it('gh: axe rows honor severity filter exactly', () => {
    const lines = ghLines(mk({
      name: 'g',
      axe: [
        { id: 'ax1', impact: 'critical', nodes: ['node1', 'node2'], level: 'error' },
        { id: 'ax2', impact: 'minor', nodes: ['node2'], level: 'warn' },
      ],
    }));
    expect(lines).toEqual(['::error title=wtf-web-ui-audit g [ax1]::node1 ; node2']);
  });
  it('gh: console warn excluded, error kept', () => {
    const lines = ghLines(mk({
      name: 'c',
      consoleErrors: [{ message: 'cerr', level: 'error' }, { message: 'quiet', level: 'warn' }],
    }));
    expect(lines).toEqual(['::error title=wtf-web-ui-audit c [net]::cerr']);
  });
  it('gh: clean page emits zero annotations (no golden, no page-error)', () => {
    expect(ghLines(mk({ name: 'ok' }))).toEqual([]);
  });
  it('html: newFindings alone and error-status alone each mark the section fail', () => {
    expect(buildHtmlReport(mk({ name: 'n', newFindings: 3 }))).toContain('<section class="fail">');
    expect(buildHtmlReport(mk({ name: 'e', status: 'error', error: 'x' }))).toContain('<section class="fail">');
  });
  it('html: warn count filters warn level only', () => {
    const html = buildHtmlReport(mk({
      name: 'w',
      axe: [
        { id: 'a1', impact: 'minor', nodes: ['q1'], level: 'error' },
        { id: 'a2', impact: 'minor', nodes: ['q2'], level: 'warn' },
      ],
    }));
    expect(html).toContain('warn=1');
    expect(html).toContain('(minor) q1');
  });
  it('html: error-level rows carry no warn suffix', () => {
    const html = buildHtmlReport(mk({
      name: 'x',
      heuristics: [{ rule: 'hf', selector: '#s', text: 'txt', detail: 'det', level: 'error' }],
      consoleErrors: [{ message: 'cn', level: 'error' }],
    }));
    expect(html).toContain('#s &quot;txt&quot; det</li>');
    expect(html).toContain('cn</li>');
  });
  it('html: exact kind/id prefixes, multi-row lists and newline between sections', () => {
    const html = buildHtmlReport({
      generatedAt: '2026-01-01T00:00:00.000Z', baseUrl: 'http://b',
      pages: [
        fakePage({
          axe: [
            { id: 'a1', impact: 'minor', nodes: ['q1'], level: 'error' },
            { id: 'a2', impact: 'minor', nodes: ['q2'], level: 'error' },
          ],
          heuristics: [
            { rule: 'h1', selector: 's1', text: '', detail: 'd1', level: 'error' },
            { rule: 'h2', selector: 's2', text: '', level: 'error' },
          ],
          consoleErrors: [{ message: 'c1', level: 'error' }, { message: 'c2', level: 'error' }],
        }),
        fakePage({ name: 'v2' }),
      ],
    });
    expect(html).toContain('<b>axe:a1</b>');
    expect(html).toContain('<b>heur:h1</b>');
    expect(html).toContain('<b>net:console/request</b>');
    expect(html).toContain('</section>\n<section');
    expect(html).not.toContain('Stryker was here');
  });
  it('junit: newline separators between cases and between suites', () => {
    const xml = buildJUnit({
      generatedAt: '2026-01-01T00:00:00.000Z', baseUrl: '',
      pages: [fakePage({ name: 'p1', heuristics: [{ rule: 'h', selector: 's', detail: 'd', level: 'error' }] }), fakePage({ name: 'p2' })],
    });
    expect(xml).toContain('</testcase>\n    <testcase');
    expect(xml).toContain('</testsuite>\n  <testsuite');
  });
  it('nullish detail/error render empty in junit, gh and html', () => {
    const rep = {
      generatedAt: '2026-01-01T00:00:00.000Z', baseUrl: '',
      pages: [fakePage({ name: 'e', status: 'error', error: null, heuristics: [{ rule: 'h', selector: 'sel', level: 'error' }] })],
    };
    expect(buildJUnit(rep)).not.toContain('Stryker was here');
    expect(buildHtmlReport(rep)).not.toContain('Stryker was here');
    const lines = ghLines(rep);
    expect(lines).toContain('::error title=wtf-web-ui-audit e [h]::sel ');
    expect(lines).toContain('::error title=wtf-web-ui-audit e [page-error]::');
  });
});

describe('parseFailOn (--fail-on categories)', () => {
  it('accepts comma lists, trims spaces, returns a Set', () => {
    expect(parseFailOn('axe, golden')).toEqual(new Set(['axe', 'golden']));
    expect(parseFailOn('net')).toEqual(new Set(['net']));
    expect(parseFailOn('perf')).toEqual(new Set(['perf']));
  });
  it('exact rejections: empty list and unknown category', () => {
    expect(() => parseFailOn('')).toThrow(new Error('--fail-on needs at least one of axe|heur|perf|net|golden|page'));
    expect(() => parseFailOn(' , ')).toThrow(new Error('--fail-on needs at least one of axe|heur|perf|net|golden|page'));
    expect(() => parseFailOn()).toThrow(new Error('--fail-on needs at least one of axe|heur|perf|net|golden|page'));
    expect(() => parseFailOn('axe,nope')).toThrow(new Error('--fail-on: unknown category "nope" (axe|heur|perf|net|golden|page)'));
  });
  it('FAIL_KINDS matches the documented categories', () => {
    expect(FAIL_KINDS).toEqual(['axe', 'heur', 'perf', 'net', 'golden', 'page']);
  });
  it('CLI flags: --fail-on value and --validate flag parse; removed --mcp is rejected', () => {
    expect(parseArgs(['--fail-on', 'axe,net']).failOn).toBe('axe,net');
    expect(parseArgs(['--validate']).validate).toBe(true);
    expect(() => parseArgs(['--mcp'])).toThrow(/unknown flag: --mcp/);
  });
});

describe('waitFor state modifier and exactly-one-command rule', () => {
  const withActions = (actions) => normalizeConfig({ pages: [{ name: 'a', path: '/', actions }] });
  it('accepts state attached|detached|visible|hidden on waitFor', () => {
    for (const state of ['attached', 'detached', 'visible', 'hidden'])
      expect(() => withActions([{ waitFor: '#w', state }])).not.toThrow();
  });
  it('rejects unknown state and state on a non-waitFor action (exact messages)', () => {
    expect(() => withActions([{ waitFor: '#w', state: 'gone' }])).toThrow(
      new Error('config: page a: waitFor state must be attached|detached|visible|hidden, got "gone"'));
    expect(() => withActions([{ click: '#c', state: 'visible' }])).toThrow(
      new Error('config: page a: "state" is only valid on a waitFor action'));
  });
  it('rejects zero and multiple command keys (executor if-chains drop extras silently)', () => {
    expect(() => withActions([{}])).toThrow(new Error('config: page a: action needs exactly one command key, got {}'));
    expect(() => withActions([{ text: 'x' }])).toThrow(new Error('config: page a: action needs exactly one command key, got {"text":"x"}'));
    expect(() => withActions([{ click: '#c', wait: 1 }])).toThrow(new Error('config: page a: action needs exactly one command key, got {"click":"#c","wait":1}'));
  });
});

describe('strict config keys and knob types', () => {
  const base = () => ({ pages: [{ name: 'a', path: '/' }] });
  it('rejects typo top-level keys (phantom controls the run would ignore)', () => {
    expect(() => normalizeConfig({ ...base(), checkLink: true })).toThrow(
      new Error('config: unknown top-level key "checkLink" (see README config reference)'));
  });
  it('rejects unknown page keys', () => {
    expect(() => normalizeConfig({ pages: [{ name: 'a', path: '/', action: [] }] })).toThrow(
      new Error('config: page a: unknown key "action"'));
  });
  it('wrong-typed knobs are exit-2 config errors, not TypeErrors mid-run', () => {
    expect(() => normalizeConfig({ ...base(), outDir: 5 })).toThrow(new Error('config: outDir must be a non-empty path string'));
    expect(() => normalizeConfig({ ...base(), outDir: '  ' })).toThrow(new Error('config: outDir must be a non-empty path string'));
    expect(() => normalizeConfig({ ...base(), baseUrl: 42 })).toThrow(new Error('config: baseUrl must be a string'));
    expect(() => normalizeConfig({ ...base(), baseUrl: 'ftp://x' })).toThrow(new Error('config: baseUrl must be an http(s) URL, got "ftp://x"'));
    expect(() => normalizeConfig({ ...base(), evaluateTimeoutMs: 999 })).toThrow(new Error('config: evaluateTimeoutMs must be an integer >= 1000'));
  });
  it('accepts http(s) baseUrl, empty baseUrl, evaluateTimeoutMs >= 1000', () => {
    expect(normalizeConfig({ ...base(), baseUrl: 'https://x.test:8443/app' }).baseUrl).toBe('https://x.test:8443/app');
    expect(normalizeConfig({ ...base(), baseUrl: '' }).baseUrl).toBe('');
    expect(normalizeConfig({ ...base(), evaluateTimeoutMs: 1000 }).evaluateTimeoutMs).toBe(1000);
  });
  it('page names are file-name safe: separators rejected, dots/dashes kept', () => {
    const named = (name) => normalizeConfig({ pages: [{ name, path: '/' }] });
    expect(() => named('a/b')).toThrow(/page name must match \[A-Za-z0-9._-]\+ \(used in file names\)/);
    expect(() => named('a b')).toThrow(/page name must match/);
    expect(() => named('a:b')).toThrow(/page name must match/);
    expect(() => named('home.2-dark_1')).not.toThrow();
  });
  it('every declared key with a valid value passes (kills allow-list string mutants)', () => {
    expect(() => normalizeConfig({
      baseUrl: 'http://x', pages: [{ name: 'a', path: '/', viewports: [{ width: 120, height: 120 }], colorScheme: 'dark', reducedMotion: true, actions: [{ wait: 0 }], ignore: ['c'], axeExclude: ['#w'] }],
      viewports: [{ width: 300, height: 300 }], colorScheme: 'no-preference', reducedMotion: false,
      outDir: 'o', goldenDir: 'g', baseline: 'b', storageState: 's.json',
      rules: { '*': 'off' }, ignoreRules: ['x'], ignoreConsole: ['a.*'], ignoreRequests: ['b'],
      diff: { maxDiffRatio: 0.5, pixelThreshold: 0.5 }, concurrency: 2, budget: { lcpMs: 1, ttfbMs: 1, loadMs: 1, cls: 0.5 },
      checkLinks: false, maxLinks: 5, settleMs: 0, actionTimeoutMs: 1000, idleTimeoutMs: 0, evaluateTimeoutMs: 2000,
      axeTags: ['wcag2a'], minTapSize: 0, minFontSize: 8, checkOverlap: false, checkFocus: true,
      deviceScaleFactor: 1, locale: 'en-US', channel: 'chrome', executablePath: 'chrome.exe', launchArgs: ['--no-sandbox'],
    })).not.toThrow();
  });
  it('rejects wrong-typed values for every remaining knob', () => {
    expect(() => normalizeConfig({ ...base(), idleTimeoutMs: -1 })).toThrow(new Error('config: idleTimeoutMs must be a non-negative integer'));
    expect(() => normalizeConfig({ ...base(), axeTags: 'wcag2a' })).toThrow(new Error('config: axeTags must be an array of strings'));
    expect(() => normalizeConfig({ ...base(), launchArgs: [1] })).toThrow(new Error('config: launchArgs must be an array of strings'));
    expect(() => normalizeConfig({ ...base(), minTapSize: -1 })).toThrow(new Error('config: minTapSize must be a number >= 0 (0 disables)'));
    expect(() => normalizeConfig({ ...base(), minFontSize: 0 })).toThrow(new Error('config: minFontSize must be a number > 0'));
    expect(() => normalizeConfig({ ...base(), checkOverlap: 'yes' })).toThrow(new Error('config: checkOverlap must be a boolean'));
    expect(() => normalizeConfig({ ...base(), checkFocus: 1 })).toThrow(new Error('config: checkFocus must be a boolean'));
    expect(() => normalizeConfig({ ...base(), deviceScaleFactor: 0 })).toThrow(new Error('config: deviceScaleFactor must be a positive number'));
    expect(() => normalizeConfig({ ...base(), locale: 5 })).toThrow(new Error('config: locale must be a string'));
    expect(() => normalizeConfig({ ...base(), channel: false })).toThrow(new Error('config: channel must be a string'));
    expect(() => normalizeConfig({ ...base(), executablePath: {} })).toThrow(new Error('config: executablePath must be a string'));
    expect(() => normalizeConfig({ ...base(), goldenDir: ' ' })).toThrow(new Error('config: goldenDir must be a non-empty path string'));
    expect(() => normalizeConfig({ ...base(), baseline: 0 })).toThrow(new Error('config: baseline must be a non-empty path string'));
  });
  it('accepts edge-valid values (0 disables, empty is not required here)', () => {
    const ok = normalizeConfig({ ...base(), minTapSize: 0, minFontSize: 8, checkFocus: false, checkOverlap: true, deviceScaleFactor: 0.5, locale: 'ru-RU', idleTimeoutMs: 0, axeTags: [], launchArgs: [] });
    expect(ok.minTapSize).toBe(0);
    expect(ok.idleTimeoutMs).toBe(0);
    expect(ok.checkOverlap).toBe(true);
    expect(ok.launchArgs).toEqual([]);
  });
});

describe('buildSarif', () => {
  const mkRep = (over = {}) => ({
    generatedAt: '2026-01-01T00:00:00.000Z', baseUrl: 'http://x', toolVersion: '9.9.9',
    pages: [fakePage(over)],
  });
  const results = (pageOver) => buildSarif(mkRep(pageOver)).runs[0].results;
  it('envelope is SARIF 2.1.0 and carries the tool version', () => {
    const sarif = buildSarif(mkRep());
    expect(sarif.$schema).toContain('sarif-2.1.0');
    expect(sarif.version).toBe('2.1.0');
    expect(sarif.runs).toHaveLength(1);
    expect(sarif.runs[0].tool.driver).toMatchObject({ name: 'wtf-web-ui-audit', version: '9.9.9' });
    expect(sarif.runs[0].results).toEqual([]);
  });
  it('kind/rule ids and warn -> warning level mapping', () => {
    const rs = results({
      axe: [{ id: 'color-contrast', impact: 'serious', nodes: ['p.a', 'div.b'], level: 'warn' }],
      heuristics: [{ rule: 'bad-status', selector: '', detail: 'HTTP 404', level: 'error' }],
      consoleErrors: [{ message: 'boom', level: 'error' }],
    });
    expect(rs.map((r) => [r.ruleId, r.level])).toEqual([
      ['axe/color-contrast', 'warning'],
      ['heur/bad-status', 'error'],
      ['net/console', 'error'],
    ]);
    expect(rs[0].message.text).toBe('p.a ; div.b');
    expect(rs[1].message.text).toBe('HTTP 404');
  });
  it('golden fail/size-mismatch gate as error results; ok does not; page error included', () => {
    expect(results({ diff: { status: 'fail', ratio: 0.5 } }).map((r) => r.ruleId)).toEqual(['golden/diff']);
    expect(results({ diff: { status: 'size-mismatch', ratio: 1 } })[0].message.text).toContain('size-mismatch');
    expect(results({ diff: { status: 'ok', ratio: 0 } })).toEqual([]);
    expect(results({ status: 'error', error: 'nav failed' })).toEqual([
      expect.objectContaining({ ruleId: 'page-error', level: 'error', message: { text: 'nav failed' } }),
    ]);
  });
  it('uri falls back to the page name when url is empty', () => {
    const rs = results({ url: '', axe: [{ id: 'x1', impact: 'minor', nodes: ['n'], level: 'error' }] });
    expect(rs[0].locations[0].physicalLocation.uri).toBe('v1');
  });
});

describe('executor-validator sync (index.mjs reads exactly the validated command set)', () => {
  const src = readFileSync(new URL('../index.mjs', import.meta.url), 'utf8');
  const cmds = [...src.matchAll(/'([A-Za-z]+)' in a\b/g)].map((m) => m[1]);
  it('every command key the executor reads is in ACTION_CMDS', () => {
    expect(cmds.length).toBe(ACTION_CMDS.size);
    for (const c of cmds) expect(ACTION_CMDS.has(c)).toBe(true);
  });
  it('every validated command is actually executed', () => {
    for (const c of ACTION_CMDS) expect(cmds).toContain(c);
  });
});

describe('mutant killers: fifth layer (validator exactness, sarif/html strings)', () => {
  const base = () => ({ pages: [{ name: 'a', path: '/' }] });
  const mk = (over) => ({ generatedAt: '2026-01-01T00:00:00.000Z', baseUrl: 'http://b', toolVersion: '9.9.9', pages: [fakePage(over)] });
  const sarifResults = (over) => buildSarif(mk(over)).runs[0].results;
  it('baseUrl scheme regex stays anchored and case-insensitive', () => {
    expect(() => normalizeConfig({ ...base(), baseUrl: 'myhttp://x' })).toThrow(new Error('config: baseUrl must be an http(s) URL, got "myhttp://x"'));
    expect(() => normalizeConfig({ ...base(), baseUrl: 'HTTPS://x' })).not.toThrow();
  });
  it('knob type validators reject strings that coerce past range checks', () => {
    expect(() => normalizeConfig({ ...base(), axeTags: [1] })).toThrow(new Error('config: axeTags must be an array of strings'));
    expect(() => normalizeConfig({ ...base(), minTapSize: '24' })).toThrow(new Error('config: minTapSize must be a number >= 0 (0 disables)'));
    expect(() => normalizeConfig({ ...base(), minFontSize: '12' })).toThrow(new Error('config: minFontSize must be a number > 0'));
    expect(() => normalizeConfig({ ...base(), deviceScaleFactor: '1' })).toThrow(new Error('config: deviceScaleFactor must be a positive number'));
  });
  it('sarif: exact golden message, error-without-text, detailless heuristics, full driver', () => {
    const gr = sarifResults({ diff: { status: 'fail', ratio: 0.5 } })[0];
    expect(gr.message.text).toBe('diff fail ratio=0.5');
    expect(gr.level).toBe('error');
    expect(sarifResults({ status: 'error', error: undefined })).toEqual([
      expect.objectContaining({ ruleId: 'page-error', message: { text: '' } }),
    ]);
    expect(sarifResults({ heuristics: [{ rule: 'tiny-font', selector: '#t', level: 'error' }] })[0].message.text).toBe('#t');
    expect(buildSarif(mk({})).runs[0].tool.driver).toEqual({
      name: 'wtf-web-ui-audit', version: '9.9.9', informationUri: 'https://github.com/wtfsoftware/wtf-web-ui-audit',
    });
  });
  it('html: diff link exact per status, none on clean page, sparse perf renders dashes', () => {
    const fail = buildHtmlReport(mk({ name: 'f', diff: { status: 'fail', ratio: 0.2 } }));
    expect(fail).toContain('f.diff.png');
    expect(fail).toContain('>diff overlay</a>');
    const sm = buildHtmlReport(mk({ name: 's', diff: { status: 'size-mismatch', ratio: 1 } }));
    expect(sm).toContain('s.diff.png');
    expect(sm).toContain('>golden vs current</a>');
    expect(buildHtmlReport(mk({ name: 'c', diff: { status: 'ok', ratio: 0 } }))).not.toContain('diff.png');
    expect(buildHtmlReport(mk({ name: 'p', perf: {} }))).toContain('lcp=-ms ttfb=-ms load=-ms cls=-');
  });
});

describe('--crawl: parseCrawl', () => {
  it('accepts integers 1..200', () => {
    expect(parseCrawl('1')).toBe(1);
    expect(parseCrawl(200)).toBe(200);
  });
  it('rejects 0, 201, fractions, words', () => {
    for (const bad of [0, 201, 1.5, 'abc', '', null, undefined])
      expect(() => parseCrawl(bad)).toThrow('--crawl must be an integer 1..200');
  });
});

describe('--crawl: crawlFrontier', () => {
  const base = 'http://h:8080/app/index.html';
  it('keeps same-origin links including hash routes (the SPA case)', () => {
    const out = crawlFrontier(base, [base], ['#/settings', '/docs/a', 'http://h:8080/x?y=1'], 10);
    expect(out).toEqual(['http://h:8080/app/index.html#/settings', 'http://h:8080/docs/a', 'http://h:8080/x?y=1']);
  });
  it('drops off-origin, non-http schemes, queued pages and duplicates', () => {
    const queued = ['http://h:8080/known'];
    const out = crawlFrontier(base, queued, ['https://elsewhere/x', 'mailto:a@b.c', 'javascript:void(0)', '/known', '/known', 'http://'], 10);
    expect(out).toEqual([]);
  });
  it('strips queries inside the hash so route identity is stable', () => {
    expect(crawlFrontier(base, [], ['#/list?tab=2'], 5)).toEqual(['http://h:8080/app/index.html#/list']);
  });
  it('caps at max, in input order', () => {
    const out = crawlFrontier(base, [], ['/a', '/b', '/c'], 2);
    expect(out).toEqual(['http://h:8080/a', 'http://h:8080/b']);
  });
});

describe('--crawl: crawlName', () => {
  it('slugifies path+hash, lowercased, golden-safe', () => {
    const taken = new Set();
    expect(crawlName('http://h/Settings/Team#Tab-2', taken)).toBe('settings-team-tab-2');
  });
  it('root and hash-only routes', () => {
    expect(crawlName('http://h/', new Set())).toBe('root');
    expect(crawlName('http://h/#/home', new Set())).toBe('home');
  });
  it('uniquifies against taken with numeric suffixes', () => {
    const taken = new Set(['about']);
    expect(crawlName('http://h/about', taken)).toBe('about-2');
    expect(crawlName('http://h/about', taken)).toBe('about-3');
  });
  it('caps the slug at 60 chars before suffixing', () => {
    const taken = new Set();
    const n = crawlName('http://h/' + 'x'.repeat(200), taken);
    expect(n.length).toBeLessThanOrEqual(60);
    expect(/^[A-Za-z0-9._-]+$/.test(n)).toBe(true);
  });
});

describe('page fullPage key', () => {
  it('is accepted as a boolean page key', () => {
    const cfg = normalizeConfig({ pages: [{ name: 'a', path: '/', fullPage: true }] });
    expect(cfg.pages[0].fullPage).toBe(true);
  });
  it('rejects non-boolean fullPage', () => {
    expect(() => normalizeConfig({ pages: [{ name: 'a', path: '/', fullPage: 'yes' }] })).toThrow('page a: fullPage must be a boolean');
  });
  it('variantKey adds an +fp suffix so the full-page golden cannot collide', () => {
    expect(variantKey('a', { width: 800, height: 600 }, 'light', false)).toBe('a@800x600-light');
    expect(variantKey('a', { width: 800, height: 600 }, 'light', true, true)).toBe('a@800x600-light+rm+fp');
  });
});

describe('MCP: tool surface', () => {
  it('lists the two tools with closed object schemas', () => {
    expect(MCP_TOOLS.map((t) => t.name)).toEqual(['web_ui_audit_run', 'web_ui_audit_validate']);
    for (const t of MCP_TOOLS) {
      expect(t.inputSchema.type).toBe('object');
      expect(t.inputSchema.additionalProperties).toBe(false);
      expect(t.description.length).toBeGreaterThan(20);
    }
  });
  it('maps args to CLI argv in flag order', () => {
    expect(
      mcpArgv('web_ui_audit_run', { url: 'http://x', pages: 'a,b', serve: 'npm run dev', failOn: 'axe', crawl: 5, out: 'r', concurrency: 4, update: true, updateBaseline: true, note: 'redesign', config: 'c.json' }),
    ).toEqual(['--config', 'c.json', 'http://x', '--pages', 'a,b', '--serve', 'npm run dev', '--fail-on', 'axe', '--crawl', '5', '--out', 'r', '--concurrency', '4', '--update', '--update-baseline', '--note', 'redesign']);
  });
  it('a re-pin without a reason is refused: the journal is the point', () => {
    expect(() => mcpArgv('web_ui_audit_run', { update: true })).toThrow(/^update\/updateBaseline need note: state why this re-pin is legitimate$/);
    expect(() => mcpArgv('web_ui_audit_run', { updateBaseline: true })).toThrow(/need note/);
    expect(mcpArgv('web_ui_audit_run', { update: true, note: 'new brand colors' })).toEqual(['--update', '--note', 'new brand colors']);
    // note without a re-pin is harmless (it just never reaches the journal)
    expect(mcpArgv('web_ui_audit_run', { note: 'spare' })).toEqual(['--note', 'spare']);
  });
  it('validate tool takes only config; unknown tool args are a phantom-control error', () => {
    expect(mcpArgv('web_ui_audit_validate', { config: 'c.json' })).toEqual(['--config', 'c.json', '--validate']);
    expect(() => mcpArgv('web_ui_audit_validate', { url: 'http://x' })).toThrow('unknown argument "url" for web_ui_audit_validate');
    expect(() => mcpArgv('web_ui_audit_run', { nope: 1 })).toThrow('unknown argument "nope" for web_ui_audit_run');
    // audits always run headless: a headless flag would be a phantom control
    expect(() => mcpArgv('web_ui_audit_run', { headless: true })).toThrow('unknown argument "headless" for web_ui_audit_run');
  });
  it('undefined args mean zero extra flags', () => {
    expect(mcpArgv('web_ui_audit_run', undefined)).toEqual([]);
  });
});

describe('MCP: mcpHandle protocol dispatch', () => {
  const deps = (code = 0, stdout = 'TOTAL exit=0\n', stderr = '') => ({
    version: '9.9.9',
    calls: [],
    runCli(argv) {
      this.calls.push(argv);
      return Promise.resolve({ code, stdout, stderr });
    },
  });
  it('initialize echoes protocolVersion and names the server', async () => {
    const r = await mcpHandle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {} } }, deps());
    expect(r).toEqual({
      jsonrpc: '2.0',
      id: 1,
      result: { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'wtf-web-ui-audit', version: '9.9.9' } },
    });
  });
  it('initialize without protocolVersion is invalid params', async () => {
    const r = await mcpHandle({ jsonrpc: '2.0', id: 2, method: 'initialize', params: {} }, deps());
    expect(r.error.code).toBe(-32602);
  });
  it('notifications answer nothing; other methods without an id are -32600', async () => {
    expect(await mcpHandle({ jsonrpc: '2.0', method: 'notifications/initialized' }, deps())).toBeNull();
    const r = await mcpHandle({ jsonrpc: '2.0', method: 'tools/list' }, deps());
    expect(r.id).toBeNull();
    expect(r.error.code).toBe(-32600);
  });
  it('ping answers empty result; unknown method is -32601', async () => {
    expect(await mcpHandle({ id: 3, method: 'ping' }, deps())).toEqual({ jsonrpc: '2.0', id: 3, result: {} });
    expect((await mcpHandle({ id: 4, method: 'resources/list' }, deps())).error.code).toBe(-32601);
  });
  it('tools/list returns the tool list', async () => {
    const r = await mcpHandle({ id: 5, method: 'tools/list' }, deps());
    expect(r.result.tools).toEqual(MCP_TOOLS);
  });
  it('tools/call spawns the CLI and wraps stdout with the exit code', async () => {
    const d = deps(0, 'VALIDATE ok\n');
    const r = await mcpHandle({ id: 6, method: 'tools/call', params: { name: 'web_ui_audit_validate', arguments: { config: 'c.json' } } }, d);
    expect(d.calls).toEqual([['--config', 'c.json', '--validate']]);
    expect(r.result).toEqual({ content: [{ type: 'text', text: 'exit=0\nVALIDATE ok\n' }], isError: false });
  });
  it('findings exit=1 is isError with stderr appended; exit=2 likewise', async () => {
    const r = await mcpHandle({ id: 7, method: 'tools/call', params: { name: 'web_ui_audit_run', arguments: { url: 'http://x' } } }, deps(1, 'TOTAL exit=1\n', 'warn text'));
    expect(r.result.isError).toBe(true);
    expect(r.result.content[0].text).toBe('exit=1\nTOTAL exit=1\n\nstderr:\nwarn text');
  });
  it('unknown tool is a -32602 protocol error, not a spawned process', async () => {
    const d = deps();
    const r = await mcpHandle({ id: 8, method: 'tools/call', params: { name: 'web_ui_audit_wipe' } }, d);
    expect(r.error.code).toBe(-32602);
    expect(d.calls).toEqual([]);
  });
  it('a spawner rejection becomes an error text, not a crash', async () => {
    const r = await mcpHandle({ id: 9, method: 'tools/call', params: { name: 'web_ui_audit_run', arguments: { url: 'x' } } }, { version: 'v', runCli: () => Promise.reject(new Error('ENOENT spawn')) });
    expect(r.result.isError).toBe(true);
    expect(r.result.content[0].text).toBe('TOOL ERROR ENOENT spawn');
  });
  it('malformed messages never throw', async () => {
    expect((await mcpHandle({}, deps())).error.code).toBe(-32600);
    expect((await mcpHandle(null, deps())).error.code).toBe(-32600);
    expect((await mcpHandle({ id: 10, method: 42 }, deps())).error.code).toBe(-32600);
  });
});

describe('USAGE mentions the new surface', () => {
  it('--crawl and the MCP server appear in --help', () => {
    expect(USAGE).toContain('--crawl <1..200>');
    expect(USAGE).toContain('--fail-on <axe|heur|perf|net|golden|page>');
    expect(USAGE).toContain('wtf-web-ui-audit-mcp');
    // verbatim: a StringLiteral mutant of any USAGE fragment must turn the suite red
    expect(USAGE).toContain('--note "<reason>" accompanies --update/--update-baseline; every re-pin is journaled to ui-audit.goldens.log');
  });
  it('parseArgs accepts --crawl with a value only', () => {
    expect(parseArgs(['--crawl', '7']).crawl).toBe('7');
    expect(() => parseArgs(['--crawl'])).toThrow('--crawl requires a value');
  });
});

// The MCP tool list and the JSON-RPC error envelopes are the agent-visible
// contract: pin them exactly, so a drifted description or message is red.
describe('MCP contract pins', () => {
  it('MCP_TOOLS is pinned verbatim (names, descriptions, schemas)', () => {
    expect(MCP_TOOLS).toEqual([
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
    ]);
  });

  const deps = { version: '0.0.0', runCli: async () => ({ stdout: '', stderr: '', code: 0 }) };

  it('non-string method: exact envelope, caller id preserved', async () => {
    expect(await mcpHandle({ jsonrpc: '2.0', id: 7, method: 42 }, deps)).toEqual({
      jsonrpc: '2.0',
      id: 7,
      error: { code: -32600, message: 'invalid request: method must be a string' },
    });
  });
  it('request without an id: exact -32600 message', async () => {
    expect(await mcpHandle({ jsonrpc: '2.0', method: 'tools/list' }, deps)).toEqual({
      jsonrpc: '2.0',
      id: null,
      error: { code: -32600, message: 'tools/list needs an id' },
    });
  });
  it('explicit id null is refused too (not laundered by ?? null)', async () => {
    expect(await mcpHandle({ jsonrpc: '2.0', id: null, method: 'ping' }, deps)).toEqual({
      jsonrpc: '2.0',
      id: null,
      error: { code: -32600, message: 'ping needs an id' },
    });
  });
  it('initialize without protocolVersion: exact -32602 message', async () => {
    expect(await mcpHandle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }, deps)).toEqual({
      jsonrpc: '2.0',
      id: 1,
      error: { code: -32602, message: 'initialize needs params.protocolVersion' },
    });
  });
  it('unknown tool: exact -32602 message with JSON-quoted name', async () => {
    expect(await mcpHandle({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'zap' } }, deps)).toEqual({
      jsonrpc: '2.0',
      id: 2,
      error: { code: -32602, message: 'unknown tool "zap"' },
    });
  });
  it('unknown method: exact -32601 message', async () => {
    expect(await mcpHandle({ jsonrpc: '2.0', id: 3, method: 'resources/list' }, deps)).toEqual({
      jsonrpc: '2.0',
      id: 3,
      error: { code: -32601, message: 'method not found: resources/list' },
    });
  });
});

describe('crawl boundary pins', () => {
  const base = 'http://h:8080/app/index.html';
  it('dedupes the same href twice within one frontier list', () => {
    expect(crawlFrontier(base, [], ['/dup', '/dup'], 10)).toEqual(['http://h:8080/dup']);
  });
  it('collapses runs of unsafe characters into one dash', () => {
    expect(crawlName('http://h/x#/r', new Set())).toBe('x-r');
    expect(crawlName('http://h/#/x', new Set())).toBe('x');
    expect(crawlName('http://h/x#/', new Set())).toBe('x');
  });
  it('trims a trailing dash introduced by the 60-char cut', () => {
    expect(crawlName(`http://h/${'a'.repeat(59)}/b`, new Set())).toBe('a'.repeat(59));
  });
  it('trims leading and trailing dot runs (dots are legal chars, not collapsed)', () => {
    expect(crawlName('http://h/..x', new Set())).toBe('x');
    expect(crawlName('http://h/x..', new Set())).toBe('x');
  });
  it('trims dots left dangling by the 60-char cut', () => {
    expect(crawlName(`http://h/${'a'.repeat(58)}..bb`, new Set())).toBe('a'.repeat(58));
  });
  it('remembers every handed-out name, including the first', () => {
    const taken = new Set();
    expect(crawlName('http://h/page', taken)).toBe('page');
    expect(crawlName('http://h/page', taken)).toBe('page-2');
  });
});

// ---- agent-contract v1 ----

const mkContractPage = (over = {}) => ({
  name: 'home@800x600-light',
  page: 'home',
  url: 'http://127.0.0.1:5173/',
  axe: [{ id: 'color-contrast', impact: 'serious', helpUrl: 'https://x/rules/color-contrast', nodes: ['#hero .cta Contrast 3.1:1'], level: 'error' }],
  heuristics: [{ rule: 'tiny-font', selector: 'footer .legal', text: 'legal', detail: 'font-size=10px', level: 'warn' }],
  consoleErrors: [{ message: 'http://127.0.0.1:54321/api -> HTTP 500', level: 'error' }],
  perf: null,
  diff: { status: 'fail', ratio: 0.04321 },
  status: 'ok',
  error: null,
  errorShot: false,
  screenshot: true,
  newFindings: 2,
  baselineFixed: 0,
  ...over,
});
const mkContractReport = (pages = [mkContractPage()]) => ({ toolVersion: '9.9.9', generatedAt: '2026-12-01T00:00:00.000Z', baseUrl: 'http://127.0.0.1:5173/', baseline: null, pages });

describe('agent-contract: finding key', () => {
  it('is a sha256 hex and stable for identical input', () => {
    const k = findingKey('heur/tiny-font', 'home@800x600-light|footer .legal', 'font-size=10px');
    expect(k).toMatch(/^[0-9a-f]{64}$/);
    expect(findingKey('heur/tiny-font', 'home@800x600-light|footer .legal', 'font-size=10px')).toBe(k);
  });
  it('masks volatile digit runs but keeps HTTP statuses distinct', () => {
    const id = 'home@800x600-light|';
    const a = findingKey('net/console', id, 'http://127.0.0.1:54321/api -> HTTP 500');
    expect(findingKey('net/console', id, 'http://127.0.0.1:61999/api -> HTTP 500')).toBe(a);
    expect(findingKey('net/console', id, 'http://127.0.0.1:54321/api -> HTTP 404')).not.toBe(a);
  });
  it('separates findings by rule and by location', () => {
    const base = findingKey('axe/color-contrast', 'v1|#a', 'm');
    expect(findingKey('axe/label', 'v1|#a', 'm')).not.toBe(base);
    expect(findingKey('axe/color-contrast', 'v1|#b', 'm')).not.toBe(base);
    expect(findingKey('axe/color-contrast', 'v2|#a', 'm')).not.toBe(base);
  });
  it('sha256 matches the known empty-input vector', () => {
    expect(sha256('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  });
});

describe('agent-contract: buildContract', () => {
  it('maps every finding kind with the shared vocabulary', () => {
    const c = buildContract(mkContractReport(), 1);
    expect(Object.keys(c)).toEqual(['contractVersion', 'tool', 'toolVersion', 'outcome', 'counts', 'findings', 'nextActions']);
    expect(c).toMatchObject({ contractVersion: '1', tool: 'wtf-web-ui-audit', toolVersion: '9.9.9', outcome: 'fail' });
    expect(c.counts).toEqual({ error: 3, warn: 1, fixable: 0 });
    expect(c.findings.map((f) => f.rule)).toEqual(['axe/color-contrast', 'heur/tiny-font', 'net/console', 'golden/diff']);
    expect(c.findings.map((f) => f.action)).toEqual(['manual', 'manual', 'investigate', 're-pin']);
    expect(c.findings.map((f) => f.severity)).toEqual(['error', 'warn', 'error', 'error']);
    expect(c.findings[0].helpUrl).toBe('https://x/rules/color-contrast');
    expect(c.findings.slice(1).every((f) => f.helpUrl === null)).toBe(true);
    expect(c.findings.every((f) => f.fixable === false && f.fixId === null)).toBe(true);
    expect(c.findings[1].loc).toEqual({ url: 'http://127.0.0.1:5173/', selector: 'footer .legal', variant: 'home@800x600-light' });
  });
  it('renders message and selector exactly per finding kind', () => {
    const c = buildContract(mkContractReport([mkContractPage({
      axe: [
        { id: 'label', impact: 'critical', helpUrl: null, nodes: ['<label> a', 'second node'], level: 'warn' },
        { id: 'empty-nodes', impact: 'serious', nodes: [], level: 'error' },
      ],
      heuristics: [{ rule: 'low-contrast', selector: '#a', text: '', detail: undefined, level: 'error' }],
      consoleErrors: [{ message: 'boom', level: 'warn' }],
      diff: { status: 'fail', ratio: 0.5 },
      status: 'error',
      error: 'nav timeout',
    })]), 1);
    expect(c.findings.map((f) => [f.rule, f.severity, f.message, f.loc.selector])).toEqual([
      ['axe/label', 'warn', '<label> a ; second node', '<label> a'],
      ['axe/empty-nodes', 'error', '', ''],
      ['heur/low-contrast', 'error', '#a', '#a'],
      ['net/console', 'warn', 'boom', ''],
      ['golden/diff', 'error', 'diff fail ratio=0.5', ''],
      ['page/error', 'error', 'nav timeout', ''],
    ]);
  });
  it('locIdentity distinguishes selector and page inside the contract, not only in findingKey', () => {
    const mk = (name, sel) => mkContractPage({
      name,
      page: name,
      axe: [],
      consoleErrors: [],
      diff: { status: 'ok', ratio: 0 },
      heuristics: [{ rule: 'tiny-font', selector: sel, text: '', detail: 'd', level: 'error' }],
    });
    const c = buildContract(mkContractReport([mk('p', '#a'), mk('p', '#b'), mk('q', '#a')]), 1);
    expect(new Set(c.findings.map((f) => f.key)).size).toBe(3);
  });
  it('outcome follows the exit code', () => {
    expect(buildContract(mkContractReport(), 0).outcome).toBe('pass');
    expect(buildContract(mkContractReport(), 2).outcome).toBe('error');
  });
  it('page errors and golden size-mismatch become findings too', () => {
    const c = buildContract(mkContractReport([mkContractPage({ axe: [], heuristics: [], consoleErrors: [], diff: { status: 'size-mismatch', ratio: 1 }, status: 'error', error: 'nav timeout' })]), 1);
    expect(c.findings.map((f) => f.rule)).toEqual(['golden/diff', 'page/error']);
    expect(c.findings[1].action).toBe('investigate');
  });
  it('keys are deterministic across two builds and stable when only the port moves', () => {
    const c1 = buildContract(mkContractReport(), 1);
    const c2 = buildContract(mkContractReport(), 1);
    expect(c2.findings.map((f) => f.key)).toEqual(c1.findings.map((f) => f.key));
    const moved = mkContractPage({
      url: 'http://127.0.0.1:4173/',
      consoleErrors: [{ message: 'http://127.0.0.1:4173/api -> HTTP 500', level: 'error' }],
    });
    expect(buildContract(mkContractReport([moved]), 1).findings.map((f) => f.key)).toEqual(c1.findings.map((f) => f.key));
  });
  it('nextActions names re-pin with a command and investigate without one', () => {
    const c = buildContract(mkContractReport(), 1);
    expect(c.nextActions).toEqual([
      { action: 're-pin', command: 'wtf-web-ui-audit --update --note "<why this redesign is intentional>"' },
      { action: 'investigate', command: null },
    ]);
    expect(buildContract(mkContractReport([mkContractPage({ diff: { status: 'ok', ratio: 0 }, consoleErrors: [] })]), 1).nextActions).toEqual([]);
  });
});

describe('agent-contract: step summary', () => {
  it('renders exactly the agreed markdown (golden pins every visible string)', () => {
    const c = buildContract(mkContractReport([mkContractPage({ axe: [], consoleErrors: [], diff: { status: 'fail', ratio: 0.5 } })]), 1);
    expect(buildStepSummary(c)).toBe(
      '## wtf-web-ui-audit — FAIL\n\n' +
        'findings=2 error=1 warn=1 fixable=0\n\n' +
        '| variant | rule | severity | where | message |\n' +
        '| --- | --- | --- | --- | --- |\n' +
        '| home@800x600-light | heur/tiny-font | warn | footer .legal | footer .legal font-size=10px |\n' +
        '| home@800x600-light | golden/diff | error | http://127.0.0.1:5173/ | diff fail ratio=0.5 |\n\n' +
        '```json\n' + JSON.stringify(c) + '\n```\n'
    );
  });
  it('caps the table and says what it skipped; json stays complete', () => {
    const many = mkContractPage({
      axe: [],
      consoleErrors: [],
      diff: { status: 'ok', ratio: 0 },
      heuristics: Array.from({ length: 60 }, (_, i) => ({ rule: 'tiny-font', selector: `#e${i}`, text: '', detail: `font-size=${10 - (i % 3)}px`, level: 'error' })),
    });
    const md = buildStepSummary(buildContract(mkContractReport([many]), 1), 50);
    expect(md.split('\n').filter((l) => l.startsWith('| home@800x600-light ')).length).toBe(50);
    expect(md).toContain('\n_table capped at 50 of 60; full list in report.json_\n');
    // the note must follow a blank line, not arbitrary injected text
    const noteIdx = md.split('\n').findIndex((l) => l.startsWith('_table capped'));
    expect(md.split('\n')[noteIdx - 1]).toBe('');
    expect(JSON.parse(md.match(/```json\n([\s\S]*?)\n```/)[1]).findings.length).toBe(60);
    // boundary: exactly cap rows must NOT claim a cap (kills the > -> >= mutant)
    const exact = buildStepSummary(buildContract(mkContractReport([mkContractPage({ ...many, heuristics: many.heuristics.slice(0, 2) })]), 1), 2);
    expect(exact).not.toContain('capped');
  });
  it('a clean run gets no table but still the json block', () => {
    const c = buildContract(mkContractReport([mkContractPage({ axe: [], heuristics: [], consoleErrors: [], diff: { status: 'ok', ratio: 0 } })]), 0);
    const md = buildStepSummary(c);
    expect(md).toContain('## wtf-web-ui-audit — PASS');
    expect(md).not.toContain('| variant | rule');
    expect(JSON.parse(md.match(/```json\n([\s\S]*?)\n```/)[1]).counts).toEqual({ error: 0, warn: 0, fixable: 0 });
  });
  it('escapes pipes and newlines so a message cannot break the table', () => {
    const c = buildContract(mkContractReport([mkContractPage({ axe: [], heuristics: [{ rule: 'x', selector: 'a|b', text: '', detail: 'l1\nl2', level: 'error' }], consoleErrors: [], diff: { status: 'ok', ratio: 0 } })]), 1);
    // full row: pins pipe escaping, newline flattening and the where-column at once
    expect(buildStepSummary(c)).toContain('| home@800x600-light | heur/x | error | a\\|b | a\\|b l1 l2 |');
  });
});

describe('agent-contract: journal entry', () => {
  it('records the reason or an explicit <none>', () => {
    const at = new Date('2026-12-01T12:00:00.000Z');
    expect(journalEntry(at, 'golden', 'home@800x600-light', 'redesign', 'ab')).toEqual({ at: '2026-12-01T12:00:00.000Z', type: 'golden', variant: 'home@800x600-light', note: 'redesign', sha256: 'ab' });
    expect(journalEntry(at, 'baseline', null, '', 'cd').note).toBe('<none>');
  });
});

// Schema conformance: the .schema.json is the cross-repo canon (the desktop repo
// vendors it sha256-pinned). This checker enforces the keywords the schema uses;
// the injected-defect test proves it can actually fail.
const schema = JSON.parse(readFileSync(new URL('../contract/agent-contract-v1.schema.json', import.meta.url), 'utf8'));
function validateAgainstSchema(value, s, root = schema, p = '$') {
  const errs = [];
  if (s.$ref) {
    const target = s.$ref.replace(/^#\//, '').split('/').reduce((o, k) => o[k], root);
    return validateAgainstSchema(value, target, root, p);
  }
  if (s.const !== undefined && value !== s.const) errs.push(`${p}: must be ${JSON.stringify(s.const)}`);
  if (s.enum && !s.enum.includes(value)) errs.push(`${p}: ${JSON.stringify(value)} not in enum`);
  const types = s.type ? [].concat(s.type) : [];
  for (const t of types) {
    const ok =
      t === 'object' ? value !== null && typeof value === 'object' && !Array.isArray(value)
      : t === 'array' ? Array.isArray(value)
      : t === 'string' ? typeof value === 'string'
      : t === 'integer' ? Number.isInteger(value)
      : t === 'boolean' ? typeof value === 'boolean'
      : t === 'null' ? value === null
      : false;
    if (ok) break;
    if (t === types[types.length - 1]) errs.push(`${p}: expected ${types.join('|')}, got ${Array.isArray(value) ? 'array' : value === null ? 'null' : typeof value}`);
  }
  if (types.includes('string') && typeof value === 'string') {
    if (s.pattern && !new RegExp(s.pattern).test(value)) errs.push(`${p}: "${value}" does not match ${s.pattern}`);
    if (s.minLength !== undefined && value.length < s.minLength) errs.push(`${p}: shorter than minLength ${s.minLength}`);
  }
  if (typeof value === 'number' && s.minimum !== undefined && value < s.minimum) errs.push(`${p}: ${value} < minimum ${s.minimum}`);
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    if (s.minProperties !== undefined && Object.keys(value).length < s.minProperties) errs.push(`${p}: fewer than ${s.minProperties} properties`);
    for (const r of s.required ?? []) if (!(r in value)) errs.push(`${p}: missing required "${r}"`);
    for (const k of Object.keys(value)) {
      if (s.properties?.[k]) errs.push(...validateAgainstSchema(value[k], s.properties[k], root, `${p}.${k}`));
      else if (s.additionalProperties === false) errs.push(`${p}.${k}: additionalProperty not allowed`);
    }
  }
  if (Array.isArray(value) && s.items) value.forEach((v, i) => errs.push(...validateAgainstSchema(v, s.items, root, `${p}[${i}]`)));
  return errs;
}

describe('agent-contract: schema conformance', () => {
  it('the shipped example validates', () => {
    const example = JSON.parse(readFileSync(new URL('../contract/examples/web-contract-example.json', import.meta.url), 'utf8'));
    expect(validateAgainstSchema(example, schema)).toEqual([]);
  });
  it('buildContract output validates', () => {
    expect(validateAgainstSchema(buildContract(mkContractReport(), 1), schema)).toEqual([]);
    expect(validateAgainstSchema(buildContract(mkContractReport([mkContractPage({ axe: [], heuristics: [], consoleErrors: [], diff: { status: 'ok', ratio: 0 } })]), 0), schema)).toEqual([]);
  });
  it('the checker rejects real defects (red-first: an always-green validator is zero coverage)', () => {
    const good = buildContract(mkContractReport(), 1);
    expect(validateAgainstSchema({ ...good, contractVersion: '2' }, schema).length).toBeGreaterThan(0);
    expect(validateAgainstSchema(Object.fromEntries(Object.entries(good).filter(([k]) => k !== 'counts')), schema).length).toBeGreaterThan(0);
    expect(validateAgainstSchema({ ...good, extra: 1 }, schema).length).toBeGreaterThan(0);
    expect(validateAgainstSchema({ ...good, findings: [{ ...good.findings[0], key: 'nothex' }] }, schema).length).toBeGreaterThan(0);
    expect(validateAgainstSchema({ ...good, findings: [{ ...good.findings[0], action: 'yolo' }] }, schema).length).toBeGreaterThan(0);
    expect(validateAgainstSchema({ ...good, findings: [{ ...good.findings[0], loc: {} }] }, schema).length).toBeGreaterThan(0);
    expect(validateAgainstSchema({ ...good, findings: [{ ...good.findings[0], loc: { url: 'x', line: 0 } }] }, schema).length).toBeGreaterThan(0);
  });
});

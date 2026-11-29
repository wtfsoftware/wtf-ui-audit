import { describe, it, expect } from 'vitest';
import {
  parseArgs, normalizeConfig, resolveSeverity, variantKey, goldenName, osTag,
  baselineKey, applyBaseline, buildBaseline, escapeHtml, buildJUnit, buildHtmlReport, ghLines,
  USAGE, compileFilters, extractLinks, scaffoldConfig,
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
});

const fakePage = (over = {}) => ({
  name: 'v1', url: 'http://x', axe: [], heuristics: [], consoleErrors: [],
  perf: null, diff: { status: 'ok', ratio: 0 }, status: 'ok', error: null,
  newFindings: 0, baselineFixed: 0, ...over,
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
    expect(xml).toContain('<testsuites name="ui-audit"');
    expect(xml).toContain('axe:color-contrast');
    expect(xml).toContain('heur:bad-status');
    expect(xml).toContain('name="net"');
    expect(xml).not.toContain('heur:tiny-font');
    expect(xml).toContain('golden:fail');
    expect(xml).toContain('boom &lt;&amp;&quot;&gt;');
    expect(xml.match(/<failure/g)).toHaveLength(4);
    expect(xml).toMatch(/tests="5" failures="4"/);
  });
  it('junit marks page errors', () => {
    const xml = buildJUnit({ generatedAt: '2026-01-01T00:00:00.000Z', baseUrl: '', pages: [fakePage({ name: 'b', status: 'error', error: 'goto died' })] });
    expect(xml).toContain('page-error');
    expect(xml).toContain('goto died');
  });
  it('gh lines: escaped, capped, warn excluded', () => {
    const many = { ...report, pages: [fakePage({ heuristics: Array.from({ length: 60 }, (_, i) => ({ rule: 'r' + i, selector: 's', detail: 'd %x', level: 'error' })) })] };
    const lines = ghLines(many, 5);
    expect(lines).toHaveLength(5);
    expect(lines[0]).toMatch(/^::error title=ui-audit v1 \[r0\]::s d %25x$/);
    expect(ghLines(report).some((l) => l.includes('[tiny-font]'))).toBe(false);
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
    expect(() => normalizeConfig({ pages: [{ name: 'a', path: '/', actions: [{ wait: -5 }] }] })).toThrow(/wait must be a non-negative integer/);
    expect(() => normalizeConfig({ pages: [{ name: 'a', path: '/', actions: [{ wait: 1.5 }] }] })).toThrow(/wait must be a non-negative integer/);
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
    expect(() => normalizeConfig({ ...base(), settleMs: -1 })).toThrow(/settleMs/);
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
  it('html: cls shown when present, absent for legacy reports; errorShot links failure screenshot', () => {
    const rep = (over) => ({ generatedAt: '2026-01-01T00:00:00.000Z', baseUrl: 'http://b', pages: [page(over)] });
    const withCls = buildHtmlReport(rep({ name: 'p', perf: { lcp: 1, ttfb: 2, loadMs: 3, cls: 0.17 } }));
    expect(withCls).toContain('url: <code>http://x</code> · golden: ok (0.000%) · new=0 warn=0 fixed=0 · lcp=1ms ttfb=2ms load=3ms cls=0.17</p>');
    const legacy = buildHtmlReport(rep({ name: 'p', perf: { lcp: 1, ttfb: 2, loadMs: 3 } }));
    expect(legacy).toContain('load=3ms</p>');
    expect(legacy).not.toContain('cls=');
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
    for (const f of ['usage: ui-audit', '[url]', '--config', '--pages', '--update-baseline', '--serve', '--base-url', '--out', '--concurrency', '--init', '--capture-login', '--headless', '--version']) {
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
    expect(() => withActions([{ wait: 1.5 }])).toThrow(new Error('config: page a: wait must be a non-negative integer'));
    expect(() => withActions([{ wait: -5 }])).toThrow(new Error('config: page a: wait must be a non-negative integer'));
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
  it('junit: prefixes, ; join, suite counts, warn excluded, no template junk', () => {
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
    expect(xml).not.toContain('warn-meh');
    expect(xml).toContain('tests="3" failures="2"');
    expect(xml).toContain('<testsuites name="ui-audit" tests="3" failures="2">');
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
    expect(one).toHaveLength(1);
    expect(one[0]).toContain('[net]');
    expect(one[0]).toContain('100%25%0Aline2%0D');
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
    expect(lines).toEqual(['::error title=ui-audit g [ax1]::node1 ; node2']);
  });
  it('gh: console warn excluded, error kept', () => {
    const lines = ghLines(mk({
      name: 'c',
      consoleErrors: [{ message: 'cerr', level: 'error' }, { message: 'quiet', level: 'warn' }],
    }));
    expect(lines).toEqual(['::error title=ui-audit c [net]::cerr']);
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
    expect(lines).toContain('::error title=ui-audit e [h]::sel ');
    expect(lines).toContain('::error title=ui-audit e [page-error]::');
  });
});

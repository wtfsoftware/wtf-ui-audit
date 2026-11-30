// Self-test for ui-audit: red-proofs every rule, the three fixed bugs
// (--base-url flag, per-page error isolation, HTTP status finding), severity
// levels, baseline ratchet, viewport matrix, actions DSL, perf budget,
// reports, concurrency and GitHub annotations. Run: npm test
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { PNG } = require('pngjs');

const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = path.join(process.env.TEMP || '/tmp', 'ui-audit-selftest');
fs.rmSync(tmp, { recursive: true, force: true });
fs.mkdirSync(tmp, { recursive: true });

// a realistic framework 404: valid clean HTML served with status 404
const NOT_FOUND = '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Not Found</title></head><body><main><h1>404 Not Found</h1><p>The requested page does not exist.</p></main></body></html>';
const server = http.createServer((req, res) => {
  const reqPath = decodeURIComponent(req.url.split('?')[0]);
  if (reqPath === '/hang') {
    // never-ending response: the netabort fixture aborts it the way an SPA unmount does
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.flushHeaders();
    return;
  }
  if (reqPath === '/red.png') {
    const png = new PNG({ width: 64, height: 64 });
    for (let i = 0; i < 64 * 64; i++) {
      png.data[i * 4] = 255;
      png.data[i * 4 + 3] = 255;
    }
    res.writeHead(200, { 'content-type': 'image/png' });
    res.end(PNG.sync.write(png));
    return;
  }
  const file = path.join(here, 'fixtures', reqPath.endsWith('/') ? `${reqPath}index.html` : reqPath);
  if (!file.startsWith(path.join(here, 'fixtures')) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    res.writeHead(404, { 'content-type': 'text/html; charset=utf-8' });
    res.end(NOT_FOUND);
    return;
  }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(fs.readFileSync(file));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
const osT = { win32: 'win', darwin: 'mac', linux: 'linux' }[process.platform] ?? 'other';

const vp = { width: 800, height: 600 };
const mkCfg = (tag, body) => {
  const p = path.join(tmp, `${tag}.json`);
  fs.writeFileSync(p, JSON.stringify(body));
  return p;
};
// async spawn: spawnSync would block this process' event loop and starve the fixture server
const run = (cfgPath, extra = [], env = {}) =>
  new Promise((res) => {
    const c = spawn(process.execPath, [path.join(here, 'index.mjs'), '--config', cfgPath, ...extra], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, ...env },
    });
    let stdout = '';
    let stderr = '';
    c.stdout.on('data', (d) => (stdout += d));
    c.stderr.on('data', (d) => (stderr += d));
    c.on('close', (status) => res({ status, stdout, stderr }));
  });
const readReport = (out) => JSON.parse(fs.readFileSync(path.join(tmp, out, 'report.json'), 'utf8'));
// run without --config from a chosen cwd (zero-config / --init paths)
const run0 = (argv, cwd) =>
  new Promise((res) => {
    const c = spawn(process.execPath, [path.join(here, 'index.mjs'), ...argv], {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env },
    });
    let stdout = '';
    let stderr = '';
    c.stdout.on('data', (d) => (stdout += d));
    c.stderr.on('data', (d) => (stderr += d));
    c.on('close', (status) => res({ status, stdout, stderr }));
  });
// interactive run for --capture-login: answers the Enter prompt from the pipe
const runAnswer = (cfgPath, extra = []) =>
  new Promise((res) => {
    const c = spawn(process.execPath, [path.join(here, 'index.mjs'), '--config', cfgPath, ...extra], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env },
    });
    let stdout = '';
    let stderr = '';
    c.stdout.on('data', (d) => {
      stdout += d;
      if (stdout.includes('press Enter')) c.stdin.write('\n');
    });
    c.stderr.on('data', (d) => (stderr += d));
    c.on('close', (status) => res({ status, stdout, stderr }));
  });

let failed = 0;
const check = (ok, what) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
  if (!ok) failed++;
};

const badDef = { name: 'bad', path: '/bad.html' };
const goodDef = { name: 'good', path: '/good.html' };

// ---- main: every rule fires on bad, 404 caught, good clean, reports written ----
const mainCfg = mkCfg('main', {
  baseUrl: base, viewport: vp, checkOverlap: true,
  goldenDir: 'main-goldens', outDir: 'main-out',
  pages: [badDef, { name: 'missing', path: '/gone.html' }, goodDef],
});
const r1 = await run(mainCfg);
check(r1.status === 1, `run1 exits 1 (got ${r1.status}) ${r1.stderr.slice(0, 200)}`);
const rep1 = readReport('main-out');
const bad1 = rep1.pages.find((p) => p.name === 'bad@800x600-light');
check(!!bad1, 'variant key format name@WxH-scheme');
const rules = new Set([...(bad1?.heuristics ?? []).map((h) => h.rule), ...(bad1?.axe ?? []).map((a) => a.id)]);
for (const need of ['color-contrast', 'label', 'page-overflow-x', 'clipped-text', 'tiny-font', 'small-target', 'target-spacing', 'focus-invisible', 'text-overlap']) {
  check(rules.has(need), `bad page triggers ${need}`);
}
check((bad1?.consoleErrors ?? []).some((c) => c.message.includes('widget-boom')), 'bad net error captured');
const miss1 = rep1.pages.find((p) => p.name === 'missing@800x600-light');
check((miss1?.heuristics ?? []).some((h) => h.rule === 'bad-status' && h.detail === 'HTTP 404'), 'missing page: explicit bad-status HTTP 404');
const good1 = rep1.pages.find((p) => p.name === 'good@800x600-light');
check(good1.axe.length === 0 && good1.heuristics.length === 0 && good1.consoleErrors.length === 0, 'good page clean');
check(good1.diff.status === 'created', `good golden created (got ${good1.diff.status})`);
check(fs.existsSync(path.join(tmp, 'main-goldens', `good@800x600-light.${osT}.png`)), 'golden keyed by variant + OS');
const htmlTxt = fs.readFileSync(path.join(tmp, 'main-out', 'report.html'), 'utf8');
check(htmlTxt.includes('bad-status') && htmlTxt.includes('good@800x600-light'), 'report.html has findings and variants');
const xmlTxt = fs.readFileSync(path.join(tmp, 'main-out', 'report.junit.xml'), 'utf8');
check(xmlTxt.includes('<failure') && xmlTxt.includes('bad-status'), 'junit xml has failures incl bad-status');

// ---- determinism: second run diffs 0 ----
const r2 = await run(mainCfg);
const rep2 = readReport('main-out');
const good2 = rep2.pages.find((p) => p.name === 'good@800x600-light');
check(r2.status === 1, 'run2 still exits 1 (bad page)');
check(good2.diff.status === 'ok' && good2.diff.ratio === 0, `good diff deterministic 0 (got ${good2.diff.status}:${good2.diff.ratio})`);

// ---- determinism with live animations (CSS + Web Animations API + caret) ----
const animCfg = mkCfg('anim', {
  baseUrl: base, viewport: vp, goldenDir: 'anim-goldens', outDir: 'anim-out',
  pages: [{ name: 'anim', path: '/anim.html' }],
});
await run(animCfg);
const rAnim2 = await run(animCfg);
const anim2 = readReport('anim-out').pages[0];
check(anim2.diff.status === 'ok' && anim2.diff.ratio === 0, `animated page diff deterministic 0 (got ${anim2.diff.status}:${anim2.diff.ratio})`);

// ---- legacy flags ----
const r3 = await run(mainCfg, ['--pages', 'good', '--update']);
const rep3 = readReport('main-out');
check(r3.status === 0, 'run3 (--pages good --update) exits 0');
check(rep3.pages.length === 1 && rep3.pages[0].diff.status === 'updated', 'golden updated via --update');

// ---- bug 1 (red proof): documented --base-url flag must work ----
const b1Cfg = mkCfg('b1', { viewport: vp, goldenDir: 'b1-goldens', outDir: 'b1-out', pages: [goodDef] });
const rb1 = await run(b1Cfg, ['--base-url', base]);
check(rb1.status === 0 && readReport('b1-out').pages[0].diff.status === 'created', `--base-url flag honored (exit ${rb1.status}) ${rb1.stderr.slice(0, 120)}`);
const rbogus = await run(b1Cfg, ['--baseurl', base]);
check(rbogus.status === 2 && /unknown flag/.test(rbogus.stderr), 'unknown flag rejected with exit 2');

// ---- version visibility: --version flag + toolVersion stamped in report.json ----
const pkgVer = JSON.parse(fs.readFileSync(path.join(here, 'package.json'), 'utf8')).version;
const rv = await run(b1Cfg, ['--version']);
check(rv.status === 0 && rv.stdout.trim() === `wtf-web-ui-audit ${pkgVer}`, `--version prints ${pkgVer} (exit ${rv.status})`);
check(rep3.toolVersion === pkgVer, 'report.json records toolVersion');
check(/BROWSER \S+/.test(r1.stdout), 'run reports which browser it launched');

// ---- agent-contract v1: journal, contract block, key determinism, step summary ----
const { createHash } = await import('node:crypto');
const shaOf = (buf) => createHash('sha256').update(buf).digest('hex');
const journalFile = path.join(tmp, 'ui-audit.goldens.log'); // journal lives next to the config (tmp)
const jRead = () => fs.readFileSync(journalFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const jGolden = jRead().filter((l) => l.type === 'golden');
check(jGolden.length === 1 && jGolden[0].variant === 'good@800x600-light' && jGolden[0].note === '<none>', '--update journals the re-pin with an explicit <none> reason');
check(jGolden[0].sha256 === shaOf(fs.readFileSync(path.join(tmp, 'main-goldens', `good@800x600-light.${osT}.png`))), 'journal sha256 matches the re-pinned golden bytes');
check(rep3.contract?.contractVersion === '1' && rep3.contract.tool === 'wtf-web-ui-audit', 'report.json carries the agent-contract v1 block');
const sumFile = path.join(tmp, 'step-summary.md');
const rNote = await run(mainCfg, ['--pages', 'good', '--update', '--note', 'hero redesign'], { GITHUB_STEP_SUMMARY: sumFile });
const repNote = readReport('main-out');
check(rNote.status === 0 && repNote.contract.outcome === 'pass' && repNote.contract.findings.length === 0, 'clean run: contract outcome=pass, zero findings');
const jGolden2 = jRead().filter((l) => l.type === 'golden');
check(jGolden2.length === 2 && jGolden2[1].note === 'hero redesign', '--note reaches the journal');
const sumMd = fs.readFileSync(sumFile, 'utf8');
check(sumMd.includes('## wtf-web-ui-audit — PASS'), 'GITHUB_STEP_SUMMARY gets the verdict section');
check(JSON.parse(sumMd.match(/```json\n([\s\S]*?)\n```/)[1]).toolVersion === pkgVer, 'step summary embeds a parseable contract json block');

// ---- bug 2 (red proof): one broken page must not abort the other pages ----
const brokenCfg = mkCfg('broken', {
  baseUrl: base, viewport: vp, goldenDir: 'broken-goldens', outDir: 'broken-out',
// closed loopback port: deterministic ERR_CONNECTION_REFUSED even where local
// security software intercepts DNS and serves block pages with HTTP statuses
  pages: [{ name: 'broken', path: 'http://127.0.0.1:9/' }, goodDef],
});
const rBroken = await run(brokenCfg);
const repBroken = readReport('broken-out');
const brokenE = repBroken.pages.find((p) => p.page === 'broken');
const goodInBroken = repBroken.pages.find((p) => p.page === 'good');
check(rBroken.status === 1, `broken page exits 1 (findings), not 2 (tool error) (got ${rBroken.status})`);
check(brokenE?.status === 'error' && !!brokenE.error, 'broken page recorded with status=error');
check(goodInBroken && goodInBroken.status === 'ok', 'good page completed in the same run (no abort-all)');

// the same code twice must yield the same finding keys (the loop's "still broken" test)
const keysOf = (r) => r.contract.findings.map((f) => f.key).sort();
await run(brokenCfg);
const [repB1, repB2] = [repBroken, readReport('broken-out')];
check(repB1.contract.findings.length > 0 && JSON.stringify(keysOf(repB2)) === JSON.stringify(keysOf(repB1)), 'finding keys identical across two runs of unchanged code');
check(repB1.contract.findings.some((f) => f.action === 'investigate'), 'page/net findings carry action=investigate for the agent loop');

// error.png on a page that renders fine then fails mid-run (an action times out):
// the screenshot is taken on a drawn page, so this is deterministic (unlike the
// connection-refused case, where Chromium may not have a frame to capture).
const shotCfg = mkCfg('shot', {
  baseUrl: base, viewport: vp, goldenDir: 'shot-goldens', outDir: 'shot-out', actionTimeoutMs: 300,
  pages: [{ name: 'shot', path: '/good.html', actions: [{ click: '#never-exists-xyz' }] }],
});
const rShot = await run(shotCfg);
const shotE = readReport('shot-out').pages[0];
check(rShot.status === 1 && shotE.status === 'error', `action failure recorded as page error (exit ${rShot.status})`);
check(fs.existsSync(path.join(tmp, 'shot-out', 'shot@800x600-light.error.png')), 'failed page screenshot saved as error.png');
check(shotE.errorShot === true, 'report marks errorShot on the failed page');

// ---- bug 3 red proof covered by main run: bad-status on clean 404 doc ----

// ---- actions DSL: fill/press/waitFor/scroll/check/hover + reveal changes findings ----
const actsCfg = mkCfg('acts', {
  baseUrl: base, viewport: vp, goldenDir: 'acts-goldens', outDir: 'acts-out',
  pages: [{
    ...badDef,
    actions: [
      { clickText: 'Reveal' }, { waitFor: '#late' }, { fill: '#who', text: 'typed' },
      { check: '#agree' }, { hover: '#reveal' }, { scroll: '#t1' }, { press: 'End' }, { wait: 50 },
    ],
  }],
});
const rActs = await run(actsCfg);
const actsBad = readReport('acts-out').pages[0];
check(rActs.status === 1, `actions run exits 1 (got ${rActs.status}) ${rActs.stderr.slice(0, 150)}`);
check((actsBad.heuristics ?? []).some((h) => h.rule === 'tiny-font' && h.text.includes('Late revealed')), 'actions executed (revealed tiny text found)');

// ---- severity: "*"=warn => findings listed but exit 0 ----
const warnCfg = mkCfg('warn', { baseUrl: base, viewport: vp, goldenDir: 'w-goldens', outDir: 'w-out', pages: [badDef], rules: { '*': 'warn' } });
const rWarn = await run(warnCfg);
const warnBad = readReport('w-out').pages[0];
check(rWarn.status === 0 && /new=0/.test(rWarn.stdout), `all-warn exits 0 (got ${rWarn.status})`);
check(warnBad.axe.length > 0 && warnBad.heuristics.length > 0, 'warn findings still reported');

// ---- baseline ratchet ----
const blCfg = mkCfg('bl', {
  baseUrl: base, viewport: vp, checkOverlap: true, baseline: 'bl-base.json',
  goldenDir: 'bl-goldens', outDir: 'bl-out', pages: [badDef, goodDef],
});
const blPath = path.join(tmp, 'bl-base.json');
const rBl1 = await run(blCfg, ['--update-baseline']);
check(rBl1.status === 0 && /BASELINE updated/.test(rBl1.stdout), `--update-baseline exits 0 (got ${rBl1.status}) ${rBl1.stderr.slice(0, 150)}`);
check(fs.existsSync(blPath), 'baseline file written');
const rBl2 = await run(blCfg);
check(rBl2.status === 0 && /new=0/.test(rBl2.stdout), `baselined findings do not fail the gate (got ${rBl2.status})`);
// regression: drop clipped-text allowance -> it must fail again
let bl = JSON.parse(fs.readFileSync(blPath, 'utf8'));
for (const k of Object.keys(bl.entries)) if (k.endsWith('|heur|clipped-text')) delete bl.entries[k];
fs.writeFileSync(blPath, JSON.stringify(bl));
const rBl3 = await run(blCfg);
check(rBl3.status === 1 && /new=1/.test(rBl3.stdout), `removed baseline allowance flags regression (got ${rBl3.status})`);
// shrink on re-pin, then fixed-count: over-pinned entries report fixed
await run(blCfg, ['--update-baseline']);
bl = JSON.parse(fs.readFileSync(blPath, 'utf8'));
const tk = Object.keys(bl.entries).find((k) => k.endsWith('|heur|tiny-font'));
bl.entries[tk] += 3;
fs.writeFileSync(blPath, JSON.stringify(bl));
const rBl4 = await run(blCfg);
check(rBl4.status === 0 && /fixed=1/.test(rBl4.stdout), `over-pinned baseline reports fixed=1 (got ${rBl4.status})`);
await run(blCfg, ['--update-baseline']);
bl = JSON.parse(fs.readFileSync(blPath, 'utf8'));
check(bl.entries[tk] === 1, 're-pin shrinks baseline back to current counts');

// ---- ignoreConsole + legacy ignoreRules ----
const icCfg = mkCfg('ic', {
  baseUrl: base, viewport: vp, goldenDir: 'ic-goldens', outDir: 'ic-out', pages: [badDef],
  ignoreConsole: ['widget-boom'], ignoreRules: ['tiny-font'],
});
await run(icCfg);
const icBad = readReport('ic-out').pages[0];
check(!icBad.consoleErrors.some((c) => c.message.includes('widget-boom')), 'ignoreConsole filters matched errors');
check(!icBad.heuristics.some((h) => h.rule === 'tiny-font'), 'legacy ignoreRules removes rule entirely');

// ---- viewport matrix ----
const vpCfg = mkCfg('vp', {
  baseUrl: base, viewports: [vp, { width: 400, height: 400 }],
  goldenDir: 'vp-goldens', outDir: 'vp-out', pages: [goodDef],
});
const rVp1 = await run(vpCfg);
const repVp = readReport('vp-out');
check(rVp1.status === 0 && repVp.pages.length === 2, `matrix creates 2 variants (got ${repVp.pages.length})`);
check(fs.existsSync(path.join(tmp, 'vp-goldens', `good@400x400-light.${osT}.png`)), 'mobile golden keyed separately');
const repVp2 = readReport(await run(vpCfg) && 'vp-out');
check(repVp2.pages.every((p) => p.diff.status === 'ok' && p.diff.ratio === 0), 'both matrix variants diff 0 on rerun');

// ---- perf budget ----
const perfCfg = mkCfg('perf', { baseUrl: base, viewport: vp, goldenDir: 'p-goldens', outDir: 'p-out', pages: [goodDef], budget: { lcpMs: 1 } });
const rPerf = await run(perfCfg);
const perfGood = readReport('p-out').pages[0];
check(rPerf.status === 1 && perfGood.heuristics.some((h) => h.rule === 'perf-budget'), `lcpMs:1 budget fails (exit ${rPerf.status})`);
check(perfGood.perf && perfGood.perf.lcp > 0, 'LCP observed via buffered observer');
const rPerfHeur = await run(perfCfg, ['--fail-on', 'heur']);
check(rPerfHeur.status === 0, `--fail-on heur ignores a perf-budget breach (exit ${rPerfHeur.status})`);
const rPerfOn = await run(perfCfg, ['--fail-on', 'perf']);
check(rPerfOn.status === 1, `--fail-on perf gates a perf-budget breach (exit ${rPerfOn.status})`);

// ---- colorScheme + reducedMotion variants ----
const darkCfg = mkCfg('dark', { baseUrl: base, viewport: vp, goldenDir: 'd-goldens', outDir: 'd-out', pages: [goodDef], colorScheme: 'dark' });
const rDark = await run(darkCfg);
check(rDark.status === 0 && readReport('d-out').pages[0].name.endsWith('-dark'), 'dark colorScheme variant keyed');
const rmCfg = mkCfg('rm', { baseUrl: base, viewport: vp, goldenDir: 'r-goldens', outDir: 'r-out', pages: [goodDef], reducedMotion: true });
const rRm = await run(rmCfg);
check(rRm.status === 0 && readReport('r-out').pages[0].name.endsWith('+rm'), 'reducedMotion variant keyed');

// ---- config validation ----
const dupCfg = mkCfg('dup', { baseUrl: base, pages: [{ name: 'x', path: '/' }, { name: 'x', path: '/y' }] });
const rDup = await run(dupCfg);
check(rDup.status === 2 && /duplicate page name "x"/.test(rDup.stderr), 'duplicate page names rejected');

// ---- concurrency ----
const rConc = await run(mainCfg, ['--concurrency', '3']);
check(rConc.status === 1 && /TOTAL pages=3/.test(rConc.stdout), 'concurrency 3 runs all pages (exit 1 expected)');

// ---- GitHub annotations ----
const ghCfg = mkCfg('gh', { baseUrl: base, viewport: vp, goldenDir: 'g-goldens', outDir: 'g-out', pages: [badDef], rules: { '*': 'warn', 'small-target': 'error' } });
const rGh = await run(ghCfg, [], { GITHUB_ACTIONS: 'true' });
check(rGh.stdout.includes('::error title=wtf-web-ui-audit') && rGh.stdout.includes('[small-target]'), 'GITHUB_ACTIONS emits annotations for error findings only');

// ---- zero-config: bare URL, no config file ----
const zcDir = path.join(tmp, 'zero');
fs.mkdirSync(zcDir, { recursive: true });
const rZc = await run0([`${base}/`], zcDir);
check(rZc.status === 0 && /zero-config/.test(rZc.stdout), `zero-config bare URL exits 0 (got ${rZc.status}) ${rZc.stderr.slice(0, 200)}`);
const zcRep = JSON.parse(fs.readFileSync(path.join(zcDir, 'ui-audit-report', 'report.json'), 'utf8'));
check(zcRep.pages.length === 1 && zcRep.pages[0].page === 'home' && zcRep.pages[0].axe.length === 0, 'zero-config audits "/" as clean home page');
const rZcBad = await run0(['not-a-url'], zcDir);
check(rZcBad.status === 2 && /must start with http/.test(rZcBad.stderr), 'bare non-URL rejected with exit 2');
const rZcBoth = await run0(['http://a', '--base-url', 'http://b'], zcDir);
check(rZcBoth.status === 2 && /url given twice/.test(rZcBoth.stderr), 'positional URL vs --base-url conflict rejected');
const rNoFile = await run0(['--config', 'missing.json'], zcDir);
check(rNoFile.status === 2 && /config not found/.test(rNoFile.stderr), 'explicit --config pointing at a missing file errors clearly');
const emptyDir = path.join(tmp, 'empty');
fs.mkdirSync(emptyDir, { recursive: true });
const rZcNone = await run0([], emptyDir);
check(rZcNone.status === 2 && /--init/.test(rZcNone.stderr), 'no config and no URL: exit 2 pointing at --init');

// ---- --init scaffolding ----
const initDir = path.join(tmp, 'initdir');
fs.mkdirSync(initDir, { recursive: true });
fs.writeFileSync(path.join(initDir, 'package.json'), JSON.stringify({ name: 'demo', scripts: { dev: 'vite --port 8123' } }));
const rInit = await run0(['--init'], initDir);
const initCfg = JSON.parse(fs.readFileSync(path.join(initDir, 'ui-audit.config.json'), 'utf8'));
check(rInit.status === 0 && initCfg.baseUrl === 'http://localhost:8123', `--init detects dev port (exit ${rInit.status})`);
check(initCfg.pages.length === 1 && initCfg.viewports.length === 2, 'scaffold has home page + desktop/mobile viewports');
const rInit2 = await run0(['--init'], initDir);
check(rInit2.status === 2 && /already exists/.test(rInit2.stderr), '--init refuses to overwrite an existing config');

// ---- link checker: finds 404 routes, stays same-origin, default off ----
const linksCfg = mkCfg('links', {
  baseUrl: base, viewport: vp, goldenDir: 'l-goldens', outDir: 'l-out',
  pages: [{ name: 'links', path: '/links.html' }], checkLinks: true,
});
const rLinks = await run(linksCfg);
const dead = (readReport('l-out').pages[0].heuristics ?? []).filter((h) => h.rule === 'broken-link');
check(rLinks.status === 1 && dead.length === 1 && dead[0].detail.includes('/dead-link.html') && /HTTP 404/.test(dead[0].detail), `checkLinks finds the dead route (got ${JSON.stringify(dead)})`);
check(!dead.some((d) => d.detail.includes('example.com') || d.detail.includes('mailto')), 'checkLinks never fetches external or non-http links');
const linksOffCfg = mkCfg('linksoff', {
  baseUrl: base, viewport: vp, goldenDir: 'lo-goldens', outDir: 'lo-out',
  pages: [{ name: 'links', path: '/links.html' }],
});
const rLinksOff = await run(linksOffCfg);
check(rLinksOff.status === 0 && !readReport('lo-out').pages[0].heuristics.some((h) => h.rule === 'broken-link'), 'checkLinks default off: dead link ignored');

// ---- CLS budget: shifting page fails, observer sums layout shifts ----
// settleMs must exceed the fixture's 400ms shift timer: sampling happens at the end
// of the settle window, and on a fast runner a short chain reached perf-read before
// the shift fired - a true zero for that window that silently passed the budget
// (verified: windows-latest CI run, cls=0 exit 0 while the same sha passed elsewhere)
const clsCfg = mkCfg('cls', {
  baseUrl: base, viewport: vp, settleMs: 800, goldenDir: 'c-goldens', outDir: 'c-out',
  pages: [{ name: 'shift', path: '/shift.html' }], budget: { cls: 0.0001 },
});
const rCls = await run(clsCfg);
const clsPage = readReport('c-out').pages[0];
const clsFind = (clsPage.heuristics ?? []).filter((h) => h.rule === 'perf-budget');
// honest outcomes: engine measured a real shift, or declared cls unmeasurable for this
// browser (some Chrome builds report no layout-shift entries); a silent zero is the bug
const measured = clsFind.some((h) => /cls=/.test(h.detail) && !h.detail.includes('unmeasurable'));
const declared = clsFind.some((h) => h.detail.includes('unmeasurable'));
check(rCls.status === 1 && (measured || declared), `cls budget fails a shifting page or flags the browser (exit ${rCls.status}) ${JSON.stringify(clsFind)}`);
check(clsPage.perf && (clsPage.perf.cls > 0 || clsPage.perf.cls === null), `CLS measured or declared unmeasurable, never a false 0 (${clsPage.perf && clsPage.perf.cls})`);

// ---- auth: --capture-login stores the state, audits apply it, missing file fails loud ----
const STATE = path.join(tmp, 'auth-state.json');
const authCfg = mkCfg('auth', {
  baseUrl: base, viewport: vp, storageState: STATE, goldenDir: 'a-goldens', outDir: 'a-out',
  pages: [{ name: 'auth', path: '/auth.html' }],
});
const anonCfg = mkCfg('anon', {
  baseUrl: base, viewport: vp, goldenDir: 'an-goldens', outDir: 'an-out',
  pages: [{ name: 'auth', path: '/auth.html' }],
});
const rAnon = await run(anonCfg);
const anonPage = readReport('an-out').pages[0];
check((anonPage.consoleErrors ?? []).some((c) => c.message.includes('UA-STATE:none')), `without state the page sees no token (${JSON.stringify(anonPage.consoleErrors)})`);
check(rAnon.stdout.includes('BROWSER') && !rAnon.stdout.includes('AUTH '), 'anonymous run prints no AUTH line');
const rCap = await runAnswer(authCfg, ['--capture-login', '/login.html', '--headless']);
check(rCap.status === 0 && fs.existsSync(STATE), `--capture-login saves the storage state (exit ${rCap.status}) ${rCap.stderr.slice(0, 150)}`);
check(fs.existsSync(STATE) && fs.readFileSync(STATE, 'utf8').includes('ua-token'), 'captured state carries the login token');
const rAuth = await run(authCfg);
const authPage = readReport('a-out').pages[0];
check((authPage.consoleErrors ?? []).some((c) => c.message.includes('UA-STATE:secret')), 'audit runs authenticated with the captured state');
check(rAuth.stdout.includes('AUTH '), 'authenticated run reports AUTH state in use');
const missCfg = mkCfg('auth-miss', {
  baseUrl: base, viewport: vp, storageState: path.join(tmp, 'no-such-state.json'),
  goldenDir: 'am-goldens', outDir: 'am-out', pages: [{ name: 'auth', path: '/auth.html' }],
});
const rMiss = await run(missCfg);
check(rMiss.status === 2 && rMiss.stderr.includes('storageState file not found'), `missing storageState is a tool error (exit ${rMiss.status})`);

// ---- --capture-login honors --serve: one command captures against a cold app ----
const net = await import('node:net');
const probe = net.createServer();
await new Promise((ok) => probe.listen(0, '127.0.0.1', ok));
const capPort = probe.address().port;
await new Promise((ok) => probe.close(ok));
const capSrv = path.join(tmp, 'capsrv.cjs');
fs.writeFileSync(capSrv, `const http=require('node:http');http.createServer((q,s)=>{s.writeHead(200,{'content-type':'text/html'});s.end('<!doctype html><html lang="en"><head><meta charset="utf-8"><title>cap</title></head><body><main><h1>cap</h1><script>localStorage.setItem("ua-token","secret");</script></main></body></html>');}).listen(${capPort},'127.0.0.1');`);
const CAP_STATE = path.join(tmp, 'cap-serve-state.json');
const capCfg = mkCfg('cap-serve', {
  baseUrl: `http://127.0.0.1:${capPort}`, viewport: vp, storageState: CAP_STATE,
  goldenDir: 'cs-goldens', outDir: 'cs-out', pages: [{ name: 'auth', path: '/auth.html' }],
});
const rCapSrv = await runAnswer(capCfg, ['--capture-login', '/', '--serve', `"${process.execPath}" "${capSrv}"`, '--headless']);
check(rCapSrv.status === 0 && fs.existsSync(CAP_STATE) && fs.readFileSync(CAP_STATE, 'utf8').includes('ua-token'),
  `--capture-login starts --serve and captures against it (exit ${rCapSrv.status}) ${rCapSrv.stderr.slice(0, 120)}`);
let capGone = false;
for (let i = 0; i < 15 && !capGone; i++) {
  try { await fetch(`http://127.0.0.1:${capPort}/`, { signal: AbortSignal.timeout(1000) }); } catch { capGone = true; }
  if (!capGone) await new Promise((r) => setTimeout(r, 200));
}
check(capGone, 'the serve process is killed after capture');

// ---- --capture-login with NO config file: a full URL is a complete config ----
const noCfgDir = path.join(tmp, 'nocfg');
fs.mkdirSync(noCfgDir, { recursive: true });
const rCapNoCfg = await new Promise((res) => {
  const c = spawn(process.execPath, [
    path.join(here, 'index.mjs'), '--capture-login', `http://127.0.0.1:${capPort}/`,
    '--serve', `"${process.execPath}" "${capSrv}"`, '--headless',
  ], { stdio: ['pipe', 'pipe', 'pipe'], cwd: noCfgDir, env: { ...process.env } });
  let out = '';
  let err = '';
  c.stdout.on('data', (d) => {
    out += d;
    if (out.includes('press Enter')) c.stdin.write('\n');
  });
  c.stderr.on('data', (d) => (err += d));
  c.on('close', (status) => res({ status, stdout: out, stderr: err }));
});
const noCfgState = path.join(noCfgDir, '.ui-audit-auth.json');
check(
  rCapNoCfg.status === 0 && fs.existsSync(noCfgState) && fs.readFileSync(noCfgState, 'utf8').includes('ua-token'),
  `--capture-login needs no config file when given a full URL (exit ${rCapNoCfg.status}) ${rCapNoCfg.stderr.slice(0, 100)}`,
);

// ---- honesty: 4xx subresources become net findings (no console event in Chromium) ----
const netCfg = mkCfg('net', {
  baseUrl: base, viewport: vp, goldenDir: 'net-goldens', outDir: 'net-out',
  pages: [{ name: 'net404', path: '/net404.html' }],
});
const rNet = await run(netCfg);
const netPage = readReport('net-out').pages[0];
check(
  rNet.status === 1 && (netPage.consoleErrors ?? []).some((c) => c.message.includes('/missing-image.png') && c.message.endsWith('HTTP 404')),
  `subresource 404 becomes a net finding (exit ${rNet.status}) ${JSON.stringify(netPage.consoleErrors)}`,
);
check(!(netPage.consoleErrors ?? []).some((c) => /favicon/.test(c.message)), 'favicon noise never enters findings');
check(
  !(netPage.consoleErrors ?? []).some((c) => /^Failed to load resource/.test(c.message)),
  `one 404 subresource is never double-reported by the generic URL-less console line (got ${JSON.stringify(netPage.consoleErrors)})`,
);

// ---- an intentional fetch abort (SPA unmount teardown) is not a net finding ----
const abortCfg = mkCfg('abort', {
  baseUrl: base, viewport: vp, goldenDir: 'abort-goldens', outDir: 'abort-out',
  pages: [{ name: 'netabort', path: '/netabort.html' }],
});
const rAbort = await run(abortCfg);
const abortPage = readReport('abort-out').pages[0];
check(
  rAbort.status === 0 && !(abortPage.consoleErrors ?? []).some((c) => /ERR_ABORTED/.test(c.message)),
  `aborted in-flight fetch stays out of net findings (exit ${rAbort.status}) ${JSON.stringify(abortPage.consoleErrors)}`,
);

// ---- a 404 iframe document is a broken embed and must be reported with its URL ----
const frameCfg = mkCfg('netframe', {
  baseUrl: base, viewport: vp, goldenDir: 'netframe-goldens', outDir: 'netframe-out',
  pages: [{ name: 'netframe', path: '/netframe.html' }],
});
const rFrame = await run(frameCfg);
const frameMsgs = (readReport('netframe-out').pages[0].consoleErrors ?? []).map((c) => c.message);
check(
  rFrame.status === 1 && frameMsgs.some((m) => m.includes('/missing-frame.html') && m.endsWith('HTTP 404')),
  `404 iframe document is reported with its URL (exit ${rFrame.status}) ${JSON.stringify(frameMsgs)}`,
);

// ---- target scans cap at 1000 per frame and the overflow stays visible ----
const mtCfg = mkCfg('mt', {
  baseUrl: base, viewport: vp, goldenDir: 'mt-goldens', outDir: 'mt-out', checkFocus: false,
  pages: [{ name: 'many', path: '/manytargets.html' }],
});
const rMt = await run(mtCfg);
const mtPage = readReport('mt-out').pages[0];
check(
  rMt.status === 0 && mtPage.targetSkipped === 200,
  `target scan caps at 1000 per frame and reports the overflow (exit ${rMt.status}) targetSkipped=${mtPage.targetSkipped}`,
);
check(
  /targets unchecked=200/.test(fs.readFileSync(path.join(tmp, 'mt-out', 'report.html'), 'utf8')),
  'report.html shows how many targets went unchecked',
);

// ---- shadow-DOM images join the decode pass before the golden is captured ----
const siCfg = mkCfg('si', {
  baseUrl: base, viewport: vp, goldenDir: 'si-goldens', outDir: 'si-out', checkFocus: false,
  pages: [{ name: 'shadowimg', path: '/shadowimg.html' }],
});
const rSi = await run(siCfg);
check(rSi.status === 0, `shadow-root image page audits clean (exit ${rSi.status}) ${rSi.stdout.slice(0, 160)}`);
const siGold = PNG.sync.read(fs.readFileSync(path.join(tmp, 'si-goldens', `shadowimg@800x600-light.${osT}.png`)));
const siPx = (800 * 132 + 132) << 2;
check(
  siGold.data[siPx] > 200 && siGold.data[siPx + 1] < 60 && siGold.data[siPx + 2] < 60,
  `golden captured the shadow-root image decoded and painted (rgba=${siGold.data[siPx]},${siGold.data[siPx + 1]},${siGold.data[siPx + 2]})`,
);

// ---- axe audits iframe documents, not just the main frame ----
const aiCfg = mkCfg('ai', { baseUrl: base, viewport: vp, goldenDir: 'ai-goldens', outDir: 'ai-out', checkFocus: false, pages: [{ name: 'axeiframe', path: '/axeiframe.html' }] });
const rAi = await run(aiCfg);
const aiPage = readReport('ai-out').pages[0];
const aiLabel = (aiPage.axe ?? []).find((a) => a.id === 'label');
check(
  rAi.status === 1 && aiLabel && aiLabel.nodes.join(' ').includes('axeinner.html'),
  `axe finds the unlabeled input inside the iframe, tagged with its url (exit ${rAi.status}) nodes=${JSON.stringify(aiLabel?.nodes ?? null)}`,
);

// ---- shadow DOM: heuristics pierce open shadow roots ----
const shCfg = mkCfg('sh', { baseUrl: base, viewport: vp, goldenDir: 'sh-goldens', outDir: 'sh-out', pages: [{ name: 'shadow', path: '/shadow.html' }] });
const rSh = await run(shCfg);
const shPage = readReport('sh-out').pages[0];
check(
  rSh.status === 1 && (shPage.heuristics ?? []).some((h) => h.rule === 'tiny-font' && h.text.includes('Tiny text inside an open shadow root')),
  `tiny font inside a shadow root is found (exit ${rSh.status}) ${JSON.stringify(shPage.heuristics)}`,
);

// ---- --fail-on: only the selected kinds gate the exit code ----
const rFOOff = await run(netCfg, ['--fail-on', 'axe']);
check(rFOOff.status === 0 && /new=0/.test(rFOOff.stdout), `--fail-on axe ignores net findings (got ${rFOOff.status}) ${rFOOff.stdout.match(/TOTAL.*/)?.[0]}`);
const rFOOn = await run(netCfg, ['--fail-on', 'net']);
check(rFOOn.status === 1, `--fail-on net gates the same run (got ${rFOOn.status})`);
const rFOBad = await run(netCfg, ['--fail-on', 'nope']);
check(rFOBad.status === 2 && /unknown category "nope"/.test(rFOBad.stderr), `--fail-on unknown category exits 2 (got ${rFOBad.status})`);
const foCfg = mkCfg('fo', { baseUrl: base, viewport: vp, goldenDir: 'fo-goldens', outDir: 'fo-out', pages: [{ name: 'dead', path: 'http://127.0.0.1:9/' }] });
check((await run(foCfg, ['--fail-on', 'golden'])).status === 0, '--fail-on golden ignores a page-error run');
check((await run(foCfg, ['--fail-on', 'page'])).status === 1, '--fail-on page gates a page-error run');

// ---- SARIF is written next to junit under GITHUB_ACTIONS ----
await run(netCfg, [], { GITHUB_ACTIONS: '1' });
const sarif = JSON.parse(fs.readFileSync(path.join(tmp, 'net-out', 'report.sarif.json'), 'utf8'));
check(
  sarif.version === '2.1.0' && sarif.runs[0].tool.driver.name === 'wtf-web-ui-audit' &&
    sarif.runs[0].results.some((x) => x.ruleId === 'net/console' && x.message.text.includes('missing-image.png')),
  'GITHUB_ACTIONS run writes report.sarif.json carrying the findings',
);

// ---- size-mismatch: same variant key, wrong-size golden file on disk ----
// goldens are keyed by variant, so a mismatch arises when the committed file
// no longer matches the run size (a resized config on the same machine/OS)
fs.copyFileSync(path.join(tmp, 'vp-goldens', `good@400x400-light.${osT}.png`), path.join(tmp, 'net-goldens', `net404@800x600-light.${osT}.png`));
const rSM = await run(netCfg);
const smPage = readReport('net-out').pages[0];
check(smPage.diff.status === 'size-mismatch', `golden of a different pixel size flags size-mismatch (got ${smPage.diff.status})`);
check(fs.existsSync(path.join(tmp, 'net-out', 'net404@800x600-light.diff.png')), 'size-mismatch writes a side-by-side diff image');

// ---- D1 red proof: --update-baseline pins error findings only ----
const d1Cfg = mkCfg('d1', {
  baseUrl: base, viewport: vp, baseline: 'd1-base.json', goldenDir: 'd1-goldens', outDir: 'd1-out',
  pages: [badDef], rules: { '*': 'warn' },
});
const rD1 = await run(d1Cfg, ['--update-baseline']);
const d1Bl = JSON.parse(fs.readFileSync(path.join(tmp, 'd1-base.json'), 'utf8'));
check(rD1.status === 0 && Object.keys(d1Bl.entries).length === 0, `warn-only findings pin zero baseline entries (got ${JSON.stringify(d1Bl.entries)})`);
const rD1b = await run(d1Cfg);
check(rD1b.status === 0 && !/fixed=[1-9]/.test(rD1b.stdout), `warn findings still present never report as fixed (got ${rD1b.stdout.match(/fixed=\d+/g)})`);

// ---- --capture-login refuses non-interactive stdin instead of saving an empty state ----
const rCapClosed = await run(netCfg, ['--capture-login', `${base}/login.html`, '--headless']);
check(
  rCapClosed.status === 2 && /needs Enter on interactive stdin/.test(rCapClosed.stderr),
  `closed stdin during capture is a tool error, not a silent empty state (exit ${rCapClosed.status}) ${rCapClosed.stderr.slice(0, 150)}`,
);
check(!fs.existsSync(path.join(tmp, '.ui-audit-auth.json')), 'refused capture writes no state file');

// ---- --crawl: BFS over same-origin links, hash routes included, budget capped ----
const crawlCfg = mkCfg('crawl', {
  baseUrl: base, viewport: vp, goldenDir: 'crawl-goldens', outDir: 'crawl-out',
  pages: [{ name: 'seed', path: '/crawl-a.html' }],
});
const rCrawl = await run(crawlCfg, ['--crawl', '10']);
const repCrawl = readReport('crawl-out');
const crawlNames = repCrawl.pages.map((p) => p.name).sort();
check(
  rCrawl.status === 0 && repCrawl.pages.length === 5,
  `--crawl audits seed + 4 discovered pages (exit ${rCrawl.status}, pages ${repCrawl.pages.length}) ${crawlNames.join(',')}`,
);
check(crawlNames.some((n) => n.startsWith('crawl-a.html-settings@')), 'hash route #/settings becomes its own audited page (the SPA case)');
check(crawlNames.some((n) => n.startsWith('crawl-c.html@')), 'a link injected during hydration is discovered');
check(crawlNames.some((n) => n.startsWith('crawl-d.html@')), 'a page reachable only through a discovered page is found in round 2 (BFS)');
check(!crawlNames.some((n) => /example|invalid|offsite/.test(n)), 'off-origin links are never followed');
check(/CRAWL \+3 /.test(rCrawl.stdout) && /CRAWL \+1 /.test(rCrawl.stdout), 'crawl rounds are reported on stdout');
const rCrawl1 = await run(crawlCfg, ['--crawl', '1']);
check(readReport('crawl-out').pages.length === 2, `--crawl 1 caps discovery at one page (got ${readReport('crawl-out').pages.length})`);
const rCrawlBad = await run(crawlCfg, ['--crawl', '0']);
check(rCrawlBad.status === 2 && /--crawl must be an integer 1\.\.200/.test(rCrawlBad.stderr), '--crawl 0 is a tool error');
const noBaseCfg = mkCfg('crawlnb', { viewport: vp, goldenDir: 'cnb-goldens', outDir: 'cnb-out', pages: [goodDef] });
const rCrawlNb = await run(noBaseCfg, ['--crawl', '5']);
check(rCrawlNb.status === 2 && /needs an http\(s\) base url/.test(rCrawlNb.stderr), '--crawl without an http(s) baseUrl is a tool error');

// ---- --pages subset + --crawl: an unselected config page must not be
// re-audited under a slug name (doneUrls covers every configured page URL) ----
const subCfg = mkCfg('sub', {
  baseUrl: base, viewport: vp, goldenDir: 'sub-goldens', outDir: 'sub-out',
  pages: [{ name: 'seed', path: '/crawl-a.html' }, { name: 'other', path: '/crawl-c.html' }],
});
const rSub = await run(subCfg, ['--pages', 'seed', '--crawl', '10']);
const subNames = readReport('sub-out').pages.map((p) => p.name);
check(
  rSub.status === 0 && !subNames.some((n) => n.startsWith('crawl-c.html@')),
  `config page unselected via --pages is not crawled in under a slug (got ${subNames.join(',')})`,
);

// ---- page fullPage: scroll pass materializes lazy content, capture spans the document ----
const pngSize = (f) => {
  const b = fs.readFileSync(f);
  return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
};
const tallPage = { name: 'tall', path: '/tall.html' };
const foldCfg = mkCfg('fold', { baseUrl: base, viewport: vp, goldenDir: 'fold-goldens', outDir: 'fold-out', pages: [tallPage] });
await run(foldCfg);
const foldPage = readReport('fold-out').pages[0];
check(!(foldPage.heuristics ?? []).some((h) => h.rule === 'tiny-font'), 'without fullPage the below-fold lazy section stays invisible (the blind spot)');
check(pngSize(path.join(tmp, 'fold-out', 'tall@800x600-light.current.png')).h === 600, 'viewport capture is exactly viewport height');
const fpCfg = mkCfg('fp', { baseUrl: base, viewport: vp, goldenDir: 'fp-goldens', outDir: 'fp-out', pages: [{ ...tallPage, fullPage: true }] });
const rFp = await run(fpCfg);
const fpPage = readReport('fp-out').pages[0];
check(fpPage.name === 'tall@800x600-light+fp', `fullPage gets its own golden key (got ${fpPage.name})`);
check((fpPage.heuristics ?? []).some((h) => h.rule === 'tiny-font' && h.text.includes('Lazy tiny text')), 'the scroll pass materializes lazy content and the audit finds its defect');
const fpShot = pngSize(path.join(tmp, 'fp-out', 'tall@800x600-light+fp.current.png'));
check(fpShot.h > 2000 && fpShot.w === 800, `fullPage screenshot spans the whole document (got ${fpShot.w}x${fpShot.h})`);
const rFp2 = await run(fpCfg);
const fpPage2 = readReport('fp-out').pages[0];
check(rFp2.status === 1 && fpPage2.diff.status === 'ok', `fullPage capture is deterministic across runs (got ${fpPage2.diff.status})`);

// ---- F1/F2 red proof (second-pass review): intentional clamp and hidden
// overlay must read as clean, not as clipped-text/tiny-font ----
const edgeCfg = mkCfg('edge', { baseUrl: base, viewport: vp, goldenDir: 'edge-goldens', outDir: 'edge-out', pages: [{ name: 'edge', path: '/clamp.html' }] });
const rEdge = await run(edgeCfg);
const edgePage = readReport('edge-out').pages[0];
check(rEdge.status === 0, `clamp + opacity:0 page passes (exit ${rEdge.status}) ${JSON.stringify((edgePage.heuristics ?? []).map((h) => h.rule))}`);
check(!(edgePage.heuristics ?? []).some((h) => h.rule === 'clipped-text'), 'F1: -webkit-line-clamp is not clipped-text');
check(!(edgePage.heuristics ?? []).some((h) => h.rule === 'tiny-font'), 'F2: 8px text under an opacity:0 ancestor is not audited');

// ---- axeExclude: page-level exclusion silences a third-party widget only ----
const w1Cfg = mkCfg('widget-off', { baseUrl: base, viewport: vp, goldenDir: 'w1-goldens', outDir: 'w1-out', pages: [{ name: 'w', path: '/widget.html' }] });
const rW1 = await run(w1Cfg);
const w1 = readReport('w1-out').pages[0];
check(rW1.status === 1 && w1.axe.some((a) => a.id === 'color-contrast'), `widget violation fails the gate without exclusion (exit ${rW1.status})`);
check(w1.axe.every((a) => /^https?:\/\//.test(a.helpUrl)), `axe findings carry helpUrl (got ${JSON.stringify(w1.axe.map((a) => a.helpUrl))})`);
const w2Cfg = mkCfg('widget-on', { baseUrl: base, viewport: vp, goldenDir: 'w2-goldens', outDir: 'w2-out', pages: [{ name: 'w', path: '/widget.html', axeExclude: ['#widget'] }] });
const rW2 = await run(w2Cfg);
const w2 = readReport('w2-out').pages[0];
check(rW2.status === 0 && w2.axe.length === 0, `axeExclude: ["#widget"] drops widget violations (exit ${rW2.status}, axe ${JSON.stringify(w2.axe.map((a) => a.id))})`);
const w3Cfg = mkCfg('widget-bad', { baseUrl: base, viewport: vp, outDir: 'w3-out', pages: [{ name: 'w', path: '/widget.html', axeExclude: 'x' }] });
check((await run(w3Cfg, ['--validate'])).status === 2, 'axeExclude with a non-array is a config error');

// ---- D3 red proof: a server that accepts TCP but never answers HTTP must
// trip the 30 s readiness budget, not park fetch on undici's ~300 s timeout ----
const sinkProbe = net.createServer();
await new Promise((ok) => sinkProbe.listen(0, '127.0.0.1', ok));
const sinkPort = sinkProbe.address().port;
await new Promise((ok) => sinkProbe.close(ok));
const sinkSrv = path.join(tmp, 'sinksrv.cjs');
fs.writeFileSync(sinkSrv, `const net=require('node:net');net.createServer(()=>{}).listen(${sinkPort},'127.0.0.1');`);
const sinkCfg = mkCfg('sink', { baseUrl: `http://127.0.0.1:${sinkPort}`, viewport: vp, goldenDir: 'sk-goldens', outDir: 'sk-out', pages: [goodDef] });
const sinkT0 = Date.now();
const rSink = await run(sinkCfg, ['--serve', `"${process.execPath}" "${sinkSrv}"`]);
const sinkMs = Date.now() - sinkT0;
check(
  rSink.status === 2 && /did not come up within 30000ms/.test(rSink.stderr) && sinkMs < 90000,
  `TCP sink trips the serve budget in ${sinkMs}ms (exit ${rSink.status})`,
);

// ---- focus scan cap: overflow is reported, not silently dropped ----
const mfCfg = mkCfg('mf', { baseUrl: base, viewport: vp, goldenDir: 'mf-goldens', outDir: 'mf-out', pages: [{ name: 'mf', path: '/manyfocus.html' }] });
await run(mfCfg);
const mfPage = readReport('mf-out').pages[0];
check(mfPage.focusSkipped >= 5, `focus scan cap surfaces skipped count in report.json (got ${mfPage.focusSkipped})`);
const mfHtml = fs.readFileSync(path.join(tmp, 'mf-out', 'report.html'), 'utf8');
check(/focus unchecked=\d+/.test(mfHtml), 'report.html shows how many elements went focus-unchecked');

// ---- --validate catches files the run would die on: auth state, file-mode pages ----
const vsCfg = mkCfg('vs', { baseUrl: base, viewport: vp, storageState: 'nope-state.json', goldenDir: 'vs-goldens', outDir: 'vs-out', pages: [goodDef] });
const rVs = await run(vsCfg, ['--validate']);
check(rVs.status === 2 && /storageState file not found/.test(rVs.stderr), '--validate fails on a missing storageState file');
const vfCfg = mkCfg('vf', { viewport: vp, goldenDir: 'vf-goldens', outDir: 'vf-out', pages: [{ name: 'ghost', path: 'ghost-page.html' }] });
const rVf = await run(vfCfg, ['--validate']);
check(rVf.status === 2 && /file not found/.test(rVf.stderr), '--validate fails on a missing file-mode page source');

// ---- report.html honesty: errored pages carry screenshot=false (the HTML only
// links files that exist; the render itself is pinned in tests/lib.test.mjs) ----
const repBrokenShot = readReport('broken-out');
const brokenShot = repBrokenShot.pages.find((p) => p.page === 'broken');
const goodShot = repBrokenShot.pages.find((p) => p.page === 'good');
check(brokenShot?.screenshot === false && goodShot?.screenshot === true, `report.json marks screenshot per page (broken ${brokenShot?.screenshot}, good ${goodShot?.screenshot})`);
const w1Html = fs.readFileSync(path.join(tmp, 'w1-out', 'report.html'), 'utf8');
check(/<a href="https:\/\/[^"]+"[^>]*>color-contrast/.test(w1Html), 'axe finding id links to its helpUrl in report.html');

// ---- MCP server: stdio JSON-RPC wrapping the CLI contract ----
const mcpCfg = mkCfg('mcp', { baseUrl: base, viewport: vp, goldenDir: 'mcp-goldens', outDir: 'mcp-out', pages: [goodDef] });
const mcpMsgs = await new Promise((res) => {
  const c = spawn(process.execPath, [path.join(here, 'mcp-server.mjs')], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env } });
  let out = '';
  const done = () => {
    c.kill();
    res(out.split('\n').filter(Boolean).map((l) => JSON.parse(l)));
  };
  c.stdout.on('data', (d) => {
    out += d;
    if (out.split('\n').filter(Boolean).length >= 5) done();
  });
  const send = (o) => c.stdin.write(`${JSON.stringify(o)}\n`);
  send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {} } });
  send({ jsonrpc: '2.0', method: 'notifications/initialized' });
  send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'web_ui_audit_validate', arguments: { config: mcpCfg } } });
  send({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'web_ui_audit_run', arguments: { config: mcpCfg } } });
  send({ jsonrpc: '2.0', id: 5, method: 'oops/nope' });
  setTimeout(done, 120000);
});
const byId = Object.fromEntries(mcpMsgs.map((m) => [m.id, m]));
check(
  byId[1]?.result?.serverInfo?.name === 'wtf-web-ui-audit' && byId[1]?.result?.serverInfo?.version === pkgVer && byId[1]?.result?.protocolVersion === '2025-03-26',
  `MCP initialize names the server (got ${JSON.stringify(byId[1]?.result?.serverInfo)})`,
);
check((byId[2]?.result?.tools ?? []).map((t) => t.name).join(',') === 'web_ui_audit_run,web_ui_audit_validate', 'tools/list advertises both tools');
check(byId[3]?.result?.content?.[0]?.text?.includes('VALIDATE ok') && byId[3]?.result?.isError === false, 'web_ui_audit_validate returns the CLI verdict text');
check(
  byId[4]?.result?.content?.[0]?.text?.includes('TOTAL pages=1') && byId[4]?.result?.isError === false && fs.existsSync(path.join(tmp, 'mcp-out', 'report.json')),
  'web_ui_audit_run audits through the CLI and reports TOTAL (report.json written)',
);
check(byId[5]?.error?.code === -32601, `unknown method answers -32601 (got ${JSON.stringify(byId[5]?.error)})`);
check(mcpMsgs.every((m) => !m.id || m.result || m.error), 'every request gets exactly one response; notifications none');

// ---- MCP transport: audits serialize on one serve port, cancellation kills the
// child tree, progress notifications stream during a call, timeout reaps ----
const mpProbe = net.createServer();
await new Promise((ok) => mpProbe.listen(0, '127.0.0.1', ok));
const mpPort = mpProbe.address().port;
await new Promise((ok) => mpProbe.close(ok));
const mpSrv = path.join(tmp, 'mcpserve.cjs');
const ovlMark = path.join(tmp, 'serve-overlap.flag');
fs.rmSync(ovlMark, { force: true });
// the loser of a port race writes an overlap marker: --serve must never have two
// audits on one port at once, because a loser whose bind failed would silently
// audit whatever server happens to own the port (waitForUrl fetches first)
fs.writeFileSync(mpSrv, `const http=require('node:http'),fs=require('node:fs');const page='<!doctype html><html lang="en"><head><meta charset="utf-8"><title>mp</title></head><body><main><h1>mp</h1></main></body></html>';http.createServer((q,r)=>{r.writeHead(200,{'content-type':'text/html'});r.end(page);}).on('error',(e)=>{fs.writeFileSync(${JSON.stringify(ovlMark)},String(e.code));}).listen(${mpPort},'127.0.0.1');`);
const mpCfg = mkCfg('mcp-serve', { baseUrl: `http://127.0.0.1:${mpPort}`, viewport: vp, goldenDir: 'ms-goldens', outDir: 'ms-out', pages: [{ name: 'mp', path: '/' }] });
const mpServe = `"${process.execPath}" "${mpSrv}"`;
const slowCfg = mkCfg('mcp-slow', { baseUrl: base, viewport: vp, goldenDir: 'mslow-goldens', outDir: 'mslow-out', settleMs: 20000, pages: [goodDef] });
const tSend = {};
const mpLog = await new Promise((res) => {
  const c = spawn(process.execPath, [path.join(here, 'mcp-server.mjs')], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env } });
  const msgs = [];
  const t = { cancelResp: 0 };
  let closed = false;
  const done = () => {
    if (closed) return;
    closed = true;
    c.kill();
    res({ msgs, t });
  };
  c.stdout.on('data', (d) => {
    for (const l of String(d).split('\n').filter(Boolean)) {
      const m = JSON.parse(l);
      if (m.id === 4) t.cancelResp = Date.now();
      msgs.push(m);
    }
    const ids = new Set(msgs.filter((m) => m.id !== undefined).map((m) => m.id));
    if ([1, 2, 3, 4].every((i) => ids.has(i))) done();
  });
  const send = (o) => {
    if (o.id !== undefined) tSend[o.id] = Date.now();
    c.stdin.write(`${JSON.stringify(o)}\n`);
  };
  send({ jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {} } });
  send({ jsonrpc: '2.0', method: 'notifications/initialized' });
  // two audits on one serve port: serialized both get a server; racing, one dies on EADDRINUSE
  send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'web_ui_audit_run', arguments: { config: mpCfg, serve: mpServe } } });
  send({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'web_ui_audit_run', arguments: { config: mpCfg, serve: mpServe } } });
  send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'web_ui_audit_validate', arguments: { config: mpCfg }, _meta: { progressToken: 'tok-1' } } });
  send({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'web_ui_audit_run', arguments: { config: slowCfg } } });
  setTimeout(() => send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 4 } }), 1500);
  setTimeout(done, 180000);
});
const mpById = Object.fromEntries(mpLog.msgs.filter((m) => m.id !== undefined).map((m) => [m.id, m]));
const mpText = (m) => m?.result?.content?.[0]?.text ?? '';
check(
  mpById[1]?.result?.isError === false && mpById[2]?.result?.isError === false && mpText(mpById[2]).includes('TOTAL pages=1') && !fs.existsSync(ovlMark),
  `two MCP audits on one serve port never overlap on the port (id1 isError=${mpById[1]?.result?.isError} id2 isError=${mpById[2]?.result?.isError} overlap flag present=${fs.existsSync(ovlMark)})`,
);
const tokIdx = mpLog.msgs.findIndex((m) => m.method === 'notifications/progress' && m.params?.progressToken === 'tok-1');
const id3Idx = mpLog.msgs.findIndex((m) => m.id === 3);
check(
  tokIdx >= 0 && id3Idx >= 0 && tokIdx < id3Idx,
  `tools/call with progressToken streams notifications/progress before its response (progress idx=${tokIdx} resp idx=${id3Idx})`,
);
const cancelMs = mpLog.t.cancelResp - (tSend[4] ?? Infinity);
check(
  mpById[4]?.result?.isError === true && cancelMs < 20000,
  `notifications/cancelled kills the running audit fast (${cancelMs}ms, isError=${mpById[4]?.result?.isError})`,
);
check(mpLog.msgs.every((m) => !m.id || m.result || m.error), 'MCP transport: every request exactly one response; notifications none');
const toMsgs = await new Promise((res) => {
  const c = spawn(process.execPath, [path.join(here, 'mcp-server.mjs')], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, WEB_UI_AUDIT_MCP_TIMEOUT_MS: '300' } });
  let out = '';
  let closed = false;
  const done = () => {
    if (closed) return;
    closed = true;
    c.kill();
    res(out.split('\n').filter(Boolean).map((l) => JSON.parse(l)));
  };
  c.stdout.on('data', (d) => {
    out += d;
    if (out.includes('"id":2')) done();
  });
  const send = (o) => c.stdin.write(`${JSON.stringify(o)}\n`);
  send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {} } });
  send({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'web_ui_audit_run', arguments: { config: mcpCfg } } });
  setTimeout(done, 60000);
});
const toResp = toMsgs.find((m) => m.id === 2);
check(
  toResp?.result?.isError === true && mpText(toResp).includes('MCP timeout after 300ms'),
  `WEB_UI_AUDIT_MCP_TIMEOUT_MS reaps a wedged audit and says so (got ${JSON.stringify(mpText(toResp).slice(-90))})`,
);

server.close();
console.log(failed === 0 ? 'SELFTEST OK' : `SELFTEST FAILED count=${failed}`);
process.exit(failed === 0 ? 0 : 1);

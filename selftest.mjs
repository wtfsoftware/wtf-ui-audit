// Self-test: the bad fixture MUST fail with the exact rule set (red proof),
// the good fixture must pass twice (golden created, then diff=0), and
// --update/--pages must behave. Run: npm test
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = path.join(process.env.TEMP || '/tmp', 'ui-audit-selftest');
fs.rmSync(tmp, { recursive: true, force: true });
fs.mkdirSync(tmp, { recursive: true });

const server = http.createServer((req, res) => {
  const file = path.join(here, 'fixtures', decodeURIComponent(req.url.split('?')[0]));
  if (!file.startsWith(path.join(here, 'fixtures')) || !fs.existsSync(file)) {
    res.writeHead(404);
    res.end();
    return;
  }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(fs.readFileSync(file));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

const cfgPath = path.join(tmp, 'ui-audit.config.json');
fs.writeFileSync(
  cfgPath,
  JSON.stringify({ baseUrl: base, viewport: { width: 800, height: 600 }, pages: [{ name: 'bad', path: '/bad.html' }, { name: 'good', path: '/good.html' }] }),
);
const reportPath = path.join(tmp, 'ui-audit-report', 'report.json');
// async spawn: spawnSync would block this process' event loop and starve the fixture server
const run = (extra = []) =>
  new Promise((res) => {
    const c = spawn(process.execPath, [path.join(here, 'index.mjs'), '--config', cfgPath, ...extra], { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    c.stdout.on('data', (d) => (stdout += d));
    c.stderr.on('data', (d) => (stderr += d));
    c.on('close', (status) => res({ status, stdout, stderr }));
  });

let failed = 0;
const check = (ok, what) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
  if (!ok) failed++;
};

const r1 = await run();
check(r1.status === 1, `run1 exits 1 (got ${r1.status}) ${r1.stderr.slice(0, 200)}`);
const rep1 = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
const bad = rep1.pages.find((p) => p.name === 'bad');
const good = rep1.pages.find((p) => p.name === 'good');
const rules = new Set([...bad.heuristics.map((h) => h.rule), ...bad.axe.map((a) => a.id)]);
for (const need of ['color-contrast', 'label', 'page-overflow-x', 'clipped-text', 'tiny-font', 'small-target']) {
  check(rules.has(need), `bad page triggers ${need}`);
}
check(good.axe.length === 0 && good.heuristics.length === 0 && good.consoleErrors.length === 0, 'good page clean');
check(good.diff.status === 'created', `good golden created (got ${good.diff.status})`);
check(fs.existsSync(path.join(tmp, 'goldens', 'good.png')), 'golden file on disk');

const r2 = await run();
const rep2 = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
const good2 = rep2.pages.find((p) => p.name === 'good');
check(r2.status === 1, 'run2 still exits 1 (bad page)');
check(good2.diff.status === 'ok' && good2.diff.ratio === 0, `good diff deterministic 0 (got ${good2.diff.status}:${good2.diff.ratio})`);

const r3 = await run(['--pages', 'good', '--update']);
const rep3 = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
check(r3.status === 0, 'run3 (--pages good --update) exits 0');
check(rep3.pages.length === 1 && rep3.pages[0].diff.status === 'updated', 'golden updated via --update');

server.close();
console.log(failed === 0 ? 'SELFTEST OK' : `SELFTEST FAILED count=${failed}`);
process.exit(failed === 0 ? 0 : 1);

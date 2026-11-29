#!/usr/bin/env node
// ui-audit — headless UI quality gate: axe-core WCAG, layout heuristics,
// golden-screenshot diff. Point it at any local web UI (SPA behind nav clicks,
// static files via file://, or a command it starts itself with --serve).
// Exit codes: 0 clean, 1 findings, 2 tool error. Console output is ASCII-only;
// full detail (with original text) lands in <outDir>/report.json.
import { chromium } from 'playwright-core';
import pixelmatch from 'pixelmatch';
import { PNG } from 'pngjs';
import { createRequire } from 'node:module';
import { spawn, spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';

const require = createRequire(import.meta.url);
const AXE_PATH = require.resolve('axe-core/axe.min.js');
const ascii = (s) => String(s ?? '').replace(/[^\x20-\x7e]+/g, ' ').slice(0, 100);

function parseArgs(argv) {
  const a = { update: false };
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (t === '--update') a.update = true;
    else if (t === '--help' || t === '-h') {
      console.log('usage: ui-audit [--config ui-audit.config.json] [--pages a,b] [--update] [--serve "<start cmd>"] [--base-url <url>] [--out <dir>]');
      process.exit(0);
    } else if (t.startsWith('--')) a[t.slice(2)] = argv[++i];
    else throw new Error(`unexpected argument: ${t}`);
  }
  return a;
}

async function waitForUrl(url, child, budgetMs = 30000) {
  const t0 = Date.now();
  for (;;) {
    try {
      await fetch(url);
      return;
    } catch {
      /* not up yet */
    }
    if (child.exitCode !== null) throw new Error(`serve command exited early (code ${child.exitCode}) — check port conflicts`);
    if (Date.now() - t0 > budgetMs) throw new Error(`server at ${url} did not come up within ${budgetMs}ms`);
    await new Promise((r) => setTimeout(r, 400));
  }
}

function killTree(child) {
  if (!child || child.exitCode !== null) return;
  if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F']);
  else child.kill('SIGKILL');
}

// Runs in the page: pure-DOM layout heuristics axe cannot see.
function collectHeuristics({ minTapSize, minFontSize }) {
  const vis = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== 'hidden' && cs.display !== 'none' && parseFloat(cs.opacity) > 0.05;
  };
  const css = (el) => {
    let s = el.tagName.toLowerCase();
    if (el.id) s += '#' + el.id;
    else if (typeof el.className === 'string' && el.className.trim()) s += '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.');
    return s;
  };
  const txt = (el) => (el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 60);
  const out = [];
  const de = document.documentElement;
  if (de.scrollWidth > window.innerWidth + 1) {
    const offenders = [];
    for (const el of document.querySelectorAll('body *')) {
      if (el.closest('svg') || !vis(el)) continue;
      if (el.getBoundingClientRect().right > window.innerWidth + 1) {
        offenders.push(css(el));
        if (offenders.length >= 5) break;
      }
    }
    out.push({ rule: 'page-overflow-x', selector: 'body', text: '', detail: `scrollWidth=${de.scrollWidth} viewport=${window.innerWidth} offenders=${offenders.join(',')}` });
  }
  const visuallyHidden = (el) => {
    const cs = getComputedStyle(el);
    // sr-only-паттерн: элемент намеренно схлопнут в 1px — шрифт и клиппинг не проверяем
    return cs.clipPath !== 'none' && cs.clipPath !== '' || /inset\(50%\)|rect\(0(px)? 0(px)? 0(px)? 0(px)?\)/.test(cs.clip);
  };
  for (const el of document.querySelectorAll('body *')) {
    if (el.closest('svg') || !vis(el) || visuallyHidden(el)) continue;
    const cs = getComputedStyle(el);
    const ownText = Array.from(el.childNodes).some((n) => n.nodeType === 3 && n.textContent.trim());
    if (!ownText) continue;
    if (parseFloat(cs.fontSize) < minFontSize) {
      out.push({ rule: 'tiny-font', selector: css(el), text: txt(el), detail: `font-size=${cs.fontSize}` });
    }
    const t = el.tagName;
    if (t !== 'SELECT' && t !== 'TEXTAREA' && t !== 'INPUT' && cs.overflowX !== 'visible' && cs.textOverflow !== 'ellipsis' && el.scrollWidth > el.clientWidth + 1) {
      out.push({ rule: 'clipped-text', selector: css(el), text: txt(el), detail: `scrollWidth=${el.scrollWidth} clientWidth=${el.clientWidth}` });
    }
  }
  if (minTapSize > 0) {
    const sel = 'a[href],button,input,select,textarea,summary,[role="button"],[role="link"],[role="checkbox"],[role="tab"],[tabindex]:not([tabindex="-1"])';
    for (const el of document.querySelectorAll(sel)) {
      if (el.disabled || !vis(el)) continue;
      if (el.tagName === 'INPUT' && el.type === 'hidden') continue;
      if (el.tagName === 'A' && getComputedStyle(el).display === 'inline') continue; // WCAG 2.2 inline exception
      const r = el.getBoundingClientRect();
      if (r.width < minTapSize || r.height < minTapSize) {
        out.push({ rule: 'small-target', selector: css(el), text: txt(el), detail: `${Math.round(r.width)}x${Math.round(r.height)}` });
      }
    }
  }
  return out;
}

// Paint ignore-rects solid magenta in both images so pixelmatch skips them.
function paintRects(png, rects) {
  for (const r of rects) {
    if (!r) continue;
    for (let y = Math.max(0, Math.floor(r.y)); y < Math.min(png.height, Math.ceil(r.y + r.height)); y++) {
      for (let x = Math.max(0, Math.floor(r.x)); x < Math.min(png.width, Math.ceil(r.x + r.width)); x++) {
        const i = (png.width * y + x) << 2;
        png.data[i] = 255;
        png.data[i + 1] = 0;
        png.data[i + 2] = 255;
        png.data[i + 3] = 255;
      }
    }
  }
}

const args = parseArgs(process.argv.slice(2));
const cfgPath = path.resolve(args.config ?? 'ui-audit.config.json');
if (!fs.existsSync(cfgPath)) {
  console.error(`TOOL ERROR config not found: ${cfgPath}`);
  process.exit(2);
}
const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
const cfgDir = path.dirname(cfgPath);
const outDir = path.resolve(cfgDir, args.out ?? cfg.outDir ?? 'ui-audit-report');
const goldenDir = path.resolve(cfgDir, cfg.goldenDir ?? 'goldens');
const baseUrl = args.baseUrl ?? cfg.baseUrl ?? '';
const only = args.pages ? new Set(String(args.pages).split(',')) : null;
const pages = (cfg.pages ?? []).filter((p) => !only || only.has(p.name));
if (pages.length === 0) {
  console.error('TOOL ERROR no pages selected (check --pages / config pages[])');
  process.exit(2);
}
fs.mkdirSync(outDir, { recursive: true });
fs.mkdirSync(goldenDir, { recursive: true });
const diffCfg = { maxDiffRatio: 0.002, pixelThreshold: 0.1, ...(cfg.diff ?? {}) };
const viewport = cfg.viewport ?? { width: 1280, height: 800 };
const axeTags = cfg.axeTags ?? ['wcag2a', 'wcag2aa', 'wcag22aa'];
const ignoreRules = new Set(cfg.ignoreRules ?? []);

let browser = null;
let server = null;
let exitCode = 0;
const report = { generatedAt: new Date().toISOString(), baseUrl, pages: [] };
try {
  if (args.serve) {
    if (!baseUrl) throw new Error('--serve requires baseUrl (config or --base-url)');
    server = spawn(String(args.serve), { shell: true, cwd: cfgDir, stdio: 'ignore', windowsHide: true });
    await waitForUrl(baseUrl, server);
  }
  browser = await chromium.launch({ headless: true, channel: cfg.channel ?? 'chrome', executablePath: cfg.executablePath });
  for (const p of pages) {
    const context = await browser.newContext({ viewport, colorScheme: cfg.colorScheme ?? 'light' });
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    const consoleErrs = [];
    const reqFail = [];
    // favicon requests are timed racily (arrive before/after close) and a missing
    // favicon is not a UI-quality signal — filtering both paths keeps the gate deterministic
    page.on('console', (m) => m.type() === 'error' && !/favicon\./i.test(m.location()?.url ?? '') && consoleErrs.push(m.text()));
    page.on('pageerror', (e) => consoleErrs.push(String(e)));
    page.on('requestfailed', (r) => !/favicon\./i.test(r.url()) && reqFail.push(`${r.url()} ${r.failure()?.errorText ?? ''}`));
    const url = baseUrl ? new URL(p.path ?? '/', baseUrl).href : pathToFileURL(path.resolve(cfgDir, p.path)).href;
    await page.goto(url, { waitUntil: 'load' });
    for (const a of p.actions ?? []) {
      if (a.wait) await page.waitForTimeout(a.wait);
      else if (a.clickText) await page.getByText(a.clickText, { exact: true }).first().click();
      else if (a.click) await page.locator(a.click).first().click();
      else throw new Error(`page ${p.name}: unknown action ${JSON.stringify(a)}`);
    }
    await page.waitForTimeout(cfg.settleMs ?? 300);
    await page.addStyleTag({ content: '*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}' });
    await page.evaluate(async () => document.fonts.ready);
    await page.addScriptTag({ path: AXE_PATH });
    const axeRes = await page.evaluate(async (tags) => window.axe.run(document, { runOnly: { type: 'tag', values: tags } }), axeTags);
    const axeViol = axeRes.violations
      .filter((v) => !ignoreRules.has(v.id))
      .map((v) => ({ id: v.id, impact: v.impact ?? 'unknown', nodes: v.nodes.map((n) => (Array.isArray(n.target) ? n.target.join(' ') : String(n.target)).slice(0, 120)) }));
    const heur = (await page.evaluate(collectHeuristics, { minTapSize: cfg.minTapSize ?? 24, minFontSize: cfg.minFontSize ?? 12 })).filter((x) => !ignoreRules.has(x.rule));
    const shot = await page.screenshot({ type: 'png' });
    fs.writeFileSync(path.join(outDir, `${p.name}.current.png`), shot);
    const rects = [];
    for (const sel of p.ignore ?? []) for (const loc of await page.locator(sel).all()) rects.push(await loc.boundingBox());
    let diff = { status: 'ok', ratio: 0 };
    const goldenPath = path.join(goldenDir, `${p.name}.png`);
    const cur = PNG.sync.read(shot);
    const hadGolden = fs.existsSync(goldenPath);
    if (!hadGolden || args.update) {
      paintRects(cur, rects);
      fs.writeFileSync(goldenPath, PNG.sync.write(cur));
      diff = { status: hadGolden ? 'updated' : 'created', ratio: 0 };
    } else {
      const gold = PNG.sync.read(fs.readFileSync(goldenPath));
      if (gold.width !== cur.width || gold.height !== cur.height) {
        diff = { status: 'size-mismatch', ratio: 1 };
      } else {
        paintRects(cur, rects);
        paintRects(gold, rects);
        const d = new PNG({ width: cur.width, height: cur.height });
        const n = pixelmatch(cur.data, gold.data, d.data, cur.width, cur.height, { threshold: diffCfg.pixelThreshold });
        const ratio = n / (cur.width * cur.height);
        diff = { status: ratio > diffCfg.maxDiffRatio ? 'fail' : 'ok', ratio: Number(ratio.toFixed(5)) };
        if (diff.status === 'fail') fs.writeFileSync(path.join(outDir, `${p.name}.diff.png`), PNG.sync.write(d));
      }
    }
    await context.close();
    const net = [...new Set([...consoleErrs, ...reqFail])];
    const fail = axeViol.length + heur.length + net.length > 0 || diff.status === 'fail' || diff.status === 'size-mismatch';
    exitCode = exitCode || (fail ? 1 : 0);
    report.pages.push({ name: p.name, url, axe: axeViol, heuristics: heur, consoleErrors: net, diff });
    console.log(`PAGE ${p.name} axe=${axeViol.length} heur=${heur.length} net=${net.length} diff=${diff.status}:${(diff.ratio * 100).toFixed(3)}% status=${fail ? 'FAIL' : 'PASS'}`);
    for (const v of axeViol.slice(0, 10)) console.log(`  [axe] ${v.id} (${v.impact}) ${ascii(v.nodes.join(' ; '))}`);
    for (const h of heur.slice(0, 10)) console.log(`  [heur] ${h.rule} ${ascii(h.selector)} "${ascii(h.text)}" ${ascii(h.detail)}`);
    for (const c of net.slice(0, 5)) console.log(`  [net] ${ascii(c)}`);
  }
} catch (e) {
  console.error(`TOOL ERROR ${ascii(e && e.message ? e.message : e)}`);
  exitCode = 2;
} finally {
  if (browser) await browser.close().catch(() => {});
  killTree(server);
}
fs.writeFileSync(path.join(outDir, 'report.json'), JSON.stringify(report, null, 2));
const sum = (k) => report.pages.reduce((a, p) => a + p[k].length, 0);
const diffs = report.pages.filter((p) => p.diff.status === 'fail' || p.diff.status === 'size-mismatch').length;
console.log(`TOTAL pages=${report.pages.length} axe=${sum('axe')} heur=${sum('heuristics')} net=${sum('consoleErrors')} diff-fail=${diffs} exit=${exitCode}`);
process.exit(exitCode);

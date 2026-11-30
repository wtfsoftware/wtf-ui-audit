#!/usr/bin/env node
// wtf-web-ui-audit — headless UI quality gate: axe-core WCAG, layout heuristics,
// golden-screenshot diff, HTTP-status/perf checks, severity levels and a
// baseline ratchet. Point it at any local web UI (SPA behind nav clicks,
// static files via file://, or a command it starts itself with --serve).
// Exit codes: 0 clean, 1 findings, 2 tool error. Console output is ASCII-only;
// full detail (with original text) lands in <outDir>/report.json, plus
// report.html and report.junit.xml for humans and CI.
import { chromium } from 'playwright-core';
import pixelmatch from 'pixelmatch';
import { PNG } from 'pngjs';
import { createRequire } from 'node:module';
import { spawn, spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import {
  parseArgs, USAGE, normalizeConfig, variantKey, goldenName, baselineKey,
  applyBaseline, buildBaseline, stabilizeNetKey, resolveSeverity, buildJUnit, buildHtmlReport, buildSarif, ghLines,
  extractLinks, scaffoldConfig, parseFailOn, parseCrawl, crawlFrontier, crawlName, writeAtomic,
  buildContract, buildStepSummary, journalEntry, sha256,
} from './lib.mjs';

const require = createRequire(import.meta.url);
const AXE_PATH = require.resolve('axe-core/axe.min.js');
const VERSION = JSON.parse(fs.readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version;
const ascii = (s) => String(s ?? '').replace(/[^\x20-\x7e]+/g, ' ').slice(0, 100);

async function waitForUrl(url, child, budgetMs = 30000) {
  const t0 = Date.now();
  for (;;) {
    try {
      // per-attempt timeout: a server that accepts TCP but never answers HTTP
      // would park fetch on the undici default (~300 s) and outrun this budget
      await fetch(url, { signal: AbortSignal.timeout(2000) });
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
  if (!child) return;
  if (process.platform === 'win32') {
    if (child.exitCode !== null) return;
    spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F']);
  }
  // POSIX: detached (spawn sites) makes the shell a group leader, and the group SIGKILL
  // catches the server grandchild a plain child.kill leaves holding the port (verified:
  // dash forks for sh -c, sleep survives kill -9 of the sh pid; group kill also works
  // after the leader exited and was reaped). ESRCH just means everything is already gone.
  else {
    try { process.kill(-child.pid, 'SIGKILL'); } catch { /* group already gone */ }
  }
}

// A page.evaluate that hangs (infinite rAF loop, dead renderer) would park a
// pool worker forever; reject instead so the variant is recorded as an error.
function withTimeout(promise, ms, label) {
  let timer;
  return Promise.race([
    promise.finally(() => clearTimeout(timer)),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    }),
  ]);
}

// Ctrl-C must not leave a detached --serve process group holding the port
// (killTree normally runs only in the finally block a signal skips). The
// let-bindings are declared here (before registration) so the handler never
// hits a TDZ error when a signal arrives during early top-level awaits.
let browser = null;
let server = null;
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, async () => {
    killTree(server);
    await Promise.race([browser?.close().catch(() => {}), new Promise((r) => setTimeout(r, 3000))]);
    process.exit(130);
  });
}

// Runs in the page: pure-DOM layout heuristics axe cannot see.
function collectHeuristics({ minTapSize, minFontSize, checkOverlap, checkFocus }) {
  const vis = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    // computed opacity/visibility do not inherit: an ancestor with opacity:0 or
    // visibility:hidden hides this element but its own style reads fully visible.
    // checkVisibility (Chromium) walks the chain and also folds in display:none.
    return el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
  };
  const css = (el) => {
    let s = el.tagName.toLowerCase();
    if (el.id) s += '#' + el.id;
    else if (typeof el.className === 'string' && el.className.trim()) s += '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.');
    return s;
  };
  const txt = (el) => (el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 60);
  // Pierce open shadow roots: 'body *' misses everything inside a web component,
  // so lit/stencil apps read silently green for tiny-font/clipped/small-target.
  const allEls = (sel) => {
    const els = [];
    const walk = (root) => {
      for (const el of root.querySelectorAll(sel)) {
        els.push(el);
        if (el.shadowRoot) walk(el.shadowRoot);
      }
    };
    walk(document.body || document.documentElement);
    return els;
  };
  // elementsFromPoint returns the composed chain: a shadow host is "related" to
  // the nodes inside its root even though light-DOM contains() says otherwise
  const hostOf = (el) => (el.getRootNode() instanceof ShadowRoot ? el.getRootNode().host : null);
  const composedRelated = (a, b) => {
    for (let x = b; x; x = hostOf(x)) if (x === a || a.contains(x)) return true;
    for (let x = a; x; x = hostOf(x)) if (x === b || b.contains(x)) return true;
    return false;
  };
  const out = [];
  let focusSkipped = 0;
  let targetSkipped = 0;
  const de = document.documentElement;
  if (de.scrollWidth > window.innerWidth + 1) {
    const offenders = [];
    for (const el of allEls('*')) {
      if (el.closest('svg') || !vis(el)) continue;
      if (el.getBoundingClientRect().right > window.innerWidth + 1) {
        offenders.push(css(el));
        if (offenders.length >= 5) break;
      }
    }
    out.push({ rule: 'page-overflow-x', selector: 'body', text: '', detail: `scrollWidth=${de.scrollWidth} viewport=${window.innerWidth} offenders=${offenders.join(',')}` });
  }
  for (const el of allEls('*')) {
    if (el.closest('svg') || !vis(el)) continue;
    const cs = getComputedStyle(el);
    // sr-only-паттерн: элемент намеренно схлопнут в 1px clip-объектом -
    // крошечный шрифт и "обрезка" здесь не дефект, а доступное имя на экране-оболочке
    const visuallyHidden = (cs.clipPath !== 'none' && cs.clipPath !== '') ||
      /inset\(50%\)/.test(cs.clip) || /^rect\(0(px)?[ ,]+0(px)?[ ,]+0(px)?[ ,]+0(px)?\)$/.test(cs.clip.replace(/\s+/g, ' '));
    if (visuallyHidden) continue;
    const ownText = Array.from(el.childNodes).some((n) => n.nodeType === 3 && n.textContent.trim());
    if (!ownText) continue;
    if (parseFloat(cs.fontSize) < minFontSize) {
      out.push({ rule: 'tiny-font', selector: css(el), text: txt(el), detail: `font-size=${cs.fontSize}` });
    }
    // Only hidden/clip actually hides text; auto/scroll are intentional scroll containers.
    const t = el.tagName;
    const interactive = t === 'SELECT' || t === 'TEXTAREA' || t === 'INPUT';
    if (!interactive) {
      if ((cs.overflowX === 'hidden' || cs.overflowX === 'clip') && cs.textOverflow !== 'ellipsis' && el.scrollWidth > el.clientWidth + 1) {
        out.push({ rule: 'clipped-text', selector: css(el), text: txt(el), detail: `axis=x scrollWidth=${el.scrollWidth} clientWidth=${el.clientWidth}` });
      }
      // -webkit-line-clamp is intentional truncation (the ellipsis branch above
      // has its exception; the box is display:-webkit-box with overflow hidden)
      if (cs.webkitLineClamp === 'none' && (cs.overflowY === 'hidden' || cs.overflowY === 'clip') && el.scrollHeight > el.clientHeight + 1) {
        out.push({ rule: 'clipped-text', selector: css(el), text: txt(el), detail: `axis=y scrollHeight=${el.scrollHeight} clientHeight=${el.clientHeight}` });
      }
    }
    // WCAG 2.1 SC 1.4.4-ish overlap: hit-test the text center, flag when the
    // topmost element there is neither the text nor related to it.
    if (checkOverlap) {
      const r = el.getBoundingClientRect();
      if (r.bottom > 0 && r.top < window.innerHeight && r.right > 0 && r.left < window.innerWidth) {
        const stack = document.elementsFromPoint(Math.min(r.x + r.width / 2, window.innerWidth - 1), Math.min(r.y + r.height / 2, window.innerHeight - 1));
        const top = stack[0];
        if (top && !composedRelated(el, top)) {
          out.push({ rule: 'text-overlap', selector: css(el), text: txt(el), detail: `covered by ${css(top)}` });
        }
      }
    }
  }
  const targetSel = 'a[href],button,input,select,textarea,summary,[role="button"],[role="link"],[role="checkbox"],[role="tab"],[tabindex]:not([tabindex="-1"])';
  if (minTapSize > 0) {
    const targets = [];
    let tn = 0;
    for (const el of allEls(targetSel)) {
      // count, do not break (same visibility rule as focus): spacing is O(n^2), so on a
      // target-heavy page an uncapped scan would burn evaluateTimeoutMs and turn the
      // whole variant into a page-error
      if (tn++ >= 1000) continue;
      if (el.disabled || !vis(el)) continue;
      if (el.tagName === 'INPUT' && el.type === 'hidden') continue;
      if (el.tagName === 'A' && getComputedStyle(el).display === 'inline') continue; // WCAG 2.2 inline exception
      const r = el.getBoundingClientRect();
      targets.push({ el, r });
      if (r.width < minTapSize || r.height < minTapSize) {
        out.push({ rule: 'small-target', selector: css(el), text: txt(el), detail: `${Math.round(r.width)}x${Math.round(r.height)}` });
      }
    }
    // WCAG 2.2 SC 2.5.8 minimum pointer spacing: a target smaller than the
    // threshold needs a centered minTapSize box free of other targets.
    for (const { el, r } of targets) {
      if (r.width >= minTapSize && r.height >= minTapSize) continue;
      const cx = r.x + r.width / 2;
      const cy = r.y + r.height / 2;
      const half = minTapSize / 2;
      for (const o of targets) {
        if (o.el === el || el.contains(o.el) || o.el.contains(el)) continue;
        const near = cx + half > o.r.x && o.r.x + o.r.width > cx - half && cy + half > o.r.y && o.r.y + o.r.height > cy - half;
        if (near) {
          out.push({ rule: 'target-spacing', selector: css(el), text: txt(el), detail: `${Math.round(r.width)}x${Math.round(r.height)} spacing box hits ${css(o.el)}` });
          break;
        }
      }
    }
    targetSkipped = Math.max(0, tn - 1000);
  }
  // Focus visibility: only flagged when the browser itself says the ring is
  // visible-focus (after a Tab press) and the style removed it with no
  // outline/box-shadow replacement — conservative to avoid false positives
  // on background-color focus indicators.
  if (checkFocus) {
    const prev = document.activeElement;
    let n = 0;
    for (const el of allEls(targetSel)) {
      // count, do not break: the overflow goes into focusSkipped so a capped
      // scan is visible in the report instead of silently partial
      if (n++ >= 1000) continue;
      if (el.disabled || el.closest('svg') || !vis(el)) continue;
      try {
        el.focus({ preventScroll: true });
      } catch {
        continue;
      }
      if (!el.matches(':focus-visible')) continue;
      const cs = getComputedStyle(el);
      const ring = cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0;
      const shadow = cs.boxShadow && cs.boxShadow !== 'none';
      if (!ring && !shadow) {
        out.push({ rule: 'focus-invisible', selector: css(el), text: txt(el), detail: ':focus-visible with outline:none and no replacement' });
      }
    }
    focusSkipped = Math.max(0, n - 1000);
    if (prev && prev.focus) {
      try {
        prev.focus({ preventScroll: true });
      } catch {
        /* page may refuse; nothing to restore visually */
      }
    }
  }
  return { findings: out, focusSkipped, targetSkipped };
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

async function runActions(page, actions) {
  for (const a of actions) {
    if ('wait' in a) await page.waitForTimeout(a.wait);
    else if ('clickText' in a) await page.getByText(a.clickText, { exact: true }).first().click();
    else if ('click' in a) await page.locator(a.click).first().click();
    else if ('fill' in a) await page.locator(a.fill).first().fill(a.text);
    else if ('press' in a) await page.keyboard.press(a.press);
    else if ('waitFor' in a) await page.locator(a.waitFor).first().waitFor({ state: a.state ?? 'visible' });
    else if ('scroll' in a) await page.locator(a.scroll).first().scrollIntoViewIfNeeded();
    else if ('check' in a) await page.locator(a.check).first().check();
    else if ('uncheck' in a) await page.locator(a.uncheck).first().uncheck();
    else if ('hover' in a) await page.locator(a.hover).first().hover();
    else throw new Error(`unknown action ${JSON.stringify(a)}`);
  }
}

// page x viewport x colorScheme x reducedMotion (page.fullPage is part of the
// key: a full-page capture has different dimensions than the viewport one)
function buildVariants(pages, cfg) {
  const variants = [];
  for (const p of pages) {
    for (const vp of p.viewports ?? cfg.viewports) {
      const scheme = p.colorScheme ?? cfg.colorScheme ?? 'light';
      const rm = p.reducedMotion ?? cfg.reducedMotion ?? false;
      variants.push({ page: p, vp, scheme, rm, key: variantKey(p.name, vp, scheme, rm, p.fullPage === true) });
    }
  }
  return variants;
}

// Simple async pool; items are independent page variants.
async function pool(items, n, worker) {
  let i = 0;
  const runners = Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      await worker(items[idx]);
    }
  });
  await Promise.all(runners);
}

let args;
try {
  args = parseArgs(process.argv.slice(2));
  if (args.version) {
    console.log(`wtf-web-ui-audit ${VERSION}`);
    process.exit(0);
  }
  if (args.help) {
    console.log(USAGE);
    process.exit(0);
  }
  if (args.init) {
    const target = path.resolve(args.config ?? 'ui-audit.config.json');
    if (fs.existsSync(target)) {
      console.error(`TOOL ERROR ${ascii(target)} already exists - edit it instead of running --init`);
      process.exit(2);
    }
    let pkg = null;
    try {
      pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
    } catch {
      /* no package.json: scaffold on framework defaults */
    }
    fs.writeFileSync(target, `${JSON.stringify(scaffoldConfig(pkg), null, 2)}\n`);
    console.log(`INIT wrote ${ascii(target)} - start your dev server, then run: wtf-web-ui-audit`);
    process.exit(0);
  }
} catch (e) {
  console.error(`TOOL ERROR ${e.message} (see --help)`);
  process.exit(2);
}

const cliUrl = args.baseUrl ?? args.url;
if (cliUrl !== undefined && !/^https?:\/\//i.test(cliUrl)) {
  console.error(`TOOL ERROR url must start with http:// or https://, got "${ascii(cliUrl)}"`);
  process.exit(2);
}
const cfgPath = path.resolve(args.config ?? 'ui-audit.config.json');
let cfg;
if (fs.existsSync(cfgPath)) {
  try {
    cfg = normalizeConfig(JSON.parse(fs.readFileSync(cfgPath, 'utf8')));
  } catch (e) {
    console.error(`TOOL ERROR ${ascii(e.message)}`);
    process.exit(2);
  }
} else if (args.config) {
  console.error(`TOOL ERROR config not found: ${cfgPath}`);
  process.exit(2);
} else if (cliUrl || /^https?:\/\//i.test(String(args.captureLogin ?? ''))) {
  // zero-config: the URL is the config — one page "home" at "/"
  cfg = normalizeConfig({ baseUrl: cliUrl ?? args.captureLogin, pages: [{ name: 'home', path: '/' }] });
  console.log(cliUrl
    ? 'CONFIG zero-config: auditing "/" as page "home" - run --init for a config file'
    : 'CONFIG zero-config: capturing the login URL - run --init for a config file');
} else {
  console.error(
    `TOOL ERROR no ui-audit.config.json in ${ascii(path.dirname(cfgPath))} and no URL given; ` +
      'try "wtf-web-ui-audit http://localhost:5173" or "wtf-web-ui-audit --init"',
  );
  process.exit(2);
}
const cfgDir = path.dirname(cfgPath);
let failKinds = null;
if (args['fail-on'] !== undefined) {
  try {
    failKinds = parseFailOn(args['fail-on']);
  } catch (e) {
    console.error(`TOOL ERROR ${ascii(e.message)}`);
    process.exit(2);
  }
}
if (args.validate) {
  // config-as-contract check without starting a browser: files the run would
  // later exit-2 on (auth state, file-mode page sources) must exist right here
  const base = cliUrl ?? cfg.baseUrl ?? '';
  const missing = [];
  if (cfg.storageState && !fs.existsSync(path.resolve(cfgDir, cfg.storageState)))
    missing.push(`storageState file not found: ${path.resolve(cfgDir, cfg.storageState)}`);
  if (!base)
    for (const p of cfg.pages) {
      const pf = path.resolve(cfgDir, p.path);
      if (!fs.existsSync(pf)) missing.push(`page "${p.name}" file not found: ${pf}`);
    }
  if (missing.length) {
    for (const m of missing) console.error(`TOOL ERROR ${ascii(m)}`);
    process.exit(2);
  }
  const variantCount = buildVariants(cfg.pages, cfg).length;
  console.log(`VALIDATE ok ${ascii(cfgPath)} - ${cfg.pages.length} page(s), ${variantCount} variant(s); no browser started`);
  process.exit(0);
}
const outDir = path.resolve(cfgDir, args.out ?? cfg.outDir ?? 'ui-audit-report');
const goldenDir = path.resolve(cfgDir, cfg.goldenDir ?? 'goldens');
const baseUrl = cliUrl ?? cfg.baseUrl ?? '';
let crawlMax = 0;
if (args.crawl !== undefined) {
  try {
    crawlMax = parseCrawl(args.crawl);
  } catch (e) {
    console.error(`TOOL ERROR ${ascii(e.message)}`);
    process.exit(2);
  }
  if (!/^https?:\/\//i.test(baseUrl)) {
    console.error('TOOL ERROR --crawl needs an http(s) base url (config baseUrl or the [url] argument) — file:// has no origin to stay within');
    process.exit(2);
  }
}

// absolute audit URL of a page definition (config pages use relative paths,
// crawl-discovered pages carry absolute hrefs — both resolve through this)
const pageUrl = (p) => (baseUrl ? new URL(p.path ?? '/', baseUrl).href : pathToFileURL(path.resolve(cfgDir, p.path)).href);

// Auth: a captured storage state (cookies + localStorage) lets pages behind a login pass the gate.
const authPath = path.resolve(cfgDir, cfg.storageState ?? '.ui-audit-auth.json');

if (args.captureLogin) {
  // open the login page (headed by default: a human logs in), wait for Enter,
  // save the context state; audits pick it up via storageState
  const target = /^https?:\/\//i.test(args.captureLogin) ? args.captureLogin : baseUrl && new URL(args.captureLogin, baseUrl).href;
  if (!target) {
    console.error('TOOL ERROR --capture-login needs a base url (config baseUrl or a full http(s) URL)');
    process.exit(2);
  }
  let capBrowser = null;
  let capCode = 0;
  try {
    // same contract as the audit flow: --serve starts the app and we wait for it
    if (args.serve) {
      server = spawn(String(args.serve), { shell: true, cwd: cfgDir, stdio: 'ignore', windowsHide: true, detached: process.platform !== 'win32' });
      await waitForUrl(new URL(target).origin, server);
    }
    const launched = await launchBrowser({ headless: !!args.headless });
    capBrowser = launched.browser;
    const ctx = await launched.browser.newContext();
    const capPage = await ctx.newPage();
    await capPage.goto(target, { waitUntil: 'load', timeout: 60000 });
    console.log(`AUTH ${launched.name} open at ${ascii(target)} - log in, then press Enter here`);
    // explicit Enter only: 'close' without a line (stdin closed / non-interactive)
    // used to "successfully" save an empty state — that is a tool error now
    const confirmed = await new Promise((ok) => {
      const rl = createInterface({ input: process.stdin });
      let got = false;
      rl.once('line', () => {
        got = true;
        ok(true);
      });
      rl.once('close', () => ok(got));
    });
    if (!confirmed) throw new Error('--capture-login needs Enter on interactive stdin: stdin closed before confirmation, refusing to save an unconfirmed state');
    fs.mkdirSync(path.dirname(authPath), { recursive: true });
    await ctx.storageState({ path: authPath });
    console.log(`AUTH saved ${ascii(authPath)}${cfg.storageState ? '' : ' - set "storageState" in the config to use it'}`);
  } catch (e) {
    console.error(`TOOL ERROR ${ascii(e && e.message ? e.message : e)}`);
    capCode = 2;
  } finally {
    if (capBrowser) await capBrowser.close().catch(() => {});
    killTree(server);
  }
  process.exit(capCode);
}

// Explicit config storageState is mandatory; the default file name is used only
// when it exists, so anonymous audits stay untouched.
if (cfg.storageState && !fs.existsSync(authPath)) {
  console.error(`TOOL ERROR storageState file not found: ${ascii(authPath)} - create it with "wtf-web-ui-audit --capture-login /login"`);
  process.exit(2);
}
const authFile = fs.existsSync(authPath) ? authPath : null;

const only = args.pages ? new Set(String(args.pages).split(',')) : null;
const pages = (cfg.pages ?? []).filter((p) => !only || only.has(p.name));
if (pages.length === 0) {
  console.error('TOOL ERROR no pages selected (check --pages / config pages[])');
  process.exit(2);
}
const baselinePath = path.resolve(cfgDir, cfg.baseline ?? 'ui-audit.baseline.json');
let baselineEntries = null;
if (!args.updateBaseline && fs.existsSync(baselinePath)) {
  try {
    baselineEntries = JSON.parse(fs.readFileSync(baselinePath, 'utf8')).entries ?? {};
  } catch (e) {
    console.error(`TOOL ERROR baseline file unreadable: ${ascii(e.message)}`);
    process.exit(2);
  }
}
fs.mkdirSync(outDir, { recursive: true });
fs.mkdirSync(goldenDir, { recursive: true });
// tracked journal of every deliberate gate loosening (golden re-pin / baseline update)
const journalPath = path.resolve(cfgDir, 'ui-audit.goldens.log');
const appendJournal = (entry) => fs.appendFileSync(journalPath, `${JSON.stringify(entry)}\n`);
const axeTags = cfg.axeTags ?? ['wcag2a', 'wcag2aa', 'wcag22aa'];
const minTapSize = cfg.minTapSize ?? 24;
const minFontSize = cfg.minFontSize ?? 12;
const checkOverlap = cfg.checkOverlap ?? false;
const checkFocus = cfg.checkFocus ?? true;

// (browser/server are declared next to the signal handlers, before any await)
let exitCode = 0;
const report = {
  toolVersion: VERSION,
  generatedAt: new Date().toISOString(),
  baseUrl,
  baseline: baselineEntries ? baselinePath : args.updateBaseline ? baselinePath : null,
  pages: [],
};
// hrefs collected during audit, read between crawl rounds (report.json stays clean)
const linksByPage = new Map();

const sev = (id) => resolveSeverity(cfg.rules, id);

async function runVariant(v) {
  const entry = {
    name: v.key, page: v.page.name, url: '', axe: [], heuristics: [], consoleErrors: [],
    perf: null, diff: { status: 'ok', ratio: 0 }, status: 'ok', error: null, errorShot: false,
    screenshot: false, newFindings: 0, baselineFixed: 0,
  };
  const lines = [];
  const contextErrs = [];
  const reqFail = [];
  const resFail = [];
  let context = null;
  let page = null;
  try {
    context = await browser.newContext({
      viewport: v.vp,
      colorScheme: v.scheme,
      reducedMotion: v.rm ? 'reduce' : 'no-preference',
      deviceScaleFactor: cfg.deviceScaleFactor ?? 1,
      locale: cfg.locale ?? 'en-US',
      timezoneId: 'UTC',
      ...(authFile ? { storageState: authFile } : {}),
    });
    try {
      await context.addInitScript(() => {
        window.__uaLcp = 0;
        window.__uaShifts = [];
        try {
          new PerformanceObserver((l) => {
            for (const e of l.getEntries()) window.__uaLcp = Math.max(window.__uaLcp, e.startTime);
          }).observe({ type: 'largest-contentful-paint', buffered: true });
        } catch {
          /* LCP unsupported: budget check skips it */
        }
        try {
          // keep raw entries, not a sum: some builds flush delivery only when a later
          // shift (the canary) wakes the engine, so real vs canary get split by startTime
          new PerformanceObserver((l) => {
            for (const e of l.getEntries()) if (window.__uaShifts.length < 500) window.__uaShifts.push({ v: e.value, t: e.startTime, i: e.hadRecentInput });
          }).observe({ type: 'layout-shift', buffered: true });
        } catch {
          /* CLS unsupported: budget check skips it */
        }
      });
      page = await context.newPage();
      page.setDefaultTimeout(cfg.actionTimeoutMs ?? 15000);
      // favicon requests are timed racily (arrive before/after close) and a missing
      // favicon is not a UI-quality signal — filtering both paths keeps the gate deterministic
      page.on('console', (m) => {
        if (m.type() !== 'error') return;
        if (/favicon\./i.test(m.location()?.url ?? '')) return;
        const t = m.text();
        // Chromium logs every failed subresource as a generic, URL-less "Failed to
        // load resource" line; the response/requestfailed listeners report the same
        // failure with a URL — keeping both double-counts and merges baseline keys
        if (/^Failed to load resource\b/.test(t)) return;
        if (cfg.ignoreConsoleRe.some((re) => re.test(t))) return;
        contextErrs.push(t);
      });
      page.on('pageerror', (e) => {
        const t = String(e);
        if (!cfg.ignoreConsoleRe.some((re) => re.test(t))) contextErrs.push(t);
      });
      page.on('requestfailed', (r) => {
        const u = r.url();
        if (/favicon\./i.test(u) || cfg.ignoreRequestsRe.some((re) => re.test(u))) return;
        const err = r.failure()?.errorText ?? '';
        // deliberate AbortController cancellations (SPA unmount, page-close teardown)
        // are normal lifecycle, not UI-quality signals
        if (err === 'net::ERR_ABORTED') return;
        reqFail.push(`${u} ${err}`);
      });
      // 4xx/5xx subresources (missing image/font/script) need this listener: Chromium's
      // console line for them is generic and URL-less, so the URL-bearing finding
      // comes from here. Skip only the top-level navigation response (already a
      // bad-status finding); a 404 iframe document is a broken embed and stays visible.
      page.on('response', (r) => {
        const s = r.status();
        if (s < 400) return;
        const u = r.url();
        if ((r.request().resourceType() === 'document' && r.frame() === page.mainFrame()) || /favicon\./i.test(u) || cfg.ignoreRequestsRe.some((re) => re.test(u))) return;
        resFail.push(`${u} -> HTTP ${s}`);
      });
      const url = pageUrl(v.page);
      entry.url = url;
      const resp = await page.goto(url, { waitUntil: 'load' });
      if (resp && resp.status() >= 400) {
        entry.heuristics.push({ rule: 'bad-status', selector: '', text: '', detail: `HTTP ${resp.status()}`, level: sev('bad-status') });
      }
      await runActions(page, v.page.actions ?? []);
      // networkidle where reachable (polling apps never reach it — settleMs covers them)
      await page.waitForLoadState('networkidle', { timeout: cfg.idleTimeoutMs ?? 10000 }).catch(() => {});
      await page.waitForTimeout(cfg.settleMs ?? 300);
      const evMs = cfg.evaluateTimeoutMs ?? 30000;
      if (v.page.fullPage) {
        // Scroll the whole document first: IntersectionObserver-based lazy content
        // (images, sections) only materializes in view — auditing without this pass
        // silently skips everything below the fold. Back to top at the end so
        // bounding boxes match document coordinates for the capture and the masks.
        await withTimeout(
          page.evaluate(async () => {
            const step = Math.max(300, window.innerHeight - 100);
            for (let y = 0; y < document.documentElement.scrollHeight; y += step) {
              window.scrollTo(0, y);
              await new Promise((r) => setTimeout(r, 150));
            }
            window.scrollTo(0, 0);
            await new Promise((r) => setTimeout(r, 150));
          }),
          evMs,
          'lazy-scroll pass',
        );
      }
      await page.addStyleTag({ content: '*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}' });
      await withTimeout(
        page.evaluate(async () => {
          await document.fonts.ready;
          // document.images is light-DOM only: an <img> inside an open shadow root
          // would decode after the golden is captured, baking a loading hole into it
          const imgs = [];
          const walk = (root) => {
            imgs.push(...root.querySelectorAll('img'));
            for (const el of root.querySelectorAll('*')) if (el.shadowRoot) walk(el.shadowRoot);
          };
          walk(document);
          await Promise.all(imgs.filter((i) => !i.complete).map((i) => i.decode().catch(() => {})));
        }),
        evMs,
        'fonts/images',
      );
      await page.addScriptTag({ path: AXE_PATH });
      const axeExclude = v.page.axeExclude ?? [];
      const axeRes = await withTimeout(
        page.evaluate(
          async ({ tags, exclude }) => window.axe.run(exclude.length ? { exclude } : document, { runOnly: { type: 'tag', values: tags } }),
          { tags: axeTags, exclude: axeExclude },
        ),
        evMs,
        'axe.run',
      );
      entry.axe = axeRes.violations.map((v) => ({
        id: v.id,
        impact: v.impact ?? 'unknown',
        helpUrl: v.helpUrl ?? '',
        nodes: v.nodes.map((n) => (Array.isArray(n.target) ? n.target.join(' ') : String(n.target)).slice(0, 120)),
        level: sev(v.id),
      }));
      // axe in every frame too: addScriptTag only reaches the main frame, so widget
      // embeds were the blind spot (an unlabeled input inside an iframe stayed
      // invisible). Gone/restricted frames may throw and are skipped; findings are
      // tagged with the frame url because the CSS target alone is ambiguous there.
      for (const fr of page.frames()) {
        if (fr === page.mainFrame()) continue;
        let fv;
        try {
          await fr.addScriptTag({ path: AXE_PATH });
          fv = await withTimeout(
            fr.evaluate(
              async ({ tags, exclude }) => window.axe.run(exclude.length ? { exclude } : document, { runOnly: { type: 'tag', values: tags } }),
              { tags: axeTags, exclude: axeExclude },
            ),
            evMs,
            `axe.run (${fr.url()})`,
          );
        } catch {
          continue; // about:blank, detached or restricted frames: keep auditing the rest
        }
        for (const viol of fv.violations) {
          entry.axe.push({
            id: viol.id,
            impact: viol.impact ?? 'unknown',
            helpUrl: viol.helpUrl ?? '',
            nodes: viol.nodes.map((n) => `${Array.isArray(n.target) ? n.target.join(' ') : String(n.target)} [iframe ${fr.url()}]`.slice(0, 160)),
            level: sev(viol.id),
          });
        }
      }
      // Tab once so the browser marks keyboard modality: without it
      // :focus-visible never matches after programmatic focus().
      if (checkFocus) await page.keyboard.press('Tab').catch(() => {});
      // audit every frame, not just the main document: iframe content carries real
      // findings too; gone/cross-origin frames may throw and are skipped
      const heur = [];
      let focusSkipped = 0;
      let targetSkipped = 0;
      for (const f of page.frames()) {
        const isMain = f === page.mainFrame();
        let fh;
        try {
          fh = await withTimeout(f.evaluate(collectHeuristics, { minTapSize, minFontSize, checkOverlap, checkFocus }), evMs, `collectHeuristics ${isMain ? '(main)' : `(${f.url()})`}`);
        } catch (e) {
          if (isMain) throw e;
          continue;
        }
        focusSkipped += fh.focusSkipped;
        targetSkipped += fh.targetSkipped;
        if (!isMain) for (const h of fh.findings) h.detail = `${h.detail} [iframe ${f.url()}]`;
        heur.push(...fh.findings);
      }
      if (focusSkipped) entry.focusSkipped = focusSkipped;
      if (targetSkipped) entry.targetSkipped = targetSkipped;
      // clear focus again so no focus ring lands in the golden screenshot
      if (checkFocus) await page.evaluate(() => document.activeElement?.blur?.());
      const perf = await withTimeout(
        page.evaluate(() => {
          const n = performance.getEntriesByType('navigation')[0];
          // null = no entry, 0..n = measurement: a missing metric must never read as
          // an instant 0 ms that passes any budget (same honesty rule as CLS)
          const pos = (x) => (Number.isFinite(x) && x > 0 ? Math.round(x) : null);
          const shifts = (window.__uaShifts ?? []).filter((s) => !s.i);
          const cls = shifts.reduce((a, s) => a + s.v, 0);
          return { lcp: pos(window.__uaLcp ?? 0), ttfb: n ? pos(n.responseStart - (n.requestStart || n.fetchStart)) : null, loadMs: n ? pos(n.loadEventEnd - n.startTime) : null, cls: Number.isFinite(cls) ? Number(cls.toFixed(4)) : 0, seen: (window.__uaShifts ?? []).length > 0 };
        }),
        evMs,
        'perf read',
      );
      // Some Chrome builds flush layout-shift delivery only when a later shift wakes the
      // engine (verified: 158 stable/Windows delivered nothing to any observer). Force a
      // known shift; if the engine still reports nothing, cls is null (unmeasurable) —
      // never a false-green 0. Entries before the canary are the page's real CLS.
      if (perf.cls === 0 && !perf.seen)
        perf.cls = await page.evaluate(async () => {
          if (!document.body) return null;
          const t0 = performance.now();
          const probe = document.createElement('div');
          probe.style.cssText = 'height:240px;width:8px';
          document.body.insertBefore(probe, document.body.firstChild);
          await new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok)));
          await new Promise((ok) => setTimeout(ok, 150));
          probe.remove();
          const s = window.__uaShifts ?? [];
          if (!s.some((e) => e.t >= t0)) return null;
          const real = s.filter((e) => e.t < t0 && !e.i).reduce((a, e) => a + e.v, 0);
          return Number(real.toFixed(4));
        });
      delete perf.seen;
      if (cfg.budget) {
        const unit = (key) => (key === 'cls' ? '' : 'ms');
        for (const [value, key] of [[perf.lcp, 'lcpMs'], [perf.ttfb, 'ttfbMs'], [perf.loadMs, 'loadMs'], [perf.cls, 'cls']]) {
          const b = cfg.budget[key];
          if (b == null) continue;
          if (value == null)
            heur.push({
              rule: 'perf-budget',
              selector: '',
              text: '',
              detail:
                key === 'cls'
                  ? 'cls unmeasurable: the launched browser reported no layout-shift entries even for a forced canary shift'
                  : `${key} unmeasurable: the browser reported no ${key} value - a missing metric must not silently pass its budget`,
            });
          else if (value > b) heur.push({ rule: 'perf-budget', selector: '', text: '', detail: `${key}=${value}${unit(key)} budget=${b}${unit(key)}` });
        }
      }
      entry.perf = perf;
      if (cfg.checkLinks || crawlMax > 0) {
        const hrefs = await page.evaluate(() => [...document.querySelectorAll('a[href]')].map((a) => a.href));
        // crawl keeps the raw hrefs per page name; one round reads them after the pool
        if (crawlMax > 0) linksByPage.set(v.page.name, hrefs);
        if (cfg.checkLinks) {
          // Node-side GETs (no browser, no CORS): same-origin only, so an offline
          // run never touches the internet; SPA hash routes collapse to base and drop out.
          // Cookies from the (possibly authenticated) context ride along, otherwise
          // every protected route reads as 401/fake-login on an auth app.
          const cookieHeader = (await context.cookies()).map((c) => `${c.name}=${c.value}`).join('; ');
          const dead = [];
          await pool(extractLinks(page.url(), hrefs, cfg.maxLinks), 6, async (t) => {
            try {
              const resp = await fetch(t, { signal: AbortSignal.timeout(8000), headers: cookieHeader ? { cookie: cookieHeader } : undefined });
              if (resp.status >= 400) dead.push({ rule: 'broken-link', selector: '', text: '', detail: `${t} -> HTTP ${resp.status}` });
              resp.body?.cancel().catch(() => {});
            } catch (e) {
              dead.push({ rule: 'broken-link', selector: '', text: '', detail: `${t} -> unreachable (${e.name})` });
            }
          });
          heur.push(...dead);
        }
      }
      entry.heuristics.push(...heur.map((x) => ({ ...x, level: sev(x.rule) })));

      // animations:'disabled' also finishes Web Animations API runs, which the
      // addStyleTag CSS above cannot reach (proved red: WAAPI box drifted the golden).
      const shot = await page.screenshot({ type: 'png', animations: 'disabled', caret: 'hide', fullPage: !!v.page.fullPage });
      fs.writeFileSync(path.join(outDir, `${v.key}.current.png`), shot);
      entry.screenshot = true;
      const rects = [];
      for (const sel of v.page.ignore ?? []) for (const loc of await page.locator(sel).all()) rects.push(await loc.boundingBox());
      const goldenPath = path.join(goldenDir, goldenName(v.key, process.platform));
      const cur = PNG.sync.read(shot);
      const hadGolden = fs.existsSync(goldenPath);
      if (!hadGolden || args.update) {
        paintRects(cur, rects);
        const buf = PNG.sync.write(cur);
        writeAtomic(goldenPath, buf);
        entry.diff = { status: hadGolden ? 'updated' : 'created', ratio: 0 };
        // only overwriting an existing golden loosens the gate; creating a first one does not
        if (args.update && hadGolden) appendJournal(journalEntry(new Date(), 'golden', v.key, args.note, sha256(buf)));
      } else {
        const gold = PNG.sync.read(fs.readFileSync(goldenPath));
        if (gold.width !== cur.width || gold.height !== cur.height) {
          entry.diff = { status: 'size-mismatch', ratio: 1 };
          // pixelmatch needs equal sizes; a side-by-side golden|current is the
          // triage image for the resize case (diagnostic only: failure must not
          // mask the gate verdict)
          try {
            const gap = 8;
            const both = new PNG({ width: gold.width + gap + cur.width, height: Math.max(gold.height, cur.height) });
            both.data.fill(255);
            PNG.bitblt(gold, both, 0, 0, gold.width, gold.height, 0, 0);
            PNG.bitblt(cur, both, 0, 0, cur.width, cur.height, gold.width + gap, 0);
            fs.writeFileSync(path.join(outDir, `${v.key}.diff.png`), PNG.sync.write(both));
          } catch {
            /* oversized composite: the size-mismatch status alone still gates */
          }
        } else {
          paintRects(cur, rects);
          paintRects(gold, rects);
          const d = new PNG({ width: cur.width, height: cur.height });
          const n = pixelmatch(cur.data, gold.data, d.data, cur.width, cur.height, { threshold: cfg.diff.pixelThreshold });
          const ratio = n / (cur.width * cur.height);
          entry.diff = { status: ratio > cfg.diff.maxDiffRatio ? 'fail' : 'ok', ratio: Number(ratio.toFixed(5)) };
          if (entry.diff.status === 'fail') fs.writeFileSync(path.join(outDir, `${v.key}.diff.png`), PNG.sync.write(d));
        }
      }
    } catch (e) {
      // a screenshot of the failed state is the only way to triage a broken page from CI;
      // taken here while the context is still open, the outer catch records the error
      if (page) {
        try {
          fs.writeFileSync(path.join(outDir, `${v.key}.error.png`), await page.screenshot({ type: 'png', timeout: 5000 }));
          entry.errorShot = true;
        } catch {
          /* page gone or undrawable: the text error is all we get */
        }
      }
      throw e;
    } finally {
      await context.close().catch(() => {});
    }
  } catch (e) {
    entry.status = 'error';
    entry.error = String(e && e.message ? e.message : e).slice(0, 300);
  }

  // net errors become findings after dedupe
  entry.consoleErrors = [...new Set([...contextErrs, ...reqFail, ...resFail])].map((message) => ({ message, level: sev('net') }));
  const isErr = (f) => f.level === 'error';
  const warnCount = entry.axe.filter((f) => f.level === 'warn').length + entry.heuristics.filter((f) => f.level === 'warn').length + entry.consoleErrors.filter((f) => f.level === 'warn').length;
  entry.offCount = entry.axe.filter((f) => f.level === 'off').length + entry.heuristics.filter((f) => f.level === 'off').length + entry.consoleErrors.filter((f) => f.level === 'off').length;
  // new findings counted per kind (baseline keys are `vkey|kind|rule`; page names
  // are [A-Za-z0-9._-]-checked so the split position is unambiguous).
  // perf-budget lives in the heuristics list but gates as its own 'perf' kind
  const isPerf = (x) => x.rule === 'perf-budget';
  const heurErr = entry.heuristics.filter((x) => isErr(x) && !isPerf(x));
  const perfErr = entry.heuristics.filter((x) => isErr(x) && isPerf(x));
  let newByKind = { axe: entry.axe.filter(isErr).length, heur: heurErr.length, perf: perfErr.length, net: entry.consoleErrors.filter(isErr).length };
  if (baselineEntries) {
    const keys = [
      ...entry.axe.filter(isErr).map((x) => baselineKey(v.key, 'axe', x.id)),
      ...heurErr.map((x) => baselineKey(v.key, 'heur', x.rule)),
      ...perfErr.map((x) => baselineKey(v.key, 'perf', x.rule)),
      ...entry.consoleErrors.filter(isErr).map((x) => baselineKey(v.key, 'net', stabilizeNetKey(x.message))),
    ];
    const applied = applyBaseline(baselineEntries, keys);
    newByKind = { axe: 0, heur: 0, perf: 0, net: 0 };
    for (const k of applied.newFindings) newByKind[k.split('|')[1]]++;
    entry.baselineFixed = applied.fixed;
  }
  // --fail-on picks which kinds actually gate; newFindings reports the gated number
  const kindOn = (k) => !failKinds || failKinds.has(k);
  entry.newFindings = args.updateBaseline ? 0 : ['axe', 'heur', 'perf', 'net'].reduce((n, k) => n + (kindOn(k) ? newByKind[k] : 0), 0);

  // drop 'off' findings from the report: configured away, invisible everywhere
  entry.axe = entry.axe.filter((f) => f.level !== 'off');
  entry.heuristics = entry.heuristics.filter((f) => f.level !== 'off');
  entry.consoleErrors = entry.consoleErrors.filter((f) => f.level !== 'off');

  const diffBad = entry.diff.status === 'fail' || entry.diff.status === 'size-mismatch';
  const fail = (entry.status === 'error' && kindOn('page')) || (diffBad && kindOn('golden')) || entry.newFindings > 0;
  exitCode = exitCode || (fail ? 1 : 0);
  report.pages.push(entry);
  lines.push(
    `PAGE ${v.key} axe=${entry.axe.length} heur=${entry.heuristics.length} net=${entry.consoleErrors.length} warn=${warnCount} new=${entry.newFindings}` +
      (entry.baselineFixed ? ` fixed=${entry.baselineFixed}` : '') +
      ` diff=${entry.diff.status}:${(entry.diff.ratio * 100).toFixed(3)}% status=${entry.status === 'error' ? 'ERROR' : fail ? 'FAIL' : 'PASS'}`,
  );
  if (entry.error) lines.push(`  [error] ${ascii(entry.error)}`);
  for (const x of entry.axe.filter((f) => f.level !== 'warn').slice(0, 10)) lines.push(`  [axe] ${x.id} (${x.impact}) ${ascii(x.nodes.join(' ; '))}`);
  for (const x of entry.heuristics.filter((f) => f.level !== 'warn').slice(0, 10)) lines.push(`  [heur] ${x.rule} ${ascii(x.selector)} "${ascii(x.text)}" ${ascii(x.detail)}`);
  for (const x of entry.consoleErrors.filter((f) => f.level !== 'warn').slice(0, 5)) lines.push(`  [net] ${ascii(x.message)}`);
  console.log(lines.join('\n'));
}

// Auto-detect a browser so a fresh machine works out of the box: installed Chrome ->
// installed Edge -> the playwright-core chromium (`npx playwright-core install chromium`).
// An explicit channel/executablePath skips the chain and fails loud if wrong.
async function launchBrowser({ headless = true } = {}) {
  const opts = {
    headless,
    // deterministic rendering across machines: fixed color profile, grayscale AA,
    // stable fonts, no overlay compositing surprises
    args: cfg.launchArgs ?? ['--force-color-profile=srgb', '--disable-lcd-text', '--hide-scrollbars', '--font-render-hinting=none'],
  };
  if (cfg.channel || cfg.executablePath) {
    const b = await chromium.launch({ ...opts, channel: cfg.channel, executablePath: cfg.executablePath });
    return { browser: b, name: cfg.channel ?? 'custom' };
  }
  const errs = [];
  for (const ch of ['chrome', 'msedge', undefined]) {
    try {
      const b = await chromium.launch({ ...opts, channel: ch });
      return { browser: b, name: ch ?? 'chromium' };
    } catch (e) {
      errs.push(`${ch ?? 'chromium'}: ${ascii(String(e && e.message ? e.message : e)).slice(0, 60)}`);
    }
  }
  throw new Error(
    `no browser found (${errs.join('; ')}) - install Chrome or Edge, run "npx playwright-core install chromium", or set channel/executablePath in the config`,
  );
}

try {
  if (args.serve) {
    if (!baseUrl) throw new Error('--serve requires baseUrl (config, url argument or --base-url)');
    server = spawn(String(args.serve), { shell: true, cwd: cfgDir, stdio: 'ignore', windowsHide: true, detached: process.platform !== 'win32' });
    await waitForUrl(baseUrl, server);
  }
  const launched = await launchBrowser();
  browser = launched.browser;
  console.log(`BROWSER ${launched.name}`);
  if (authFile) console.log(`AUTH ${ascii(path.relative(process.cwd(), authFile) || authFile)}`);
  const conc = args.concurrency !== undefined ? Number(args.concurrency) : cfg.concurrency;
  if (!Number.isInteger(conc) || conc < 1 || conc > 8) {
    console.error('TOOL ERROR --concurrency must be an integer 1..8');
    exitCode = 2;
  } else {
    // BFS rounds over the existing audit path: round N+1 audits the same-origin
    // links round N revealed, until the --crawl budget or a fixed point. Reuses
    // runVariant whole, so discovered pages get goldens/baseline/reports too.
    let roundPages = pages;
    // every configured page URL counts as done, not just the --pages subset:
    // otherwise an unselected config page gets re-crawled under a slug name
    const doneUrls = new Set(cfg.pages.map(pageUrl));
    const takenNames = new Set(cfg.pages.map((p) => p.name));
    let crawlLeft = crawlMax;
    while (roundPages.length) {
      await pool(buildVariants(roundPages, cfg), conc, runVariant);
      if (!crawlLeft) break;
      const hrefs = [];
      for (const p of roundPages) hrefs.push(...(linksByPage.get(p.name) ?? []));
      const found = crawlFrontier(baseUrl, doneUrls, hrefs, crawlLeft);
      if (!found.length) break;
      for (const u of found) doneUrls.add(u);
      const next = found.map((u) => ({ name: crawlName(u, takenNames), path: u }));
      crawlLeft -= found.length;
      console.log(`CRAWL +${next.length} page(s): ${ascii(next.map((p) => p.name).join(','))} (budget left ${crawlLeft})`);
      roundPages = next;
    }
  }
} catch (e) {
  console.error(`TOOL ERROR ${ascii(e && e.message ? e.message : e)}`);
  exitCode = 2;
} finally {
  if (browser) await browser.close().catch(() => {});
  killTree(server);
}

report.pages.sort((a, b) => a.name.localeCompare(b.name));

if (args.updateBaseline) {
  // error-severity only: warn findings pinning the baseline would count as
  // permanently "fixed" while they are still there (the ratchet reads error keys)
  const isError = (x) => x.level === 'error';
  const keys = [];
  for (const p of report.pages) {
    keys.push(...p.axe.filter(isError).map((x) => baselineKey(p.name, 'axe', x.id)));
    keys.push(...p.heuristics.filter(isError).map((x) => baselineKey(p.name, 'heur', x.rule)));
    keys.push(...p.consoleErrors.filter(isError).map((x) => baselineKey(p.name, 'net', stabilizeNetKey(x.message))));
  }
  const baselineJson = JSON.stringify(buildBaseline(keys), null, 2);
  writeAtomic(baselinePath, baselineJson);
  appendJournal(journalEntry(new Date(), 'baseline', null, args.note, sha256(baselineJson)));
  console.log(`BASELINE updated ${Object.keys(buildBaseline(keys).entries).length} entries -> ${ascii(path.relative(process.cwd(), baselinePath) || baselinePath)}`);
}

// machine-readable agent-contract v1 block, additive to the tool-native report
report.contract = buildContract(report, exitCode);
writeAtomic(path.join(outDir, 'report.json'), JSON.stringify(report, null, 2));
writeAtomic(path.join(outDir, 'report.html'), buildHtmlReport(report));
writeAtomic(path.join(outDir, 'report.junit.xml'), buildJUnit(report));
if (process.env.GITHUB_ACTIONS) {
  // SARIF only where it is consumed: the code-scanning tab (local runs keep report.json)
  writeAtomic(path.join(outDir, 'report.sarif.json'), JSON.stringify(buildSarif(report), null, 2));
  const ann = ghLines(report);
  if (ann.length) console.log(ann.join('\n'));
}
if (process.env.GITHUB_STEP_SUMMARY) {
  try {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, buildStepSummary(report.contract));
  } catch (e) {
    // a summary write must never flip the gate verdict; make the failure visible instead
    console.error(`STEP SUMMARY write failed (verdict unaffected): ${ascii(e.message)}`);
  }
}
const sum = (k) => report.pages.reduce((a, p) => a + p[k].length, 0);
const diffs = report.pages.filter((p) => p.diff.status === 'fail' || p.diff.status === 'size-mismatch').length;
const news = report.pages.reduce((a, p) => a + p.newFindings, 0);
const errs = report.pages.filter((p) => p.status === 'error').length;
console.log(`TOTAL pages=${report.pages.length} axe=${sum('axe')} heur=${sum('heuristics')} net=${sum('consoleErrors')} new=${news} diff-fail=${diffs} page-errors=${errs} exit=${exitCode}`);
process.exit(exitCode);

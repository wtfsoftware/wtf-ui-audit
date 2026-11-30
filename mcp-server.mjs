#!/usr/bin/env node
// wtf-web-ui-audit MCP server: stdio newline-delimited JSON-RPC transport around the
// pure dispatcher in lib.mjs (mcpHandle). Tools spawn this tool's own index.mjs,
// so the CLI stays the single source of truth. Start with `wtf-web-ui-audit-mcp`.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { mcpHandle } from './lib.mjs';

const VERSION = JSON.parse(fs.readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version;
const INDEX = fileURLToPath(new URL('./index.mjs', import.meta.url));
const TIMEOUT_MS = Number(process.env.WEB_UI_AUDIT_MCP_TIMEOUT_MS) || 10 * 60 * 1000;

// A plain child.kill only reaps index.mjs: its --serve tree (shell:true children
// on Windows, the detached group on POSIX) survives holding the port, and the
// next run fails on a busy port. SIGKILL skips the child's finally/SIGINT
// handlers, so the tree must be killed from here.
function killTree(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F']);
  } else {
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {
      /* group already gone */
    }
  }
}

function runCli(argv, hooks = {}) {
  return new Promise((resolve, reject) => {
    // detached (POSIX): index.mjs leads a process group so its server/browser
    // grandchildren are inside the group kill above; Windows needs no group.
    const child = spawn(process.execPath, [INDEX, ...argv], {
      cwd: process.cwd(),
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      detached: process.platform !== 'win32',
    });
    hooks.onChild?.(child);
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => {
      stdout += d;
      hooks.onStdout?.(d);
    });
    child.stderr.on('data', (d) => (stderr += d));
    let timedOut = false;
    // an audit of a crawl run can legitimately take many minutes; a wedged
    // child must not park the server forever (WEB_UI_AUDIT_MCP_TIMEOUT_MS overrides)
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
    }, TIMEOUT_MS);
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ stdout, stderr: timedOut ? `${stderr}\nMCP timeout after ${TIMEOUT_MS}ms: killed the process tree` : stderr, code: code ?? -1 });
    });
  });
}

const send = (obj) => process.stdout.write(`${JSON.stringify(obj)}\n`);

// Tool calls serialize: two audits racing each other fight over one --serve
// port (the loser dies on EADDRINUSE) and interleave writes into the same
// outDir. Lightweight requests (initialize, ping, tools/list) never touch the
// queue and answer immediately even while an audit runs.
let queue = Promise.resolve();
const serialize = (fn) => {
  const run = queue.then(fn);
  queue = run.then(
    () => {},
    () => {},
  );
  return run;
};
// JSON-RPC id -> running child, so notifications/cancelled can reap it;
// ids cancelled while still queued are killed the moment their child spawns.
const inflight = new Map();
const cancelled = new Set();

function makeRunCli(msg) {
  const token = msg?.params?._meta?.progressToken;
  let chunks = 0;
  return (argv) =>
    serialize(async () => {
      if (cancelled.delete(msg.id)) throw new Error('request cancelled before it started');
      return runCli(argv, {
        onChild: (child) => {
          inflight.set(msg.id, child);
          if (cancelled.delete(msg.id)) killTree(child);
        },
        // MCP progress notifications: chunk count while the audit runs, so a
        // client with a short request timeout can watch liveness instead of guessing
        onStdout: token
          ? () => send({ jsonrpc: '2.0', method: 'notifications/progress', params: { progressToken: token, progress: ++chunks } })
          : undefined,
      });
    }).finally(() => {
      inflight.delete(msg.id);
      cancelled.delete(msg.id);
    });
}

createInterface({ input: process.stdin }).on('line', async (line) => {
  if (!line.trim()) return;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error: not JSON' } });
    return;
  }
  if (msg && msg.method === 'notifications/cancelled') {
    const rid = msg?.params?.requestId;
    const child = inflight.get(rid);
    if (child) killTree(child);
    else cancelled.add(rid);
    return;
  }
  try {
    const res = await mcpHandle(msg, { version: VERSION, runCli: makeRunCli(msg) });
    if (res) send(res);
  } catch (e) {
    send({ jsonrpc: '2.0', id: msg?.id ?? null, error: { code: -32603, message: String((e && e.message) || e) } });
  }
});

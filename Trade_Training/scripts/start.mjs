import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const app = fileURLToPath(new URL('../', import.meta.url));
const python =
  process.env.MARKET_PYTHON ??
  path.resolve(
    app,
    '../market-data/.venv',
    process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python',
  );
const children = new Set();
let closing = false;
function finish(code) {
  if (closing) return;
  closing = true;
  for (const child of children) child.kill();
  process.exitCode = code;
}
function child(command, args) {
  const running = spawn(command, args, { cwd: app, stdio: 'inherit', windowsHide: true });
  children.add(running);
  running.on('error', (err) => {
    console.error(err.message);
    finish(1);
  });
  running.on('exit', (code) => {
    children.delete(running);
    if (!closing) finish(code ?? 1);
  });
}
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => finish(0));
let existing = false;
try {
  const r = await fetch('http://127.0.0.1:8765/api/instruments', { signal: AbortSignal.timeout(2000) });
  existing = r.ok && Array.isArray((await r.json()).instruments);
} catch {
  /* An initial local start has no running API. */
}
if (!existing) {
  if (!existsSync(python)) {
    console.error('Set MARKET_PYTHON to the existing market-data Python environment.');
    process.exit(1);
  }
  child(python, ['scripts/local_api.py']);
  let ready = false;
  for (let i = 0; i < 90 && !closing; i++) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    try {
      const r = await fetch('http://127.0.0.1:8765/api/instruments', { signal: AbortSignal.timeout(1200) });
      if (r.ok && Array.isArray((await r.json()).instruments)) {
        ready = true;
        break;
      }
    } catch {
      /* Wait until the read-only catalog is ready. */
    }
  }
  if (!ready) {
    console.error('Local catalog did not become ready.');
    finish(1);
  }
}
if (!closing)
  child(process.execPath, [
    'node_modules/vite/bin/vite.js',
    '--host',
    '127.0.0.1',
    '--port',
    '5173',
    '--strictPort',
  ]);

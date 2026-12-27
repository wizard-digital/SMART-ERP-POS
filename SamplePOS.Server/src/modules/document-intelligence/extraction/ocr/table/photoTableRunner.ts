/**
 * Runs photo table extraction on a worker thread so the API stays responsive. One persistent
 * worker (OpenCV and the OCR model load once), one job at a time, a hard timeout, and an idle
 * shutdown. Results are cached by version and content hash, in memory and on disk, so re-processing
 * the same photo (retry, duplicate upload, restart) does not run OCR again.
 */
import { createHash } from 'crypto';
import { promises as fs } from 'fs';
import os from 'os';
import path, { extname } from 'path';
import { fileURLToPath } from 'url';
import { Worker } from 'worker_threads';
import { PHOTO_TABLE_VERSION, type PhotoTableOutcome } from './photoTable.js';
import { checkExtractionCancelled, ExtractionCancelledError, hasExtractionContext } from '../../extractionContext.js';

// Dense, degraded scans can take over two minutes per page; timing out drops the page to the text parser.
const JOB_TIMEOUT_MS = Number(process.env.DOCINT_PHOTO_TABLE_TIMEOUT_MS) || 600_000;
const IDLE_SHUTDOWN_MS = 10 * 60_000;
const CACHE_SIZE = 8;
const DISK_CACHE_MAX = 200;

/** `DOCINT_PHOTO_CACHE_DIR=off` disables the disk cache. */
function diskCacheDir(): string | null {
  const v = process.env.DOCINT_PHOTO_CACHE_DIR;
  if (v && ['off', '0', 'false', 'no'].includes(v.toLowerCase())) return null;
  return v || path.join(os.tmpdir(), 'samplepos-docint-photo-table');
}

const cacheFile = (dir: string, key: string) => path.join(dir, `${key.replace(/[^A-Za-z0-9._-]/g, '_')}.json`);

async function diskGet(key: string): Promise<PhotoTableOutcome | null> {
  const dir = diskCacheDir();
  if (!dir) return null;
  try {
    const file = cacheFile(dir, key);
    const out = JSON.parse(await fs.readFile(file, 'utf8')) as PhotoTableOutcome;
    if (!out.ok || out.version !== PHOTO_TABLE_VERSION) return null;
    const now = new Date();
    await fs.utimes(file, now, now).catch(() => undefined);
    return out;
  } catch {
    return null;
  }
}

async function diskPut(key: string, out: PhotoTableOutcome): Promise<void> {
  const dir = diskCacheDir();
  if (!dir) return;
  try {
    await fs.mkdir(dir, { recursive: true });
    const file = cacheFile(dir, key);
    const tmp = `${file}.${process.pid}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(out));
    await fs.rename(tmp, file);
    const names = (await fs.readdir(dir)).filter((n) => n.endsWith('.json'));
    if (names.length > DISK_CACHE_MAX) {
      const aged = await Promise.all(names.map(async (n) => ({ n, t: (await fs.stat(path.join(dir, n))).mtimeMs })));
      aged.sort((a, b) => a.t - b.t);
      for (const { n } of aged.slice(0, names.length - DISK_CACHE_MAX)) await fs.unlink(path.join(dir, n)).catch(() => undefined);
    }
  } catch {
    /* a cache that cannot be written only costs a re-run */
  }
}

let worker: Worker | null = null;
let nextId = 1;
let idleTimer: NodeJS.Timeout | null = null;
let queue: Promise<unknown> = Promise.resolve();
const pending = new Map<number, (out: PhotoTableOutcome) => void>();
const cache = new Map<string, PhotoTableOutcome>();

const failure = (reason: string): PhotoTableOutcome => ({ ok: false, version: PHOTO_TABLE_VERSION, reason, ms: 0 });

/**
 * The build runs plain .js. Source runs under tsx, whose loader is registered per thread, so a .ts
 * worker first registers it and then imports the entry.
 */
function startWorker(): Worker {
  const ext = extname(fileURLToPath(import.meta.url));
  const url = new URL(`./photoTableWorker${ext}`, import.meta.url);
  if (ext !== '.ts') return new Worker(url);
  const boot = `import('tsx/esm/api').then((m) => { m.register(); return import(${JSON.stringify(url.href)}); });`;
  return new Worker(boot, { eval: true });
}

function settleAll(reason: string) {
  for (const [id, resolve] of pending) {
    pending.delete(id);
    resolve(failure(reason));
  }
}

function stopWorker(): Promise<void> {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = null;
  const w = worker;
  worker = null;
  return w ? w.terminate().then(() => undefined, () => undefined) : Promise.resolve();
}

function getWorker(): Worker {
  if (worker) return worker;
  const w = startWorker();
  w.on('message', (msg: { id: number; out: PhotoTableOutcome }) => {
    const resolve = pending.get(msg.id);
    pending.delete(msg.id);
    resolve?.(msg.out);
  });
  // A worker stopped after a timeout exits later; its exit must not fail the next page's job.
  w.on('error', (err) => {
    if (worker !== w) return;
    worker = null;
    settleAll(`photo table worker failed: ${err.message}`);
  });
  w.on('exit', (code) => {
    if (worker !== w) return;
    worker = null;
    settleAll(`photo table worker exited (${code})`);
  });
  worker = w;
  return w;
}

function runJob(buffer: Buffer): Promise<PhotoTableOutcome> {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = null;
  let w: Worker;
  try {
    w = getWorker();
  } catch (err) {
    return Promise.resolve(failure(`photo table worker could not start: ${err instanceof Error ? err.message : String(err)}`));
  }
  w.ref();
  const id = nextId++;
  return new Promise<PhotoTableOutcome>((resolve) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      void stopWorker().then(() =>
        resolve(failure(`photo table extraction timed out after ${Math.round(JOB_TIMEOUT_MS / 1000)}s`)),
      );
    }, JOB_TIMEOUT_MS);
    pending.set(id, (out) => {
      clearTimeout(timer);
      resolve(out);
    });
    w.postMessage({ id, buffer: new Uint8Array(buffer) });
  }).finally(() => {
    if (worker && pending.size === 0) {
      worker.unref();
      idleTimer = setTimeout(stopWorker, IDLE_SHUTDOWN_MS);
      idleTimer.unref();
    }
  });
}

/** Stop a cancelled photo's worker so the next document does not wait for an unused result. */
async function runCancellableJob(buffer: Buffer): Promise<PhotoTableOutcome> {
  if (!hasExtractionContext()) return runJob(buffer);
  await checkExtractionCancelled();
  let finished = false;
  let cancelled = false;
  let stopping: Promise<void> | null = null;
  const job = runJob(buffer);
  const active = worker;
  void job.then(() => { finished = true; }, () => { finished = true; });
  let timer: NodeJS.Timeout | undefined;
  let checking = false;
  timer = setInterval(() => {
    if (finished || checking || cancelled) return;
    checking = true;
    void checkExtractionCancelled()
      .catch(async (err) => {
        if (!(err instanceof ExtractionCancelledError) || finished) return;
        cancelled = true;
        if (active && worker === active) {
          stopping = stopWorker();
          settleAll('photo table extraction cancelled');
          await stopping;
        }
      })
      .finally(() => { checking = false; });
  }, 1000);
  timer.unref();
  try {
    const out = await job;
    if (stopping) await stopping;
    if (cancelled) throw new ExtractionCancelledError();
    await checkExtractionCancelled();
    return out;
  } finally {
    clearInterval(timer);
  }
}

export function runPhotoTable(buffer: Buffer): Promise<PhotoTableOutcome> {
  const key = `${PHOTO_TABLE_VERSION}:${createHash('sha256').update(buffer).digest('hex')}`;
  const hit = cache.get(key);
  if (hit) {
    cache.delete(key);
    cache.set(key, hit);
    return Promise.resolve(hit);
  }
  const remember = (out: PhotoTableOutcome) => {
    cache.set(key, out);
    while (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value!);
  };
  const run = queue.then(async () => {
    await checkExtractionCancelled();
    const stored = await diskGet(key);
    if (stored) return { out: stored, fromDisk: true };
    return { out: await runCancellableJob(buffer), fromDisk: false };
  });
  queue = run.catch(() => undefined);
  return run.then(async ({ out, fromDisk }) => {
    if (out.ok) {
      remember(out);
      if (!fromDisk) await diskPut(key, out);
    }
    return out;
  });
}

/** For tests and shutdown hooks. */
export function shutdownPhotoTableWorker(): void {
  stopWorker();
  settleAll('photo table worker shut down');
  cache.clear();
}

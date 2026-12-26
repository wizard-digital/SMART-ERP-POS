/**
 * OpenCV (WebAssembly build) loaded once per process. Pure WASM — no native build, runs on Alpine.
 * Mats are WASM heap memory: every caller must delete() what it creates.
 */
import { createRequire } from 'module';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type CV = any;

const require = createRequire(import.meta.url);
// The Emscripten module is a thenable that resolves to itself, so any promise resolved with it never
// settles. Strip `then` once the runtime is up so the module can travel through async code.
let ready: Promise<{ cv: CV }> | null = null;

function settled(mod: CV): { cv: CV } {
  delete mod.then;
  if (typeof mod.then === 'function') mod.then = undefined;
  return { cv: mod };
}

export async function opencv(): Promise<CV> {
  if (!ready) {
    ready = new Promise<{ cv: CV }>((resolve, reject) => {
      try {
        const mod = require('@techstark/opencv-js') as CV;
        if (mod.Mat) {
          resolve(settled(mod));
          return;
        }
        mod.onRuntimeInitialized = () => resolve(settled(mod));
      } catch (err) {
        ready = null;
        reject(err);
      }
    });
  }
  return (await ready).cv;
}

/** Runs `fn` and deletes every Mat registered with `keep` afterwards, even on error. */
export async function withMats<T>(fn: (cv: CV, track: <M extends { delete(): void }>(m: M) => M) => T | Promise<T>): Promise<T> {
  const cv = await opencv();
  const owned: Array<{ delete(): void }> = [];
  const track = <M extends { delete(): void }>(m: M): M => {
    owned.push(m);
    return m;
  };
  try {
    return await fn(cv, track);
  } finally {
    for (const m of owned.reverse()) {
      try {
        m.delete();
      } catch {
        /* already freed */
      }
    }
  }
}

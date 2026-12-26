import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { EventEmitter } from 'events';

process.env.DOCINT_PHOTO_TABLE_TIMEOUT_MS = '1000';
process.env.DOCINT_PHOTO_CACHE_DIR = 'off';

class FakeWorker extends EventEmitter {
  static all: FakeWorker[] = [];
  terminated = false;
  constructor() {
    super();
    FakeWorker.all.push(this);
  }
  ref() {}
  unref() {}
  postMessage(msg: { id: number; buffer: Uint8Array }) {
    const mode = Buffer.from(msg.buffer).toString();
    if (mode === 'hang') return;
    if (mode === 'crash') {
      setImmediate(() => this.emit('exit', 1));
      return;
    }
    setImmediate(() => this.emit('message', { id: msg.id, out: { ok: true, version: 'photo-table-5', marker: mode } }));
  }
  terminate() {
    this.terminated = true;
    return new Promise<number>((resolve) => {
      setTimeout(() => {
        this.emit('exit', 1);
        resolve(1);
      }, 20);
    });
  }
}

jest.unstable_mockModule('worker_threads', () => ({ Worker: FakeWorker }));
const { runPhotoTable, shutdownPhotoTableWorker } = await import('./photoTableRunner.js');

afterEach(() => {
  shutdownPhotoTableWorker();
  FakeWorker.all = [];
});

describe('photo table worker', () => {
  it('a timed-out page does not fail the next page, and the next page starts a new worker', async () => {
    const first = runPhotoTable(Buffer.from('hang'));
    const second = runPhotoTable(Buffer.from('second page'));
    const a = await first;
    const b = await second;
    expect(a).toMatchObject({ ok: false });
    expect(!a.ok && a.reason).toMatch(/timed out/);
    expect(b).toMatchObject({ ok: true, marker: 'second page' });
    expect(FakeWorker.all).toHaveLength(2);
    expect(FakeWorker.all[0]!.terminated).toBe(true);
    expect(FakeWorker.all[1]!.terminated).toBe(false);
  });

  it('ignores a late exit from a worker that was already stopped', async () => {
    const first = await runPhotoTable(Buffer.from('first'));
    expect(first.ok).toBe(true);
    const old = FakeWorker.all[0]!;
    shutdownPhotoTableWorker();
    const next = runPhotoTable(Buffer.from('next'));
    await new Promise((r) => setImmediate(r));
    old.emit('exit', 1);
    expect(await next).toMatchObject({ ok: true, marker: 'next' });
  });

  it('reports a crash of the active worker and recovers on the following page', async () => {
    const crashed = await runPhotoTable(Buffer.from('crash'));
    expect(crashed).toMatchObject({ ok: false, reason: 'photo table worker exited (1)' });
    expect(await runPhotoTable(Buffer.from('after crash'))).toMatchObject({ ok: true, marker: 'after crash' });
  });
});

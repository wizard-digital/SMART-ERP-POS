/**
 * PROOF: tenant config tab-resume refetch runs through the session resume coordinator
 * (INVARIANT_SESSION_RESUME_INTEGRITY_v1 — single visibility listener).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

vi.mock('../lib/authStateMachine', () => ({ getAuthState: () => 'AUTHENTICATED' }));
vi.mock('../hooks/useTokenRefresh', () => ({
  getRefreshToken: () => null,
  isTokenExpired: () => false,
  willExpireInNext: () => false,
  refreshAccessTokenDeduped: async () => undefined,
}));

const here = dirname(fileURLToPath(import.meta.url));

class FakeDocument extends EventTarget {
  visibilityState: 'visible' | 'hidden' = 'visible';
  listenerCount = 0;
  addEventListener(...args: Parameters<EventTarget['addEventListener']>) {
    if (args[0] === 'visibilitychange') this.listenerCount += 1;
    super.addEventListener(...args);
  }
  removeEventListener(...args: Parameters<EventTarget['removeEventListener']>) {
    if (args[0] === 'visibilitychange') this.listenerCount -= 1;
    super.removeEventListener(...args);
  }
}

describe('PROOF tenant config resume via coordinator', () => {
  let doc: FakeDocument;

  beforeEach(() => {
    vi.useFakeTimers();
    doc = new FakeDocument();
    Object.defineProperty(globalThis, 'document', { value: doc, configurable: true });
  });

  afterEach(async () => {
    const { resetSessionResumeCoordinatorForTests } = await import('../lib/sessionResumeCoordinator');
    resetSessionResumeCoordinatorForTests();
    vi.useRealTimers();
  });

  it('fires a registered after-callback once per visible transition; stops after unregister', async () => {
    const { registerSessionResume } = await import('../lib/sessionResumeCoordinator');
    const refetch = vi.fn();
    const unregister = registerSessionResume(refetch, { phase: 'after' });
    const unregister2 = registerSessionResume(() => undefined, { phase: 'after' });
    expect(doc.listenerCount).toBe(1);

    doc.visibilityState = 'hidden';
    doc.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(500);
    expect(refetch).toHaveBeenCalledTimes(0);

    doc.visibilityState = 'visible';
    doc.dispatchEvent(new Event('visibilitychange'));
    doc.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(500);
    expect(refetch).toHaveBeenCalledTimes(1);

    unregister();
    doc.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(500);
    expect(refetch).toHaveBeenCalledTimes(1);
    unregister2();
  });

  it('TenantContext registers its resume refetch with the coordinator and unregisters on cleanup', () => {
    const src = readFileSync(resolve(here, '../contexts/TenantContext.tsx'), 'utf8');
    expect(src).not.toMatch(/addEventListener\(\s*['"]visibilitychange['"]/);
    expect(src).toMatch(
      /const unregisterResume = registerSessionResume\(handleResume, \{ phase: 'after' \}\);/,
    );
    const cleanup = src.slice(src.indexOf('const unregisterResume'));
    expect(cleanup).toMatch(/return \(\) => \{[\s\S]*?unregisterResume\(\);/);
    const handler = src.slice(src.indexOf('const handleResume'), src.indexOf('const unregisterResume'));
    expect(handler).toMatch(/age > VISIBILITY_STALE_MS/);
    expect(handler).toMatch(/void fetchConfig\(\)/);
  });
});

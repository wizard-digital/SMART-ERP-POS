import { describe, expect, it } from '@jest/globals';
import { localOcr } from './localOcr.js';

describe('localOcr facade', () => {
  it('never sends data externally', () => {
    expect(localOcr.sendsDataExternally).toBe(false);
  });

  it('can be forced off with DOCINT_OCR_ENABLED=0', async () => {
    const prev = process.env.DOCINT_OCR_ENABLED;
    process.env.DOCINT_OCR_ENABLED = '0';
    try {
      expect(await localOcr.isAvailable()).toBe(false);
      const rec = await localOcr.recognize(Buffer.from([0xff, 0xd8, 0xff]), 'image/jpeg');
      expect(rec.text).toBe('');
      expect(rec.warnings.join(' ')).toMatch(/disabled/i);
    } finally {
      if (prev == null) delete process.env.DOCINT_OCR_ENABLED;
      else process.env.DOCINT_OCR_ENABLED = prev;
    }
  });
});

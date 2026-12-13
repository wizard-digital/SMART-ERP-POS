import { describe, expect, it } from '@jest/globals';
import { tesseractCliOcr } from './tesseractCliOcr.js';

describe('tesseractCliOcr policy', () => {
  it('does not send data externally', () => {
    expect(tesseractCliOcr.sendsDataExternally).toBe(false);
  });

  it('is unavailable unless DOCINT_OCR_ENABLED is set', async () => {
    const prev = process.env.DOCINT_OCR_ENABLED;
    delete process.env.DOCINT_OCR_ENABLED;
    const on = await tesseractCliOcr.isAvailable();
    expect(on).toBe(false);
    const rec = await tesseractCliOcr.recognize(Buffer.from('x'), 'image/jpeg');
    expect(rec.text).toBe('');
    expect(rec.warnings.join(' ')).toMatch(/OCR is not active/i);
    if (prev != null) process.env.DOCINT_OCR_ENABLED = prev;
  });
});

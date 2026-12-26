import { describe, expect, it } from '@jest/globals';
import { batchFromText, expiryFromText, resolveBatch, resolveExpiry, resolveUnit } from './itemAttributes.js';

const r = (text: string, source: string, confidence = 90) => ({ text, source, confidence });

describe('expiryFromText', () => {
  it('reads printed day-month-year expiries, including digits read in place of month letters', () => {
    expect(expiryFromText('31-Jul-28')?.iso).toBe('2028-07-31');
    expect(expiryFromText('31-0ct-28')?.iso).toBe('2028-10-31');
    expect(expiryFromText('Expiry: 30-May-27')?.iso).toBe('2027-05-30');
    expect(expiryFromText('30-Mey-28')?.iso).toBe('2028-05-30');
  });

  it('never completes a date it could not read', () => {
    expect(expiryFromText('31-Ai-28')?.iso ?? null).toBeNull();
    expect(expiryFromText('primes')).toBeNull();
    // Not a calendar day.
    expect(expiryFromText('30-Feb-28')?.iso ?? null).toBeNull();
    // "Ju" alone is June or July: not guessed.
    expect(expiryFromText('30-Ju-28')?.iso ?? null).toBeNull();
  });

  it('numeric dates: a day over 12 settles the order; otherwise the date is kept open, not guessed', () => {
    expect(expiryFromText('exp 31/07/2029')).toEqual({ iso: '2029-07-31', original: '31/07/2029', ambiguous: false });
    expect(expiryFromText('exp 01/12/2029')).toEqual({ iso: null, original: '01/12/2029', ambiguous: true });
    expect(expiryFromText('exp 32/13/2029')).toMatchObject({ iso: null, ambiguous: false });
  });
});

describe('open (day/month) expiries', () => {
  it('agreement is on the printed text; the date stays open for the document order to settle', () => {
    expect(resolveExpiry([r('exp 01/12/2029', 'page-psm11'), r('exp 01/12/2029', 'cell-enhanced')])).toMatchObject({
      iso: null,
      original: '01/12/2029',
      ambiguous: true,
      agreed: true,
    });
    expect(resolveExpiry([r('exp 01/12/2029', 'page-psm11'), r('exp 07/12/2029', 'cell-enhanced')])).toMatchObject({ ambiguous: true, agreed: false });
    // A reading that settles the date outranks open readings of it.
    expect(resolveExpiry([r('exp 01/12/2029', 'page-psm11'), r('exp 31/12/2029', 'cell-enhanced')])).toMatchObject({ iso: '2029-12-31', ambiguous: false, agreed: false });
  });
});

describe('item attributes are settled only on agreement', () => {
  it('takes the batch code after the label', () => {
    expect(batchFromText(': METY0152')).toBe('METY0152');
    expect(batchFromText('   ')).toBeNull();
  });

  it('agrees when two sources read the same value with confidence', () => {
    const b = resolveBatch([r('A835', 'page-psm11'), r('A835', 'cell-enhanced')]);
    expect(b).toMatchObject({ value: 'A835', agreed: true });
  });

  it('does not agree on a single source, a dissenting read, or low confidence', () => {
    expect(resolveBatch([r('A835', 'page-psm11')]).agreed).toBe(false);
    expect(resolveBatch([r('A835', 'page-psm11'), r('A835', 'cell-enhanced'), r('A836', 'page-psm6')]).agreed).toBe(false);
    // A blurred code read the same wrong way twice at low confidence is not settled.
    expect(resolveBatch([r('1061838', 'page-psm11', 40), r('1061838', 'cell-enhanced', 55)]).agreed).toBe(false);
  });

  it('expiry agreement is on the date, not the spelling', () => {
    const e = resolveExpiry([r('31-Oct-28', 'page-psm11'), r('31-0ct-28', 'cell-enhanced')]);
    expect(e).toMatchObject({ iso: '2028-10-31', agreed: true });
    expect(resolveExpiry([r('31-Ai-28', 'page-psm11')])).toMatchObject({ iso: null, agreed: false });
  });

  it('reads short unit codes and ignores noise', () => {
    expect(resolveUnit([r('PA', 'page-psm11'), r('PA', 'cell-enhanced')])).toMatchObject({ value: 'PA', agreed: true });
    expect(resolveUnit([r('PA', 'page-psm11'), r('FA', 'cell-enhanced')]).agreed).toBe(false);
    expect(resolveUnit([r('iPad', 'page-psm11')]).value).toBeNull();
  });

  it('reads printed unit words from a unit column', () => {
    expect(resolveUnit([r('Packet', 'page-psm11'), r('Packet', 'page-psm6')])).toMatchObject({ value: 'PACKET', agreed: true });
    expect(resolveUnit([r('Ampoule', 'page-psm11'), r('Ampoule', 'cell-enhanced')]).value).toBe('AMPOULE');
    expect(resolveUnit([r('PacKet', 'page-psm11')]).value).toBeNull();
    expect(resolveUnit([r('packet', 'page-psm11')]).value).toBeNull();
  });
});

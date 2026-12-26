/**
 * OCR text → numeric readings. A reading keeps its source text; when the text is ambiguous (a lost
 * decimal point) every plausible value is returned and the row's business check decides.
 */

export type NumericRead = {
  value: number;
  /** OCR text exactly as recognised. */
  text: string;
  /** 0–100, from the OCR engine. */
  confidence: number;
  /** Which image variant / pass produced it. */
  source: string;
  /** True when this value is a secondary interpretation of the same text. */
  alternate?: boolean;
  /** Where the text was read, in prepared-page pixels. */
  box?: { x0: number; y0: number; x1: number; y1: number };
};

const MONEY_DECIMALS = /[.,]\d{2}$/;

/** Money text such as "16.000.00", "1,900.00", "2000.00", "200000" (decimal point lost). */
export function moneyValues(text: string): Array<{ value: number; alternate: boolean }> {
  const t = text.replace(/[^\d.,]/g, '');
  const digits = t.replace(/[.,]/g, '');
  // A printed price has at least three digits ("6.00", "500"); shorter is a stray mark.
  if (digits.length < 3 || digits.length > 12) return [];
  const n = Number(digits);
  if (MONEY_DECIMALS.test(t)) return [{ value: n / 100, alternate: false }];
  if (/[.,]\d$/.test(t)) return [{ value: n / 10, alternate: false }];
  if (digits.length >= 3 && digits.endsWith('00')) {
    return [
      { value: n / 100, alternate: false },
      { value: n, alternate: true },
    ];
  }
  return [{ value: n, alternate: false }];
}

/** Quantity text: "5", "10", "2.00", "1.5". */
export function quantityValues(text: string): Array<{ value: number; alternate: boolean }> {
  const t = text.replace(/[^\d.,]/g, '').replace(/,/g, '.');
  if (!/\d/.test(t)) return [];
  if (MONEY_DECIMALS.test(t)) {
    const v = Number(t.replace(/\.(?=.*\.)/g, ''));
    return Number.isFinite(v) && v > 0 ? [{ value: v, alternate: false }] : [];
  }
  const digits = t.replace(/\./g, '');
  if (digits.length > 5) return [];
  const v = Number(digits);
  return v > 0 ? [{ value: v, alternate: false }] : [];
}

export function toReads(
  text: string,
  confidence: number,
  source: string,
  kind: 'money' | 'quantity',
  box?: NumericRead['box'],
): NumericRead[] {
  const values = kind === 'money' ? moneyValues(text) : quantityValues(text);
  return values.map((v) => ({
    value: v.value,
    text,
    confidence,
    source,
    alternate: v.alternate || undefined,
    ...(box ? { box } : {}),
  }));
}

/** Digit strings of two amounts differ by one substitution, insertion or deletion. */
export function oneDigitEditApart(a: number, b: number): boolean {
  const x = String(Math.round(a * 100));
  const y = String(Math.round(b * 100));
  if (x === y) return false;
  if (x.length === y.length) {
    let diff = 0;
    for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) diff++;
    return diff === 1;
  }
  const [s, l] = x.length < y.length ? [x, y] : [y, x];
  if (l.length - s.length !== 1) return false;
  for (let i = 0; i < l.length; i++) {
    if (l.slice(0, i) + l.slice(i + 1) === s) return true;
  }
  return false;
}

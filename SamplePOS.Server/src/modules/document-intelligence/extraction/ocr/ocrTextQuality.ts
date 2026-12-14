/**
 * Score OCR text for invoice usefulness — pick best PSM/preprocess pass.
 * Does not invent content.
 */
export function scoreOcrInvoiceText(text: string): number {
  const t = text || '';
  if (!t.trim()) return 0;
  let score = Math.min(40, Math.floor(t.length / 40));
  if (/\binvoice\b/i.test(t)) score += 20;
  if (/\binvoice\s*no\.?\b/i.test(t)) score += 10;
  if (/\bbatch\s*:/i.test(t)) score += 12;
  if (/\bexpir(?:y|ation)?\s*:/i.test(t)) score += 12;
  if (/\bmfg\b|\bmanufactur/i.test(t)) score += 6;
  if (/\bquantity\b|\bamount\b|\brate\b/i.test(t)) score += 8;
  if (/\btotal\b/i.test(t)) score += 6;
  if (/\bcontinued\b/i.test(t)) score += 4;
  const money = t.match(/[\d,]+\.\d{2}/g) || [];
  score += Math.min(25, money.length * 2);
  const batchHits = (t.match(/\bbatch\s*:/gi) || []).length;
  score += Math.min(20, batchHits * 2);
  // Reward readable goods tokens (UoM / form factors) — not money alone.
  const goodsTokens =
    t.match(/\b(?:tab|tabs|syrup|caps?|inj|amp|cream|lotion|mg|ml|condom|balm|supp)\b/gi) || [];
  score += Math.min(18, goodsTokens.length);
  // Penalize mostly symbol noise
  const alpha = (t.match(/[A-Za-z]/g) || []).length;
  const junk = (t.match(/[|{}[~^]/g) || []).length;
  if (alpha > 0 && junk / Math.max(1, alpha) > 0.15) score -= 15;
  // Dense letter content with invoice structure beats money-only OCR scrapes.
  if (alpha > 800) score += 8;
  return Math.max(0, score);
}

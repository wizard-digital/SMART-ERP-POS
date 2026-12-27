/**
 * Collapse repetitive OCR/preprocess diagnostics into one operator-facing summary.
 * Internal engine chatter is dropped or counted once — never invented as facts.
 */

const INTERNAL_NOISE =
  /^(OCR preprocess:|OCR multi-PSM|OCR engine:|Inflated \d+ PDF content stream)/i;

const LOW_CONF_PHOTO =
  /Photograph looks low-confidence|Photograph\/OCR confidence is low|Page photo OCR confidence is low/i;

const REDUNDANT_HYBRID =
  /Embedded PDF text lacked Batch\/Mfg\/Expiry|running visual OCR on page images/i;

export interface WarningAggregateInput {
  warnings: string[];
  pageCount?: number;
  lineCount?: number;
  lotsNeedingConfirm?: number;
  lotsWithBatchOrExpiry?: number;
  /** Document-level findings that must survive the cap on detail warnings. */
  preserveDocumentWarnings?: boolean;
}

const DOCUMENT_WARNING =
  /^(?:Printed invoice total not read\.|The line amounts add up to |All \d+ pages: line amounts add up to |Page \d+ shows document number |No line items read on page|Page \d+: table pass skipped|Image-only PDF: (?:the page table pass did not complete|table pass failed))/;

/**
 * Build a short status summary + unique actionable details (no duplicate spam).
 */
export function aggregateDocIntWarnings(input: WarningAggregateInput): string[] {
  const raw = input.warnings ?? [];
  const pages = input.pageCount ?? 0;
  const lines = input.lineCount ?? 0;
  const needConfirm = input.lotsNeedingConfirm ?? 0;
  const withLots = input.lotsWithBatchOrExpiry ?? 0;

  let lowConf = 0;
  let hybridRan = false;
  const kept: string[] = [];
  const seen = new Set<string>();

  for (const w of raw) {
    const t = String(w || '').trim();
    if (!t) continue;
    if (INTERNAL_NOISE.test(t)) continue;
    if (LOW_CONF_PHOTO.test(t)) {
      lowConf += 1;
      continue;
    }
    if (REDUNDANT_HYBRID.test(t)) {
      hybridRan = true;
      continue;
    }
    // Deduplicate identical messages (e.g. per-line low-conf before this filter).
    const key = t.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push(t);
  }

  const summaryParts: string[] = [];
  if (pages > 0 && lines > 0) {
    summaryParts.push(`${pages} page${pages === 1 ? '' : 's'} processed; ${lines} product line${lines === 1 ? '' : 's'} extracted`);
  } else if (pages > 0) {
    summaryParts.push(`${pages} page${pages === 1 ? '' : 's'} processed`);
  }
  if (withLots > 0) {
    summaryParts.push(`${withLots} with batch/expiry`);
  }
  if (needConfirm > 0) {
    summaryParts.push(`${needConfirm} batch/expiry value${needConfirm === 1 ? '' : 's'} need confirmation`);
  } else if (lowConf > 0) {
    summaryParts.push('some fields need review (photo/OCR confidence)');
  }
  if (hybridRan && !summaryParts.some((p) => /batch\/expiry/i.test(p))) {
    summaryParts.push(
      raw.some((w) => /Page OCR did not find Batch\/Mfg\/Expiry labels/i.test(String(w || '')))
        ? 'no batch/expiry found on page images'
        : 'no batch/expiry associated from page images',
    );
  }

  const out: string[] = [];
  if (summaryParts.length) {
    out.push(
      lowConf > 0 || needConfirm > 0
        ? `Some fields need review. ${summaryParts.join('; ')}.`
        : `Extraction summary: ${summaryParts.join('; ')}.`,
    );
  } else if (lowConf > 0) {
    out.push('Some fields need review — confirm extracted values; nothing was invented.');
  }

  const details = input.preserveDocumentWarnings
    ? [...kept.filter((k) => DOCUMENT_WARNING.test(k)), ...kept.filter((k) => !DOCUMENT_WARNING.test(k))]
    : kept;
  // Cap detail noise; summary already covers volume.
  for (const k of details) {
    if (out.length >= 8 && !(input.preserveDocumentWarnings && DOCUMENT_WARNING.test(k))) continue;
    // Skip verbose "identified as" when we already summarize lines — keep classification once.
    out.push(k);
  }
  return out;
}

/** True when a salvage/stream dump looks like readable document text (not binary junk). */
export function salvageTextLooksUsable(text: string): boolean {
  const t = String(text || '').trim();
  if (t.length < 40) return false;
  const alpha = (t.match(/[A-Za-z]/g) || []).length;
  const digit = (t.match(/\d/g) || []).length;
  if (alpha < 20) return false;
  if (digit < 3 && !/\binvoice\b|\bbatch\b|\bqty\b/i.test(t)) return false;
  // Reject mostly control / high-bit noise
  const weird = (t.match(/[^\x09\x0a\x0d\x20-\x7e]/g) || []).length;
  if (weird / t.length > 0.12) return false;
  return (
    /\binvoice\b|\bbatch\b|\bexpir|\bqty\b|\bamount\b|\btotal\b|\bquantity\b/i.test(t) ||
    (alpha > 80 && digit > 10)
  );
}

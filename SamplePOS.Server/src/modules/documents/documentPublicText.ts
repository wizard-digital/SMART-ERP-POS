/**
 * Public document fields — never print internal staging IDs or DocInt lock notes.
 */
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isInternalDocumentId(value: string | null | undefined): boolean {
  return Boolean(value && UUID_RE.test(value.trim()));
}

/** PO / GR / invoice numbers shown to operators — never a raw UUID. */
export function publicDocumentNumber(value: string | null | undefined): string | null {
  if (value == null) return null;
  const t = String(value).trim();
  if (!t || isInternalDocumentId(t)) return null;
  return t;
}

/**
 * GR notes currently store DocInt staging (`DocInt staging <uuid>; sourceDoc=…; class=…`).
 * Surface only the operator-facing source document reference.
 */
export function publicGoodsReceiptNote(notes: string | null | undefined): {
  sourceDocument: string | null;
  note: string | null;
} {
  if (notes == null) return { sourceDocument: null, note: null };
  const raw = String(notes).trim();
  if (!raw) return { sourceDocument: null, note: null };

  const source = raw.match(/sourceDoc=([^\s;]+)/i);
  const sourceDocument = source?.[1] ? publicDocumentNumber(source[1]) : null;

  const cleaned = raw
    .split(/[;\n]+/)
    .map((p) => p.trim())
    .filter((p) => {
      if (!p) return false;
      if (/^DocInt staging\b/i.test(p)) return false;
      if (/^class=/i.test(p)) return false;
      if (/^sourceDoc=/i.test(p)) return false;
      if (isInternalDocumentId(p)) return false;
      return true;
    })
    .join('. ')
    .trim();

  return { sourceDocument, note: cleaned || null };
}

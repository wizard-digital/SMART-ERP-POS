/**
 * Entry UoM label SSOT — operators always see a real unit (BOX/CARTON/PACK/PCS/…).
 * Never persist or display vague "Base" / "Base UoM".
 */

const VAGUE_UOM = /^(base(\s*uom)?|base\s*unit)$/i;

export function isVagueEntryUomLabel(name: string | null | undefined): boolean {
  const s = String(name ?? '').trim();
  return s.length === 0 || VAGUE_UOM.test(s);
}

/**
 * Canonical print/API label. Vague or blank → fallback (default PCS).
 */
export function canonicalizeEntryUomLabel(
  name: string | null | undefined,
  fallback = 'PCS',
): string {
  const s = String(name ?? '').trim();
  if (!s || VAGUE_UOM.test(s)) {
    const fb = String(fallback ?? '').trim();
    return fb && !VAGUE_UOM.test(fb) ? fb : 'PCS';
  }
  return s;
}

/** Prefer symbol, then name, then PCS — never Base. */
export function pickEntryUomLabel(
  ...candidates: Array<string | null | undefined>
): string {
  for (const c of candidates) {
    if (!isVagueEntryUomLabel(c)) return String(c).trim();
  }
  return 'PCS';
}

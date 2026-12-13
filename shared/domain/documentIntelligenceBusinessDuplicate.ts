/**
 * Business-document duplicate fingerprint helpers (distinct from physical contentHash).
 */
import { normalizeBusinessDocKey } from './documentIntelligenceSsot.js';

export interface BusinessDuplicateInput {
  externalDocumentNumber?: string | null;
  supplierId?: string | null;
  supplierName?: string | null;
  currency?: string | null;
  /** When true, treat as intentional revision — still report as hint, never auto-reject. */
  isRevision?: boolean;
}

export function buildBusinessDuplicateFingerprint(input: BusinessDuplicateInput): string | null {
  return normalizeBusinessDocKey(input);
}

export function businessDuplicateNote(input: BusinessDuplicateInput, otherId: string): string {
  const parts = [
    input.externalDocumentNumber ? `doc#=${input.externalDocumentNumber}` : null,
    input.supplierId ? `supplierId=${input.supplierId}` : input.supplierName ? `supplier=${input.supplierName}` : null,
    input.currency ? `currency=${input.currency}` : null,
  ].filter(Boolean);
  const base = `Possible business duplicate (${parts.join(', ')}) → ${otherId}`;
  return input.isRevision ? `${base} [revision upload — not auto-rejected]` : base;
}

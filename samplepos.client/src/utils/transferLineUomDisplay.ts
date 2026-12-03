/**
 * Transfer / Internal Supply UoM display — re-exports shared SSOT.
 * Stock columns stay BASE; entry UoM is display-only (BOX/CARTON/PACK/PCS).
 */
import { poLineBaseQuantity } from '../../../shared/utils/po-line-uom';

export {
  convertPoLineQuantityForUomChange,
  displayQtyFromBase,
  formatBaseQtyInEntryUom,
  formatQtyWithUom,
  normalizeConversionFactor,
  poLineBaseQuantity,
} from '../../../shared/utils/po-line-uom';

/** Display qty in order UoM → base qty for API / inventory engine. */
export function baseQtyFromDisplay(
  displayQty: number | string,
  conversionFactor: number | string,
): number {
  return poLineBaseQuantity(displayQty, conversionFactor);
}

export function combineApprovalLineComment(
  reason: string,
  warehouseNotes: string,
): string | null {
  const r = reason.trim();
  const n = warehouseNotes.trim();
  if (!r && !n) return null;
  if (r && n) return `${r} — ${n}`;
  return r || n;
}

export function splitApprovalLineComment(comment: string | null | undefined): {
  reason: string;
  warehouseNotes: string;
} {
  if (!comment?.trim()) return { reason: '', warehouseNotes: '' };
  const parts = comment.split(' — ');
  if (parts.length >= 2) {
    return { reason: parts[0].trim(), warehouseNotes: parts.slice(1).join(' — ').trim() };
  }
  return { reason: comment.trim(), warehouseNotes: '' };
}

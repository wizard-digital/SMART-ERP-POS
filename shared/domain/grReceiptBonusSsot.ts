/**
 * Goods receipt bonus SSOT.
 *
 * receivedQuantity is the total physical quantity on the line.
 * bonusQuantity is the free portion of that total (zero cost, never billed).
 * billableQuantity = receivedQuantity - bonusQuantity.
 *
 * On a PO-linked receipt, quantity above the open PO quantity is always bonus.
 * A declared bonus can raise that amount but cannot lower it.
 */
import Decimal from 'decimal.js';

export interface GrReceiptSplit {
  billableQty: number;
  bonusQty: number;
  openQty: number;
}

export interface GrReceiptSplitInput {
  poItemId?: string | null;
  orderedQuantity: number;
  alreadyReceivedOnPo: number;
  receivedQuantity: number;
  isFullLineBonus?: boolean;
  bonusQuantity?: number;
}

const dec = (value: number | string | null | undefined): Decimal => {
  const d = new Decimal(value == null || value === '' ? 0 : value);
  return d.isFinite() ? d : new Decimal(0);
};

const nonNegative = (value: Decimal): Decimal => (value.lt(0) ? new Decimal(0) : value);

/** Free quantity recorded on a line. Legacy is_bonus rows are entirely free. */
export function resolveGrBonusQuantity(
  receivedQuantity: number | string | null | undefined,
  bonusQuantity: number | string | null | undefined,
  isFullLineBonus?: boolean | null,
): number {
  const received = nonNegative(dec(receivedQuantity));
  if (isFullLineBonus) return received.toNumber();
  return Decimal.min(nonNegative(dec(bonusQuantity)), received).toNumber();
}

/** Paid quantity recorded on a line. */
export function resolveGrBillableQuantity(
  receivedQuantity: number | string | null | undefined,
  bonusQuantity: number | string | null | undefined,
  isFullLineBonus?: boolean | null,
): number {
  const received = nonNegative(dec(receivedQuantity));
  return received.minus(resolveGrBonusQuantity(receivedQuantity, bonusQuantity, isFullLineBonus)).toNumber();
}

export function isGrFullLineBonus(receivedQuantity: number, bonusQuantity: number): boolean {
  return receivedQuantity > 0 && dec(bonusQuantity).gte(dec(receivedQuantity));
}

/**
 * Allocate paid and free quantities across a receipt.
 * Rows sharing one PO line consume the same open quantity in order.
 * Without a PO, only the declared bonus is free.
 */
export function allocateGrReceiptSplits(
  items: ReadonlyArray<GrReceiptSplitInput>,
  linkedToPo = true,
): GrReceiptSplit[] {
  const consumed = new Map<string, Decimal>();
  return items.map((it) => {
    const received = nonNegative(dec(it.receivedQuantity));
    const declared = dec(resolveGrBonusQuantity(it.receivedQuantity, it.bonusQuantity, it.isFullLineBonus));
    if (!linkedToPo) {
      return {
        billableQty: received.minus(declared).toNumber(),
        bonusQty: declared.toNumber(),
        openQty: dec(it.orderedQuantity).toNumber(),
      };
    }
    const key = it.poItemId ? String(it.poItemId) : null;
    const already = dec(it.alreadyReceivedOnPo).plus(key ? consumed.get(key) ?? 0 : 0);
    const open = nonNegative(dec(it.orderedQuantity).minus(already));
    const billable = Decimal.min(received.minus(declared), open);
    if (key) consumed.set(key, (consumed.get(key) ?? new Decimal(0)).plus(billable));
    return {
      billableQty: billable.toNumber(),
      bonusQty: received.minus(billable).toNumber(),
      openQty: open.toNumber(),
    };
  });
}

/** Split already posted on a completed receipt. */
export function postedGrReceiptSplit(
  receivedQuantity: number | string | null | undefined,
  bonusQuantity: number | string | null | undefined,
  isFullLineBonus?: boolean | null,
): GrReceiptSplit {
  const bonusQty = resolveGrBonusQuantity(receivedQuantity, bonusQuantity, isFullLineBonus);
  const billableQty = resolveGrBillableQuantity(receivedQuantity, bonusQuantity, isFullLineBonus);
  return { billableQty, bonusQty, openQty: billableQty };
}

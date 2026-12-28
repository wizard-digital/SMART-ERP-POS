/**
 * SAP-style GR quantity split: billable fills open PO qty; excess is bonus (free) stock.
 * Delegates to the shared goods receipt bonus SSOT used by the server.
 */
import Decimal from 'decimal.js';
import {
  allocateGrReceiptSplits,
  postedGrReceiptSplit,
  resolveGrBonusQuantity,
  type GrReceiptSplit,
} from '@shared/domain/grReceiptBonusSsot';

export function splitGRReceiptQuantities(
  orderedQuantity: number,
  alreadyReceivedOnPo: number,
  receivedQuantity: number,
  isFullLineBonus: boolean,
  bonusQuantity = 0
): GrReceiptSplit {
  return allocateGrReceiptSplits([
    { orderedQuantity, alreadyReceivedOnPo, receivedQuantity, isFullLineBonus, bonusQuantity },
  ])[0];
}

export function grBillableLineTotal(
  orderedQuantity: number,
  alreadyReceivedOnPo: number,
  receivedQuantity: number,
  unitCost: number,
  isFullLineBonus: boolean,
  bonusQuantity = 0
): number {
  const { billableQty } = splitGRReceiptQuantities(
    orderedQuantity,
    alreadyReceivedOnPo,
    receivedQuantity,
    isFullLineBonus,
    bonusQuantity
  );
  return grBillableValue(billableQty, unitCost);
}

export function grBillableValue(billableQty: number, unitCost: number): number {
  return new Decimal(billableQty || 0).times(unitCost || 0).toNumber();
}

export interface GrSplitLine {
  poItemId?: string | null;
  orderedQuantity: number;
  alreadyReceivedOnPo: number;
  receivedQuantity: number;
  bonusQuantity: number;
  isFullLineBonus?: boolean;
}

/** Split for every line of a receipt. Posted receipts show what was posted. */
export function resolveGrLineSplits(
  lines: ReadonlyArray<GrSplitLine>,
  options: { linkedToPo: boolean; posted: boolean },
): GrReceiptSplit[] {
  if (options.posted) {
    return lines.map((l) => postedGrReceiptSplit(l.receivedQuantity, l.bonusQuantity, l.isFullLineBonus));
  }
  return allocateGrReceiptSplits(lines, options.linkedToPo);
}

/** Declared bonus stored on a line, including legacy full-line bonus rows. */
export function declaredGrBonusQuantity(line: {
  receivedQuantity: number;
  bonusQuantity?: number | string | null;
  isBonus?: boolean | null;
}): number {
  return resolveGrBonusQuantity(line.receivedQuantity, line.bonusQuantity ?? 0, !!line.isBonus);
}

/**
 * Bonus the user declares after typing a value into the Bonus field.
 * The automatic PO excess is never stored as a declaration, so lowering the
 * received quantity later does not leave stale bonus behind.
 */
export function declaredBonusFromInput(
  entered: number,
  receivedQuantity: number,
  automaticExcess: number,
): number {
  const clamped = resolveGrBonusQuantity(receivedQuantity, entered);
  return clamped <= automaticExcess ? 0 : clamped;
}

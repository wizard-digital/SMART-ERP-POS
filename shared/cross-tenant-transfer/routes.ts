/**
 * Client route SSOT for the cross-tenant (partner) transfer surfaces.
 * Receiver: a third tab of the existing Receiving workbench (no second GRN module).
 * Sender: an Inventory operations page.
 */
export const PARTNER_INBOUND_ROUTE = '/inventory/goods-receipts/inbound';
export const PARTNER_DISPATCH_ROUTE = '/inventory/partner-transfers';
/** Inventory report: outbound dispatches + inbound posted partner receipts. */
export const PARTNER_TRANSFER_MOVEMENTS_REPORT_ROUTE = '/reports/inventory/partner-transfers';
export const TRADING_PARTNERS_SETTINGS_ROUTE = '/settings?tab=partners';

export function partnerInboundDetailRoute(importId: string): string {
  return `${PARTNER_INBOUND_ROUTE}/${encodeURIComponent(importId)}`;
}

/** Deep link into the existing GRN verification drawer. */
export function goodsReceiptDeepLink(goodsReceiptId: string): string {
  return `/inventory/goods-receipts?gr=${encodeURIComponent(goodsReceiptId)}`;
}

/**
 * GoodsReceiptBody — supplier delivery / GRN document.
 * Received value = received quantity × unit cost (never ordered quantity).
 * Does not invent tax or post AP.
 */

import type { LayoutContext } from '../baseDocumentLayout.js';
import { Layout } from '../baseDocumentLayout.js';
import { Money } from '../../../utils/money.js';
import { resolveGrBillableQuantity } from '../../../../../shared/domain/grReceiptBonusSsot.js';

export interface GoodsReceiptBodyData {
    gr: {
        grNumber: string;
        status: string;
        receivedDate: string | null;
        poNumber: string | null;
        supplierName: string | null;
        receivedByName: string | null;
        supplierDeliveryNote: string | null;
        sourceDocument: string | null;
        supplierBillNumber: string | null;
    };
    items: Array<{
        productName: string;
        orderedQuantity: number;
        receivedQuantity: number;
        uomName: string | null;
        unitCost: number;
        lineTotal: number;
        batchNumber: string | null;
        expiryDate: string | null;
        isBonus: boolean;
        bonusQuantity?: number;
    }>;
}

export function goodsReceiptLineValue(
    receivedQuantity: number,
    unitCost: number,
    isBonus: boolean,
    bonusQuantity = 0,
): number {
    if (isBonus) return 0;
    return Money.lineTotal(resolveGrBillableQuantity(receivedQuantity, bonusQuantity), unitCost).toNumber();
}

export function goodsReceiptTotals(items: GoodsReceiptBodyData['items']): {
    orderedQty: number;
    receivedQty: number;
    receivedValue: number;
} {
    return items.reduce(
        (acc, it) => ({
            orderedQty: acc.orderedQty + Number(it.orderedQuantity || 0),
            receivedQty: acc.receivedQty + Number(it.receivedQuantity || 0),
            receivedValue: Money.add(acc.receivedValue, it.lineTotal).toNumber(),
        }),
        { orderedQty: 0, receivedQty: 0, receivedValue: 0 },
    );
}

export function renderGoodsReceiptBody(ctx: LayoutContext, data: GoodsReceiptBodyData): void {
    const { theme, doc, contentWidth } = ctx;
    const fmt = (n: number) => Money.formatCurrency(n);
    const fmtDate = (d: string | null) =>
        d ? new Date(d).toLocaleDateString('en-US', { timeZone: 'Africa/Kampala' }) : '—';

    const metaPairs: Array<{ label: string; value: string }> = [
        { label: 'GRN Number', value: data.gr.grNumber },
        { label: 'PO Number', value: data.gr.poNumber ?? '—' },
        { label: 'Received Date', value: fmtDate(data.gr.receivedDate) },
        { label: 'Status', value: data.gr.status },
        { label: 'Supplier', value: data.gr.supplierName ?? '—' },
        { label: 'Received By', value: data.gr.receivedByName ?? '—' },
    ];
    if (data.gr.supplierBillNumber) {
        metaPairs.push({ label: 'Supplier Bill', value: data.gr.supplierBillNumber });
    }
    if (data.gr.sourceDocument) {
        metaPairs.push({ label: 'Source Document', value: data.gr.sourceDocument });
    }
    if (data.gr.supplierDeliveryNote) {
        metaPairs.push({ label: 'Delivery Note', value: data.gr.supplierDeliveryNote });
    }
    Layout.kvGrid(ctx, metaPairs);

    Layout.sectionTitle(ctx, 'Received Items');
    Layout.table(
        ctx,
        data.items,
        [
            {
                header: 'Product',
                key: 'productName' as const,
                width: 0.24,
                wrap: true,
                format: (v, row) => {
                    const r = row as GoodsReceiptBodyData['items'][number];
                    if (r.isBonus) return `${v as string}  (BONUS)`;
                    if ((r.bonusQuantity ?? 0) > 0) return `${v as string}  (incl. ${r.bonusQuantity} BONUS)`;
                    return v as string;
                },
            },
            {
                header: 'Ordered',
                key: 'orderedQuantity' as const,
                width: 0.1,
                align: 'right' as const,
                format: (v) => String(v),
            },
            {
                header: 'Received',
                key: 'receivedQuantity' as const,
                width: 0.12,
                align: 'right' as const,
                format: (_v, row) => {
                    const r = row as GoodsReceiptBodyData['items'][number];
                    return `${r.receivedQuantity}${r.uomName ? ' ' + r.uomName : ''}`;
                },
            },
            {
                header: 'Unit Cost',
                key: 'unitCost' as const,
                width: 0.13,
                align: 'right' as const,
                format: (v) => fmt(v as number),
            },
            {
                header: 'Line Total',
                key: 'lineTotal' as const,
                width: 0.13,
                align: 'right' as const,
                format: (v) => fmt(v as number),
            },
            {
                header: 'Batch',
                key: 'batchNumber' as const,
                width: 0.16,
                wrap: true,
                format: (v) => (v as string) || '—',
            },
            {
                header: 'Expiry',
                key: 'expiryDate' as const,
                width: 0.12,
                format: (v) => fmtDate(v as string | null),
            },
        ],
    );

    const totals = goodsReceiptTotals(data.items);
    Layout.totalsBlock(
        ctx,
        [
            { label: 'Ordered qty', value: String(totals.orderedQty) },
            { label: 'Received qty', value: String(totals.receivedQty) },
            { label: 'Received value', value: fmt(totals.receivedValue), emphasize: true },
        ],
        {
            amountInWords: totals.receivedValue,
            wordsCaption: 'Received value in words',
        },
    );
    Layout.text(ctx, 'Received value is goods received × unit cost. It is not a supplier invoice or tax bill.', {
        width: contentWidth,
    });

    if (theme.copy.footerText) {
        doc.moveDown(0.5);
        Layout.text(ctx, theme.copy.footerText, { width: contentWidth });
    }
}

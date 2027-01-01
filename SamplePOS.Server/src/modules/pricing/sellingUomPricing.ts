import type { Pool, PoolClient } from 'pg';
import Decimal from 'decimal.js';
import {
    normalizeUomOverride,
    resolveSellingUomPrice,
    type SellingUomPrice,
} from '../../../../shared/utils/uom-pricing.js';
import { mergeCanonicalConversions, resolveFactorToBase, type ItemUomConversion } from '../products/uomGraphService.js';
import { ValidationError } from '../../middleware/errorHandler.js';
import type { ResolvedPrice } from './pricingEngineService.js';

interface ProductRow {
    id: string;
    base_uom_id: string | null;
    selling_price: string | null;
}

interface UnitRow {
    id: string;
    product_id: string;
    uom_id: string;
    conversion_factor: string;
    is_default: boolean;
    price_override: string | null;
}

export interface SellingUomContext {
    products: Map<string, ProductRow>;
    units: Map<string, UnitRow[]>;
    conversions: Map<string, ItemUomConversion[]>;
}

export interface ResolvedSellingUnit {
    uomId: string | null;
    conversionFactor: number;
    priceOverride: number | null;
    catalogBasePrice: number | null;
}

/** Read-only snapshot of product units and their configured prices. */
export async function loadSellingUomContext(
    db: Pool | PoolClient,
    productIds: string[],
): Promise<SellingUomContext> {
    const ids = [...new Set(productIds)];
    const context: SellingUomContext = {
        products: new Map(),
        units: new Map(),
        conversions: new Map(),
    };
    if (ids.length === 0) return context;

    // Sequential queries: a transaction client must not run concurrent queries.
    const products = await db.query<ProductRow>(
        `SELECT p.id,
                COALESCE(p.base_uom_id, (
                  SELECT pu.uom_id FROM product_uoms pu
                  WHERE pu.product_id = p.id AND pu.is_default = true
                  LIMIT 1
                )) AS base_uom_id,
                COALESCE(pv.selling_price, p.selling_price) AS selling_price
         FROM products p
         LEFT JOIN product_valuation pv ON pv.product_id = p.id
         WHERE p.id = ANY($1)`,
        [ids],
    );
    for (const row of products.rows ?? []) context.products.set(row.id, row);

    const units = await db.query<UnitRow>(
        `SELECT pu.id, pu.product_id, pu.uom_id, pu.conversion_factor,
                pu.is_default, pu.price_override
         FROM product_uoms pu
         WHERE pu.product_id = ANY($1)`,
        [ids],
    );
    for (const row of units.rows ?? []) {
        const list = context.units.get(row.product_id) ?? [];
        list.push(row);
        context.units.set(row.product_id, list);
    }

    const conversions = await db.query<{
        item_id: string;
        from_uom_id: string;
        to_uom_id: string;
        factor: string;
        is_canonical: boolean;
    }>(
        `SELECT item_id, from_uom_id, to_uom_id, factor::text AS factor, is_canonical
         FROM item_uom_conversions
         WHERE item_id = ANY($1)`,
        [ids],
    );
    for (const row of conversions.rows ?? []) {
        const list = context.conversions.get(row.item_id) ?? [];
        list.push({
            itemId: row.item_id,
            fromUomId: row.from_uom_id,
            toUomId: row.to_uom_id,
            factor: row.factor,
            isCanonical: row.is_canonical,
        });
        context.conversions.set(row.item_id, list);
    }
    return context;
}

/**
 * Resolve the same unit and conversion as sale posting.
 * A posted sale supplies its canonical snapshot, which remains authoritative.
 */
export function getSellingUnit(
    context: SellingUomContext,
    productId: string,
    selectedUomId: string | null | undefined,
    snapshot?: { sellingUomId: string | null; conversionFactor: number },
): ResolvedSellingUnit | null {
    const product = context.products.get(productId);
    if (!product) return null;
    const units = context.units.get(productId) ?? [];
    const baseUomId = product.base_uom_id;
    const requested = snapshot ? snapshot.sellingUomId : selectedUomId;
    const matched = requested
        ? units.find((u) => u.uom_id === requested) ?? units.find((u) => u.id === requested)
        : units.find((u) => u.uom_id === baseUomId) ?? units.find((u) => u.is_default);
    const uomId = matched?.uom_id ?? requested ?? baseUomId ?? null;
    const catalogBasePrice =
        product.selling_price != null && Number.isFinite(Number(product.selling_price))
            ? Number(product.selling_price)
            : null;

    let conversionFactor: number;
    if (snapshot) {
        conversionFactor = snapshot.conversionFactor;
    } else if (!requested || (baseUomId && uomId === baseUomId)) {
        conversionFactor = 1;
    } else if (baseUomId && uomId) {
        const merged = mergeCanonicalConversions(
            productId,
            baseUomId,
            context.conversions.get(productId) ?? [],
            units.map((unit) => ({
                uomId: unit.uom_id,
                isDefault: unit.is_default,
                conversionFactor: unit.conversion_factor,
            })),
        );
        try {
            conversionFactor = resolveFactorToBase(baseUomId, uomId, merged).factorToBase.toNumber();
        } catch {
            return null;
        }
    } else {
        const factor = normalizeUomOverride(matched?.conversion_factor);
        if (factor === null) return null;
        conversionFactor = factor;
    }

    return {
        uomId,
        conversionFactor,
        priceOverride: normalizeUomOverride(matched?.price_override),
        catalogBasePrice,
    };
}

export function priceSellingUnit(
    unit: ResolvedSellingUnit,
    engine: ResolvedPrice,
    requestedUomId?: string | null,
    listPrices?: { uomPrice?: number | null; basePrice?: number | null },
): SellingUomPrice {
    return resolveSellingUomPrice({
        uomId: requestedUomId !== undefined ? requestedUomId : unit.uomId,
        conversionFactor: unit.conversionFactor,
        priceOverride: unit.priceOverride,
        catalogBasePrice: unit.catalogBasePrice ?? engine.basePrice,
        engine,
        listUomPrice: listPrices?.uomPrice ?? null,
        listBasePrice: listPrices?.basePrice ?? null,
    });
}

export function listPricesForSellingUnit(
    engine: ResolvedPrice,
    listItems: { basePrice: number | null; uomPrices: Map<string, number> } | undefined,
    uomId: string | null | undefined,
): { uomPrice: number | null; basePrice: number | null } {
    if (engine.appliedRule.scope === 'at_cost') {
        return { uomPrice: null, basePrice: null };
    }
    const uomPrice = uomId && listItems ? (listItems.uomPrices.get(uomId) ?? null) : null;
    if (engine.priceSource === 'list_rule') {
        return { uomPrice, basePrice: engine.finalPrice };
    }
    if (!listItems) {
        return { uomPrice: null, basePrice: null };
    }
    const useListBase = engine.priceSource === 'explicit' || engine.priceSource === 'calculated';
    return {
        uomPrice,
        basePrice: useListBase ? listItems.basePrice : null,
    };
}

export function assertAlternativeListUnitPrice(input: {
    missingPolicy: 'FALLBACK_RETAIL' | 'STRICT';
    listName: string;
    engine: ResolvedPrice;
    listItems: { basePrice: number | null; uomPrices: Map<string, number> } | undefined;
    uomId: string | null | undefined;
}): void {
    if (input.missingPolicy !== 'STRICT') return;
    if (input.engine.appliedRule.scope === 'at_cost') return;
    if (!input.engine.priceListId) return;
    if (input.engine.priceSource === 'list_rule') return;
    const uomPrice = input.uomId ? input.listItems?.uomPrices.get(input.uomId) : undefined;
    if (uomPrice != null || input.listItems?.basePrice != null) return;
    throw new ValidationError(
        `No ${input.listName} price is maintained for this product. Strict missing-price policy is on.`,
    );
}

export function sellingUnitBaseQuantity(quantity: number, factor: number): number {
    return new Decimal(quantity).times(factor).toNumber();
}

/**
 * Offline Product Catalog Service
 *
 * SAP/Odoo POS: one replication stream per session — deduplicated background sync.
 * Search always reads localStorage catalog (zero network per keystroke).
 *
 * Storage key: 'pos_product_catalog'
 * Stock mirror:  'pos_local_stock'
 * Sync timestamp: 'pos_catalog_last_sync'
 */

import Decimal from 'decimal.js';
import apiClient from '../utils/api';
import { normalizePosUomPricing } from '../utils/posCartLine';
import { canonicalizeUomName, normalizeUomOverride } from '@shared/utils/uom-pricing';
import { isServiceProductType } from '@shared/utils/productTypeRules';
import {
    getAllEvents,
    getAllSyncState,
    onOfflineStockSynced,
    type EventLine,
    type PosOfflineEvent,
} from '../lib/offlineEventJournal';
import type { TaxDefinitionLike } from '@shared/utils/taxCompute';
import { persistLocalStorage, isQuotaExceededError } from '../lib/originStorageQuota';

// ── Storage keys ──────────────────────────────────────────────
const CATALOG_KEY = 'pos_product_catalog';
const STOCK_KEY = 'pos_local_stock';
const SYNC_KEY = 'pos_catalog_last_sync';
const CART_KEY = 'pos_persisted_cart_v2';
const TAX_SNAPSHOT_KEY = 'pos_tax_snapshot_v1';
const APPLIED_SALES_KEY = 'pos_stock_applied_sales_v1';

/** SAP/Odoo POS: background catalog refresh interval (not per keystroke). */
export const CATALOG_STALE_MS = 5 * 60 * 1000;

/** Fired on window after syncProductCatalog() succeeds — POS search listens. */
export const POS_CATALOG_SYNCED_EVENT = 'pos:catalog-synced';

/** Permissions that may call GET /inventory/pos/catalog (must match server). */
const POS_CATALOG_PERMISSIONS = ['pos.read', 'restaurant.read'] as const;

let catalogSyncInFlight: Promise<CachedProduct[]> | null = null;
let catalogFetchChanges: Set<string> | null = null;
let freshCatalogSync: Promise<CachedProduct[]> | null = null;

export interface LocalStockDeduction {
    productId: string;
    quantity: number;
}

function recordCatalogFetchChange(productIds: string[]): void {
    if (!catalogFetchChanges) return;
    for (const id of productIds) catalogFetchChanges.add(id);
}

/** Track offline deductions that reached the server while a catalog fetch was running. */
onOfflineStockSynced((deductions) => {
    recordCatalogFetchChange(deductions.map((d) => d.productId));
});

/** Skip catalog GET when cached RBAC clearly lacks access — avoids Access denied toasts. */
export function canSyncPosCatalogFromCache(): boolean {
    try {
        const raw = localStorage.getItem('rbac_permissions');
        if (!raw) return false; // fail closed — wait for RBAC cache after login
        const perms = JSON.parse(raw) as unknown;
        if (!Array.isArray(perms) || perms.length === 0) return false;
        return POS_CATALOG_PERMISSIONS.some((k) => (perms as string[]).includes(k));
    } catch {
        return false;
    }
}

// ── Types ─────────────────────────────────────────────────────
export interface CachedProductUom {
    uomId: string;
    name: string;
    symbol?: string;
    conversionFactor: number;
    price: number;
    cost: number;
    isDefault: boolean;
    priceIsOverridden?: boolean;
    computedPrice?: number;
}

export interface CachedProduct {
    id: string;
    name: string;
    sku: string;
    barcode: string;
    category?: string;
    categoryId?: string | null;
    kitchenStation?: string | null;
    defaultSalesDepartmentId?: string | null;
    categoryDefaultSalesDepartmentId?: string | null;
    sellingPrice: number;
    costPrice: number;
    isTaxable: boolean;
    taxRate: number;
    stockOnHand: number;
    nearestExpiry?: string;
    uoms: CachedProductUom[];
    productType?: 'inventory' | 'consumable' | 'service';
    genericName?: string;
}

export interface LocalStockMap {
    [productId: string]: number;
}

/** Offline DocumentTax preview snapshot (mirrors GET .../taxes/snapshot). */
export interface CachedTaxSnapshot {
    definitions: TaxDefinitionLike[];
    productMappings: Array<{ productId: string; taxes: TaxDefinitionLike[] }>;
    exemptCustomerIds: string[];
    customerProfiles: Array<{
        customerId: string;
        vatRegistered: boolean;
        taxExempt: boolean;
        taxProfile: string;
        defaultVatRate: number | null;
        tin: string | null;
        allowTaxOverride?: boolean;
    }>;
    taxEnabled: boolean;
    taxInclusive: boolean;
    defaultTaxRate: number;
    vatOutputRequiresRegisteredCustomer: boolean;
    syncedAt: number;
}

export function getCachedTaxSnapshot(): CachedTaxSnapshot | null {
    try {
        const raw = localStorage.getItem(TAX_SNAPSHOT_KEY);
        return raw ? (JSON.parse(raw) as CachedTaxSnapshot) : null;
    } catch {
        return null;
    }
}

export function setCachedTaxSnapshot(snapshot: Omit<CachedTaxSnapshot, 'syncedAt'>): void {
    const payload: CachedTaxSnapshot = { ...snapshot, syncedAt: Date.now() };
    persistLocalStorage(TAX_SNAPSHOT_KEY, JSON.stringify(payload));
}

export function getTaxCatalogForPreview(): TaxDefinitionLike[] {
    return getCachedTaxSnapshot()?.definitions ?? [];
}

export function getProductTaxMappingsForPreview(): Map<string, TaxDefinitionLike[]> {
    const snap = getCachedTaxSnapshot();
    const map = new Map<string, TaxDefinitionLike[]>();
    if (!snap) return map;
    for (const row of snap.productMappings) {
        map.set(row.productId, row.taxes);
    }
    return map;
}

export function isCustomerTaxExemptCached(customerId?: string | null): boolean {
    if (!customerId) return false;
    const snap = getCachedTaxSnapshot();
    if (!snap) return false;
    if (snap.exemptCustomerIds.includes(customerId)) return true;
    const profile = snap.customerProfiles?.find((p) => p.customerId === customerId);
    return profile?.taxExempt === true || profile?.taxProfile === 'EXEMPT';
}

export function getCachedCustomerTaxProfile(customerId?: string | null) {
    if (!customerId) return null;
    const snap = getCachedTaxSnapshot();
    return snap?.customerProfiles?.find((p) => p.customerId === customerId) ?? null;
}

async function syncTaxSnapshot(): Promise<void> {
    try {
        const res = await apiClient.get<{
            success?: boolean;
            data?: Omit<CachedTaxSnapshot, 'syncedAt'>;
        }>('enterprise-accounting/taxes/snapshot', { params: { scope: 'SALE' } });
        const data = res.data?.data;
        if (!data?.definitions) return;
        setCachedTaxSnapshot({
            definitions: data.definitions ?? [],
            productMappings: data.productMappings ?? [],
            exemptCustomerIds: data.exemptCustomerIds ?? [],
            customerProfiles: data.customerProfiles ?? [],
            taxEnabled: Boolean(data.taxEnabled),
            taxInclusive: Boolean(data.taxInclusive),
            defaultTaxRate: Number(data.defaultTaxRate ?? 0),
            vatOutputRequiresRegisteredCustomer: Boolean(
                data.vatOutputRequiresRegisteredCustomer,
            ),
        });
    } catch (err) {
        console.warn('[OfflineCatalog] Tax snapshot sync failed — using prior cache if any', err);
    }
}

/** Refresh DocumentTax offline snapshot (after product mapping admin saves). */
export async function refreshTaxSnapshot(): Promise<void> {
    await syncTaxSnapshot();
}

// ── Catalog: read / write ─────────────────────────────────────
/** Fill missing or zero unit values from the base unit, including previously cached catalogs. */
export function normalizeCatalogUoms(product: CachedProduct): CachedProduct {
    if (!product || !Array.isArray(product.uoms)) return product;
    let changed = false;
    const uoms = product.uoms.map((uom) => {
        const next = normalizePosUomPricing(uom, product.sellingPrice, product.costPrice);
        if (next !== uom) changed = true;
        return next;
    });
    return changed ? { ...product, uoms } : product;
}

export function getCachedCatalog(): CachedProduct[] {
    try {
        const raw = localStorage.getItem(CATALOG_KEY);
        if (!raw) return [];
        const products: CachedProduct[] = JSON.parse(raw);
        return Array.isArray(products) ? products.map(normalizeCatalogUoms) : products;
    } catch {
        return [];
    }
}

export function setCachedCatalog(products: CachedProduct[]): void {
    try {
        persistLocalStorage(CATALOG_KEY, JSON.stringify(products));
        persistLocalStorage(SYNC_KEY, Date.now().toString());
    } catch (err) {
        if (!isQuotaExceededError(err)) throw err;
        console.warn('[catalog] origin full — catalog will refresh later from server');
    }
}

export function getLastSyncTime(): number {
    const ts = localStorage.getItem(SYNC_KEY);
    return ts ? parseInt(ts, 10) : 0;
}

export function isCatalogAvailable(): boolean {
    return getCachedCatalog().length > 0;
}

export function isCatalogStale(maxAgeMs: number = CATALOG_STALE_MS): boolean {
    const last = getLastSyncTime();
    if (!last) return true;
    return Date.now() - last > maxAgeMs;
}

function notifyCatalogSynced(): void {
    if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent(POS_CATALOG_SYNCED_EVENT, {
            detail: { syncedAt: getLastSyncTime() },
        }));
    }
}

// ── Stock mirror: read / write / decrement / restore ──────────
export function getLocalStock(): LocalStockMap {
    try {
        const raw = localStorage.getItem(STOCK_KEY);
        return raw ? JSON.parse(raw) : {};
    } catch {
        return {};
    }
}

export function setLocalStock(stock: LocalStockMap): void {
    persistLocalStorage(STOCK_KEY, JSON.stringify(stock));
}

/**
 * Decrement local stock for a product.
 * Returns false if insufficient stock (prevents overselling).
 */
export function decrementLocalStock(productId: string, qty: number): boolean {
    const stock = getLocalStock();
    const current = stock[productId] ?? 0;
    if (current < qty) return false;
    stock[productId] = new Decimal(current).minus(qty).toNumber();
    setLocalStock(stock);
    recordCatalogFetchChange([productId]);
    return true;
}

/**
 * Restore local stock (e.g. when item removed from cart / sale cancelled).
 */
export function restoreLocalStock(productId: string, qty: number): void {
    const stock = getLocalStock();
    stock[productId] = new Decimal(stock[productId] ?? 0).plus(qty).toNumber();
    setLocalStock(stock);
    recordCatalogFetchChange([productId]);
}

export interface LocalStockSaleLine {
    productId: string;
    productName?: string;
    quantity: number;
    uom?: string;
    uomId?: string;
    productType?: string;
    conversionFactor?: number;
}

/** Convert a selling quantity to base inventory units using the cached product units. */
export function getCatalogSaleBaseQuantity(
    line: LocalStockSaleLine,
    catalog: ReadonlyArray<CachedProduct> = getCachedCatalog(),
): number {
    const snapshotFactor = normalizeUomOverride(line.conversionFactor);
    if (snapshotFactor !== null) {
        return new Decimal(line.quantity).times(snapshotFactor).toNumber();
    }
    const product = catalog.find((p) => p.id === line.productId);
    const units = Array.isArray(product?.uoms) ? product.uoms : [];
    let selected: CachedProductUom | undefined;

    if (line.uomId && !line.uomId.startsWith('default-')) {
        selected = units.find((u) => u.uomId === line.uomId);
        if (!selected && units.length > 0) {
            throw new Error(
                `Unit of measure for "${line.productName || product?.name || 'product'}" is not in the offline catalog. Reconnect and refresh products.`,
            );
        }
    } else if (!line.uomId && line.uom && units.length > 0) {
        const wanted = canonicalizeUomName(line.uom);
        const base = units.find((u) => u.isDefault) ?? units[0];
        const baseName = canonicalizeUomName(base.symbol || base.name || '');
        if (wanted === baseName) {
            selected = base;
        } else {
            selected = units.find(
                (u) =>
                    canonicalizeUomName(u.name || '') === wanted ||
                    (u.symbol ? canonicalizeUomName(u.symbol) === wanted : false),
            );
        }
    }

    if (!selected) {
        selected = units.find((u) => u.isDefault) ?? units[0];
    }
    const factor = normalizeUomOverride(selected?.conversionFactor) ?? 1;
    return new Decimal(line.quantity).times(factor).toNumber();
}

/** Refresh visible POS stock after a local deduction or restoration. */
export function notifyLocalStockChanged(): void {
    notifyCatalogSynced();
}

function readAppliedSales(): string[] {
    try {
        const parsed = JSON.parse(localStorage.getItem(APPLIED_SALES_KEY) || '[]');
        return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : [];
    } catch {
        return [];
    }
}

export interface CompletedPosSaleStock {
    sale: { id: string };
    items?: unknown[];
    stockDeductions?: LocalStockDeduction[];
    alreadySynced?: boolean;
}

function completedSaleDeductions(
    result: CompletedPosSaleStock,
    cartLines: ReadonlyArray<LocalStockSaleLine>,
    catalog: ReadonlyArray<CachedProduct>,
): LocalStockDeduction[] {
    if (Array.isArray(result.stockDeductions)) return result.stockDeductions;

    const posted = Array.isArray(result.items) ? result.items : [];
    const fromServer: LocalStockDeduction[] = [];
    let complete = posted.length > 0;
    for (const raw of posted) {
        const row = (raw ?? {}) as Record<string, unknown>;
        const productId = row.productId ?? row.product_id;
        if (!productId) continue; // custom item
        const type = row.productType ?? row.product_type;
        if (isServiceProductType(typeof type === 'string' ? type : undefined)) continue;
        const baseQty = row.baseQty ?? row.base_qty;
        if (baseQty == null || !Number.isFinite(Number(baseQty))) {
            complete = false;
            break;
        }
        fromServer.push({ productId: String(productId), quantity: Number(baseQty) });
    }
    if (complete) return fromServer;

    const fallback: LocalStockDeduction[] = [];
    for (const line of cartLines) {
        if (line.productId.startsWith('custom_')) continue;
        const product = catalog.find((p) => p.id === line.productId);
        if (isServiceProductType(line.productType || product?.productType)) continue;
        fallback.push({
            productId: line.productId,
            quantity: getCatalogSaleBaseQuantity(line, catalog),
        });
    }
    return fallback;
}

/**
 * Apply a posted online sale once, then reconcile with the server catalog.
 * Cache failures never turn a completed sale into a checkout failure.
 */
export function applyCompletedSaleToLocalStock(
    result: CompletedPosSaleStock,
    cartLines: ReadonlyArray<LocalStockSaleLine>,
): Promise<void> {
    try {
        const saleId = result.sale?.id;
        const applied = readAppliedSales();
        if (!result.alreadySynced && (!saleId || !applied.includes(saleId))) {
            const catalog = getCachedCatalog();
            const deductions = completedSaleDeductions(result, cartLines, catalog);
            const totals = new Map<string, Decimal>();
            for (const d of deductions) {
                if (!d.productId || d.productId.startsWith('custom_') || !Number.isFinite(Number(d.quantity))) continue;
                totals.set(d.productId, (totals.get(d.productId) ?? new Decimal(0)).plus(d.quantity));
            }

            const stock = getLocalStock();
            const catalogById = new Map(catalog.map((p) => [p.id, p]));
            for (const [productId, qty] of totals) {
                const cached = catalogById.get(productId);
                const current = stock[productId] ?? cached?.stockOnHand;
                if (current === undefined) continue;
                stock[productId] = Math.max(0, new Decimal(current).minus(qty).toNumber());
            }
            setLocalStock(stock);
            recordCatalogFetchChange([...totals.keys()]);

            try {
                if (catalog.length > 0) {
                    persistLocalStorage(
                        CATALOG_KEY,
                        JSON.stringify(catalog.map((p) =>
                            totals.has(p.id) && stock[p.id] !== undefined
                                ? { ...p, stockOnHand: stock[p.id] }
                                : p,
                        )),
                    );
                }
                if (saleId) {
                    persistLocalStorage(
                        APPLIED_SALES_KEY,
                        JSON.stringify([...applied, saleId].slice(-200)),
                    );
                }
            } catch (err) {
                console.warn('[OfflineCatalog] Could not persist updated catalog stock:', err);
            }
            notifyCatalogSynced();
        }
    } catch (err) {
        console.warn('[OfflineCatalog] Could not update local stock after sale:', err);
    }

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        return Promise.resolve();
    }
    return refreshProductCatalogAfterStockChange()
        .then(() => undefined)
        .catch((err) => {
            console.warn('[OfflineCatalog] Could not refresh stock after sale:', err);
        });
}

// ── Cart persistence ──────────────────────────────────────────
export function getPersistedCart<T>(): T | null {
    try {
        const raw = localStorage.getItem(CART_KEY);
        return raw ? JSON.parse(raw) : null;
    } catch {
        return null;
    }
}

export function persistCart<T>(cart: T): void {
    persistLocalStorage(CART_KEY, JSON.stringify(cart));
}

export function clearPersistedCart(): void {
    localStorage.removeItem(CART_KEY);
}

// ── Sync catalog from server ──────────────────────────────────
/**
 * Fetch the full POS-ready product catalog from the inventory
 * POS catalog endpoint and cache it locally together with a
 * stock mirror.
 *
 * Call on POS page load (when online).
 */
export async function syncProductCatalog(): Promise<CachedProduct[]> {
    if (catalogSyncInFlight) return catalogSyncInFlight;

    catalogSyncInFlight = syncProductCatalogOnce()
        .finally(() => {
            catalogSyncInFlight = null;
        });

    return catalogSyncInFlight;
}

/** Start a catalog fetch after the stock change, coalescing repeated requests. */
export function refreshProductCatalogAfterStockChange(): Promise<CachedProduct[]> {
    if (freshCatalogSync) return freshCatalogSync;
    const previous = catalogSyncInFlight;
    if (!previous) return syncProductCatalog();

    freshCatalogSync = previous
        .catch(() => [] as CachedProduct[])
        .then(() => {
            freshCatalogSync = null;
            return syncProductCatalog();
        });
    return freshCatalogSync;
}

function legacyRestaurantKotDeductions(
    kot: Extract<PosOfflineEvent, { eventType: 'RESTAURANT_KOT_FIRED' }>,
    events: ReadonlyArray<PosOfflineEvent>,
): LocalStockDeduction[] {
    const lines = new Map<string, EventLine>();
    for (const event of events) {
        if (event.eventType === 'ORDER_CREATED' || event.eventType === 'ORDER_UPDATED') {
            for (const line of event.lines) {
                if (line.lineId) lines.set(line.lineId, line);
            }
        } else if (event.eventType === 'RESTAURANT_CHECK_SPLIT') {
            for (const line of event.movedLines ?? []) {
                if (line.lineId) lines.set(line.lineId, line);
            }
        }
    }
    const catalog = getCachedCatalog();
    const result: LocalStockDeduction[] = [];
    for (const kotLine of kot.lines) {
        const line = lines.get(kotLine.lineId);
        if (!line?.productId || line.productId.startsWith('custom_')) continue;
        const type = catalog.find((p) => p.id === line.productId)?.productType || line.productType;
        if (isServiceProductType(type)) continue;
        result.push({
            productId: line.productId,
            quantity: kot.ticketKind === 'VOID' ? -kotLine.quantity : kotLine.quantity,
        });
    }
    return result;
}

/** Server stock minus offline sales that the server has not yet received. */
function pendingOfflineStockDeductions(): Map<string, Decimal> {
    const pending = new Map<string, Decimal>();
    try {
        const state = getAllSyncState();
        const events = getAllEvents();
        for (const event of events) {
            if (
                event.eventType !== 'SALE_COMPLETED' &&
                event.eventType !== 'PAYMENT_ADDED' &&
                event.eventType !== 'RESTAURANT_KOT_FIRED'
            ) continue;
            const status = state[event.key]?.status ?? 'PENDING';
            if (status === 'SYNCED' || status === 'CANCELLED') continue;

            let deductions = event.stockDeductions ?? [];
            if (event.eventType === 'RESTAURANT_KOT_FIRED' && !event.stockDeductions) {
                deductions = legacyRestaurantKotDeductions(event, events);
            }
            for (const d of deductions) {
                const qty = Number(d.quantity);
                if (!Number.isFinite(qty) || qty === 0) continue;
                pending.set(
                    d.productId,
                    (pending.get(d.productId) ?? new Decimal(0)).plus(qty),
                );
            }
        }
    } catch (err) {
        console.warn('[OfflineCatalog] Could not read pending offline stock deductions:', err);
    }
    return pending;
}

async function syncProductCatalogOnce(): Promise<CachedProduct[]> {
    try {
        if (!canSyncPosCatalogFromCache()) {
            return getCachedCatalog();
        }
        const fetchChanges = new Set<string>();
        catalogFetchChanges = fetchChanges;
        let res;
        try {
            res = await apiClient.get('/inventory/pos/catalog', { silentForbidden: true });
        } finally {
            catalogFetchChanges = null;
        }
        interface StockLevelRow {
            product_id: string;
            product_name: string;
            sku?: string;
            barcode?: string;
            selling_price?: string;
            average_cost?: string;
            total_stock?: string;
            nearest_expiry?: string;
            is_taxable?: boolean;
            tax_rate?: string;
            product_type?: string;
            generic_name?: string;
            category?: string;
            category_id?: string | null;
            kitchen_station?: string | null;
            default_sales_department_id?: string | null;
            category_default_sales_department_id?: string | null;
            uoms?: CachedProductUom[];
        }

        const stockLevels: StockLevelRow[] = res.data?.data || [];

        const missingUomProducts: string[] = [];

        const products: CachedProduct[] = stockLevels
            .map((item: StockLevelRow) => {
                const sellingPrice = parseFloat(item.selling_price || '0');
                const averageCost = parseFloat(item.average_cost || '0');

                let uoms: CachedProductUom[] = item.uoms || [];
                if (!uoms || uoms.length === 0) {
                    missingUomProducts.push(`${item.product_name} (${item.product_id})`);
                    uoms = [{
                        uomId: `default-${item.product_id}`,
                        name: 'PIECE',
                        symbol: 'PIECE',
                        conversionFactor: 1,
                        isDefault: true,
                        price: sellingPrice,
                        cost: averageCost,
                    }];
                }

                return {
                    id: item.product_id,
                    name: item.product_name,
                    sku: item.sku || '',
                    barcode: item.barcode || '',
                    category: item.category || undefined,
                    categoryId: item.category_id ?? null,
                    kitchenStation: item.kitchen_station ?? null,
                    defaultSalesDepartmentId: item.default_sales_department_id ?? null,
                    categoryDefaultSalesDepartmentId:
                        item.category_default_sales_department_id ?? null,
                    sellingPrice,
                    costPrice: averageCost,
                    isTaxable: item.is_taxable ?? false,
                    taxRate: parseFloat(item.tax_rate || '0'),
                    stockOnHand: parseFloat(item.total_stock || '0'),
                    nearestExpiry: item.nearest_expiry || undefined,
                    uoms,
                    productType: (item.product_type || 'inventory') as CachedProduct['productType'],
                    genericName: item.generic_name || undefined,
                };
            });

        if (missingUomProducts.length > 0) {
            console.warn(
                `[offlineCatalog] ${missingUomProducts.length} product(s) have no product_uoms and no base_uom_id — ` +
                'POS uses a synthetic PIECE fallback; repair product master data. Examples:',
                missingUomProducts.slice(0, 3).join('; '),
            );
        }

        // Persist catalog
        const pendingOffline = pendingOfflineStockDeductions();
        const currentStock = fetchChanges.size > 0 ? getLocalStock() : {};
        const currentCatalog = fetchChanges.size > 0
            ? new Map(getCachedCatalog().map((p) => [p.id, p]))
            : new Map<string, CachedProduct>();

        for (let i = 0; i < products.length; i++) {
            let product = normalizeCatalogUoms(products[i]);
            const pending = pendingOffline.get(product.id);
            if (pending) {
                product = {
                    ...product,
                    stockOnHand: Math.max(0, new Decimal(product.stockOnHand).minus(pending).toNumber()),
                };
            }
            // This response may predate a sale or cancellation made while it was loading.
            if (fetchChanges.has(product.id)) {
                const local = currentStock[product.id] ?? currentCatalog.get(product.id)?.stockOnHand;
                if (local !== undefined) product = { ...product, stockOnHand: local };
            }
            products[i] = product;
        }
        setCachedCatalog(products);

        // Build stock mirror
        const stock: LocalStockMap = {};
        for (const p of products) {
            stock[p.id] = p.stockOnHand;
        }
        setLocalStock(stock);

        if (fetchChanges.size > 0) {
            notifyCatalogSynced();
            setTimeout(() => {
                void refreshProductCatalogAfterStockChange().catch(() => undefined);
            }, 0);
        }

        // DocumentTax offline snapshot (definitions / mappings / exemptions)
        await syncTaxSnapshot();

        // Sales Department master for offline attribution stamps
        try {
            const { warmSalesDepartmentOfflineCache } = await import(
                '../lib/salesDepartmentOfflineCache'
            );
            await warmSalesDepartmentOfflineCache({
                listDepartments: async () => {
                    const dRes = await apiClient.get('/sales-departments', {
                        params: { activeOnly: false },
                        silentForbidden: true,
                    } as never);
                    return (dRes.data?.data ?? []) as Array<{
                        id: string;
                        code: string;
                        name: string;
                        isActive: boolean;
                        archivedAt?: string | null;
                    }>;
                },
                getPolicy: async () => {
                    const pRes = await apiClient.get('/sales-departments/policy', {
                        silentForbidden: true,
                    } as never);
                    return (pRes.data?.data ?? {
                        stationMappingEnabled: false,
                        mandatoryAttribution: false,
                        fallbackDepartmentId: null,
                    }) as {
                        stationMappingEnabled: boolean;
                        mandatoryAttribution: boolean;
                        fallbackDepartmentId: string | null;
                    };
                },
            });
        } catch {
            // Non-fatal — stamp UNRESOLVED_OFFLINE when cache empty
        }

        notifyCatalogSynced();
        return products;
    } catch (err) {
        console.error('[OfflineCatalog] Failed to sync product catalog:', err);
        // Fall back to existing cache
        return getCachedCatalog();
    }
}

// ── Offline search ────────────────────────────────────────────
/**
 * Search the locally cached product catalog by name, SKU, or barcode.
 * Returns results filtered by local stock availability.
 */
export function searchCachedProducts(query: string, limit = 60): CachedProduct[] {
    if (!query || query.trim().length === 0) return [];

    const products = getCachedCatalog();
    const localStock = getLocalStock();
    const term = query.toLowerCase();
    const today = new Date().toISOString().slice(0, 10);
    const out: CachedProduct[] = [];

    for (const p of products) {
        if (out.length >= limit) break;

        const stock = localStock[p.id] ?? p.stockOnHand;
        const hasStock = p.productType === 'service' || stock > 0;
        if (!hasStock) continue;

        if (p.nearestExpiry && p.productType !== 'service' && p.nearestExpiry <= today) {
            continue;
        }

        if (
            !p.name.toLowerCase().includes(term) &&
            !p.sku.toLowerCase().includes(term) &&
            !p.barcode.toLowerCase().includes(term) &&
            !(p.genericName?.toLowerCase().includes(term) ?? false) &&
            !(p.category?.toLowerCase().includes(term) ?? false)
        ) {
            continue;
        }

        out.push({
            ...p,
            stockOnHand: localStock[p.id] ?? p.stockOnHand,
        });
    }

    return out;
}

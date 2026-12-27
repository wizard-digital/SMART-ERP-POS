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

import apiClient from '../utils/api';
import { normalizeUomOverride, resolveUomValue } from '@shared/utils/uom-pricing';
import type { TaxDefinitionLike } from '@shared/utils/taxCompute';
import { persistLocalStorage, isQuotaExceededError } from '../lib/originStorageQuota';

// ── Storage keys ──────────────────────────────────────────────
const CATALOG_KEY = 'pos_product_catalog';
const STOCK_KEY = 'pos_local_stock';
const SYNC_KEY = 'pos_catalog_last_sync';
const CART_KEY = 'pos_persisted_cart_v2';
const TAX_SNAPSHOT_KEY = 'pos_tax_snapshot_v1';

/** SAP/Odoo POS: background catalog refresh interval (not per keystroke). */
export const CATALOG_STALE_MS = 5 * 60 * 1000;

/** Fired on window after syncProductCatalog() succeeds — POS search listens. */
export const POS_CATALOG_SYNCED_EVENT = 'pos:catalog-synced';

/** Permissions that may call GET /inventory/pos/catalog (must match server). */
const POS_CATALOG_PERMISSIONS = ['pos.read', 'restaurant.read'] as const;

let catalogSyncInFlight: Promise<CachedProduct[]> | null = null;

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
        const hasPrice = normalizeUomOverride(uom.price) !== null;
        const hasCost = normalizeUomOverride(uom.cost) !== null;
        if (hasPrice && hasCost) return uom;
        const nextPrice = hasPrice
            ? uom.price
            : resolveUomValue(product.sellingPrice, uom.conversionFactor);
        const nextCost = hasCost
            ? uom.cost
            : resolveUomValue(product.costPrice, uom.conversionFactor);
        if (Number(uom.price) === Number(nextPrice) && Number(uom.cost) === Number(nextCost)
            && uom.price != null && uom.cost != null) {
            return uom;
        }
        changed = true;
        return { ...uom, price: nextPrice, cost: nextCost };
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
    stock[productId] = current - qty;
    setLocalStock(stock);
    return true;
}

/**
 * Restore local stock (e.g. when item removed from cart / sale cancelled).
 */
export function restoreLocalStock(productId: string, qty: number): void {
    const stock = getLocalStock();
    stock[productId] = (stock[productId] ?? 0) + qty;
    setLocalStock(stock);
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

async function syncProductCatalogOnce(): Promise<CachedProduct[]> {
    try {
        if (!canSyncPosCatalogFromCache()) {
            return getCachedCatalog();
        }
        const res = await apiClient.get('/inventory/pos/catalog', { silentForbidden: true });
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
        for (let i = 0; i < products.length; i++) {
            products[i] = normalizeCatalogUoms(products[i]);
        }
        setCachedCatalog(products);

        // Build stock mirror
        const stock: LocalStockMap = {};
        for (const p of products) {
            stock[p.id] = p.stockOnHand;
        }
        setLocalStock(stock);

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

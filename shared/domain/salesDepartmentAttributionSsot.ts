/**
 * Sales Department attribution SSOT
 *
 * Precedence (locked architecture):
 *  1. Explicit authorized line selection
 *  2. Product default
 *  3. Category default
 *  4. Cash register default
 *  5. Restaurant station mapping — ONLY when tenant enables it
 *  6. Tenant fallback department
 *  7. Unassigned
 *
 * Offline: stamp at local finalize; sync MUST preserve stamps and MUST NOT
 * re-resolve from current server defaults. Missing offline stamps → UNRESOLVED_OFFLINE
 * or LEGACY — never invent from live product config.
 *
 * Category snapshots are independent of department and must not live-join for history.
 */

export const SALES_DEPARTMENT_ATTRIBUTION_SOURCES = [
  'EXPLICIT',
  'PRODUCT',
  'CATEGORY',
  'REGISTER',
  'STATION',
  'FALLBACK',
  'UNASSIGNED',
  'LEGACY',
  'UNRESOLVED_OFFLINE',
] as const;

export type SalesDepartmentAttributionSource =
  (typeof SALES_DEPARTMENT_ATTRIBUTION_SOURCES)[number];

export const LEGACY_CATEGORY_LABEL = 'Uncategorized (Legacy)';
export const UNASSIGNED_DEPARTMENT_LABEL = 'Unassigned';
export const LEGACY_DEPARTMENT_LABEL = 'Unassigned (Legacy)';

export interface SalesDepartmentRef {
  id: string;
  code: string;
  name: string;
  isActive: boolean;
  archivedAt?: string | null;
}

export interface AttributionPolicy {
  /** Station→dept mapping (default false) */
  stationMappingEnabled: boolean;
  /** Fail closed when unresolved (default false) */
  mandatoryAttribution: boolean;
  fallbackDepartmentId: string | null;
}

export interface LineAttributionInput {
  /** Authorized explicit override (already permission-checked upstream) */
  explicitDepartmentId?: string | null;
  /** Stamps already present on offline/order line — preserve, do not re-resolve */
  preserved?: {
    salesDepartmentId?: string | null;
    salesDepartmentCode?: string | null;
    salesDepartmentName?: string | null;
    attributionSource?: SalesDepartmentAttributionSource | null;
    productCategoryId?: string | null;
    productCategoryName?: string | null;
  } | null;
  productDefaultDepartmentId?: string | null;
  categoryDefaultDepartmentId?: string | null;
  registerDefaultDepartmentId?: string | null;
  stationDefaultDepartmentId?: string | null;
  /** Product category at resolve time (for snapshot — not live-joined later) */
  productCategoryId?: string | null;
  productCategoryName?: string | null;
}

export interface LineAttributionResult {
  salesDepartmentId: string | null;
  salesDepartmentCode: string | null;
  salesDepartmentName: string | null;
  attributionSource: SalesDepartmentAttributionSource;
  productCategoryId: string | null;
  productCategoryName: string | null;
  unresolved: boolean;
}

function deptLookup(
  id: string | null | undefined,
  byId: Map<string, SalesDepartmentRef>
): SalesDepartmentRef | null {
  if (!id) return null;
  const d = byId.get(id);
  if (!d) return null;
  // Archived still valid for historical/explicit correction; defaults should be active
  return d;
}

function activeDept(
  id: string | null | undefined,
  byId: Map<string, SalesDepartmentRef>
): SalesDepartmentRef | null {
  const d = deptLookup(id, byId);
  if (!d) return null;
  if (!d.isActive || d.archivedAt) return null;
  return d;
}

function stampFromDept(
  d: SalesDepartmentRef,
  source: SalesDepartmentAttributionSource,
  categoryId: string | null,
  categoryName: string | null
): LineAttributionResult {
  return {
    salesDepartmentId: d.id,
    salesDepartmentCode: d.code,
    salesDepartmentName: d.name,
    attributionSource: source,
    productCategoryId: categoryId,
    productCategoryName: categoryName,
    unresolved: false,
  };
}

function snapshotCategory(
  categoryId: string | null | undefined,
  categoryName: string | null | undefined
): { productCategoryId: string | null; productCategoryName: string | null } {
  const id = categoryId ?? null;
  const name =
    categoryName && String(categoryName).trim()
      ? String(categoryName).trim()
      : id
        ? null
        : null;
  if (!id && !name) {
    return { productCategoryId: null, productCategoryName: null };
  }
  return {
    productCategoryId: id,
    productCategoryName: name || 'Uncategorized',
  };
}

/**
 * True when the line already carries an offline/order attribution decision
 * (including explicit Unassigned / Unresolved). Sync must not re-resolve.
 */
export function hasPreservedAttribution(
  preserved: LineAttributionInput['preserved']
): boolean {
  if (!preserved) return false;
  if (preserved.attributionSource) return true;
  if (preserved.salesDepartmentId) return true;
  // Explicit empty decision with code/name snapshots
  if (preserved.salesDepartmentCode || preserved.salesDepartmentName) return true;
  return false;
}

/**
 * Pure resolver — no I/O. Callers supply department map + policy + line context.
 */
export function resolveSaleLineAttribution(
  input: LineAttributionInput,
  departmentsById: Map<string, SalesDepartmentRef>,
  policy: AttributionPolicy
): LineAttributionResult {
  const cat = snapshotCategory(input.productCategoryId, input.productCategoryName);

  // ── Preserve offline / draft stamps ─────────────────────────
  if (hasPreservedAttribution(input.preserved)) {
    const p = input.preserved!;
    const source = (p.attributionSource ||
      (p.salesDepartmentId ? 'EXPLICIT' : 'UNRESOLVED_OFFLINE')) as SalesDepartmentAttributionSource;
    const preservedCat =
      p.productCategoryId != null || p.productCategoryName != null
        ? snapshotCategory(p.productCategoryId, p.productCategoryName)
        : cat;
    return {
      salesDepartmentId: p.salesDepartmentId ?? null,
      salesDepartmentCode: p.salesDepartmentCode ?? null,
      salesDepartmentName: p.salesDepartmentName ?? null,
      attributionSource: source,
      productCategoryId: preservedCat.productCategoryId,
      productCategoryName: preservedCat.productCategoryName,
      unresolved:
        !p.salesDepartmentId &&
        (source === 'UNASSIGNED' ||
          source === 'UNRESOLVED_OFFLINE' ||
          source === 'LEGACY'),
    };
  }

  // 1. Explicit
  const explicit = activeDept(input.explicitDepartmentId, departmentsById);
  if (explicit) {
    return stampFromDept(explicit, 'EXPLICIT', cat.productCategoryId, cat.productCategoryName);
  }

  // 2. Product
  const fromProduct = activeDept(input.productDefaultDepartmentId, departmentsById);
  if (fromProduct) {
    return stampFromDept(fromProduct, 'PRODUCT', cat.productCategoryId, cat.productCategoryName);
  }

  // 3. Category
  const fromCategory = activeDept(input.categoryDefaultDepartmentId, departmentsById);
  if (fromCategory) {
    return stampFromDept(fromCategory, 'CATEGORY', cat.productCategoryId, cat.productCategoryName);
  }

  // 4. Register
  const fromRegister = activeDept(input.registerDefaultDepartmentId, departmentsById);
  if (fromRegister) {
    return stampFromDept(fromRegister, 'REGISTER', cat.productCategoryId, cat.productCategoryName);
  }

  // 5. Station (opt-in only)
  if (policy.stationMappingEnabled) {
    const fromStation = activeDept(input.stationDefaultDepartmentId, departmentsById);
    if (fromStation) {
      return stampFromDept(fromStation, 'STATION', cat.productCategoryId, cat.productCategoryName);
    }
  }

  // 6. Fallback
  const fromFallback = activeDept(policy.fallbackDepartmentId, departmentsById);
  if (fromFallback) {
    return stampFromDept(fromFallback, 'FALLBACK', cat.productCategoryId, cat.productCategoryName);
  }

  // 7. Unassigned
  return {
    salesDepartmentId: null,
    salesDepartmentCode: null,
    salesDepartmentName: null,
    attributionSource: 'UNASSIGNED',
    productCategoryId: cat.productCategoryId,
    productCategoryName: cat.productCategoryName,
    unresolved: true,
  };
}

/** Report label for department dimension — never invent names from live master. */
export function departmentReportLabel(row: {
  salesDepartmentId?: string | null;
  salesDepartmentCode?: string | null;
  salesDepartmentName?: string | null;
  attributionSource?: string | null;
}): string {
  if (row.salesDepartmentName && row.salesDepartmentName.trim()) {
    return row.salesDepartmentName.trim();
  }
  if (row.salesDepartmentCode && row.salesDepartmentCode.trim()) {
    return row.salesDepartmentCode.trim();
  }
  if (row.attributionSource === 'LEGACY' || row.attributionSource == null) {
    return LEGACY_DEPARTMENT_LABEL;
  }
  return UNASSIGNED_DEPARTMENT_LABEL;
}

/**
 * Historical category label for reports.
 * NEVER falls back to live products.category — that would rewrite history.
 */
export function categoryReportLabel(row: {
  productCategoryId?: string | null;
  productCategoryName?: string | null;
}): string {
  if (row.productCategoryName && row.productCategoryName.trim()) {
    return row.productCategoryName.trim();
  }
  // Null snapshot = pre-feature or unknown at finalize
  return LEGACY_CATEGORY_LABEL;
}

/** Stable API / POS error code when tenant requires department on every line. */
export const ERR_SALES_DEPT_MANDATORY = 'ERR_SALES_DEPT_MANDATORY';

export function assertMandatoryAttribution(
  results: LineAttributionResult[],
  policy: AttributionPolicy
): void {
  if (!policy.mandatoryAttribution) return;
  const bad = results.filter((r) => r.unresolved || !r.salesDepartmentId);
  if (bad.length > 0) {
    const err = new Error(
      `Sales Department attribution is mandatory for this tenant (${bad.length} unassigned line(s)). Assign a product, category, register, or fallback department — or clear mandatory attribution.`
    );
    (err as Error & { code?: string }).code = ERR_SALES_DEPT_MANDATORY;
    throw err;
  }
}

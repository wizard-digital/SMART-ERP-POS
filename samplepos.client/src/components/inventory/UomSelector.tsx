/**
 * Reusable UoM Selector Component
 *
 * Follows the canonical ERP MUoM rule:
 * Display unit cost = base-unit cost × factorToBase (or costOverride if set).
 *
 * Cost is computed LOCALLY and synchronously via computeUnitCost(),
 * never derived from an async server-side displayCost. This ensures
 * the cost is always correct immediately on UOM selection.
 *
 * Used in: Purchase Orders, Goods Receipts, Products Management, Transfers
 *
 * Invariant: never emit vague "Base" / "Base UoM" — always a real unit label.
 */

import { useEffect, useMemo, useRef } from 'react';
import { useProductWithUoms, type ProductUomDetail } from '../../hooks/useProductWithUoms';
import { computeUnitCost } from '../../utils/uom';
import { pickEntryUomLabel } from '../../../../shared/utils/entryUomSsot';

interface UomSelectorProps {
  productId: string;
  baseCost: number | string;
  selectedUomId?: string | null;
  disabled?: boolean;
  onChange: (params: {
    uomId: string | null;
    newCost: string;
    conversionFactor: string;
    uomName: string;
    /** True when the selector synchronizes loaded data rather than a user selection. */
    initial?: boolean;
  }) => void;
  className?: string;
  /** Pre-fetched UoMs — when provided, skips the per-product API call */
  prefetchedUoms?: ProductUomDetail[];
}

function labelOf(u: ProductUomDetail): string {
  return pickEntryUomLabel(u.uomSymbol, u.uomName);
}

export function UomSelector({
  productId,
  baseCost,
  selectedUomId,
  disabled = false,
  onChange,
  className = '',
  prefetchedUoms,
}: UomSelectorProps) {
  const { data: productWithUoms } = useProductWithUoms(prefetchedUoms ? undefined : productId);
  const uoms = useMemo(
    () => prefetchedUoms || productWithUoms?.uoms || [],
    [prefetchedUoms, productWithUoms],
  );

  const syncedUomRef = useRef<string | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const defaultUom = useMemo(
    () => uoms.find((u) => u.isDefault) || uoms[0] || null,
    [uoms],
  );
  const baseUomLabel = useMemo(
    () => (defaultUom ? labelOf(defaultUom) : 'PCS'),
    [defaultUom],
  );

  const emitDefault = (initial = false) => {
    if (!defaultUom) {
      onChangeRef.current({
        uomId: null,
        newCost: computeUnitCost(baseCost),
        conversionFactor: '1',
        uomName: 'PCS',
        initial,
      });
      return;
    }
    onChangeRef.current({
      uomId: defaultUom.uomId,
      newCost: computeUnitCost(baseCost, defaultUom.conversionFactor, defaultUom.costOverride),
      conversionFactor: String(defaultUom.conversionFactor),
      uomName: labelOf(defaultUom),
      initial,
    });
  };

  // When server UOM data loads with a pre-selected UOM,
  // ensure the parent's displayed cost reflects baseCost × factor, computed locally.
  useEffect(() => {
    if (disabled) return;
    if (uoms.length === 0) return;

    if (!selectedUomId) {
      // No selection → stock/default UoM (real name), never "Base UoM"
      if (syncedUomRef.current === '__default__') return;
      syncedUomRef.current = '__default__';
      emitDefault(true);
      return;
    }

    if (syncedUomRef.current === selectedUomId) return;

    const selected = uoms.find((u) => u.uomId === selectedUomId || u.id === selectedUomId);
    if (!selected) {
      syncedUomRef.current = '__orphan__';
      emitDefault(true);
      return;
    }

    syncedUomRef.current = selectedUomId;
    onChangeRef.current({
      uomId: selected.uomId,
      newCost: computeUnitCost(baseCost, selected.conversionFactor, selected.costOverride),
      conversionFactor: String(selected.conversionFactor),
      uomName: labelOf(selected),
      initial: true,
    });
  }, [disabled, selectedUomId, uoms, baseCost, defaultUom]);

  const handleChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const value = e.target.value;
    if (uoms.length === 0) return;

    syncedUomRef.current = value || '__default__';

    if (value === '') {
      emitDefault();
      return;
    }

    const selected = uoms.find((u) => u.uomId === value || u.id === value);
    if (!selected) return;

    onChange({
      uomId: selected.uomId,
      newCost: computeUnitCost(baseCost, selected.conversionFactor, selected.costOverride),
      conversionFactor: String(selected.conversionFactor),
      uomName: labelOf(selected),
    });
  };

  return (
    <select
      value={selectedUomId || defaultUom?.uomId || ''}
      onChange={handleChange}
      disabled={disabled}
      className={className || 'ml-2 px-2 py-1 text-xs border border-gray-300 rounded'}
      aria-label="Unit of Measure"
      data-uom-selector="true"
    >
      {uoms.length === 0 ? (
        <option value="">PCS</option>
      ) : (
        uoms.map((u) => (
          <option key={u.uomId} value={u.uomId}>
            {u.isDefault
              ? `${labelOf(u)} (stock unit)`
              : `1 ${labelOf(u)} = ${parseFloat(u.conversionFactor).toString()} ${baseUomLabel}`}
          </option>
        ))
      )}
    </select>
  );
}

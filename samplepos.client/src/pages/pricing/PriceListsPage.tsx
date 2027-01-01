/**
 * Commercial selling price lists — Wholesale / Distributor / extra lists.
 * Retail stays on the product catalog selling price.
 */

import { Can } from '../../authorization/Can';
import { useCallback, useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import Layout from '../../components/Layout';
import PricingTabs from '../../components/PricingTabs';
import { pricingApi } from '../../api/pricing';
import { useMultiPriceEnabled } from '../../hooks/useMultiPriceEnabled';
import { extractApiError } from '../../utils/extractApiError';
import { CURRENCY_CONFIG, formatCurrency } from '../../utils/currency';
import apiClient from '../../utils/api';
import type { SellingPriceList, SellingPriceListExclusion, SellingPriceListItem } from '../../types/pricing';
import { sellingPriceListCreatePayload } from '../../utils/sellingPriceListCreate';
import { sellingPriceListItemPayload } from '../../utils/sellingPriceListItem';
import {
  sellingPriceListDiscountPercent,
  sellingPriceListRoundingExplanation,
} from '../../utils/sellingPriceListRule';

interface ProductOption {
  id: string;
  name: string;
  sku?: string;
}

interface ProductUomOption {
  uomId: string;
  name: string;
}

export default function PriceListsPage() {
  const { data: multiPrice } = useMultiPriceEnabled();
  const [lists, setLists] = useState<SellingPriceList[]>([]);
  const [selectedListId, setSelectedListId] = useState('');
  const [items, setItems] = useState<SellingPriceListItem[]>([]);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(false);
  const [productSearch, setProductSearch] = useState('');
  const [productResults, setProductResults] = useState<ProductOption[]>([]);
  const [selectedProduct, setSelectedProduct] = useState<ProductOption | null>(null);
  const [productUoms, setProductUoms] = useState<ProductUomOption[]>([]);
  const [uomId, setUomId] = useState('');
  const [unitPrice, setUnitPrice] = useState('');
  const [newCode, setNewCode] = useState('');
  const [newName, setNewName] = useState('');
  const [defaultMethod, setDefaultMethod] = useState<'NONE' | 'DISCOUNT_PERCENT'>('NONE');
  const [adjustmentValue, setAdjustmentValue] = useState('');
  const [roundingPolicy, setRoundingPolicy] = useState<'HALF_UP' | 'UP' | 'DOWN' | 'HALF_EVEN'>('HALF_UP');
  const [missingPricePolicy, setMissingPricePolicy] = useState<'INHERIT' | 'FALLBACK_RETAIL' | 'STRICT'>('INHERIT');
  const [exclusions, setExclusions] = useState<SellingPriceListExclusion[]>([]);
  const [excludeSearch, setExcludeSearch] = useState('');
  const [excludeResults, setExcludeResults] = useState<ProductOption[]>([]);

  const selectedList = useMemo(
    () => lists.find((list) => list.id === selectedListId) ?? null,
    [lists, selectedListId],
  );

  const loadLists = useCallback(async () => {
    const data = await pricingApi.listPriceLists();
    setLists(data);
    setSelectedListId((current) => current || data.find((list) => !list.isRetail)?.id || '');
  }, []);

  const loadExclusions = useCallback(async () => {
    if (!selectedListId || selectedList?.isRetail) {
      setExclusions([]);
      return;
    }
    const data = await pricingApi.listPriceListExclusions(selectedListId);
    setExclusions(data);
  }, [selectedListId, selectedList?.isRetail]);

  const loadItems = useCallback(async () => {
    if (!selectedListId || selectedList?.isRetail) {
      setItems([]);
      return;
    }
    setLoading(true);
    try {
      const result = await pricingApi.listPriceListItems(selectedListId, {
        search: search.trim() || undefined,
        limit: 100,
      });
      setItems(result.data);
    } catch (err) {
      toast.error(extractApiError(err));
    } finally {
      setLoading(false);
    }
  }, [selectedListId, selectedList?.isRetail, search]);

  useEffect(() => {
    if (!multiPrice?.enabled) return;
    loadLists().catch((err) => toast.error(extractApiError(err)));
  }, [multiPrice?.enabled, loadLists]);

  useEffect(() => {
    loadItems().catch(() => undefined);
  }, [loadItems]);

  useEffect(() => {
    loadExclusions().catch(() => undefined);
  }, [loadExclusions]);

  useEffect(() => {
    if (!selectedList || selectedList.isRetail) return;
    setDefaultMethod(selectedList.defaultMethod === 'DISCOUNT_PERCENT' ? 'DISCOUNT_PERCENT' : 'NONE');
    setAdjustmentValue(selectedList.adjustmentValue != null ? String(selectedList.adjustmentValue) : '');
    setRoundingPolicy(selectedList.roundingPolicy ?? 'HALF_UP');
    setMissingPricePolicy(selectedList.missingPricePolicy ?? 'INHERIT');
  }, [selectedList]);

  useEffect(() => {
    if (excludeSearch.trim().length < 2) {
      setExcludeResults([]);
      return;
    }
    const handle = setTimeout(async () => {
      try {
        const response = await apiClient.get('/products', { params: { search: excludeSearch, limit: 10 } });
        const rows = (response.data?.data ?? []) as Record<string, unknown>[];
        setExcludeResults(rows.map((row) => ({
          id: String(row.id),
          name: String(row.name ?? ''),
          sku: row.sku ? String(row.sku) : undefined,
        })));
      } catch {
        setExcludeResults([]);
      }
    }, 250);
    return () => clearTimeout(handle);
  }, [excludeSearch]);

  useEffect(() => {
    if (selectedProduct || productSearch.trim().length < 2) {
      setProductResults([]);
      return;
    }
    const handle = setTimeout(async () => {
      try {
        const response = await apiClient.get('/products', { params: { search: productSearch, limit: 10 } });
        const rows = (response.data?.data ?? []) as Record<string, unknown>[];
        setProductResults(rows.map((row) => ({
          id: String(row.id),
          name: String(row.name ?? ''),
          sku: row.sku ? String(row.sku) : undefined,
        })));
      } catch {
        setProductResults([]);
      }
    }, 250);
    return () => clearTimeout(handle);
  }, [productSearch, selectedProduct]);

  const selectProduct = async (product: ProductOption) => {
    setSelectedProduct(product);
    setProductSearch(product.name);
    setProductResults([]);
    setUomId('');
    try {
      const response = await apiClient.get(`/products/${product.id}/uoms`);
      const rows = (response.data?.data ?? []) as Array<Record<string, unknown>>;
      setProductUoms(rows.map((row) => ({
        uomId: String(row.uomId ?? row.uom_id ?? ''),
        name: String(row.uomName ?? row.name ?? row.uom_name ?? 'Unit'),
      })).filter((row) => row.uomId));
    } catch {
      setProductUoms([]);
    }
  };

  const itemPayload = sellingPriceListItemPayload({
    productId: selectedProduct?.id,
    uomId,
    unitPrice,
  });

  const handleSaveItem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedListId || !itemPayload) {
      toast.error('Enter a valid unit price');
      return;
    }
    try {
      await pricingApi.upsertPriceListItem(selectedListId, itemPayload);
      toast.success('List price saved');
      setUnitPrice('');
      await loadItems();
    } catch (err) {
      toast.error(extractApiError(err));
    }
  };

  const createPayload = sellingPriceListCreatePayload(newCode, newName);

  const handleCreateList = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!createPayload) {
      toast.error('Enter a list code and name');
      return;
    }
    try {
      const created = await pricingApi.createPriceList(createPayload);
      toast.success('Price list created');
      setNewCode('');
      setNewName('');
      await loadLists();
      setSelectedListId(created.id);
    } catch (err) {
      toast.error(extractApiError(err));
    }
  };

  return (
    <Layout>
      <PricingTabs />
      <div className="p-6 space-y-6">
        <div>
          <h1 className="text-xl font-semibold text-gray-900">Price lists</h1>
          <p className="text-sm text-gray-500 mt-1">
            Retail stays on the product selling price. Set a list rule for automatic Wholesale, Distributor, or extra-list prices. Use the editor below only for exceptions.
          </p>
        </div>

        {!multiPrice?.enabled ? (
          <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
            Multi-price lists are off. Enable them in Settings → System.
          </div>
        ) : (
          <>
            <div className="flex flex-wrap gap-2">
              {lists.map((list) => (
                <button
                  key={list.id}
                  type="button"
                  onClick={() => setSelectedListId(list.id)}
                  className={`px-3 py-1.5 rounded-md text-sm border ${
                    selectedListId === list.id
                      ? 'bg-blue-50 border-blue-400 text-blue-700'
                      : 'bg-white border-gray-200 text-gray-700'
                  }`}
                >
                  {list.name}
                  {list.isRetail ? ' (catalog)' : ''}
                </button>
              ))}
            </div>

            <Can permission="pricing.manage">
              <form onSubmit={handleCreateList} className="flex flex-wrap gap-2 items-end">
                <div>
                  <label className="block text-xs text-gray-500">New list code</label>
                  <input
                    value={newCode}
                    onChange={(e) => setNewCode(e.target.value)}
                    className="mt-1 px-2 py-1.5 border rounded-md text-sm"
                    placeholder="e.g. TRADE"
                    required
                    maxLength={40}
                  />
                </div>
                <div>
                  <label className="block text-xs text-gray-500">Name</label>
                  <input
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                    className="mt-1 px-2 py-1.5 border rounded-md text-sm"
                    placeholder="e.g. Trade"
                    required
                    maxLength={255}
                  />
                </div>
                <button
                  type="submit"
                  disabled={!createPayload}
                  className="px-3 py-1.5 bg-blue-600 text-white rounded-md text-sm disabled:opacity-50"
                >
                  Add list
                </button>
              </form>
            </Can>

            {selectedList?.isRetail ? (
              <p className="text-sm text-gray-600">
                Retail prices are maintained on each product. Open Inventory to change catalog selling prices.
              </p>
            ) : selectedList ? (
              <>
                <Can permission="pricing.manage">
                  <form
                    className="rounded-lg border bg-white p-4 space-y-3"
                    onSubmit={async (e) => {
                      e.preventDefault();
                      const percent = sellingPriceListDiscountPercent(adjustmentValue);
                      if (defaultMethod === 'DISCOUNT_PERCENT' && percent == null) {
                        toast.error('Enter a discount percent from 0 to 99.99, with at most 2 decimal places');
                        return;
                      }
                      try {
                        await pricingApi.updatePriceList(selectedList.id, {
                          defaultMethod,
                          adjustmentValue: defaultMethod === 'DISCOUNT_PERCENT' ? percent : null,
                          roundingPolicy,
                          missingPricePolicy: missingPricePolicy === 'INHERIT' ? null : missingPricePolicy,
                        });
                        toast.success('List rule saved');
                        await loadLists();
                      } catch (err) {
                        toast.error(extractApiError(err));
                      }
                    }}
                  >
                    <div className="grid gap-3 md:grid-cols-4">
                      <div>
                        <label className="block text-xs text-gray-500">Default pricing method</label>
                        <select
                          value={defaultMethod}
                          onChange={(e) => setDefaultMethod(e.target.value === 'DISCOUNT_PERCENT' ? 'DISCOUNT_PERCENT' : 'NONE')}
                          className="mt-1 w-full px-2 py-1.5 border rounded-md text-sm"
                        >
                          <option value="NONE">No automatic rule</option>
                          <option value="DISCOUNT_PERCENT">Retail less percent</option>
                        </select>
                      </div>
                      <div>
                        <label className="block text-xs text-gray-500">Percent off retail</label>
                        <input
                          value={adjustmentValue}
                          onChange={(e) => setAdjustmentValue(e.target.value)}
                          className="mt-1 w-full px-2 py-1.5 border rounded-md text-sm"
                          inputMode="decimal"
                          placeholder="0–99.99"
                          disabled={defaultMethod !== 'DISCOUNT_PERCENT'}
                        />
                      </div>
                      <div>
                        <label className="block text-xs text-gray-500">Rounding</label>
                        <select
                          value={roundingPolicy}
                          onChange={(e) => setRoundingPolicy(e.target.value as typeof roundingPolicy)}
                          className="mt-1 w-full px-2 py-1.5 border rounded-md text-sm"
                        >
                          <option value="HALF_UP">Nearest, half rounds up</option>
                          <option value="UP">Always up</option>
                          <option value="DOWN">Always down</option>
                          <option value="HALF_EVEN">Nearest, half rounds to even</option>
                        </select>
                      </div>
                      <div>
                        <label className="block text-xs text-gray-500">Missing-price policy</label>
                        <select
                          value={missingPricePolicy}
                          onChange={(e) => setMissingPricePolicy(e.target.value as typeof missingPricePolicy)}
                          className="mt-1 w-full px-2 py-1.5 border rounded-md text-sm"
                        >
                          <option value="INHERIT">Use tenant default</option>
                          <option value="FALLBACK_RETAIL">Fall back to Retail and warn</option>
                          <option value="STRICT">Block until a list price exists</option>
                        </select>
                      </div>
                    </div>
                    <p className="text-xs text-gray-500">
                      Automatic prices use Inventory retail, then round to {CURRENCY_CONFIG.decimals} decimal places.
                      Explicit product or unit prices below always win.
                    </p>
                    <p className="text-xs text-gray-500">
                      {sellingPriceListRoundingExplanation(roundingPolicy, CURRENCY_CONFIG.decimals)}
                    </p>
                    <button type="submit" className="px-3 py-1.5 bg-blue-600 text-white rounded-md text-sm">
                      Save list rule
                    </button>
                  </form>
                </Can>

                <Can permission="pricing.manage">
                  <div className="rounded-lg border bg-white p-4 space-y-3">
                    <div className="relative max-w-md">
                      <label className="block text-xs text-gray-500">Exclude product from the automatic rule</label>
                      <input
                        value={excludeSearch}
                        onChange={(e) => setExcludeSearch(e.target.value)}
                        className="mt-1 w-full px-2 py-1.5 border rounded-md text-sm"
                        placeholder="Search product"
                      />
                      {excludeResults.length > 0 && (
                        <div className="absolute z-10 mt-1 w-full bg-white border rounded-md shadow">
                          {excludeResults.map((product) => (
                            <button
                              key={product.id}
                              type="button"
                              onClick={async () => {
                                try {
                                  await pricingApi.addPriceListExclusion(selectedList.id, product.id);
                                  setExcludeSearch('');
                                  setExcludeResults([]);
                                  await loadExclusions();
                                } catch (err) {
                                  toast.error(extractApiError(err));
                                }
                              }}
                              className="block w-full text-left px-3 py-2 text-sm hover:bg-gray-50"
                            >
                              {product.name}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                    {exclusions.length === 0 ? (
                      <p className="text-xs text-gray-500">No excluded products.</p>
                    ) : (
                      <ul className="text-sm space-y-1">
                        {exclusions.map((row) => (
                          <li key={row.id} className="flex items-center justify-between gap-2">
                            <span>{row.productName}</span>
                            <button
                              type="button"
                              className="text-red-600 text-xs"
                              onClick={async () => {
                                try {
                                  await pricingApi.deletePriceListExclusion(row.id);
                                  await loadExclusions();
                                } catch (err) {
                                  toast.error(extractApiError(err));
                                }
                              }}
                            >
                              Remove
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </Can>

                <Can permission="pricing.manage">
                  <form onSubmit={handleSaveItem} className="rounded-lg border bg-white p-4 space-y-3">
                    <div className="grid gap-3 md:grid-cols-4">
                      <div className="md:col-span-2 relative">
                        <label className="block text-xs text-gray-500">Product</label>
                        <input
                          value={productSearch}
                          onChange={(e) => {
                            setProductSearch(e.target.value);
                            setSelectedProduct(null);
                          }}
                          className="mt-1 w-full px-2 py-1.5 border rounded-md text-sm"
                          placeholder="Search product"
                        />
                        {productResults.length > 0 && (
                          <div className="absolute z-10 mt-1 w-full bg-white border rounded-md shadow">
                            {productResults.map((product) => (
                              <button
                                key={product.id}
                                type="button"
                                onClick={() => selectProduct(product)}
                                className="block w-full text-left px-3 py-2 text-sm hover:bg-gray-50"
                              >
                                {product.name}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                      <div>
                        <label className="block text-xs text-gray-500">Unit</label>
                        <select
                          value={uomId}
                          onChange={(e) => setUomId(e.target.value)}
                          className="mt-1 w-full px-2 py-1.5 border rounded-md text-sm"
                        >
                          <option value="">Base / reference unit</option>
                          {productUoms.map((uom) => (
                            <option key={uom.uomId} value={uom.uomId}>{uom.name}</option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="block text-xs text-gray-500">Unit price</label>
                        <input
                          value={unitPrice}
                          onChange={(e) => setUnitPrice(e.target.value)}
                          className="mt-1 w-full px-2 py-1.5 border rounded-md text-sm"
                          inputMode="decimal"
                          required
                        />
                      </div>
                    </div>
                    <button
                      type="submit"
                      disabled={!itemPayload}
                      className="px-3 py-1.5 bg-blue-600 text-white rounded-md text-sm disabled:opacity-50"
                    >
                      Save list price
                    </button>
                  </form>
                </Can>

                <div className="flex gap-2">
                  <input
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Filter saved prices"
                    className="px-2 py-1.5 border rounded-md text-sm"
                  />
                </div>

                <div className="overflow-x-auto border rounded-lg bg-white">
                  <table className="min-w-full text-sm">
                    <thead className="bg-gray-50 text-left text-gray-500">
                      <tr>
                        <th className="px-4 py-2">Product</th>
                        <th className="px-4 py-2">Unit</th>
                        <th className="px-4 py-2">Price</th>
                        <th className="px-4 py-2">Source</th>
                        <th className="px-4 py-2" />
                      </tr>
                    </thead>
                    <tbody>
                      {loading ? (
                        <tr><td className="px-4 py-3 text-gray-500" colSpan={5}>Loading…</td></tr>
                      ) : items.length === 0 ? (
                        <tr><td className="px-4 py-3 text-gray-500" colSpan={5}>No explicit overrides saved. Eligible products use the list rule or retail fallback.</td></tr>
                      ) : items.map((item) => (
                        <tr key={item.id} className="border-t">
                          <td className="px-4 py-2">{item.productName}</td>
                          <td className="px-4 py-2">{item.uomName ?? 'Base'}</td>
                          <td className="px-4 py-2">{formatCurrency(item.unitPrice)}</td>
                          <td className="px-4 py-2 text-gray-600">Explicit override</td>
                          <td className="px-4 py-2 text-right">
                            <Can permission="pricing.manage">
                              <button
                                type="button"
                                className="text-red-600 text-xs"
                                onClick={async () => {
                                  try {
                                    await pricingApi.deletePriceListItem(item.id);
                                    await loadItems();
                                  } catch (err) {
                                    toast.error(extractApiError(err));
                                  }
                                }}
                              >
                                Delete
                              </button>
                            </Can>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            ) : null}
          </>
        )}
      </div>
    </Layout>
  );
}

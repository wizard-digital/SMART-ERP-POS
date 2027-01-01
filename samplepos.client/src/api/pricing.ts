/**
 * Pricing API Client
 * API methods for pricing engine management
 */

import apiClient from '../utils/api';
import type {
  ProductCategory,
  CreateProductCategoryInput,
  UpdateProductCategoryInput,
  CustomerGroupOption,
  PriceGroup,
  CreatePriceGroupInput,
  UpdatePriceGroupInput,
  PriceRule,
  CreatePriceRuleInput,
  UpdatePriceRuleInput,
  ResolvedPrice,
  BulkPriceResult,
  PriceRuleFilters,
  CategoryFilters,
  PaginationMeta,
  SellingPriceList,
  SellingPriceListExclusion,
  SellingPriceListItem,
} from '../types/pricing';

export interface PaginatedResponse<T> {
  data: T[];
  pagination: PaginationMeta;
}

export const pricingApi = {
  // ── Customer Groups (read-only) ──────────────────────

  async listCustomerGroups(isActive?: boolean): Promise<CustomerGroupOption[]> {
    const params: Record<string, string> = {};
    if (isActive !== undefined) params.isActive = String(isActive);
    const response = await apiClient.get('/pricing/customer-groups', { params });
    return response.data.data;
  },

  // ── Price Groups ─────────────────────────────────────

  async listPriceGroups(isActive?: boolean): Promise<PriceGroup[]> {
    const params: Record<string, string> = {};
    if (isActive !== undefined) params.isActive = String(isActive);
    const response = await apiClient.get('/pricing/price-groups', { params });
    return response.data.data;
  },

  async createPriceGroup(data: CreatePriceGroupInput): Promise<PriceGroup> {
    const response = await apiClient.post('/pricing/price-groups', data);
    return response.data.data;
  },

  async updatePriceGroup(id: string, data: UpdatePriceGroupInput): Promise<PriceGroup> {
    const response = await apiClient.put(`/pricing/price-groups/${id}`, data);
    return response.data.data;
  },

  async deletePriceGroup(id: string): Promise<void> {
    await apiClient.delete(`/pricing/price-groups/${id}`);
  },

  // ── Product Categories ───────────────────────────────

  async listCategories(filters?: CategoryFilters): Promise<PaginatedResponse<ProductCategory>> {
    const response = await apiClient.get('/pricing/categories', { params: filters });
    return { data: response.data.data, pagination: response.data.pagination };
  },

  async getCategoryById(id: string): Promise<ProductCategory> {
    const response = await apiClient.get(`/pricing/categories/${id}`);
    return response.data.data;
  },

  async createCategory(data: CreateProductCategoryInput): Promise<ProductCategory> {
    const response = await apiClient.post('/pricing/categories', data);
    return response.data.data;
  },

  async updateCategory(id: string, data: UpdateProductCategoryInput): Promise<ProductCategory> {
    const response = await apiClient.put(`/pricing/categories/${id}`, data);
    return response.data.data;
  },

  async mergeCategory(targetId: string, sourceId: string): Promise<{ movedProducts: number }> {
    const response = await apiClient.post(`/pricing/categories/${targetId}/merge`, { sourceId });
    return response.data.data;
  },

  // ── Price Rules ──────────────────────────────────────

  async listRules(filters?: PriceRuleFilters): Promise<PaginatedResponse<PriceRule>> {
    const response = await apiClient.get('/pricing/rules', { params: filters });
    return { data: response.data.data, pagination: response.data.pagination };
  },

  async getRuleById(id: string): Promise<PriceRule> {
    const response = await apiClient.get(`/pricing/rules/${id}`);
    return response.data.data;
  },

  async createRule(data: CreatePriceRuleInput): Promise<PriceRule> {
    const response = await apiClient.post('/pricing/rules', data);
    return response.data.data;
  },

  async updateRule(id: string, data: UpdatePriceRuleInput): Promise<PriceRule> {
    const response = await apiClient.put(`/pricing/rules/${id}`, data);
    return response.data.data;
  },

  async deleteRule(id: string): Promise<void> {
    await apiClient.delete(`/pricing/rules/${id}`);
  },

  // ── Price Calculation ────────────────────────────────

  async calculatePrice(
    productId: string,
    quantity?: number,
    customerId?: string,
    customerGroupId?: string,
  ): Promise<ResolvedPrice> {
    const params: Record<string, string> = { productId };
    if (quantity !== undefined) params.quantity = String(quantity);
    if (customerId) params.customerId = customerId;
    if (customerGroupId) params.customerGroupId = customerGroupId;
    const response = await apiClient.get('/pricing/price', { params });
    return response.data.data;
  },

  async calculateBulkPrices(
    items: Array<{ productId: string; quantity?: number; baseQuantity?: number; uomId?: string | null }>,
    customerId?: string,
    customerGroupId?: string,
    priceListId?: string,
  ): Promise<BulkPriceResult[]> {
    const response = await apiClient.post('/pricing/price/bulk', {
      items: items.map((i) => ({
        productId: i.productId,
        quantity: i.quantity ?? 1,
        ...(i.baseQuantity != null && i.baseQuantity > 0 ? { baseQuantity: i.baseQuantity } : {}),
        ...(i.uomId !== undefined ? { uomId: i.uomId } : {}),
      })),
      customerId,
      customerGroupId,
      ...(priceListId ? { priceListId } : {}),
    });
    return response.data.data;
  },

  async getMultiPriceEnabled(): Promise<{ enabled: boolean; missingPolicy: 'FALLBACK_RETAIL' | 'STRICT' }> {
    const response = await apiClient.get('/pricing/multi-price/enabled');
    return response.data.data;
  },

  async listPriceLists(isActive?: boolean): Promise<SellingPriceList[]> {
    const params: Record<string, string> = {};
    if (isActive !== undefined) params.isActive = String(isActive);
    const response = await apiClient.get('/pricing/price-lists', { params });
    return response.data.data;
  },

  async createPriceList(data: { code: string; name: string; description?: string | null }): Promise<SellingPriceList> {
    const response = await apiClient.post('/pricing/price-lists', data);
    return response.data.data;
  },

  async updatePriceList(
    id: string,
    data: {
      name?: string;
      description?: string | null;
      isActive?: boolean;
      defaultMethod?: 'NONE' | 'DISCOUNT_PERCENT';
      adjustmentValue?: number | null;
      roundingPolicy?: 'HALF_UP' | 'UP' | 'DOWN' | 'HALF_EVEN';
      missingPricePolicy?: 'FALLBACK_RETAIL' | 'STRICT' | null;
    },
  ): Promise<SellingPriceList> {
    const response = await apiClient.put(`/pricing/price-lists/${id}`, data);
    return response.data.data;
  },

  async listPriceListItems(
    priceListId: string,
    filters?: { search?: string; page?: number; limit?: number },
  ): Promise<PaginatedResponse<SellingPriceListItem>> {
    const response = await apiClient.get(`/pricing/price-lists/${priceListId}/items`, { params: filters });
    return { data: response.data.data, pagination: response.data.pagination };
  },

  async upsertPriceListItem(
    priceListId: string,
    data: { productId: string; uomId?: string | null; unitPrice: number },
  ): Promise<SellingPriceListItem> {
    const response = await apiClient.put(`/pricing/price-lists/${priceListId}/items`, data);
    return response.data.data;
  },

  async deletePriceListItem(itemId: string): Promise<void> {
    await apiClient.delete(`/pricing/price-list-items/${itemId}`);
  },

  async listPriceListExclusions(priceListId: string): Promise<SellingPriceListExclusion[]> {
    const response = await apiClient.get(`/pricing/price-lists/${priceListId}/exclusions`);
    return response.data.data;
  },

  async addPriceListExclusion(priceListId: string, productId: string): Promise<SellingPriceListExclusion> {
    const response = await apiClient.put(`/pricing/price-lists/${priceListId}/exclusions`, { productId });
    return response.data.data;
  },

  async deletePriceListExclusion(exclusionId: string): Promise<void> {
    await apiClient.delete(`/pricing/price-list-exclusions/${exclusionId}`);
  },
};

/**
 * TenantContext — provides tenant config (branding, currency, features)
 * to the entire frontend. Fetches from GET /api/tenant/config on mount.
 *
 * This runs BEFORE auth, so the login page can already display the
 * correct company name, logo, and currency.
 *
 * Resilience guarantees:
 * 1. Verified TenantConfig is cached per-host in localStorage so PWAs,
 *    offline boots, and transient 502/503 blips keep the tenant's real plan
 *    instead of silently downgrading ENTERPRISE/PROFESSIONAL tenants to FREE.
 * 2. Failed fetches automatically retry with bounded backoff and recover on
 *    network `online`, tab resume (sessionResumeCoordinator), and post-login `auth-changed`.
 * 3. `configStatus` distinguishes `'error'` (unverified) from `'loaded'`/`'cached'`
 *    so FeatureGate never falsely claims a tenant is on the FREE plan.
 */

import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { TenantConfig } from '../../../shared/types/tenantConfig';
import { api } from '../utils/api';
import { applyCurrencyConfig } from '../utils/currency';
import { registerSessionResume } from '../lib/sessionResumeCoordinator';

export type TenantConfigStatus = 'loading' | 'cached' | 'loaded' | 'error';

interface TenantContextValue {
  config: TenantConfig;
  loading: boolean;
  error: string | null;
  configStatus: TenantConfigStatus;
  refreshConfig: () => Promise<void>;
}

const CACHE_KEY_PREFIX = 'smarterp_tenant_config_v1:';
const RETRY_DELAYS_MS = [1_500, 4_000, 10_000, 20_000, 30_000] as const;
const VISIBILITY_STALE_MS = 60_000;
const AUTH_REFRESH_STALE_MS = 30_000;

/** Hardcoded fail-closed defaults used only when no verified config exists yet */
const DEFAULT_CONFIG: TenantConfig = {
  tenantId: 'default',
  slug: 'default',
  name: 'SMART ERP',
  // Fail-closed until /api/tenant/config resolves live planFeatures (planFeatureService SSOT).
  plan: 'FREE',
  planFeatures: ['pos', 'customers', 'basic_reports'],
  currency: {
    code: 'UGX',
    symbol: 'UGX',
    name: 'Ugandan Shillings',
    decimals: 2,
    thousandsSeparator: ',',
    decimalSeparator: '.',
    symbolPosition: 'before',
  },
  branding: {
    companyName: 'SMART ERP',
    companyAddress: '',
    companyPhone: '',
    companyEmail: '',
    logoUrl: null,
    primaryColor: '#2563eb',
    secondaryColor: '#10b981',
    footerText: 'Thank you for your business!',
  },
  locale: {
    country: 'UG',
    timezone: 'Africa/Kampala',
    dateFormat: 'YYYY-MM-DD',
    timeFormat: 'HH:mm',
  },
  tax: {
    enabled: true,
    defaultRate: 18,
    name: 'VAT',
    inclusive: false,
  },
  features: {
    pharmacy_mode: false,
    restaurant_mode: false,
    sales_targets: false,
    offline_pos: true,
    credit_sales: true,
    quotations: true,
    purchase_orders: true,
    multi_currency: false,
    barcode_scanner: true,
  },
};

export function getTenantConfigCacheKey(): string {
  const host = typeof window !== 'undefined' ? window.location.host || 'default' : 'default';
  return `${CACHE_KEY_PREFIX}${host.toLowerCase()}`;
}

export function isValidTenantConfig(raw: unknown): raw is TenantConfig {
  if (!raw || typeof raw !== 'object') return false;
  const c = raw as Partial<TenantConfig>;
  return (
    typeof c.tenantId === 'string' &&
    c.tenantId.length > 0 &&
    typeof c.slug === 'string' &&
    c.slug.length > 0 &&
    typeof c.plan === 'string' &&
    c.plan.length > 0 &&
    Array.isArray(c.planFeatures) &&
    c.planFeatures.length > 0 &&
    typeof c.currency === 'object' &&
    c.currency !== null
  );
}

function readCachedTenantConfig(): TenantConfig | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    const raw = window.localStorage.getItem(getTenantConfigCacheKey());
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    return isValidTenantConfig(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function writeCachedTenantConfig(cfg: TenantConfig): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(getTenantConfigCacheKey(), JSON.stringify(cfg));
  } catch {
    // Ignore storage quota / private mode failures
  }
}

const noopRefresh = async () => {};

const TenantContext = createContext<TenantContextValue>({
  config: DEFAULT_CONFIG,
  loading: true,
  error: null,
  configStatus: 'loading',
  refreshConfig: noopRefresh,
});

export function TenantProvider({ children }: { children: React.ReactNode }) {
  const initialCachedRef = useRef<TenantConfig | null | undefined>(undefined);
  if (initialCachedRef.current === undefined) {
    initialCachedRef.current = readCachedTenantConfig();
  }
  const initialCached = initialCachedRef.current;

  const [config, setConfig] = useState<TenantConfig>(initialCached ?? DEFAULT_CONFIG);
  const [loading, setLoading] = useState<boolean>(initialCached === null);
  const [error, setError] = useState<string | null>(null);
  const [configStatus, setConfigStatus] = useState<TenantConfigStatus>(
    initialCached ? 'cached' : 'loading',
  );

  const mountedRef = useRef(true);
  const inFlightRef = useRef<Promise<void> | null>(null);
  const hasVerifiedConfigRef = useRef<boolean>(initialCached !== null);
  const hasLiveLoadedRef = useRef<boolean>(false);
  const lastLoadedAtRef = useRef<number>(0);
  const retryAttemptRef = useRef<number>(0);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Apply cached currency immediately on first mount so prices render properly offline
  useEffect(() => {
    if (initialCached?.currency) {
      applyCurrencyConfig(initialCached.currency);
    }
  }, [initialCached]);

  const clearRetryTimer = useCallback(() => {
    if (retryTimerRef.current !== null) {
      clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
  }, []);

  const fetchConfig = useCallback(async () => {
    if (inFlightRef.current) {
      return inFlightRef.current;
    }

    const run = (async () => {
      clearRetryTimer();
      try {
        const res = await api.tenant.getConfig();
        if (!mountedRef.current) return;

        if (res.data?.success && isValidTenantConfig(res.data.data)) {
          const tenantConfig = res.data.data;
          hasVerifiedConfigRef.current = true;
          hasLiveLoadedRef.current = true;
          lastLoadedAtRef.current = Date.now();
          retryAttemptRef.current = 0;
          setConfig(tenantConfig);
          setError(null);
          setConfigStatus('loaded');
          setLoading(false);
          applyCurrencyConfig(tenantConfig.currency);
          writeCachedTenantConfig(tenantConfig);
          return;
        }

        throw new Error(res.data?.error || 'Invalid tenant configuration response');
      } catch (err) {
        if (!mountedRef.current) return;
        const message = err instanceof Error ? err.message : 'Failed to load tenant config';
        setError(message);
        setLoading(false);

        if (hasVerifiedConfigRef.current) {
          setConfigStatus(hasLiveLoadedRef.current ? 'loaded' : 'cached');
        } else {
          setConfigStatus('error');
        }

        // Schedule bounded exponential backoff retry until live config resolves
        if (!hasLiveLoadedRef.current) {
          const idx = Math.min(retryAttemptRef.current, RETRY_DELAYS_MS.length - 1);
          const delay = RETRY_DELAYS_MS[idx];
          retryAttemptRef.current += 1;
          retryTimerRef.current = setTimeout(() => {
            if (mountedRef.current) {
              void fetchConfig();
            }
          }, delay);
        }
      } finally {
        inFlightRef.current = null;
      }
    })();

    inFlightRef.current = run;
    return run;
  }, [clearRetryTimer]);

  const refreshConfig = useCallback(async () => {
    if (!hasVerifiedConfigRef.current) {
      setLoading(true);
      setConfigStatus('loading');
    }
    retryAttemptRef.current = 0;
    await fetchConfig();
  }, [fetchConfig]);

  useEffect(() => {
    mountedRef.current = true;
    void fetchConfig();

    const handleOnline = () => {
      retryAttemptRef.current = 0;
      void fetchConfig();
    };

    const handleAuthChanged = () => {
      const age = Date.now() - lastLoadedAtRef.current;
      if (!hasLiveLoadedRef.current || age > AUTH_REFRESH_STALE_MS) {
        retryAttemptRef.current = 0;
        void fetchConfig();
      }
    };

    const handleResume = () => {
      const age = Date.now() - lastLoadedAtRef.current;
      if (!hasLiveLoadedRef.current || age > VISIBILITY_STALE_MS) {
        retryAttemptRef.current = 0;
        void fetchConfig();
      }
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('auth-changed', handleAuthChanged);
    // Tab-visible refetch goes through the session resume coordinator (single visibility SSOT).
    const unregisterResume = registerSessionResume(handleResume, { phase: 'after' });

    return () => {
      mountedRef.current = false;
      clearRetryTimer();
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('auth-changed', handleAuthChanged);
      unregisterResume();
    };
  }, [fetchConfig, clearRetryTimer]);

  return (
    <TenantContext.Provider value={{ config, loading, error, configStatus, refreshConfig }}>
      {children}
    </TenantContext.Provider>
  );
}

/** Access tenant config from any component */
export function useTenant(): TenantContextValue {
  return useContext(TenantContext);
}

/** Shortcut: check if a feature flag is enabled */
export function useFeatureFlag(flag: keyof TenantConfig['features']): boolean {
  const { config } = useContext(TenantContext);
  return config.features[flag] ?? false;
}

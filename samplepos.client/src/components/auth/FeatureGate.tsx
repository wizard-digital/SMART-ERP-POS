import { minimumDefaultTierForFeature } from '@shared/capabilities';
import { useFeatureAccess } from '../../hooks/useFeatureAccess';
import { useTenant } from '../../contexts/TenantContext';

interface FeatureGateProps {
  feature: string;
  children: React.ReactNode;
}

/**
 * Blocks a route if planFeatures (SSOT) do not include the module.
 * Upgrade hint uses shared minimumDefaultTierForFeature (display only).
 */
export function FeatureGate({ feature, children }: FeatureGateProps) {
  const hasAccess = useFeatureAccess(feature);
  const { config, loading, configStatus, refreshConfig } = useTenant();

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600" />
      </div>
    );
  }

  if (hasAccess) {
    return <>{children}</>;
  }

  // Never falsely claim a tenant is on the FREE plan when /api/tenant/config failed to load
  if (configStatus === 'error') {
    return (
      <div className="flex items-center justify-center min-h-[60vh] bg-gray-50 p-4">
        <div className="max-w-md w-full bg-white rounded-xl shadow-lg border p-8 text-center">
          <div className="text-5xl mb-4">⚠️</div>
          <h1 className="text-2xl font-bold text-gray-900 mb-2">Unable to Verify Plan</h1>
          <p className="text-gray-600 mb-6">
            We couldn&apos;t load your workspace plan settings. Check your connection and try
            again.
          </p>
          <div className="flex items-center justify-center gap-3">
            <button
              type="button"
              onClick={() => { void refreshConfig(); }}
              className="px-6 py-2.5 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors font-medium"
            >
              Retry
            </button>
            <button
              type="button"
              onClick={() => window.history.back()}
              className="px-6 py-2.5 bg-gray-100 text-gray-700 rounded-lg hover:bg-gray-200 transition-colors font-medium"
            >
              Go Back
            </button>
          </div>
        </div>
      </div>
    );
  }

  const currentPlan = config.plan || 'FREE';
  const requiredPlan = minimumDefaultTierForFeature(feature);

  return (
    <div className="flex items-center justify-center min-h-[60vh] bg-gray-50 p-4">
      <div className="max-w-md w-full bg-white rounded-xl shadow-lg border p-8 text-center">
        <div className="text-5xl mb-4">🔒</div>
        <h1 className="text-2xl font-bold text-gray-900 mb-2">Module Not Available</h1>
        <p className="text-gray-600 mb-6">
          <span className="font-semibold capitalize">{feature.replace(/_/g, ' ')}</span> is not
          included in your current{' '}
          <span className="font-semibold uppercase">{currentPlan}</span> plan.
        </p>
        {requiredPlan && (
          <div className="bg-blue-50 border border-blue-200 rounded-lg p-4 mb-6">
            <p className="text-sm text-blue-800">
              This module is typically available on{' '}
              <span className="font-bold uppercase">{requiredPlan}</span> or higher (platform
              admins can customize plan modules).
            </p>
          </div>
        )}
        <button
          type="button"
          onClick={() => window.history.back()}
          className="px-6 py-2.5 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors font-medium"
        >
          Go Back
        </button>
      </div>
    </div>
  );
}

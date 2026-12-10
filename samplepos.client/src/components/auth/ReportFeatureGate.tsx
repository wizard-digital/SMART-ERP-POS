import { useReportPathAccess } from '../../hooks/useReportAccess';
import { useTenant } from '../../contexts/TenantContext';

/**
 * Blocks a report route when the tenant plan does not include that report entitlement.
 */
export function ReportFeatureGate({
  path,
  children,
}: {
  path: string;
  children: React.ReactNode;
}) {
  const allowed = useReportPathAccess(path);
  const { loading, configStatus, refreshConfig } = useTenant();

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600" />
      </div>
    );
  }

  if (allowed) return <>{children}</>;

  if (configStatus === 'error') {
    return (
      <div className="flex items-center justify-center min-h-[50vh] bg-gray-50 p-4">
        <div className="max-w-md w-full bg-white rounded-xl shadow border p-8 text-center">
          <div className="text-4xl mb-3">⚠️</div>
          <h1 className="text-xl font-bold text-gray-900 mb-2">Unable to verify plan</h1>
          <p className="text-gray-600 text-sm mb-6">
            We couldn&apos;t load your workspace plan settings. Check your connection and retry.
          </p>
          <div className="flex items-center justify-center gap-3">
            <button
              type="button"
              onClick={() => { void refreshConfig(); }}
              className="px-5 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 text-sm font-medium"
            >
              Retry
            </button>
            <button
              type="button"
              onClick={() => window.history.back()}
              className="px-5 py-2 bg-gray-100 text-gray-700 rounded-lg hover:bg-gray-200 text-sm font-medium"
            >
              Go back
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex items-center justify-center min-h-[50vh] bg-gray-50 p-4">
      <div className="max-w-md w-full bg-white rounded-xl shadow border p-8 text-center">
        <div className="text-4xl mb-3">🔒</div>
        <h1 className="text-xl font-bold text-gray-900 mb-2">Report not on your plan</h1>
        <p className="text-gray-600 text-sm mb-6">
          This report is not included in your current plan. Ask your platform administrator to enable
          it under Plans → Reports.
        </p>
        <button
          type="button"
          onClick={() => window.history.back()}
          className="px-5 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 text-sm font-medium"
        >
          Go back
        </button>
      </div>
    </div>
  );
}

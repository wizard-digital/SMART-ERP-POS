/**
 * Block Platform Admin UI on tenant subdomains (fail-closed).
 * Canonical surface: apex host only (see shared/utils/platformHostSsot).
 */
import { Navigate } from 'react-router-dom';
import { isPlatformAdminHostAllowed } from '@shared/utils/platformHostSsot';

function currentHostAllowed(): boolean {
  if (typeof window === 'undefined') return false;
  const allowList =
    (import.meta.env.VITE_PLATFORM_ALLOWED_HOSTS as string | undefined) || null;
  return isPlatformAdminHostAllowed(window.location.hostname, allowList);
}

export default function PlatformHostGuard({ children }: { children: React.ReactNode }) {
  if (!currentHostAllowed()) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-100 p-6">
        <div className="max-w-md rounded-xl bg-white shadow-sm border border-slate-200 p-6 text-center">
          <h1 className="text-lg font-semibold text-slate-900">Platform admin unavailable here</h1>
          <p className="mt-2 text-sm text-slate-600">
            Platform administration cannot be opened from a tenant subdomain. Use the primary
            platform host instead.
          </p>
          <a
            href="/"
            className="inline-block mt-4 text-sm font-medium text-indigo-600 hover:text-indigo-700"
          >
            Go to tenant home
          </a>
        </div>
      </div>
    );
  }
  return <>{children}</>;
}

/** Soft redirect helper for nested routes that prefer Navigate. */
export function PlatformHostRedirect({ to = '/' }: { to?: string }) {
  if (currentHostAllowed()) return null;
  return <Navigate to={to} replace />;
}

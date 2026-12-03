/**
 * Store Issue nested under Internal Supply workbench (no second Layout shell).
 * Redirects to Requests when Store Issue access is off (no dead Issue tab surface).
 */
import { Navigate, useOutletContext } from 'react-router-dom';
import KitchenStoreIssuePage from '../kitchen/KitchenStoreIssuePage';
import { useStoreIssueAccessEnabled } from '../../hooks/useInternalIssueEngineEnabled';
import { INTERNAL_SUPPLY_REQUESTS_ROUTE } from '@shared/domain/internalSupplyWorkbenchSsot';
import type { InternalSupplyWorkbenchContext } from './InternalSupplyWorkbench';

export default function InternalSupplyIssuePage() {
  const workbench = useOutletContext<InternalSupplyWorkbenchContext | null>();
  const { data: storeIssueAccess = false, isLoading } = useStoreIssueAccessEnabled();

  if (isLoading) {
    return (
      <div className="p-6 text-sm text-gray-500" data-internal-supply-issue-boot="true">
        Loading issue…
      </div>
    );
  }

  if (!storeIssueAccess) {
    return <Navigate to={INTERNAL_SUPPLY_REQUESTS_ROUTE} replace />;
  }

  return <KitchenStoreIssuePage embedded={Boolean(workbench?.embedded)} />;
}

/**
 * Phase D — Requisitions hub (Phase H: Requests section of Internal Supply).
 * Same Multistore REQUEST transfer spine; engine flag gates access.
 */
import { Navigate, useOutletContext } from 'react-router-dom';
import StoreTransfersPage from './StoreTransfersPage';
import { useRequisitionEngineEnabled } from '../../hooks/useRequisitionEngineEnabled';
import { useMultistoreEnabled } from '../../hooks/useMultistore';
import { INTERNAL_SUPPLY_REQUESTS_ROUTE } from '@shared/domain/internalSupplyWorkbenchSsot';
import type { InternalSupplyWorkbenchContext } from './InternalSupplyWorkbench';

export default function RequisitionsPage() {
  const workbench = useOutletContext<InternalSupplyWorkbenchContext | null>();
  const embedded = Boolean(workbench?.embedded);
  const { isMultistoreEnabled, isLoading: multiLoading } = useMultistoreEnabled();
  const { data: engineEnabled = false, isLoading: engineLoading } = useRequisitionEngineEnabled();

  if (multiLoading || engineLoading) {
    return (
      <div className="p-6 text-sm text-gray-500" data-requisitions-boot="true">
        Loading requisitions…
      </div>
    );
  }

  if (!isMultistoreEnabled || !engineEnabled) {
    return <Navigate to="/inventory/store-transfers" replace />;
  }

  // Standalone legacy URL → workbench Requests (one desk).
  if (!embedded) {
    return <Navigate to={INTERNAL_SUPPLY_REQUESTS_ROUTE} replace />;
  }

  return <StoreTransfersPage requisitionHub embedded />;
}

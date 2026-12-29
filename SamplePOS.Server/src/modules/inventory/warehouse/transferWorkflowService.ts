import {
    SPECIAL_STORE_TYPES_REQUIRING_APPROVAL,
    TRANSFER_PERMISSION_KEYS,
    type TransferPolicy,
    type TransferWorkflowCapabilities,
    type TransferWorkflowMode,
} from '../../../../../shared/types/transferWorkflow.js';
import type { CreateStoreTransferDto } from '../../../../../shared/types/storeTransfer.js';
import type { StoreLocation } from '../../../../../shared/types/warehouseNetwork.js';

export interface TransferWorkflowContext {
    permissions: Set<string>;
    policy: TransferPolicy;
    dto: CreateStoreTransferDto;
    sourceStore: StoreLocation;
    destinationStore: StoreLocation;
    totalQty: number;
    totalInventoryValue: number;
}

function hasPermission(permissions: Set<string>, key: string): boolean {
    return permissions.has(key);
}

function involvesSpecialStore(source: StoreLocation, destination: StoreLocation): boolean {
    const special = new Set<string>(SPECIAL_STORE_TYPES_REQUIRING_APPROVAL);
    return special.has(source.storeType) || special.has(destination.storeType);
}

export function policyRequiresApproval(ctx: Omit<TransferWorkflowContext, 'dto'>): boolean {
    const { policy, sourceStore, destinationStore, totalQty, totalInventoryValue } = ctx;

    if (policy.requireApprovalAll) {
        return true;
    }

    if (policy.specialStoresRequireApproval && involvesSpecialStore(sourceStore, destinationStore)) {
        return true;
    }

    if (policy.valueThreshold != null && totalInventoryValue > policy.valueThreshold) {
        return true;
    }

    if (policy.qtyThreshold != null && totalQty > policy.qtyThreshold) {
        return true;
    }

    return false;
}

/**
 * Backend workflow resolution — UI must not decide.
 */
export function resolveCreateWorkflowMode(ctx: TransferWorkflowContext): TransferWorkflowMode {
    const permissions = ctx.permissions;

    // Requisition bridge: never allow immediate stock movement on this create path.
    if (ctx.dto.forceWorkflowMode === 'REQUEST') {
        if (
            !hasPermission(permissions, TRANSFER_PERMISSION_KEYS.REQUEST) &&
            !hasPermission(permissions, TRANSFER_PERMISSION_KEYS.APPROVE)
        ) {
            throw new Error('Insufficient permissions to create a requisition (REQUEST transfer)');
        }
        return 'REQUEST';
    }

    if (
        ctx.dto.overrideReason?.trim() &&
        hasPermission(permissions, TRANSFER_PERMISSION_KEYS.OVERRIDE)
    ) {
        return 'EMERGENCY_OVERRIDE';
    }

    const canDirect = hasPermission(permissions, TRANSFER_PERMISSION_KEYS.DIRECT);
    const policyBlocks = policyRequiresApproval(ctx);

    if (canDirect && ctx.policy.allowDirect && !policyBlocks) {
        return 'DIRECT';
    }

    if (
        hasPermission(permissions, TRANSFER_PERMISSION_KEYS.REQUEST) ||
        hasPermission(permissions, TRANSFER_PERMISSION_KEYS.APPROVE)
    ) {
        return 'REQUEST';
    }

    throw new Error('Insufficient permissions to create a store transfer');
}

export function buildWorkflowCapabilities(
    permissions: Set<string>,
    policy: TransferPolicy,
): TransferWorkflowCapabilities {
    const expanded = permissions;

    const canRequest = hasPermission(expanded, TRANSFER_PERMISSION_KEYS.REQUEST);
    const canDirect = hasPermission(expanded, TRANSFER_PERMISSION_KEYS.DIRECT) && policy.allowDirect;
    const canOverride = hasPermission(expanded, TRANSFER_PERMISSION_KEYS.OVERRIDE);
    const canApprove = hasPermission(expanded, TRANSFER_PERMISSION_KEYS.APPROVE);
    const canDispatch = hasPermission(expanded, TRANSFER_PERMISSION_KEYS.DISPATCH);
    const canReceive = hasPermission(expanded, TRANSFER_PERMISSION_KEYS.RECEIVE);

    let primaryCreateMode: TransferWorkflowMode = 'REQUEST';
    if (canDirect && policy.allowDirect && !policy.requireApprovalAll) {
        primaryCreateMode = 'DIRECT';
    } else if (canRequest) {
        primaryCreateMode = 'REQUEST';
    } else if (canDirect) {
        primaryCreateMode = 'DIRECT';
    }

    return {
        canRequest,
        canDirect,
        canOverride,
        canApprove,
        canDispatch,
        canReceive,
        primaryCreateMode,
        policy,
    };
}

export function permissionForWorkflowMode(mode: TransferWorkflowMode): string {
    switch (mode) {
        case 'EMERGENCY_OVERRIDE':
            return TRANSFER_PERMISSION_KEYS.OVERRIDE;
        case 'DIRECT':
            return TRANSFER_PERMISSION_KEYS.DIRECT;
        default:
            return TRANSFER_PERMISSION_KEYS.REQUEST;
    }
}

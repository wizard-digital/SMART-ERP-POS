import { useBackendPermission } from './useBackendPermission';
export interface FinancialControlAccess {
    /** Period close header and close action */
    showPeriodClose: boolean;
    /** Domain health cards grid */
    showHealthCards: boolean;
    /** Blocking issues that prevent close */
    showBlockingIssues: boolean;
    /** Non-blocking warnings */
    showWarnings: boolean;
    /** Task-oriented workflow list */
    showTasks: boolean;
    /** Recent activity timeline */
    showRecentActivity: boolean;
    /** Audit workspace: snapshots, evidence, sign-off */
    showAuditWorkspace: boolean;
    /** Link to admin diagnostics page */
    showDiagnosticsLink: boolean;
    canClosePeriod: boolean;
    canRequestSignoff: boolean;
    canApproveSignoff: boolean;
    canCaptureSnapshot: boolean;
    canDownloadEvidence: boolean;
    isAdministrator: boolean;
}

/**
 * Role-aware visibility for the Financial Control Center.
 * One page adapts based on permissions instead of showing everything to everyone.
 */
export function useFinancialControlAccess(): FinancialControlAccess {
    const canReconcile = useBackendPermission('accounting.reconcile');
    const canPeriodManage = useBackendPermission('accounting.period_manage');
    const canApprove = useBackendPermission('accounting.approve');
    const canManage = useBackendPermission('accounting.manage');
    const canExport = useBackendPermission('accounting.export');
    const actions = {
        canRequestSignoff: canPeriodManage,
        canApproveSignoff: canApprove,
        canCaptureSnapshot: canReconcile,
        canDownloadEvidence: canExport,
    };

    const isAdministrator = canManage;
    const isFinanceManager = canPeriodManage || canApprove;
    const isAccountant = canReconcile && !isFinanceManager && !isAdministrator;

    if (!canReconcile) {
        return {
            showPeriodClose: false,
            showHealthCards: false,
            showBlockingIssues: false,
            showWarnings: false,
            showTasks: false,
            showRecentActivity: false,
            showAuditWorkspace: false,
            showDiagnosticsLink: false,
            canClosePeriod: false,
            ...actions,
            isAdministrator: false,
        };
    }

    if (isAdministrator) {
        return {
            showPeriodClose: true,
            showHealthCards: true,
            showBlockingIssues: true,
            showWarnings: true,
            showTasks: true,
            showRecentActivity: true,
            showAuditWorkspace: true,
            showDiagnosticsLink: true,
            canClosePeriod: canPeriodManage,
            ...actions,
            isAdministrator: true,
        };
    }

    if (isFinanceManager) {
        return {
            showPeriodClose: true,
            showHealthCards: true,
            showBlockingIssues: true,
            showWarnings: true,
            showTasks: true,
            showRecentActivity: true,
            showAuditWorkspace: true,
            showDiagnosticsLink: false,
            canClosePeriod: canPeriodManage,
            ...actions,
            isAdministrator: false,
        };
    }

    // Accountant / default reconcile user
    return {
        showPeriodClose: canPeriodManage,
        showHealthCards: true,
        showBlockingIssues: true,
        showWarnings: isAccountant || canReconcile,
        showTasks: true,
        showRecentActivity: false,
        showAuditWorkspace: true,
        showDiagnosticsLink: false,
        canClosePeriod: canPeriodManage,
        ...actions,
        isAdministrator: false,
    };
}

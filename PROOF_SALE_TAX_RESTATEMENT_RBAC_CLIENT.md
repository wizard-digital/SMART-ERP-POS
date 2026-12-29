# PROOF: Omitted VAT (sales.tax_restatement) client RBAC

- Date: 2026-12-29T18:52:59.088Z
- Runner: `npx vitest run src/__tests__/sale-tax-restatement-rbac.proof.test.ts`

## Results
- PASS SSOT seed profile matrix
- PASS legacy fallback ADMIN/MANAGER only
- PASS UI + RBAC-only client hook
- PASS API + SQL heal allow-list

## Verdict
**PASS** — manager/admin/accountant SSOT; cashier deny; UI/API/SQL aligned.

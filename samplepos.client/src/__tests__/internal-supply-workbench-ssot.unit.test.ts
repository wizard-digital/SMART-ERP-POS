/**
 * Internal Supply SSOT unit lock (runs under client vitest).
 */
import { describe, expect, it } from 'vitest';
import {
  INTERNAL_SUPPLY_ABSORBED_NAV_IDS,
  INTERNAL_SUPPLY_FULFILL_ROUTE,
  INTERNAL_SUPPLY_ISSUE_ROUTE,
  INTERNAL_SUPPLY_REQUESTS_ROUTE,
  isInternalSupplyIssueSectionLive,
  isInternalSupplyWorkbenchActive,
  resolveInternalSupplyArea,
  resolvePendingFulfillPath,
  shouldAbsorbNavIdIntoInternalSupply,
} from '@shared/domain/internalSupplyWorkbenchSsot';

describe('internalSupplyWorkbenchSsot', () => {
  it('activates workbench only when Multistore ∧ requisition', () => {
    expect(
      isInternalSupplyWorkbenchActive({
        isMultistoreEnabled: true,
        requisitionEngineEnabled: true,
      }),
    ).toBe(true);
    expect(
      isInternalSupplyWorkbenchActive({
        isMultistoreEnabled: false,
        requisitionEngineEnabled: true,
      }),
    ).toBe(false);
  });

  it('never hides Store Issue without a live Issue section', () => {
    expect(
      shouldAbsorbNavIdIntoInternalSupply('store-issue', {
        isMultistoreEnabled: true,
        requisitionEngineEnabled: true,
        restaurantEnabled: false,
        internalIssueEngineEnabled: false,
      }),
    ).toBe(false);
    expect(
      shouldAbsorbNavIdIntoInternalSupply('store-issue', {
        isMultistoreEnabled: true,
        requisitionEngineEnabled: true,
        restaurantEnabled: false,
        internalIssueEngineEnabled: true,
      }),
    ).toBe(true);
    expect(
      isInternalSupplyIssueSectionLive({
        isMultistoreEnabled: true,
        requisitionEngineEnabled: true,
        restaurantEnabled: true,
        internalIssueEngineEnabled: false,
      }),
    ).toBe(true);
  });

  it('resolves areas only under Internal Supply root', () => {
    expect(resolveInternalSupplyArea(INTERNAL_SUPPLY_ISSUE_ROUTE)).toBe('issue');
    expect(resolveInternalSupplyArea(INTERNAL_SUPPLY_FULFILL_ROUTE)).toBe('fulfill');
    expect(resolveInternalSupplyArea(INTERNAL_SUPPLY_REQUESTS_ROUTE)).toBe('requests');
    expect(resolveInternalSupplyArea('/inventory/goods-receipts/issue')).toBe('requests');
    expect(resolvePendingFulfillPath(true)).toBe(INTERNAL_SUPPLY_FULFILL_ROUTE);
    expect(INTERNAL_SUPPLY_ABSORBED_NAV_IDS).toContain('store-issue');
  });
});

import { describe, expect, it } from 'vitest';
import type { BankAccount } from '@shared/types/banking';
import {
  accountsForSupplierPaymentMethod,
  methodNeedsPayFromAccount,
  pickDefaultPayFromAccount,
} from './supplierPaymentPayFrom';

function book(partial: Partial<BankAccount> & Pick<BankAccount, 'id' | 'name'>): BankAccount {
  return {
    accountNumber: null,
    bankName: null,
    currency: 'UGX',
    isActive: true,
    isDefault: false,
    currentBalance: 0,
    glAccountCode: null,
    glSystemAccountTag: null,
    transferEligible: true,
    ...partial,
  } as BankAccount;
}

const books: BankAccount[] = [
  book({
    id: 'centenary',
    name: 'HENBER MAWANDA',
    glAccountCode: '1031',
    glSystemAccountTag: 'BANK',
    currentBalance: 100,
  }),
  book({
    id: 'momo',
    name: 'Mobile Money',
    glAccountCode: '1040',
    glSystemAccountTag: 'MOBILE_MONEY',
    currentBalance: 500_000,
  }),
  book({
    id: 'cash',
    name: 'Cash Drawer',
    glAccountCode: '1010',
    glSystemAccountTag: 'CASH',
    currentBalance: 50_000,
  }),
];

describe('supplierPaymentPayFrom — Airtel/MoMo must not pick bank books', () => {
  it('AIRTEL_MONEY and MOBILE_MONEY only list 104x MoMo books', () => {
    expect(accountsForSupplierPaymentMethod(books, 'AIRTEL_MONEY').map((b) => b.id)).toEqual([
      'momo',
    ]);
    expect(accountsForSupplierPaymentMethod(books, 'MOBILE_MONEY').map((b) => b.id)).toEqual([
      'momo',
    ]);
    expect(accountsForSupplierPaymentMethod(books, 'BANK_TRANSFER').map((b) => b.id)).toEqual([
      'centenary',
    ]);
  });

  it('Airtel/MoMo require an explicit pay-from account', () => {
    expect(methodNeedsPayFromAccount('AIRTEL_MONEY')).toBe(true);
    expect(methodNeedsPayFromAccount('MOBILE_MONEY')).toBe(true);
    expect(methodNeedsPayFromAccount('BANK_TRANSFER')).toBe(true);
    expect(methodNeedsPayFromAccount('CASH')).toBe(false);
  });

  it('default for Airtel is MoMo 1040, never Centenary 1031', () => {
    expect(pickDefaultPayFromAccount(books, 'AIRTEL_MONEY')).toBe('momo');
    expect(pickDefaultPayFromAccount(books, 'MOBILE_MONEY')).toBe('momo');
    expect(pickDefaultPayFromAccount(books, 'BANK_TRANSFER')).toBe('centenary');
  });
});

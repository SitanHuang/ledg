import { describe, expect, it } from 'vitest';
import { accountAt, accountBeingTyped, openedAccounts, transactionDateAt } from './syntax.ts';

describe('accountAt', () => {
  it('finds the account of a posting under the cursor', () => {
    const line = '  Lunch\tExpense.Food\t12';

    expect(accountAt(line, 8)).toEqual({ start: 8, end: 20, text: 'Expense.Food', inPosting: true });
    expect(accountAt(line, 20)?.text).toBe('Expense.Food');
    expect(accountAt(line, 3)).toBeUndefined();
    expect(accountAt(line, 22)).toBeUndefined();
  });

  it('finds the account of open and close directives', () => {
    expect(accountAt('2024-01-01 open Asset.Cash #abcdefgh', 18)).toMatchObject({ text: 'Asset.Cash', inPosting: false });
    expect(accountAt('2024-01-01 00:00:01 close Asset.Cash', 30)?.text).toBe('Asset.Cash');
    expect(accountAt('2024-01-01 Groceries', 12)).toBeUndefined();
  });

  it('finds the account of assert directives, before the amount', () => {
    const line = '2024-01-01=2024-01-02 assert Asset.Cash = [5 USD] * 2 #abcdefgh';

    expect(accountAt(line, 30)).toMatchObject({ start: 29, end: 39, text: 'Asset.Cash', inPosting: false });
    expect(accountAt(line, 44)).toBeUndefined();
    expect(accountAt('2024-01-01 assert [Asset.Cash] = 0', 20)).toMatchObject({ start: 19, end: 29, text: 'Asset.Cash' });
  });

  it('finds the account of a posting with a balance assertion', () => {
    expect(accountAt('  \tAsset.Cash\t5 USD = 10 USD', 5)?.text).toBe('Asset.Cash');
  });
});

describe('accountBeingTyped', () => {
  it('spans from the account start to the end of the account', () => {
    expect(accountBeingTyped('  \tExpense.Fo\t5', 12)).toEqual({ start: 3, end: 13, text: 'Expense.F', inPosting: true });
  });

  it('skips the opening bracket of a virtual posting', () => {
    expect(accountBeingTyped('  \t[Asset]', 7)).toMatchObject({ start: 4, end: 9, text: 'Ass' });
    expect(accountBeingTyped('2024-01-01 assert [Asset]', 22)).toMatchObject({ start: 19, end: 24, text: 'Ass' });
  });
});

describe('transactionDateAt', () => {
  const lines = [
    '2024-01-01 First',
    '  \tAsset',
    '2024-01-02 03:04:05 Second',
    '  ;meta:1',
    '  \tAsset',
  ];

  it('uses the nearest transaction header above', () => {
    expect(transactionDateAt(lines, 1)).toBe(Date.parse('2024-01-01Z'));
    expect(transactionDateAt(lines, 4)).toBe(Date.parse('2024-01-02T03:04:05Z'));
  });

  it('is undefined before any transaction', () => {
    expect(transactionDateAt(['; comment', '  \tAsset'], 1)).toBeUndefined();
  });
});

describe('openedAccounts', () => {
  it('lists accounts of open directives only', () => {
    expect(openedAccounts([
      '2024-01-01 open Asset.Cash',
      '2024-01-01 00:00:00   open   Asset.Bank #abcdefgh',
      '2024-01-02 close Asset.Cash',
      '2024-01-03 open house party',
      '  \tAsset.Cash',
    ])).toEqual(['Asset.Cash', 'Asset.Bank', 'house party']);
  });
});

describe('accountAt in directives', () => {
  it('reads accounts with spaces', () => {
    expect(accountAt('2024-01-01 open Petty Cash #abcdefgh', 18)?.text).toBe('Petty Cash');
    expect(accountAt("2024-01-02 assert Mom's Cash = 0", 20)?.text).toBe("Mom's Cash");
  });
});

import { describe, expect, it } from 'vitest';
import { Account } from '../../core/accounting/account.ts';
import { CompletionItemTag } from '../protocol/types.ts';
import { AccountCompletionSource, completeAccount } from './completion.ts';

const ACCOUNTS = [
  'Asset.Checking.BoA',
  'Equity.OpeningBalances',
  'Expense.Food.Dining',
  'Expense.Food.Groceries',
  'Expense.Other.Travel.Flight',
  'Expense.Rent',
].map(identifier => new Account(identifier));

function source(closed: string[] = []): AccountCompletionSource {
  return { accounts: ACCOUNTS, isOpen: account => !closed.includes(account.identifier) };
}

function complete(lineBeforeCursor: string, after = '', closed: string[] = []) {
  return completeAccount(lineBeforeCursor + after, 3, lineBeforeCursor.length, source(closed));
}

function items(lineBeforeCursor: string, after = '', closed: string[] = []) {
  const list = complete(lineBeforeCursor, after, closed);
  expect(list).not.toBeNull();
  return list!.items;
}

describe('completeAccount', () => {
  it('offers top-level segments in an empty account field', () => {
    const list = complete('  Lunch\t');

    expect(list?.isIncomplete).toBe(true);
    expect(list?.items.map(item => item.label)).toEqual(['Asset', 'Equity', 'Expense']);
  });

  it('offers the segments after the typed dots, replacing the whole account', () => {
    const list = complete('  \texpense.f', 'oo\t12');
    const food = list?.items.find(item => item.label === 'Food');

    expect(list?.items.map(item => item.label)).toEqual(['Food']);
    expect(food?.textEdit).toEqual({
      range: { start: { line: 3, character: 3 }, end: { line: 3, character: 14 } },
      newText: 'Expense.Food',
    });
  });

  it('matches typed segments as prefixes and inserts the canonical account', () => {
    const list = items('  \texp.oth.t');

    expect(list.map(item => [item.label, item.textEdit?.newText])).toEqual([['Travel', 'Expense.Other.Travel']]);
    expect(items('  \tExp.').map(item => item.label)).toEqual(['Food', 'Other', 'Rent']);
  });

  it('ranks glob matches after literal segments', () => {
    const labels = items('  \tExp').map(item => item.label);

    expect(labels[0]).toBe('Expense');
    expect(labels.slice(1)).not.toContain('Expense');
  });

  it('completes AccountGlob patterns to whole accounts', () => {
    const list = complete('  \t*flight');

    expect(list?.items).toHaveLength(1);
    expect(list?.items[0]).toMatchObject({
      label: 'Expense.Other.Travel.Flight',
      filterText: '*flight',
      textEdit: { newText: 'Expense.Other.Travel.Flight' },
    });
  });

  it('completes inside virtual posting brackets', () => {
    const list = complete('  \t[Asset.', ']');

    expect(list?.items.map(item => item.label)).toEqual(['Checking']);
    expect(list?.items[0].textEdit?.range.start.character).toBe(4);
    expect(list?.items[0].textEdit?.range.end.character).toBe(10);
  });

  it('completes accounts of open and close directives', () => {
    expect(items('2024-01-01 open Equ').map(item => item.label)).toContain('Equity');
    expect(items('2024-01-01 10:00:00 close Expense.R').map(item => item.label)).toEqual(['Rent']);
  });

  it('completes the account of assert directives, but not their amount', () => {
    expect(items('2024-01-01=2024-01-02 assert Expense.R').map(item => item.label)).toEqual(['Rent']);
    expect(complete('2024-01-01 assert Expense.Rent = 5')).toBeNull();
    expect(items('2024-01-01 assert [Expense.R').map(item => item.label)).toEqual(['Rent']);
  });

  it('marks and ranks accounts that are not open last', () => {
    const list = items('  \tExpense.', '', ['Expense.Rent']);
    const rent = list.find(item => item.label === 'Rent')!;
    const food = list.find(item => item.label === 'Food')!;

    expect(rent.tags).toEqual([CompletionItemTag.Deprecated]);
    expect(food.tags).toBeUndefined();
    expect(rent.sortText! > food.sortText!).toBe(true);
  });

  it.each([
    ['  Lunch'],             // description
    ['  \tAsset\t1'],        // amount
    ['  ;payee:"x'],         // metadata
    ['2024-01-01 Groceries'], // transaction header
    ['  \tAsset Cash'],      // after whitespace
  ])('does not complete outside accounts: %j', (line) => {
    expect(complete(line)).toBeNull();
  });

  it('ignores an unfinished regular-expression glob', () => {
    expect(() => complete('  \t\\v(')).not.toThrow();
  });
});

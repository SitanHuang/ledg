import { describe, expect, it } from 'vitest';
import { formatDocument } from './formatting.ts';

const KNOWN = new Set(['Asset.Cash', 'Expense.Food']);

function format(lines: string[]): string[] {
  const result = [...lines];
  for (const edit of formatDocument(lines, KNOWN)) {
    result[edit.range.start.line] = edit.newText;
  }
  return result;
}

describe('formatDocument', () => {
  it('leaves a well-formed journal untouched', () => {
    const lines = [
      '2024-01-01 Lunch #abcdefgh',
      '  ;payee:"Diner"',
      '  Sandwich\tExpense.Food\t[12 USD] * 2',
      '  \tAsset.Cash',
    ];
    expect(formatDocument(lines, KNOWN)).toEqual([]);
  });

  it('keeps balance assertions intact', () => {
    expect(formatDocument(['  \tAsset.Cash\t-5 USD = 10 USD', '  \tAsset.Cash\t= 10 USD'], KNOWN)).toEqual([]);
    expect(format(['    Asset.Cash  -5 USD  =  10 USD', '  Asset.Cash  = 10 USD'])).toEqual([
      '  \tAsset.Cash\t-5 USD  =  10 USD',
      '  \tAsset.Cash\t= 10 USD',
    ]);
  });

  it('removes trailing whitespace', () => {
    expect(format(['2024-01-01 Lunch  ', '  \tAsset.Cash\t5 \t'])).toEqual(['2024-01-01 Lunch', '  \tAsset.Cash\t5']);
  });

  it('rewrites postings written with spaces', () => {
    expect(format([
      '  Sandwich  Expense.Food    [12 USD] * 2',
      '    Asset.Cash',
      '\tAsset.Cash\t-5',
      '  [Expense.Food]  1',
    ])).toEqual([
      '  Sandwich\tExpense.Food\t[12 USD] * 2',
      '  \tAsset.Cash',
      '  \tAsset.Cash\t-5',
      '  \t[Expense.Food]\t1',
    ]);
  });

  it('keeps single spaces inside descriptions', () => {
    expect(format(['  ham and cheese  Expense.Food  3'])).toEqual(['  ham and cheese\tExpense.Food\t3']);
  });

  it('leaves ambiguous lines alone', () => {
    const lines = [
      '  Unknown.Account  5',        // no known account
      '  Asset.Cash  Expense.Food',  // two accounts
      '  a  b  Asset.Cash',          // account after the second field
    ];
    expect(formatDocument(lines, KNOWN)).toEqual([]);
  });
});

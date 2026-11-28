import { describe, expect, it } from 'vitest';
import { parsePostingLine, PostingLine, PostingLineSyntaxError } from './postingLine.ts';

function parse(line: string): PostingLine {
  const result = parsePostingLine(line);
  if (result instanceof Error) {
    throw result;
  }
  return result;
}

function slice(line: string, start?: number, end?: number) {
  return line.substring(start!, end!);
}

describe('parsePostingLine', () => {
  it('splits description, account and amount with exact offsets', () => {
    const line = '  Lunch\tExpenses.Food.Dining\t[12 USD] * 2';
    const posting = parse(line);

    expect(posting).toEqual({
      description: 'Lunch',
      account: 'Expenses.Food.Dining',
      accountStart: 8,
      accountEnd: 28,
      virtual: false,
      amount: '[12 USD] * 2',
      amountStart: 29,
      amountEnd: 41,
    });
    expect(slice(line, posting.accountStart, posting.accountEnd)).toBe(posting.account);
    expect(slice(line, posting.amountStart, posting.amountEnd)).toBe(posting.amount);
  });

  it('accepts an empty description and a missing amount', () => {
    const line = '  \tAsset.Checking';
    const posting = parse(line);

    expect(posting.description).toBe('');
    expect(posting.account).toBe('Asset.Checking');
    expect(posting.accountStart).toBe(3);
    expect(posting.amount).toBeUndefined();
    expect(posting.amountStart).toBeUndefined();
  });

  it('treats an empty amount field as an empty amount', () => {
    const posting = parse('  \tAsset\t   ');

    expect(posting.amount).toBe('');
    expect(posting.amountStart).toBe(posting.amountEnd);
  });

  it('trims whitespace around the account and amount', () => {
    const line = '  desc\t  Asset.Cash  \t  5  ';
    const posting = parse(line);

    expect(posting.account).toBe('Asset.Cash');
    expect(slice(line, posting.accountStart, posting.accountEnd)).toBe('Asset.Cash');
    expect(posting.amount).toBe('5');
    expect(slice(line, posting.amountStart, posting.amountEnd)).toBe('5');
  });

  it('unwraps virtual accounts and points the offsets inside the brackets', () => {
    const line = '  \t[ Asset.Checking.BoA ]\t0';
    const posting = parse(line);

    expect(posting.virtual).toBe(true);
    expect(posting.account).toBe('Asset.Checking.BoA');
    expect(slice(line, posting.accountStart, posting.accountEnd)).toBe('Asset.Checking.BoA');
  });

  it('keeps the description untrimmed', () => {
    expect(parse('   two  spaces \tAsset').description).toBe(' two  spaces ');
  });

  it('ignores fields after the amount', () => {
    expect(parse('  \tAsset\t1\textra').amount).toBe('1');
  });

  it.each([
    ['  no tab here', 'Malformed posting syntax.'],
    ['  \t', 'Empty account identifier.'],
    ['  \t   \t1', 'Empty account identifier.'],
    ['  \t[]', 'Empty account identifier.'],
    ['  \t[Asset', 'Invalid bracket syntax.'],
    ['  \tAsset]', 'Invalid bracket syntax.'],
    ['  \t[[Asset]]', 'Invalid bracket syntax.'],
    ['  \tAs[set]', 'Invalid bracket syntax.'],
  ])('rejects %j', (line, message) => {
    const result = parsePostingLine(line);

    expect(result).toBeInstanceOf(PostingLineSyntaxError);
    expect((result as Error).message).toBe(message);
  });
});

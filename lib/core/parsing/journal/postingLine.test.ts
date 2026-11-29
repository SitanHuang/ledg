import { describe, expect, it } from 'vitest';
import { AssertDirectiveBody, parseAssertDirectiveBody, parsePostingLine, PostingLine, PostingLineSyntaxError, splitBalanceAssertion } from './postingLine.ts';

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

  it('rejects fields after the amount', () => {
    expect(parsePostingLine('  \tAsset\t1\textra')).toBeInstanceOf(PostingLineSyntaxError);
    expect(parse('  \tAsset\t1\t ').amount).toBe('1');
  });

  it('splits a balance assertion off the amount with exact offsets', () => {
    const line = '  \tAsset.Cash\t -10 USD  =  [500 USD] + [3 EUR] ';
    const posting = parse(line);

    expect(posting.amount).toBe('-10 USD');
    expect(slice(line, posting.amountStart, posting.amountEnd)).toBe('-10 USD');
    expect(posting.assertion).toBe('[500 USD] + [3 EUR]');
    expect(slice(line, posting.assertionStart, posting.assertionEnd)).toBe('[500 USD] + [3 EUR]');
  });

  it('accepts a balance assertion on an empty amount', () => {
    const line = '  \tAsset.Cash\t= 500 USD';
    const posting = parse(line);

    expect(posting.amount).toBe('');
    expect(posting.amountStart).toBe(posting.amountEnd);
    expect(posting.assertion).toBe('500 USD');
  });

  it('has no assertion without a separator', () => {
    expect(parse('  \tAsset\t5').assertion).toBeUndefined();
    expect(parse('  \tAsset\t5').assertionStart).toBeUndefined();
  });

  it.each([
    ['10 USD=5 USD', { amount: '10 USD=5 USD' }],
    ['10 X= = 5 X=', { amount: '10 X=', assertion: '5 X=', operator: '=' }],
    ['round([1 USD] = 2)', { amount: 'round([1 USD] = 2)' }],
    ['[1 USD] + f(" = ")', { amount: '[1 USD] + f(" = ")' }],
    ["f('\\' = ') = 1", { amount: "f('\\' = ')", assertion: '1', operator: '=' }],
    ['5\t=\t6', { amount: '5', assertion: '6', operator: '=' }],
    ['5 == 6', { amount: '5', assertion: '6', operator: '==' }],
    ['== 6', { amount: '', assertion: '6', operator: '==' }],
    ['5 X== 6', { amount: '5 X== 6' }],
    ['5 ==X 6', { amount: '5 ==X 6' }],
    ['', { amount: '' }],
  ])('splits %j', (text, expected) => {
    expect(splitBalanceAssertion(text)).toEqual(expected);
  });

  it.each([
    ['  \tAsset\t5 =', 'Empty balance assertion.'],
    ['  \tAsset\t5 =   ', 'Empty balance assertion.'],
    ['  \tAsset\t= ', 'Empty balance assertion.'],
    ['  \tAsset\t5 = 6 = 7', 'Multiple balance assertions.'],
    ['  \tAsset\t5 = 6 == 7', 'Multiple balance assertions.'],
    ['  \tAsset\t5 ==', 'Empty balance assertion.'],
    ['  \tAsset\t5 === 6', 'Unknown balance assertion operator "===".'],
    ['  \tAsset\t5 [=] 6', 'Unknown balance assertion operator "[=]". On a virtual posting, "=" checks the virtual balance, and "==" checks the total.'],
  ])('rejects the assertion in %j', (line, message) => {
    const result = parsePostingLine(line);

    expect(result).toBeInstanceOf(PostingLineSyntaxError);
    expect((result as Error).message).toBe(message);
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

describe('parseAssertDirectiveBody', () => {
  it('reads an apostrophe inside an account as part of the account', () => {
    expect((parseAssertDirectiveBody("Mom's Cash = 0") as AssertDirectiveBody).account).toBe("Mom's Cash");
  });
});

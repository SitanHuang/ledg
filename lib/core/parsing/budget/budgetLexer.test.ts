import { describe, expect, it } from 'vitest';
import { BudgetSyntaxError, lexBudgetLine, splitOutside } from './budgetLexer.ts';

describe('lexBudgetLine', () => {
  it.each([
    ['', { kind: 'blank' }],
    ['   ', { kind: 'blank' }],
    ['; note', { kind: 'comment' }],
    ['  # note', { kind: 'comment' }],
  ])('reads %j', (line, expected) => {
    expect(lexBudgetLine(line)).toEqual(expected);
  });

  it('reads a section with exact offsets', () => {
    const line = ' [ Summer 2025 ]  ; trip';
    const lexed = lexBudgetLine(line);
    expect(lexed).toMatchObject({ kind: 'section', name: 'Summer 2025' });
    if (lexed instanceof Error || lexed.kind !== 'section') throw lexed;
    expect(line.substring(lexed.nameStart, lexed.nameEnd)).toBe('Summer 2025');
  });

  it('reads an entry with exact offsets, and strips comments after whitespace', () => {
    const line = 'goal  Save = 1000 | -a ast.sav   ; for the trip';
    const lexed = lexBudgetLine(line);
    expect(lexed).toMatchObject({ kind: 'entry', key: 'goal  Save', value: '1000 | -a ast.sav' });
    if (lexed instanceof Error || lexed.kind !== 'entry') throw lexed;
    expect(line.substring(lexed.keyStart, lexed.keyEnd)).toBe('goal  Save');
    expect(line.substring(lexed.valueStart, lexed.valueEnd)).toBe('1000 | -a ast.sav');
  });

  it('keeps comment characters inside quotes, brackets and words', () => {
    expect(lexBudgetLine('limit A = 5 | -m desc:"a ; b"')).toMatchObject({ value: '5 | -m desc:"a ; b"' });
    expect(lexBudgetLine('Expense.Food = [5 #] + 1')).toMatchObject({ value: '[5 #] + 1' });
    expect(lexBudgetLine("goal Mom's gift = 5 ; note")).toMatchObject({ key: "goal Mom's gift", value: '5' });
    expect(lexBudgetLine('limit A = 5 | -m tag:#1')).toMatchObject({ value: '5 | -m tag:#1' });
  });

  it.each([
    ['[Unclosed', 'A budget name must be closed with "]".'],
    ['[ ]', 'Empty budget name.'],
    ['just words', 'Expected "key = value" or "[Budget name]".'],
    [' = 5', 'Missing key before "=".'],
    ['from =   ; nothing', 'Missing value after "from =".'],
  ])('rejects %j', (line, message) => {
    const lexed = lexBudgetLine(line);
    expect(lexed).toBeInstanceOf(BudgetSyntaxError);
    expect((lexed as Error).message).toBe(message);
  });
});

describe('splitOutside', () => {
  it('finds a separator between whitespace, outside quotes and brackets', () => {
    expect(splitOutside('5 | -a x', '|')).toEqual([2, 3]);
    expect(splitOutside('5 | -a "a | b"', '|')).toEqual([2, 3]);
    expect(splitOutside('-a exp|inc', '|')).toBeUndefined();
    expect(splitOutside('[1 | 2]', '|')).toBeUndefined();
  });

  it('finds ".." without spaces, outside brackets', () => {
    expect(splitOutside('-5000..0', '..', false)).toEqual([5, 7]);
    expect(splitOutside('[1.5 USD]..[3 USD]', '..', false)).toEqual([9, 11]);
    expect(splitOutside('1.5', '..', false)).toBeUndefined();
  });
});

import { describe, expect, it } from 'vitest';
import { ReportPolicy } from '../../../core/reports/reportPolicy.ts';
import { BudgetQueryCommand, splitBudgetOptions } from './budgetQuery.ts';

describe('BudgetQueryCommand', () => {
  it('applies options on top of a policy, keeping what it does not set', () => {
    const budget = BudgetQueryCommand.apply(new ReportPolicy().withRealOnly(true), '--vs eop');
    if (budget instanceof Error) throw budget;

    const tracker = BudgetQueryCommand.apply(budget, '-a "{expense,income}*" --invert --cumulative -m tags:summer');
    if (tracker instanceof Error) throw tracker;

    expect(tracker.realOnly).toBe(true);
    expect(tracker.valuationStrategy).toBe('eop');
    expect(tracker.inversion).toBe(true);
    expect(tracker.cumulative).toBe(true);
    expect(tracker.accountGlob?.pattern).toBe('{expense,income}*');
    expect(tracker.modifiers.get('tags')).toEqual(/summer/i);

    // the budget's policy is unchanged
    expect(budget.accountGlob).toBeUndefined();
    expect(budget.inversion).toBe(false);
  });

  it.each([
    ['-c USD', /Unknown option|-c/],
    ['exp.food', /Unexpected "exp.food"/],
    ['--vs bogusxyz', /expects a valid smart date, "eop", or "txnDate"/],
  ])('rejects %j', (text, message) => {
    const result = BudgetQueryCommand.apply(new ReportPolicy(), text);
    expect(result).toBeInstanceOf(Error);
    expect((result as Error).message).toMatch(message);
  });
});

describe('splitBudgetOptions', () => {
  it.each([
    ['-a exp.* --invert', ['-a', 'exp.*', '--invert']],
    ['-m "desc:a b" -a \'x y\'', ['-m', 'desc:a b', '-a', 'x y']],
    ['-m desc:$5 -a $HOME', ['-m', 'desc:$5', '-a', '$HOME']],
    ['-a \\v^Exp', ['-a', '\\v^Exp']],
    ['-m desc:""', ['-m', 'desc:']],
    ['  ', []],
  ])('splits %j without shell expansion', (text, expected) => {
    expect(splitBudgetOptions(text)).toEqual(expected);
  });

  it('rejects an unclosed quote', () => {
    expect((splitBudgetOptions('-m "desc:a') as Error).message).toBe('Unclosed " in query options.');
  });

  it('keeps $ and backslashes in what it applies', () => {
    const policy = BudgetQueryCommand.apply(new ReportPolicy(), '-a \\v^Exp -m desc:$5');
    if (policy instanceof Error) throw policy;
    expect(policy.accountGlob?.pattern).toBe('\\v^Exp');
    expect(policy.modifiers.get('description')).toEqual(/$5/i);
  });
});

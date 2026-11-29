import { describe, expect, it } from 'vitest';
import { ReportPolicy } from '../../../core/reports/reportPolicy.ts';
import { BudgetQueryCommand } from './budgetQuery.ts';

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
  ])('rejects %j', (text, message) => {
    const result = BudgetQueryCommand.apply(new ReportPolicy(), text);
    expect(result).toBeInstanceOf(Error);
    expect((result as Error).message).toMatch(message);
  });
});

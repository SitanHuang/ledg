import { describe, expect, it } from 'vitest';
import { NullSourceDescriptor } from '../data/sourceDescriptor.ts';
import { ReportPeriodInterval } from '../reports/reportPolicy.ts';
import { Ok } from '../types.ts';
import { Budget, BudgetStore } from './budget.ts';

const date = (s: string) => Date.parse(s.length > 10 ? s + 'Z' : s + 'T00:00:00Z');
const DAY = 86_400_000;

const DAILY = new ReportPeriodInterval(1, 0, 0);
const WEEKLY = new ReportPeriodInterval(7, 0, 0);
const TEN_DAYS = new ReportPeriodInterval(10, 0, 0);
const MONTHLY = new ReportPeriodInterval(0, 1, 0);
const QUARTERLY = new ReportPeriodInterval(0, 3, 0);
const YEARLY = new ReportPeriodInterval(0, 0, 1);

function budget(from: string, to: string | undefined, period?: ReportPeriodInterval, name = 'B'): Budget {
  return new Budget(
    name, NullSourceDescriptor.INSTANCE, date(from), to === undefined ? undefined : date(to), period,
    undefined, undefined, [], [],
  );
}

/** The window as dates, for readable expectations. */
function windowAt(b: Budget, at: string): [string, string] {
  const { from, to } = b.windowAt(date(at));
  return [new Date(from).toISOString().slice(0, 10), new Date(to).toISOString().slice(0, 10)];
}

describe('Budget.windowAt', () => {
  it('returns the whole budget when it does not repeat, wherever "at" is', () => {
    const b = budget('2026-06-01', '2026-07-15');
    expect(windowAt(b, '2026-06-20')).toEqual(['2026-06-01', '2026-07-15']);
    expect(windowAt(b, '2020-01-01')).toEqual(['2026-06-01', '2026-07-15']);
    expect(windowAt(b, '2030-01-01')).toEqual(['2026-06-01', '2026-07-15']);
  });

  it.each([
    ['daily', DAILY, '2026-01-01', '2026-03-05T13:00:00', ['2026-03-05', '2026-03-06']],
    ['weekly', WEEKLY, '2026-01-05', '2026-01-14', ['2026-01-12', '2026-01-19']],
    ['every 10 days', TEN_DAYS, '2026-01-01', '2026-01-21', ['2026-01-21', '2026-01-31']],
    ['monthly', MONTHLY, '2026-01-01', '2026-02-28T23:59:59', ['2026-02-01', '2026-03-01']],
    ['quarterly', QUARTERLY, '2026-01-01', '2026-05-31', ['2026-04-01', '2026-07-01']],
    ['yearly', YEARLY, '2026-01-01', '2028-02-29', ['2028-01-01', '2029-01-01']],
  ] as const)('finds the %s period that contains a date', (_, period, from, at, expected) => {
    expect(windowAt(budget(from, undefined, period), at)).toEqual(expected);
  });

  it('starts a period at its own start, and ends it before the next', () => {
    const b = budget('2026-01-01', undefined, MONTHLY);
    expect(windowAt(b, '2026-03-01')).toEqual(['2026-03-01', '2026-04-01']);
    expect(b.windowAt(date('2026-03-01') - 1)).toEqual({ from: date('2026-02-01'), to: date('2026-03-01') });
  });

  it('returns the first period for dates before the budget starts', () => {
    expect(windowAt(budget('2026-01-15', undefined, MONTHLY), '2025-06-01')).toEqual(['2026-01-15', '2026-02-15']);
    expect(windowAt(budget('2026-01-15', '2026-06-15', MONTHLY), '2026-01-14')).toEqual(['2026-01-15', '2026-02-15']);
  });

  it('returns the last period for dates on or after "to"', () => {
    const b = budget('2026-01-01', '2026-04-01', MONTHLY);
    expect(windowAt(b, '2026-04-01')).toEqual(['2026-03-01', '2026-04-01']);
    expect(windowAt(b, '2031-12-31')).toEqual(['2026-03-01', '2026-04-01']);
  });

  it('cuts the last period short at "to"', () => {
    const b = budget('2026-01-01', '2026-02-15', MONTHLY);
    expect(windowAt(b, '2026-02-10')).toEqual(['2026-02-01', '2026-02-15']);
    expect(windowAt(b, '2027-01-01')).toEqual(['2026-02-01', '2026-02-15']);
  });

  it('keeps repeating without "to", far into the future', () => {
    expect(windowAt(budget('2026-01-01', undefined, TEN_DAYS), '2030-06-01')).toEqual(['2030-05-30', '2030-06-09']);
    expect(windowAt(budget('2026-01-01', undefined, YEARLY), '2100-07-04')).toEqual(['2100-01-01', '2101-01-01']);
  });

  it('starts periods on the day of "from", mid-month', () => {
    const b = budget('2026-01-15', undefined, MONTHLY);
    expect(windowAt(b, '2026-02-14')).toEqual(['2026-01-15', '2026-02-15']);
    expect(windowAt(b, '2026-02-15')).toEqual(['2026-02-15', '2026-03-15']);
    expect(windowAt(b, '2026-12-31')).toEqual(['2026-12-15', '2027-01-15']);
  });

  it('keeps monthly periods that start on the 31st at the end of each month', () => {
    const b = budget('2026-01-31', undefined, MONTHLY);
    // February has its own period, and later periods do not drift to the 3rd
    expect(windowAt(b, '2026-02-15')).toEqual(['2026-01-31', '2026-02-28']);
    expect(windowAt(b, '2026-03-15')).toEqual(['2026-02-28', '2026-03-31']);
    expect(windowAt(b, '2026-04-15')).toEqual(['2026-03-31', '2026-04-30']);
  });
});

describe('Budget.share', () => {
  it('is the part of a budget that does not repeat', () => {
    const b = budget('2026-06-01', '2026-07-01');
    expect(b.share(date('2026-06-01'), date('2026-07-01')).toNumber()).toBe(1);
    expect(b.share(date('2026-06-01'), date('2026-06-16')).toNumber()).toBe(0.5);
  });

  it('counts whole periods of a repeating budget, whatever their lengths', () => {
    const b = budget('2024-01-01', undefined, MONTHLY);
    expect(b.share(date('2024-01-01'), date('2024-03-01')).toNumber()).toBe(2);
    expect(b.share(date('2024-02-01'), date('2024-04-01')).toNumber()).toBe(2);
    expect(b.share(date('2024-02-01'), date('2024-03-01')).toNumber()).toBe(1);
  });

  it('counts parts of periods by their own lengths', () => {
    const b = budget('2026-01-01', undefined, MONTHLY);
    // half of February and half of March
    expect(b.share(date('2026-02-15'), date('2026-03-16T12:00:00')).toNumber()).toBeCloseTo(0.5 + 0.5);
    expect(b.share(date('2026-02-01'), date('2026-02-08')).toNumber()).toBeCloseTo(7 / 28);
  });

  it('counts dates before the budget at the first period\'s length', () => {
    const b = budget('2026-02-01', undefined, MONTHLY);
    expect(b.share(date('2026-01-04'), date('2026-02-01')).toNumber()).toBeCloseTo(1);
  });

  it('is 1 for a quarter or a year', () => {
    expect(budget('2026-01-01', undefined, QUARTERLY).share(date('2026-04-01'), date('2026-07-01')).toNumber()).toBe(1);
    expect(budget('2026-01-01', undefined, YEARLY).share(date('2027-01-01'), date('2028-01-01')).toNumber()).toBe(1);
  });
});

describe('Budget.isActiveAt', () => {
  it.each([
    ['2026-05-31T23:59:59', false],
    ['2026-06-01', true],
    ['2026-06-30T23:59:59', true],
    ['2026-07-01', false],
  ])('a budget from 2026-06-01 to 2026-07-01 is active at %s: %s', (at, active) => {
    expect(budget('2026-06-01', '2026-07-01').isActiveAt(date(at))).toBe(active);
  });

  it('is active from "from" on when it repeats without "to"', () => {
    const b = budget('2026-01-01', undefined, MONTHLY);
    expect(b.isActiveAt(date('2025-12-31'))).toBe(false);
    expect(b.isActiveAt(date('2026-01-01'))).toBe(true);
    expect(b.isActiveAt(date('2099-01-01'))).toBe(true);
  });

  it('ends at "to" when it repeats', () => {
    const b = budget('2026-01-01', '2026-04-01', MONTHLY);
    expect(b.isActiveAt(date('2026-03-31'))).toBe(true);
    expect(b.isActiveAt(date('2026-04-01'))).toBe(false);
  });
});

describe('BudgetStore', () => {
  it('keeps budgets in the order they were added', () => {
    const store = new BudgetStore();
    expect(store.add(budget('2026-01-01', '2026-02-01', undefined, 'Winter'))).toBe(Ok);
    expect(store.add(budget('2026-06-01', '2026-07-01', undefined, 'Summer'))).toBe(Ok);
    expect(store.add(budget('2026-01-01', undefined, MONTHLY, 'Autumn'))).toBe(Ok);

    expect(store.size()).toBe(3);
    expect(store.all().map(b => b.name)).toEqual(['Winter', 'Summer', 'Autumn']);
    expect(store.get('Summer')?.from).toBe(date('2026-06-01'));
  });

  it('rejects a name that is already taken, and keeps the first budget', () => {
    const store = new BudgetStore();
    const first = budget('2026-01-01', '2026-02-01', undefined, 'Trip');
    store.add(first);

    const result = store.add(budget('2026-06-01', '2026-07-01', undefined, 'Trip'));
    expect(result).toBeInstanceOf(Error);
    expect((result as Error).message).toBe('Budget "Trip" is defined twice.');
    expect(store.get('Trip')).toBe(first);
    expect(store.size()).toBe(1);
  });

  it('looks names up exactly', () => {
    const store = new BudgetStore();
    store.add(budget('2026-01-01', '2026-02-01', undefined, 'Trip'));
    expect(store.get('trip')).toBeUndefined();
    expect(store.get('Tri')).toBeUndefined();
  });
});

describe('Budget periods cut short by "to"', () => {
  it('ends the last window at "to", but measures it against the whole period', () => {
    const b = budget('2026-01-01', '2026-02-10', MONTHLY);
    expect(windowAt(b, '2026-02-05')).toEqual(['2026-02-01', '2026-02-10']);
    expect(b.share(date('2026-02-01'), date('2026-02-10')).toNumber()).toBeCloseTo(9 / 28);
  });
});

import { beforeAll, describe, expect, it } from 'vitest';
import { Budget, BudgetDefinition, BudgetWindow } from '../core/budget/budget.ts';
import { BudgetProcessor } from '../core/budget/budgetProcessor.ts';
import { BudgetReport, computeBudgetReport } from '../core/budget/budgetReport.ts';
import { Journal } from '../core/data/journal.ts';
import { BudgetFileReader } from '../core/parsing/budget/budgetFileReader.ts';
import { InputStreamJournalReader } from '../core/parsing/journal/inputStreamJournalReader.ts';
import { JournalReaderAdapter } from '../core/pipelines/adapters/journalReaderAdapter.ts';
import { DefaultTransactionPipeline } from '../core/pipelines/transactionPipeline.ts';
import { ReportPolicy } from '../core/reports/reportPolicy.ts';
import { Ok } from '../core/types.ts';
import { AmountDisplayPolicy } from './amount.ts';
import { BudgetRenderer, BudgetRenderOptions } from './budget.ts';
import { RenderFormat } from './renderable.ts';

const date = (s: string) => Date.parse(s.length > 10 ? s + 'Z' : s + 'T00:00:00Z');
// eslint-disable-next-line no-control-regex
const plain = (text: string) => text.replace(/\x1b\[[0-9;]*m/g, '');

const JOURNAL = [
  '2026-01-01 open Asset.Cash',
  '2026-01-01 open Income.Salary',
  '2026-01-01 open Liability.Card',
  '2026-01-01 open Expense.Food.Groceries',
  '2026-01-01 open Expense.Food.Dining',
  '2026-01-01 open Expense.Rent',
  '2026-11-01 Rent', '  \tExpense.Rent\t1000 USD', '  \tAsset.Cash',
  '2026-11-03 Market', '  \tExpense.Food.Groceries\t90 USD', '  \tAsset.Cash',
  '2026-11-05 Pay', '  \tAsset.Cash\t3000 USD', '  \tIncome.Salary',
  '2026-11-10 Ramen', '  \tExpense.Food.Dining\t30 USD', '  \tAsset.Cash',
];

const BUDGETS = [
  '[Monthly]',
  'from = 2026-01-01',
  'period = monthly',
  'currency = USD',
  'limit Dining = 20 | -a expense.food.dining',
  'goal Save = 600 | -a asset.cash',
  'limit Nothing = 0 | -a expense.food.dining',
  'goal Big = 5000 | -a asset.cash',
  'Expense.Food.Groceries = 300',
  'Expense.Rent = 1000',
  'Liability.Card = 50',
].join('\n');

let journal: Journal;
let budget: Budget;

beforeAll(async () => {
  journal = Journal.create();
  const pipeline = DefaultTransactionPipeline.fromJournal(journal);
  const loaded = await new JournalReaderAdapter(InputStreamJournalReader.fromString(JOURNAL.join('\n')), pipeline, pipeline).promisifyAndBegin();
  if (loaded !== Ok) throw loaded;

  const definitions: BudgetDefinition[] = [];
  await new BudgetFileReader({ filePath: 'r.budgets.ledg2', text: BUDGETS })
    .setOnBudget((definition) => { definitions.push(definition); return Ok; })
    .promisifyAndBegin();
  const processed = new BudgetProcessor(journal).processBudgets(definitions);
  if (processed instanceof Error) throw processed;
  budget = journal.budgetStore.get('Monthly')!;
});

const NOVEMBER = { from: date('2026-11-01'), to: date('2026-12-01') };

function reportAt(now: number, window: BudgetWindow = NOVEMBER, scale = 1, subaccounts = false): BudgetReport {
  const report = computeBudgetReport(journal, budget, {
    window, scale, now, subaccounts,
    accountPolicy: new ReportPolicy(),
    trackerPolicy: (i) => new ReportPolicy().withAccount(budget.trackers[i].options!.text.replace(/^-a /, '')),
  });
  if (report instanceof Error) throw report;
  return report;
}

function renderer(options: Partial<BudgetRenderOptions> = {}) {
  return new BudgetRenderer({
    displayPolicy: new AmountDisplayPolicy(journal.currencyProvider),
    format: { target: 'ascii', colorSpace: 'rgb' },
    width: 100,
    simple: false,
    maxDepth: Infinity,
    ...options,
  });
}

function table(report: BudgetReport, options: Partial<BudgetRenderOptions> = {}): string[] {
  const format: RenderFormat = options.format ?? { target: 'ascii', colorSpace: 'rgb' };
  return plain(renderer({ ...options, format }).table(report).render(format)).split('\n').map(line => line.trimEnd());
}

/** The tree prefix and first word of a line. */
const nameOf = (line: string) => line ? /^([│├└ ]*\S+)/.exec(line)![1] : '';

/** Rows of a --simple table as cells, with the tree prefix as the first cell. */
function simpleCells(report: BudgetReport, options: Partial<BudgetRenderOptions> = {}): string[][] {
  return table(report, { ...options, simple: true }).filter(Boolean).map(line => {
    const [, prefix, rest] = /^([│├└ ]*)(.*)$/.exec(line)!;
    return [prefix, ...rest.split(/ {2,}/)];
  });
}

describe('BudgetRenderer.title', () => {
  const title = (now: number, report = reportAt(now)) => plain(renderer().title(report, now).render({ target: 'ascii' }));

  it.each([
    ['2026-11-01', 'day 1 of 30'],
    ['2026-11-16', 'day 16 of 30'],
    ['2026-11-30T23:00:00', 'day 30 of 30'],
    ['2026-12-01', 'ended'],
    ['2027-06-01', 'ended'],
    ['2026-10-30', 'starts in 2 days'],
    ['2026-10-31T12:00:00', 'starts in 1 day'],
    ['2026-10-31T23:59:59', 'starts in 1 day'],
  ])('at %s says "%s"', (now, when) => {
    expect(title(date(now))).toBe(`Monthly  2026-11-01 to 2026-11-30  ${when}`);
  });

  it('notes the scale of the amounts', () => {
    const window = { from: date('2026-11-01'), to: date('2026-11-16') };
    expect(title(date('2026-11-10'), reportAt(date('2026-11-10'), window, 0.5)))
      .toBe('Monthly  2026-11-01 to 2026-11-15  day 10 of 15  (amounts scaled by 0.5)');
    expect(title(date('2026-11-10'), reportAt(date('2026-11-10'), window, 15 / 30.5)))
      .toContain('(amounts scaled by 0.492)');
    // large factors without exponents
    expect(title(date('2026-11-10'), reportAt(date('2026-11-10'), window, 1096.5)))
      .toContain('(amounts scaled by 1100)');
  });

  it('shows times for a window that does not start or end at midnight', () => {
    const window = { from: date('2026-11-01T12:00:00'), to: date('2026-11-02T06:30:00') };
    expect(title(date('2026-11-01T18:00:00'), reportAt(date('2026-11-01T18:00:00'), window)))
      .toMatch(/^Monthly {2}2026-11-01[T ]12:00(:00)? to 2026-11-02[T ]06:30(:00)? {2}day 1 of 1$/);
  });
});

describe('BudgetRenderer.table', () => {
  it('shows goals, limits and accounts with --simple', () => {
    expect(simpleCells(reportAt(date('2026-11-16')))).toEqual([
      ['', 'Goals', 'Used', 'Target', '%', 'Left'],
      ['', 'Save', '1,880.00 USD', '600.00 USD', '313%'], // reached: nothing left
      ['', 'Big', '1,880.00 USD', '5,000.00 USD', '38%', '3,120.00 USD'],
      ['', 'Limits', 'Used', 'Budget', '%', 'Left'],
      ['', 'Dining', '30.00 USD', '20.00 USD', '150%', '-10.00 USD'],
      ['', 'Nothing', '30.00 USD', '0', '—', '-30.00 USD'],
      ['', 'Accounts', 'Used', 'Budget', '%', 'Left'],
      ['', 'Expense', '1,120.00 USD', '1,300.00 USD', '86%', '180.00 USD'],
      ['├ ', 'Food', '120.00 USD', '300.00 USD', '40%', '180.00 USD'],
      ['│  └ ', 'Groceries', '90.00 USD', '300.00 USD', '30%', '210.00 USD'],
      ['└ ', 'Rent', '1,000.00 USD', '1,000.00 USD', '100%', '0'],
      ['', 'Liability', '0', '50.00 USD', '0%', '50.00 USD'],
      ['└ ', 'Card', '0', '50.00 USD', '0%', '50.00 USD'],
    ]);
  });

  it('lists subaccounts under trackers and budgeted accounts with --subaccounts', () => {
    const rows = simpleCells(reportAt(date('2026-11-16'), NOVEMBER, 1, true));
    const after = (name: string, count: number) => {
      const i = rows.findIndex(row => row[1] === name);
      return rows.slice(i, i + count);
    };
    expect(after('Save', 3)).toEqual([
      ['', 'Save', '1,880.00 USD', '600.00 USD', '313%'],
      ['└ ', 'Asset.Cash', '1,880.00 USD'],
      ['', 'Big', '1,880.00 USD', '5,000.00 USD', '38%', '3,120.00 USD'],
    ]);
    expect(after('Dining', 3)).toEqual([
      ['', 'Dining', '30.00 USD', '20.00 USD', '150%', '-10.00 USD'],
      ['└ ', 'Expense.Food.Dining', '30.00 USD'],
      ['', 'Nothing', '30.00 USD', '0', '—', '-30.00 USD'],
    ]);
    expect(after('Expense', 4)).toEqual([
      ['', 'Expense', '1,120.00 USD', '1,300.00 USD', '86%', '180.00 USD'],
      ['├ ', 'Food', '120.00 USD', '300.00 USD', '40%', '180.00 USD'],
      ['│  ├ ', 'Dining', '30.00 USD'],
      ['│  └ ', 'Groceries', '90.00 USD', '300.00 USD', '30%', '210.00 USD'],
    ]);
  });

  it('separates sections with a blank line', () => {
    const lines = table(reportAt(date('2026-11-16')), { simple: true });
    expect(lines.map(nameOf)).toEqual([
      'Goals', 'Save', 'Big', '', 'Limits', 'Dining', 'Nothing', '', 'Accounts',
      'Expense', '├ Food', '│  └ Groceries', '└ Rent', 'Liability', '└ Card',
    ]);
  });

  it.each([
    [1, ['Expense', 'Liability']],
    [2, ['Expense', '├ Food', '└ Rent', 'Liability', '└ Card']],
  ])('hides accounts at depth %i and below', (maxDepth, expected) => {
    const lines = table(reportAt(date('2026-11-16')), { simple: true, maxDepth });
    expect(lines.slice(lines.findIndex(line => line.startsWith('Accounts')) + 1).map(nameOf))
      .toEqual(expected);
  });

  it('adds pace columns while the window runs', () => {
    const lines = table(reportAt(date('2026-11-16')));
    expect(lines[0].split(/ {2,}/)).toEqual(['Goals', 'Used', 'Target', 'Progress', '%', 'Left', 'Left/day', 'Projected']);

    const big = lines.find(line => line.startsWith('Big'))!;
    expect(big).toMatch(/3,120\.00 USD {2}208\.00 USD {2}3,760\.00 USD$/);
    // done lines have no pace, and a limit used as budgeted no projection
    expect(lines.find(line => line.startsWith('Save'))).toMatch(/313% {2,}3,760\.00 USD$/);
    expect(lines.find(line => line.startsWith('└ Rent'))).toMatch(/100% {2,}0$/);
  });

  it.each([
    ['before the window', '2026-10-20'],
    ['after the window', '2026-12-05'],
  ])('has no pace columns %s', (_, now) => {
    expect(table(reportAt(date(now)))[0].split(/ {2,}/)).toEqual(['Goals', 'Used', 'Target', 'Progress', '%', 'Left']);
  });

  it('marks the time passed in each bar while the window runs', () => {
    const report = reportAt(date('2026-11-16'));
    const lines = table(report, { width: 1000 });
    // 60 cells, half of the month gone: the marker in cell 30
    const column = lines[0].indexOf('Progress');
    const bar = (name: string) => lines.find(line => line.startsWith(name))!.substring(column, column + 60);
    expect(bar('Big').indexOf('│')).toBe(30);
    expect(bar('Save')).toBe('█'.repeat(30) + '│' + '█'.repeat(29));

    const ended = table(reportAt(date('2026-12-05')), { width: 1000 });
    expect(ended.find(line => line.startsWith('Save'))).toContain('█'.repeat(60));
    expect(ended.find(line => line.startsWith('Save'))).not.toContain('│');
  });

  it.each([
    [1000, 60],
    [20, 8],
  ])('fits the bar in a width of %i with %i cells', (width, cells) => {
    const lines = table(reportAt(date('2026-12-05')), { width });
    const save = lines.find(line => line.startsWith('Save'))!;
    expect(save.match(/█/g)).toHaveLength(cells);
  });

  it('gives the bar the width that is left', () => {
    const lines = table(reportAt(date('2026-12-05')), { width: 120 });
    expect(Math.max(...lines.map(line => [...line].length))).toBe(119);
  });

  it('rounds scaled amounts like estimates', () => {
    const window = { from: date('2026-11-01'), to: date('2026-11-08') };
    const rows = simpleCells(reportAt(date('2026-11-16'), window, 7 / 30));
    expect(rows.find(row => row[1] === 'Groceries')).toEqual(['│  └ ', 'Groceries', '90.00 USD', '70.00 USD', '129%', '-20.00 USD']);
    expect(rows.find(row => row[1] === 'Dining')).toEqual(['', 'Dining', '0', '4.67 USD', '0%', '4.67 USD']);
  });

  it('writes CSV without the bar column', () => {
    const lines = table(reportAt(date('2026-11-16')), { format: { target: 'csv' } });
    expect(lines[0]).toBe('"Goals","Used","Target","%","Left","Left/day","Projected"');
    expect(lines[1]).toBe('"Save","1,880.00 USD","600.00 USD","313%","","","3,760.00 USD"');
  });

  it('writes CSV with --simple as it is', () => {
    const lines = table(reportAt(date('2026-11-16')), { format: { target: 'csv' }, simple: true });
    expect(lines[0]).toBe('"Goals","Used","Target","%","Left"');
    expect(lines[2]).toBe('"Big","1,880.00 USD","5,000.00 USD","38%","3,120.00 USD"');
  });

  it('draws bars of 20 cells in HTML', () => {
    const html = renderer({ format: { target: 'html' } }).table(reportAt(date('2026-11-16'))).render({ target: 'html' });
    expect(html).toContain('>##########|#########<');
    expect(html).toContain('>########__|_________<');
  });

  it('has no sections for what the budget does not have', () => {
    const report = { ...reportAt(date('2026-11-16')) };
    const goalsOnly = { ...report, trackers: report.trackers.filter(row => row.kind === 'goal'), accounts: [] };
    expect(table(goalsOnly, { simple: true }).map(nameOf)).toEqual(['Goals', 'Save', 'Big']);
    expect(table({ ...report, trackers: [] }, { simple: true })[0]).toMatch(/^Accounts/);
  });
});

describe('BudgetRenderer sums without a target', () => {
  it('shows a "Tracked" section with only the sum and its projection', async () => {
    const definitions: BudgetDefinition[] = [];
    await new BudgetFileReader({ filePath: 't.budgets.ledg2', text: '[Sums]\nfrom = 2026-01-01\nperiod = monthly\ncurrency = USD\ntrack Cash = -a asset.cash' })
      .setOnBudget((definition) => { definitions.push(definition); return Ok; })
      .promisifyAndBegin();
    const sums = new BudgetProcessor(journal).processBudgets(definitions);
    if (sums instanceof Error) throw sums;
    const tracked = journal.budgetStore.get('Sums')!;

    const report = computeBudgetReport(journal, tracked, {
      window: NOVEMBER, scale: 1, now: date('2026-11-16'),
      accountPolicy: new ReportPolicy(),
      trackerPolicy: () => new ReportPolicy().withAccount('asset.cash'),
    });
    if (report instanceof Error) throw report;

    const lines = plain(renderer().table(report).render({ target: 'ascii', colorSpace: 'rgb' })).split('\n');
    expect(lines[0]).toMatch(/^Tracked +Used +Projected$/);
    expect(lines[1]).toMatch(/^Cash +\S+ USD +\S+ USD$/);
    expect(lines[1]).not.toMatch(/[█%]/);
  });
});

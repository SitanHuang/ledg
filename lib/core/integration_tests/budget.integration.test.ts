import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { Budget, BudgetDefinition } from '../budget/budget.ts';
import { BudgetProcessor } from '../budget/budgetProcessor.ts';
import { BudgetReport, BudgetReportOptions, computeBudgetReport, reportBudget } from '../budget/budgetReport.ts';
import { BudgetResolutionError } from '../budget/budgetResolver.ts';
import { Journal } from '../data/journal.ts';
import { BudgetFileReader } from '../parsing/budget/budgetFileReader.ts';
import { InputStreamJournalReader, InputStreamJournalReaderParseError, InputStreamSourceDescriptor } from '../parsing/journal/inputStreamJournalReader.ts';
import { JournalReaderAdapter } from '../pipelines/adapters/journalReaderAdapter.ts';
import { DefaultTransactionPipeline } from '../pipelines/transactionPipeline.ts';
import { ReportPolicy } from '../reports/reportPolicy.ts';
import { Ok } from '../types.ts';
import { getErrorMessages } from '../utils/debugErrorTools.ts';
import { toUTCMidnight } from '../utils/dateUtils.ts';

const date = (s: string) => Date.parse(s + 'T00:00:00Z');

const JOURNAL = [
  '2026-01-01 open Asset.Checking',
  '2026-01-01 open Asset.Savings',
  '2026-01-01 open Income.Salary',
  '2026-01-01 open Expense.Food.Groceries',
  '2026-01-01 open Expense.Food.Dining',
  '2026-01-01 open Expense.Housing',
  '2026-01-01 open Expense.Travel',
  'P 2026-01-01 EUR 2 USD',
  '2026-11-01 Rent',
  '  \tExpense.Housing\t1000 USD',
  '  \tAsset.Checking',
  '2026-11-03 Market',
  '  \tExpense.Food.Groceries\t90 USD',
  '  \tAsset.Checking',
  '2026-11-10 Ramen',
  '  \tExpense.Food.Dining\t30 USD',
  '  \tAsset.Checking',
  '2026-11-12 Train',
  '  \tExpense.Travel\t10 EUR',
  '  \tAsset.Checking\t-20 USD',
  '2026-11-16 Transfer',
  '  \tAsset.Savings\t300 USD',
  '  \tAsset.Checking',
  '2026-10-20 Earlier dinner',
  '  \tExpense.Food.Dining\t50 USD',
  '  \tAsset.Checking',
];

async function load(budgetText: string, journalLines = JOURNAL): Promise<Journal | Error> {
  const journal = Journal.create();
  const pipeline = DefaultTransactionPipeline.fromJournal(journal);
  const loaded = await new JournalReaderAdapter(
    InputStreamJournalReader.fromString(journalLines.join('\n')), pipeline, pipeline,
  ).promisifyAndBegin();
  if (loaded !== Ok) return loaded as Error;

  const definitions: BudgetDefinition[] = [];
  const read = await new BudgetFileReader({ filePath: 'test.budgets.ledg2', text: budgetText })
    .setOnBudget((definition) => { definitions.push(definition); return Ok; })
    .promisifyAndBegin();
  if (read !== Ok) return read as Error;

  const processed = new BudgetProcessor(journal).processBudgets(definitions);
  return processed instanceof Error ? processed : journal;
}

async function budgetOf(text: string, name: string): Promise<{ journal: Journal, budget: Budget }> {
  const journal = await load(text);
  if (journal instanceof Error) throw journal;
  return { journal, budget: journal.budgetStore.get(name)! };
}

function report(journal: Journal, budget: Budget, overrides: Partial<BudgetReportOptions> = {}) {
  const window = budget.windowAt(overrides.now ?? date('2026-11-16'));
  const result = computeBudgetReport(journal, budget, {
    window,
    scale: 1,
    now: date('2026-11-16'),
    accountPolicy: new ReportPolicy(),
    trackerPolicy: (i) => new ReportPolicy().withAccount(budget.trackers[i].options!.text.replace(/^-a /, '')),
    ...overrides,
  });
  if (result instanceof BudgetResolutionError) throw result;
  return result;
}

const MONTHLY = [
  '[Monthly]',
  'period = monthly',
  'from = 2026-01-01',
  'currency = USD',
  'limit Eating out = 100 | -a exp..dining',
  'goal Save = 600 | -a ast.sav',
  'Expense.Housing = 1000',
  'Expense.Food.Groceries = 300',
  '; repeated keys add up',
  'Expense.Food.Groceries = 100',
  'Expense.Travel = [20 EUR]',
].join('\n');

describe.sequential('Integration: budgets', () => {
  describe('resolution', () => {
    it('reads settings, trackers and account budgets', async () => {
      const { budget } = await budgetOf(MONTHLY, 'Monthly');

      expect(budget.windowAt(date('2026-11-16'))).toEqual({ from: date('2026-11-01'), to: date('2026-12-01') });
      expect(budget.trackers.map(t => [t.kind, t.name, t.target.toFractionString(), t.options?.text])).toEqual([
        ['limit', 'Eating out', '100 / 1 USD', '-a exp..dining'],
        ['goal', 'Save', '600 / 1 USD', '-a ast.sav'],
      ]);
      expect(budget.accounts.map(a => [a.account.identifier, a.amount.toFractionString(), a.sources.length])).toEqual([
        ['Expense.Housing', '1000 / 1 USD', 1],
        ['Expense.Food.Groceries', '400 / 1 USD', 2],
        ['Expense.Travel', '20 / 1 EUR', 1],
      ]);
    });

    it('reads ranges, numbered periods and fixed dates', async () => {
      const { budget } = await budgetOf([
        '[Fortnight]', 'period = 2 weeks', 'from = 2026-11-02', 'to = 2026-12-28', 'currency = USD',
        'goal Loan = -5000..0 | -a ast.sav',
      ].join('\n'), 'Fortnight');

      expect(budget.windowAt(date('2026-11-20'))).toEqual({ from: date('2026-11-16'), to: date('2026-11-30') });
      expect(budget.windowAt(date('2027-03-01'))).toEqual({ from: date('2026-12-14'), to: date('2026-12-28') });
      expect(budget.trackers[0].start.toFractionString()).toBe('-5000 / 1 USD');
    });

    it.each([
      ['Expense.Nope = 5', /Account "Expense.Nope" does not exist/, 4],
      ['limit X = [5 EUR] + [3 USD]', /more than one currency/, 4],
      ['from = 2026-02-01', /"from" is set twice/, 4],
      ['period = fortnightly', /Unknown period "fortnightly"/, 4],
      ['goal X = 5 |', /Missing query options after "\|"/, 4],
    ])('rejects %j at its line', async (line, message, lineNumber) => {
      const result = await load(['[B]', 'from = 2026-01-01', 'to = 2026-02-01', 'currency = USD', line].join('\n'));
      expect(result).toBeInstanceOf(BudgetResolutionError);
      expect((result as Error).message).toMatch(message);
      expect(((result as BudgetResolutionError).source as unknown as { lineStart: number }).lineStart).toBe(lineNumber);
    });

    it('requires dates, a currency for bare numbers, and unique names', async () => {
      expect(((await load('[B]\nperiod = monthly')) as Error).message).toMatch(/needs a "from" date/);
      expect(((await load('[B]\nfrom = 2026-01-01')) as Error).message).toMatch(/needs a "to" date, or a "period"/);
      expect(((await load('[B]\nfrom = 2026-01-01\nperiod = monthly\nExpense.Housing = 5')) as Error).message)
        .toMatch(/"5" has no currency/);
      expect(((await load('[B]\nfrom = 2026-01-01\nperiod = monthly\n[B]\nfrom = 2026-01-01\nperiod = monthly')) as Error).message)
        .toMatch(/Budget "B" is defined twice/);
    });

    const HEAD = ['[B]', 'from = 2026-01-01', 'to = 2026-02-01', 'currency = USD'];

    it.each(['Expense.Nope', 'Expense.Fo'])('rejects the key %j, which is not an account', async (key) => {
      const result = await load([...HEAD, `${key} = 5`].join('\n'));
      expect(result).toBeInstanceOf(BudgetResolutionError);
      expect((result as Error).message).toMatch(new RegExp(`^Account "${key}" does not exist\\. Keys other than "period", "from", "to", "currency", "options", .* are account names\\.$`));
      expect(((result as BudgetResolutionError).source as InputStreamSourceDescriptor).lineStart).toBe(4);
    });

    it.each([
      ['From = 2026-01-02', '"From" is set twice in budget "B".'],
      ['CURRENCY = EUR', '"CURRENCY" is set twice in budget "B".'],
      ['period = 0 days', 'Unknown period "0 days"; use daily, weekly, monthly, quarterly, yearly, or a number of days, weeks, months or years, such as "2 weeks".'],
      ['period = 1.5 months', 'Unknown period "1.5 months"; use daily, weekly, monthly, quarterly, yearly, or a number of days, weeks, months or years, such as "2 weeks".'],
      ['goal X = [5 EUR]..[10 USD] | -a x', 'The start and target of "X" are in different currencies.'],
      ['limit X = [1 EUR] + [1 USD]', '"[1 EUR] + [1 USD]" has more than one currency; a budget line has one.'],
      ['goal X = 5 |', 'Missing query options after "|".'],
    ])('rejects %j with its message', async (line, message) => {
      const result = await load([...HEAD, line].join('\n'));
      expect(result).toBeInstanceOf(BudgetResolutionError);
      expect((result as Error).message).toBe(message);
      expect(((result as BudgetResolutionError).source as InputStreamSourceDescriptor).lineStart).toBe(4);
    });

    it.each([
      [['from = soon', 'to = 2026-02-01'], '"soon" is not a date.', 0],
      [['from = 2026-01-01', 'to = someday'], '"someday" is not a date.', 1],
      [['from = 2026-02-01', 'to = 2026-02-01'], '"to" must be after "from".', 1],
      [['from = 2026-02-01', 'to = 2026-01-01'], '"to" must be after "from".', 1],
    ])('rejects the dates %j', async (dates, message, line) => {
      const result = await load(['[B]', ...dates].join('\n'));
      expect((result as Error).message).toBe(message);
      expect(((result as BudgetResolutionError).source as InputStreamSourceDescriptor).lineStart).toBe(line + 1);
    });

    it('rejects a tracker name used twice, also across goals and limits, at the second', async () => {
      for (const second of ['goal Fun = 5 | -a x', 'limit Fun = 5 | -a x']) {
        const result = await load([...HEAD, 'goal Fun = 10 | -a x', second].join('\n'));
        expect((result as Error).message).toBe('Tracker "Fun" is defined twice.');
        expect(((result as BudgetResolutionError).source as InputStreamSourceDescriptor).lineStart).toBe(5);
      }
    });

    it('rejects a repeated account key in another currency, at the repeat', async () => {
      const result = await load([...HEAD, 'Expense.Travel = [20 EUR]', '; in dollars', 'Expense.Travel = 30'].join('\n'));
      expect((result as Error).message).toBe('The budget of "Expense.Travel" is already in EUR, not USD.');
      expect(((result as BudgetResolutionError).source as InputStreamSourceDescriptor).lineStart).toBe(6);
    });

    it('reads settings in any case, with quoted values', async () => {
      const { budget } = await budgetOf([
        '[Quoted]',
        'FROM = "2026-01-01"',
        "Period = 'monthly'",
        'Currency = "EUR"',
        'OPTIONS = "--real -m tags:\'a b\'"',
        'Expense.Housing = 5',
      ].join('\n'), 'Quoted');

      expect(budget.from).toBe(date('2026-01-01'));
      expect(budget.period).toEqual({ dayInterval: 0, monthInterval: 1, yearInterval: 0 });
      expect(budget.currency?.id).toBe('EUR');
      expect(budget.options?.text).toBe("--real -m tags:'a b'");
      expect(budget.accounts[0].currency.id).toBe('EUR');
    });

    it('keeps unbalanced quotes as written', async () => {
      const { budget } = await budgetOf('[Q]\nfrom = 2026-01-01\nperiod = monthly\noptions = "--real', 'Q');
      expect(budget.options?.text).toBe('"--real');
    });

    it.each([
      ['daily', [1, 0, 0]],
      ['Weekly', [7, 0, 0]],
      ['MONTHLY', [0, 1, 0]],
      ['quarterly', [0, 3, 0]],
      ['yearly', [0, 0, 1]],
      ['1 day', [1, 0, 0]],
      ['10days', [10, 0, 0]],
      ['3 weeks', [21, 0, 0]],
      ['1 month', [0, 1, 0]],
      ['6 Months', [0, 6, 0]],
      ['2 years', [0, 0, 2]],
    ])('reads the period %j', async (period, [d, m, y]) => {
      const { budget } = await budgetOf(`[P]\nfrom = 2026-01-01\nperiod = ${period}`, 'P');
      expect(budget.period).toEqual({ dayInterval: d, monthInterval: m, yearInterval: y });
    });

    it('reads "goal" and "limit" in any case, and keeps the name as written', async () => {
      const { budget } = await budgetOf([
        ...HEAD.map(line => line.replace('[B]', '[T]')),
        'GOAL   Big  trip = 5 | -a x',
        'Limit coffee = 5 | -a x',
      ].join('\n'), 'T');
      expect(budget.trackers.map(t => [t.kind, t.name])).toEqual([['goal', 'Big trip'], ['limit', 'coffee']]);
    });

    it('keeps trackers and account budgets in the order they are written', async () => {
      const { budget } = await budgetOf([
        ...HEAD.map(line => line.replace('[B]', '[O]')),
        'Expense.Travel = 1',
        'limit B = 1 | -a x',
        'Expense.Housing = 1',
        'goal A = 1 | -a x',
        'Expense.Travel = 2',
      ].join('\n'), 'O');
      expect(budget.trackers.map(t => t.name)).toEqual(['B', 'A']);
      expect(budget.accounts.map(a => [a.account.identifier, a.amount.toFractionString()])).toEqual([
        ['Expense.Travel', '3 / 1 USD'], ['Expense.Housing', '1 / 1 USD'],
      ]);
    });

    it('leaves comments out of values', async () => {
      const { budget } = await budgetOf([
        '[C]', 'from = 2026-01-01 ; new year', 'period = monthly # resets', 'currency = USD',
        'Expense.Housing = 1000 ; rent',
        'goal Save = 50 | -a ast.sav -m desc:"; #" ; with a note',
      ].join('\n'), 'C');
      expect(budget.from).toBe(date('2026-01-01'));
      expect(budget.period?.monthInterval).toBe(1);
      expect(budget.accounts[0].amount.toFractionString()).toBe('1000 / 1 USD');
      expect(budget.trackers[0].options?.text).toBe('-a ast.sav -m desc:"; #"');
    });

    it('gives the start of a range the currency of its target', async () => {
      const { budget } = await budgetOf('[R]\nfrom = 2026-01-01\nperiod = monthly\ngoal Trip = 100..[600 EUR] | -a x', 'R');
      const [trip] = budget.trackers;
      expect([trip.start.toFractionString(), trip.target.toFractionString(), trip.currency.id]).toEqual(['100 / 1 EUR', '600 / 1 EUR', 'EUR']);
    });

    it('evaluates amount expressions, in the budget currency for bare numbers', async () => {
      const { budget } = await budgetOf([
        '[E]', 'from = 2026-01-01', 'period = monthly', 'currency = USD',
        'Expense.Housing = 2000 * 2.5',
        'Expense.Travel = round([10 EUR] / 3, 2)',
        'limit Fun = (10 + 5) * 2 | -a x',
      ].join('\n'), 'E');
      expect(budget.accounts.map(a => a.amount.toFractionString())).toEqual(['5000 / 1 USD', '333 / 100 EUR']);
      expect(budget.trackers[0].target.toFractionString()).toBe('30 / 1 USD');
    });

    it('reads an amount of zero in the currency it is written in', async () => {
      const result = await load('[Z]\nfrom = 2026-01-01\nperiod = monthly\nlimit Gambling = [0 USD] | -a x\nExpense.Travel = [0 EUR]');
      expect(result).toBeInstanceOf(Journal);
      const budget = (result as Journal).budgetStore.get('Z')!;
      expect(budget.trackers[0].currency.id).toBe('USD');
      expect(budget.accounts[0].currency.id).toBe('EUR');
    });

    it('accepts a parent of opened accounts as a key', async () => {
      const { budget } = await budgetOf('[P]\nfrom = 2026-01-01\nperiod = monthly\ncurrency = USD\nExpense.Food = 400\nExpense = 50', 'P');
      expect(budget.accounts.map(a => a.account.identifier)).toEqual(['Expense.Food', 'Expense']);
    });

    it('keeps where each line was written', async () => {
      const { budget } = await budgetOf(MONTHLY, 'Monthly');
      const line = (source: unknown) => (source as InputStreamSourceDescriptor).lineStart;
      expect(line(budget.source)).toBe(0);
      expect(budget.trackers.map(t => [line(t.source), line(t.options!.source)])).toEqual([[4, 4], [5, 5]]);
      expect(budget.accounts.map(a => a.sources.map(line))).toEqual([[6], [7, 9], [10]]);
    });

    it('allows a budget without trackers or account budgets', async () => {
      const { budget } = await budgetOf('[Empty]\nfrom = 2026-01-01\nto = 2026-02-01', 'Empty');
      expect([budget.trackers, budget.accounts, budget.currency, budget.period]).toEqual([[], [], undefined, undefined]);
    });

    it('checks query options when given a parser, at their lines', async () => {
      const journal = Journal.create();
      const pipeline = DefaultTransactionPipeline.fromJournal(journal);
      await new JournalReaderAdapter(InputStreamJournalReader.fromString(JOURNAL.join('\n')), pipeline, pipeline).promisifyAndBegin();

      const definitions: BudgetDefinition[] = [];
      await new BudgetFileReader({
        filePath: 'o.budgets.ledg2',
        text: '[B]\nperiod = monthly\nfrom = 2026-01-01\ncurrency = USD\nlimit Ok = 5 | -a exp.*\nlimit Bad = 5 | -a exp.* --bogus\nlimit None = 5 | --invert',
      }).setOnBudget((d) => { definitions.push(d); return Ok; }).promisifyAndBegin();

      const parse = (base: ReportPolicy, text: string) => {
        if (text.includes('--bogus')) return new Error('Unknown option --bogus.');
        const account = /-a (\S+)/.exec(text);
        return account ? base.copy().withAccount(account[1]) : base.copy();
      };

      const bad = new BudgetProcessor(journal, parse).processBudgets(definitions);
      expect(bad).toBeInstanceOf(BudgetResolutionError);
      expect((bad as Error).message).toBe('Invalid options for "Bad": Unknown option --bogus.');
      expect(((bad as BudgetResolutionError).source as InputStreamSourceDescriptor).lineStart).toBe(5);

      const none = new BudgetProcessor(Journal.create(), parse).processBudgets([{ ...definitions[0], entries: definitions[0].entries.filter(e => !e.key.endsWith('Bad')) }]);
      expect((none as Error).message).toMatch(/Tracker "None" needs accounts to sum/);
    });

    it('rejects keys before the first budget', async () => {
      expect(getErrorMessages((await load('from = 2026-01-01')) as Error)).toMatch(/Every key must belong to a budget/);
    });
  });

  describe('reports', () => {
    it('rolls account budgets and spending up the tree', async () => {
      const { journal, budget } = await budgetOf(MONTHLY, 'Monthly');
      const { accounts } = report(journal, budget);

      const rows = Object.fromEntries(accounts.map(row => [row.label, [row.used.toNumber(), row.target.toNumber(), row.depth]]));
      expect(accounts.map(row => row.label)).toEqual([
        'Expense', 'Expense.Food', 'Expense.Food.Groceries', 'Expense.Housing', 'Expense.Travel',
      ]);
      // Expense: 1000 + 400 + 20 EUR at 2 USD; used includes the unbudgeted dining
      expect(rows['Expense']).toEqual([1000 + 90 + 30 + 20, 1440, 0]);
      expect(rows['Expense.Food']).toEqual([120, 400, 1]);
      expect(rows['Expense.Travel']).toEqual([10, 20, 1]);
    });

    it('sums trackers in their window and currency, with pace', async () => {
      const { journal, budget } = await budgetOf(MONTHLY, 'Monthly');
      const result = report(journal, budget);
      const [eating, save] = result.trackers;

      expect(eating.used.toNumber()).toBe(30); // October's dinner is outside the window
      expect(eating.ratio).toBeCloseTo(0.3);
      expect(eating.status).toBe('good');
      expect(save.used.toNumber()).toBe(300);
      expect(result.elapsed).toBeCloseTo(15 / 30);
      expect(result.paceUnit).toBe('day');
      expect(save.projected!.toNumber()).toBeCloseTo(600);
      expect(save.perUnitLeft!.toNumber()).toBeCloseTo(300 / 15);
    });

    it('colours limits by where they are heading', async () => {
      const { journal, budget } = await budgetOf(MONTHLY.replace('limit Eating out = 100', 'limit Eating out = 40'), 'Monthly');
      // 30 of 40 after half the month: heading for 60, more than 20% over
      expect(report(journal, budget).trackers[0].status).toBe('bad');
      // the same at the end of the month is within the limit
      const november = { from: date('2026-11-01'), to: date('2026-12-01') };
      expect(report(journal, budget, { window: november, now: date('2026-12-01') }).trackers[0].status).toBe('good');
    });

    it('scales amounts to a custom window, but not cumulative balances', async () => {
      const { journal, budget } = await budgetOf(MONTHLY, 'Monthly');
      const result = report(journal, budget, {
        window: { from: date('2026-11-01'), to: date('2026-11-16') },
        scale: 0.5,
        trackerPolicy: (i) => {
          const policy = new ReportPolicy().withAccount(budget.trackers[i].options!.text.replace(/^-a /, ''));
          return i === 1 ? policy.withCumulative(true) : policy;
        },
      });

      expect(result.trackers[0].target.toNumber()).toBe(50);
      expect(result.trackers[1].target.toNumber()).toBe(600);
      expect(result.accounts.find(row => row.label === 'Expense.Housing')!.target.toNumber()).toBe(500);
    });

    it('reports a missing price at the budget line', async () => {
      const { journal, budget } = await budgetOf(MONTHLY.replace('Expense.Travel = [20 EUR]', 'Expense.Travel = [20 JPY]'), 'Monthly');
      const result = computeBudgetReport(journal, budget, {
        window: budget.windowAt(date('2026-11-16')), scale: 1, now: date('2026-11-16'),
        accountPolicy: new ReportPolicy(), trackerPolicy: () => new ReportPolicy().withAccount('ast.sav'),
      });
      expect(result).toBeInstanceOf(BudgetResolutionError);
      expect((result as Error).message).toMatch(/no price to convert JPY into USD/);
    });
  });

  describe('include', () => {
    const DIR = resolve('~testout/Budgets');

    beforeAll(() => {
      mkdirSync(resolve(DIR, 'budgets'), { recursive: true });
      writeFileSync(resolve(DIR, 'book.ledg'), [
        '2026-01-01 open Expense.Food',
        'include budgets/*.ledg2',
      ].join('\n'));
      writeFileSync(resolve(DIR, 'budgets/food.budgets.ledg2'), '[Food]\nfrom = 2026-01-01\nperiod = monthly\nExpense.Food = [100 USD]\n');
      writeFileSync(resolve(DIR, 'budgets/more.ledg2'), '2026-02-01 open Expense.More\n');
      writeFileSync(resolve(DIR, 'bad.ledg'), '2026-01-01 open Expense.Food\ninclude bad.budgets.ledg2\n');
      writeFileSync(resolve(DIR, 'bad.budgets.ledg2'), '[Bad]\nfrom = 2026-01-01\nperiod = monthly\nExpense.Missing = [1 USD]\n');

      // a budget file sorted before the journal file that opens its account
      mkdirSync(resolve(DIR, 'order/parts'), { recursive: true });
      writeFileSync(resolve(DIR, 'order/book.ledg'), 'include parts/*.ledg2\n');
      writeFileSync(resolve(DIR, 'order/parts/a.budgets.ledg2'), '[Late]\nfrom = 2026-01-01\nperiod = monthly\nExpense.Late = [5 USD]\n');
      writeFileSync(resolve(DIR, 'order/parts/b.ledg2'), '2026-01-01 open Expense.Late\n');

      mkdirSync(resolve(DIR, 'dup'), { recursive: true });
      writeFileSync(resolve(DIR, 'dup/book.ledg'), '2026-01-01 open Expense.Food\ninclude one.budgets.ledg2\ninclude two.budgets.ledg2\n');
      writeFileSync(resolve(DIR, 'dup/one.budgets.ledg2'), '[Same]\nfrom = 2026-01-01\nperiod = monthly\n');
      writeFileSync(resolve(DIR, 'dup/two.budgets.ledg2'), '; again\n[Other]\nfrom = 2026-01-01\nperiod = monthly\n[Same]\nfrom = 2026-01-01\nperiod = monthly\n');

      mkdirSync(resolve(DIR, 'nested/sub'), { recursive: true });
      writeFileSync(resolve(DIR, 'nested/book.ledg'), 'include sub/inner.ledg\n2026-01-01 open Expense.Food\n');
      writeFileSync(resolve(DIR, 'nested/sub/inner.ledg'), 'include home.budgets.ledg2\n');
      writeFileSync(resolve(DIR, 'nested/sub/home.budgets.ledg2'), '[Home]\r\nfrom = 2026-01-01\r\nperiod = monthly\r\nExpense.Food = [9 USD]\r\n');

      writeFileSync(resolve(DIR, 'syntax.ledg'), '2026-01-01 open Expense.Food\ninclude syntax.budgets.ledg2\n');
      writeFileSync(resolve(DIR, 'syntax.budgets.ledg2'), '[Fine]\nfrom = 2026-01-01\nperiod monthly\n');
    });

    /** The innermost error that names a file and line, as editors show it. */
    function located(error: unknown): InputStreamJournalReaderParseError | undefined {
      let found: InputStreamJournalReaderParseError | undefined;
      for (let e = error; e instanceof Error; e = e.cause) {
        if (e instanceof InputStreamJournalReaderParseError && e.line >= 0) found = e;
      }
      return found;
    }

    async function loadFile(path: string) {
      const journal = Journal.create();
      const pipeline = DefaultTransactionPipeline.fromJournal(journal);
      const result = await new JournalReaderAdapter(
        new InputStreamJournalReader({ filePath: path, sourceModifiable: false }),
        pipeline, pipeline, new BudgetProcessor(journal),
      ).promisifyAndBegin();
      return { journal, result };
    }

    it('reads budget files by their extension, next to journal files', async () => {
      const { journal, result } = await loadFile(resolve(DIR, 'book.ledg'));
      expect(result).toBe(Ok);
      expect(journal.budgetStore.all().map(b => b.name)).toEqual(['Food']);
      expect(journal.accountManager.getAccount('Expense.More')).toBeTruthy();
    });

    it('reports budget errors at the line of the budget file', async () => {
      const { result } = await loadFile(resolve(DIR, 'bad.ledg'));
      const message = getErrorMessages(result as Error);
      expect(message).toContain('bad.budgets.ledg2');
      expect(message).toContain('(Line 4)');
      expect(message).toContain('Account "Expense.Missing" does not exist');
    });

    it('resolves budgets after the whole journal, whatever the order of the files', async () => {
      const { journal, result } = await loadFile(resolve(DIR, 'order/book.ledg'));
      expect(result).toBe(Ok);
      expect(journal.budgetStore.get('Late')?.accounts[0].account.identifier).toBe('Expense.Late');
    });

    it('reads budget files included from included journals', async () => {
      const { journal, result } = await loadFile(resolve(DIR, 'nested/book.ledg'));
      expect(result).toBe(Ok);
      expect(journal.budgetStore.get('Home')?.accounts[0].amount.toFractionString()).toBe('9 / 1 USD');
    });

    it('rejects a budget name used in two files, at the second', async () => {
      const { journal, result } = await loadFile(resolve(DIR, 'dup/book.ledg'));
      const error = located(result);
      expect(error?.filePath).toBe(resolve(DIR, 'dup/two.budgets.ledg2'));
      expect(error?.line).toBe(4);
      expect(getErrorMessages(result as Error)).toContain('Budget "Same" is defined twice.');
      expect(journal.budgetStore.all().map(b => b.name)).toEqual(['Same', 'Other']);
    });

    it('reports syntax errors at the line of the budget file', async () => {
      const { result } = await loadFile(resolve(DIR, 'syntax.ledg'));
      const error = located(result);
      expect(error?.filePath).toBe(resolve(DIR, 'syntax.budgets.ledg2'));
      expect(error?.line).toBe(2);
      expect(error?.reason).toBe('Expected "key = value" or "[Budget name]".');
    });

    it('reports resolution errors with the file and line of the budget file', async () => {
      const { result } = await loadFile(resolve(DIR, 'bad.ledg'));
      const error = located(result);
      expect(error?.filePath).toBe(resolve(DIR, 'bad.budgets.ledg2'));
      expect(error?.line).toBe(3);
      expect(error?.sourceString).toBe('Expense.Missing = [1 USD]');
    });

    it('rejects budget files where budgets cannot be read', async () => {
      const journal = Journal.create();
      const pipeline = DefaultTransactionPipeline.fromJournal(journal);
      const result = await new JournalReaderAdapter(
        new InputStreamJournalReader({ filePath: resolve(DIR, 'book.ledg'), sourceModifiable: false }),
        pipeline, pipeline,
      ).promisifyAndBegin();
      expect(getErrorMessages(result as Error)).toMatch(/Budget files cannot be read here/);
      expect(located(result)?.filePath).toBe(resolve(DIR, 'budgets/food.budgets.ledg2'));
      expect(located(result)?.line).toBe(0);
    });
  });
});

describe.sequential('Integration: budget sums and relative targets', () => {
  const date = (s: string) => Date.parse(s + 'T00:00:00Z');

  const JOURNAL = [
    '2026-01-01 open Asset.Checking',
    '2026-01-01 open Income.Salary',
    '2026-01-01 open Income.Bonus',
    '2026-01-01 open Expense.Fun',
    '2026-11-02 Paycheck',
    '  \tAsset.Checking\t3000 USD',
    '  \tIncome.Salary',
    '2026-11-10 Bonus',
    '  \tAsset.Checking\t1000 USD',
    '  \tIncome.Bonus',
    '2026-11-12 Concert',
    '  \tExpense.Fun\t150 USD',
    '  \tAsset.Checking',
  ];

  async function load(budgetText: string): Promise<Journal | Error> {
    const journal = Journal.create();
    const pipeline = DefaultTransactionPipeline.fromJournal(journal);
    await new JournalReaderAdapter(InputStreamJournalReader.fromString(JOURNAL.join('\n')), pipeline, pipeline).promisifyAndBegin();

    const definitions: BudgetDefinition[] = [];
    const read = await new BudgetFileReader({ filePath: 't.budgets.ledg2', text: budgetText })
      .setOnBudget((d) => { definitions.push(d); return Ok; })
      .promisifyAndBegin();
    if (read !== Ok) return read as Error;

    const processed = new BudgetProcessor(journal).processBudgets(definitions);
    return processed instanceof Error ? processed : journal;
  }

  function report(journal: Journal, budget: Budget, request: { from?: number, to?: number, now?: number } = {}) {
    const result = reportBudget(journal, budget, {
      at: date('2026-11-16'),
      now: request.now ?? date('2026-11-16'),
      from: request.from,
      to: request.to,
      prorate: true,
      commandPolicy: new ReportPolicy(),
      parseOptions: (base, text) => {
        const policy = base.copy();
        policy.withAccount(/-a (\S+)/.exec(text)![1]);
        if (text.includes('--invert')) policy.inversion = true;
        return policy;
      },
    });
    if (result instanceof Error) throw result;
    return result;
  }

  const SHARE = [
    '[Share]',
    'period = monthly',
    'from = 2026-01-01',
    'currency = USD',
    'track Income = -a inc.* --invert',
    'limit Fun = {Income} * 0.05 | -a exp.fun',
    'goal Bonus share = {Income} / 4 | -a inc.bonus --invert',
  ].join('\n');

  describe.sequential('sums and relative targets', () => {
    it('shows a sum without a target', async () => {
      const journal = await load(SHARE) as Journal;
      const budget = journal.budgetStore.get('Share')!;
      const [income] = report(journal, budget).trackers;

      expect(income.kind).toBe('track');
      expect(income.used.toNumber()).toBe(4000);
      expect(income.status).toBe('neutral');
      expect(Number.isNaN(income.ratio)).toBe(true);
      expect(income.perUnitLeft).toBeUndefined();
      expect(income.projected!.toNumber()).toBeCloseTo(4000 / (15 / 30));
    });

    it('evaluates targets from the sums of other trackers, without scaling them', async () => {
      const journal = await load(SHARE) as Journal;
      const budget = journal.budgetStore.get('Share')!;

      const [, fun, bonus] = report(journal, budget).trackers;
      expect(fun.target.toNumber()).toBe(200);
      expect(fun.ratio).toBeCloseTo(0.75);
      expect(bonus.target.toNumber()).toBe(1000);
      expect(bonus.ratio).toBe(1);

      // the sums are for the reported dates already
      const early = report(journal, budget, { from: date('2026-11-01'), to: date('2026-11-05') });
      expect(early.scale).not.toBe(1);
      expect(early.trackers[1].target.toNumber()).toBe(150);
    });

    it.each([
      ['limit Fun = {Nope} * 2 | -a exp.fun', '"Fun" refers to "Nope", which is not a tracker of this budget.'],
      ['limit Fun = {Income} + {Income} * [1 EUR] | -a exp.fun', /./],
    ])('rejects %j', async (line, message) => {
      const result = await load(['[B]', 'period = monthly', 'from = 2026-01-01', 'currency = USD', 'track Income = -a inc.* --invert', line].join('\n'));
      expect(result).toBeInstanceOf(BudgetResolutionError);
      expect((result as Error).message).toMatch(message);
    });

    it('resolves the currency of targets that refer to trackers further down', async () => {
      const journal = await load([
        '[Chain]', 'period = monthly', 'from = 2026-01-01', 'currency = USD',
        'limit Double = {Travel} * 2 | -a exp.fun',
        'goal Ranged = 50..{Euro} | -a exp.fun',
        'limit Travel = {Euro} | -a exp.fun',
        'goal Euro = [300 EUR] | -a exp.fun',
      ].join('\n')) as Journal;
      const [double, ranged, travel] = journal.budgetStore.get('Chain')!.trackers;
      expect([double.currency.id, ranged.currency.id, travel.currency.id]).toEqual(['EUR', 'EUR', 'EUR']);
      // a bare START is in the target's currency
      expect(ranged.start.toFractionString()).toBe('50 / 1 EUR');
    });

    it('rejects a target that refers back to itself', async () => {
      const result = await load(['[B]', 'period = monthly', 'from = 2026-01-01', 'currency = USD',
        'limit A = {B} | -a exp.fun', 'limit B = {A} | -a exp.fun'].join('\n'));
      expect((result as Error).message).toBe('The target of "A" refers back to itself.');
    });

    it('reads quoted amounts, and reports bad amounts without a stray line', async () => {
      const journal = await load(['[Q]', 'period = monthly', 'from = 2026-01-01', 'currency = USD',
        'Expense.Fun = "250"', "limit Fun = '80' | -a exp.fun"].join('\n')) as Journal;
      const quoted = journal.budgetStore.get('Q')!;
      expect(quoted.accounts[0].amount.toFractionString()).toBe('250 / 1 USD');
      expect(quoted.trackers[0].target.toFractionString()).toBe('80 / 1 USD');

      const bad = await load(['[B]', 'period = monthly', 'from = 2026-01-01', 'currency = USD', 'Expense.Fun = 5 USD USD'].join('\n'));
      expect((bad as Error).message).not.toMatch(/Line undefined|\n/);
    });

    it('needs a budget currency for sums', async () => {
      const result = await load('[B]\nperiod = monthly\nfrom = 2026-01-01\ntrack Income = -a inc.*');
      expect((result as Error).message).toBe('"track Income" sums in the budget\'s currency; set "currency" for the budget.');
    });

    it('starts budgets at midnight unless a time is written', async () => {
      const journal = await load('[Rolling]\nfrom = 1 year ago\nto = tomorrow\ncurrency = USD\n[Timed]\nfrom = 2026-11-01 12:30:00\nto = 2026-11-02\ncurrency = USD') as Journal;
      const rolling = journal.budgetStore.get('Rolling')!;
      expect(rolling.from).toBe(toUTCMidnight(rolling.from));
      expect(rolling.to).toBe(toUTCMidnight(rolling.to!));
      expect(journal.budgetStore.get('Timed')!.from).toBe(Date.parse('2026-11-01T12:30:00Z'));
    });

    it('scales the amounts of a last period that "to" cuts short', async () => {
    const journal = await load('[Cut]\nperiod = monthly\nfrom = 2026-10-01\nto = 2026-11-16\ncurrency = USD\nlimit Fun = 300 | -a exp.fun') as Journal;
    const cut = report(journal, journal.budgetStore.get('Cut')!);
    expect(cut.window).toEqual({ from: date('2026-11-01'), to: date('2026-11-16') });
    expect(cut.scale).toBeCloseTo(0.5);
    expect(cut.trackers[0].target.toNumber()).toBeCloseTo(150);
  });

  it('spreads what is left over at least one unit', async () => {
      const journal = await load(SHARE) as Journal;
      const budget = journal.budgetStore.get('Share')!;
      // twelve hours left in the month: the whole remainder is for today
      const fun = report(journal, budget, { now: date('2026-11-30') + 12 * 3_600_000 }).trackers[1];
      expect(fun.perUnitLeft!.toNumber()).toBeCloseTo(fun.remaining.toNumber());
    });
  });
});

describe.sequential('Integration: budget reports', () => {
  const DAY = 86_400_000;
  const date = (s: string) => Date.parse(s.length > 10 ? s + 'Z' : s + 'T00:00:00Z');

  const OPEN = [
    '2026-01-01 open Asset.Checking',
    '2026-01-01 open Asset.Savings',
    '2026-01-01 open Liability.Loan',
    '2026-01-01 open Income.Salary',
    '2026-01-01 open Expense.Fun',
    '2026-01-01 open Expense.Food.Groceries',
    '2026-01-01 open Expense.Food.Dining',
    '2026-01-01 open Expense.Travel',
    '2026-01-01 open Expense.Housing',
  ];

  /** A transaction moving `amount` from Asset.Checking to `account`. */
  const spend = (day: string, account: string, amount: string) => [`${day} Spend`, `  \t${account}\t${amount}`, '  \tAsset.Checking'];

  async function load(journalLines: string[], budgetText: string): Promise<{ journal: Journal, budget: Budget }> {
    const journal = Journal.create();
    const pipeline = DefaultTransactionPipeline.fromJournal(journal);
    const loaded = await new JournalReaderAdapter(
      InputStreamJournalReader.fromString([...OPEN, ...journalLines].join('\n')), pipeline, pipeline,
    ).promisifyAndBegin();
    if (loaded !== Ok) throw loaded;

    const definitions: BudgetDefinition[] = [];
    const read = await new BudgetFileReader({ filePath: 'test.budgets.ledg2', text: budgetText })
      .setOnBudget((definition) => { definitions.push(definition); return Ok; })
      .promisifyAndBegin();
    if (read !== Ok) throw read;

    const processed = new BudgetProcessor(journal).processBudgets(definitions);
    if (processed instanceof Error) throw processed;
    return { journal, budget: journal.budgetStore.all()[0] };
  }

  /** A 100-day window, so that a day is 1% of it. */
  const WINDOW = { from: date('2026-03-01'), to: date('2026-03-01') + 100 * DAY };
  const dayOf = (n: number) => WINDOW.from + n * DAY;

  function compute(
    journal: Journal,
    budget: Budget,
    overrides: Partial<BudgetReportOptions> & { account?: string, policy?: (p: ReportPolicy) => ReportPolicy } = {},
  ): BudgetReport | BudgetResolutionError {
    const { account = 'expense.fun', policy = (p: ReportPolicy) => p, ...options } = overrides;
    return computeBudgetReport(journal, budget, {
      window: WINDOW,
      scale: 1,
      now: dayOf(50),
      accountPolicy: policy(new ReportPolicy()),
      trackerPolicy: () => policy(new ReportPolicy().withAccount(account)),
      ...options,
    });
  }

  function reportOf(...args: Parameters<typeof compute>): BudgetReport {
    const result = compute(...args);
    if (result instanceof BudgetResolutionError) throw result;
    return result;
  }

  const lineOf = (error: BudgetResolutionError) => (error.source as InputStreamSourceDescriptor).lineStart;

  describe.sequential('Integration: budget reports', () => {
    describe('status of trackers', () => {
      async function statusOf(kind: 'goal' | 'limit', target: string, used: number, day: number) {
        const { journal, budget } = await load(
          used ? spend('2026-03-01', 'Expense.Fun', `${used} USD`) : [],
          `[S]\nfrom = 2026-03-01\nto = 2026-06-09\ncurrency = USD\n${kind} T = ${target}`,
        );
        return reportOf(journal, budget, { now: dayOf(day) }).trackers[0];
      }

      it.each([
        // used, day of 100, status
        [0, 50, 'good'],
        [50, 50, 'good'], // heading for exactly 100
        [52, 50, 'warn'],
        [60, 50, 'warn'], // heading for 120, the edge of "warn"
        [61, 50, 'bad'],
        [100, 50, 'good'], // used exactly as budgeted, as with rent
        [101, 1, 'bad'], // over the limit, however early
        [10, 4, 'neutral'], // too early to tell from a pace of 250
        [10, 5, 'bad'], // 5% in, the pace counts
        [10, -10, 'neutral'], // not started
        [95, 100, 'good'], // ended within the limit
        [100, 100, 'good'], // ended exactly at the limit
        [105, 100, 'bad'], // ended over the limit
        [105, 150, 'bad'],
      ])('limit 100: %i used on day %i is %s', async (used, day, status) => {
        expect((await statusOf('limit', '100', used, day)).status).toBe(status);
      });

      it('does not project a limit that is used exactly as budgeted', async () => {
        const row = await statusOf('limit', '100', 100, 10);
        expect(row.projected).toBeUndefined();
        expect(row.perUnitLeft!.toNumber()).toBe(0);
      });

      it.each([
        [100, 10, 'good'], // reached, however early
        [150, 10, 'good'],
        [50, 50, 'good'], // heading for exactly 100
        [40, 50, 'warn'], // heading for 80, the edge of "warn"
        [39, 50, 'bad'],
        [1, 4, 'neutral'],
        [0, -10, 'neutral'],
        [0, 50, 'bad'],
        [95, 100, 'warn'], // ended within 20%
        [80, 100, 'warn'],
        [79, 100, 'bad'],
      ])('goal 100: %i saved on day %i is %s', async (used, day, status) => {
        expect((await statusOf('goal', '100', used, day)).status).toBe(status);
      });

      it.each([
        ['limit', 0, 1, 'good'],
        ['limit', 5, Infinity, 'bad'],
        ['goal', 0, 1, 'good'],
      ] as const)('%s 0 with %i used has ratio %d and is %s', async (kind, used, ratio, status) => {
        const row = await statusOf(kind, '0', used, 50);
        expect(row.ratio).toBe(ratio);
        expect(row.status).toBe(status);
      });

      it('treats a refund under a limit of 0 as within the limit', async () => {
        const row = await statusOf('limit', '0', -5, 50);
        expect(row.remaining.toNumber()).toBe(5);
        expect(row.ratio).toBeLessThanOrEqual(1);
        expect(row.status).toBe('good');
      });

      it('measures progress from START to TARGET', async () => {
        const row = await statusOf('goal', '100..300', 150, 50);
        expect(row.start.toNumber()).toBe(100);
        expect(row.target.toNumber()).toBe(300);
        expect(row.ratio).toBeCloseTo(0.25);
        expect(row.remaining.toNumber()).toBe(150);
        // a change projects from 0: 150 after half the window heads for 300
        expect(row.projected!.toNumber()).toBe(300);
        expect(row.status).toBe('good');
      });

      it('projects a change from 0, whatever START is', async () => {
        const row = await statusOf('goal', '100..300', 140, 50);
        expect(row.projected!.toNumber()).toBe(280);
        // 180 of 200: short of the target, but within 80%
        expect(row.status).toBe('warn');
      });
    });

    describe('pace', () => {
      async function paceOf(window: { from: number, to: number }, now: number) {
        const { journal, budget } = await load(
          spend('2026-03-01', 'Expense.Fun', '40 USD'),
          '[P]\nfrom = 2026-03-01\nto = 2028-03-01\ncurrency = USD\nlimit Fun = 100',
        );
        return reportOf(journal, budget, { window, now });
      }

      it.each([
        [62, 'day'],
        [63, 'week'],
        [400, 'week'],
        [401, 'month'],
      ])('measures a window of %i days by the %s', async (days, unit) => {
        const report = await paceOf({ from: WINDOW.from, to: WINDOW.from + days * DAY }, WINDOW.from + DAY);
        expect(report.paceUnit).toBe(unit);
      });

      it('splits what is left over the units left', async () => {
        // 10 of 20 days gone: 60 left over 10 days
        const report = await paceOf({ from: WINDOW.from, to: WINDOW.from + 20 * DAY }, WINDOW.from + 10 * DAY);
        const [fun] = report.trackers;
        expect(report.elapsed).toBe(0.5);
        expect(fun.perUnitLeft!.toNumber()).toBe(6);
        expect(fun.projected!.toNumber()).toBe(80);
      });

      it('splits what is left over weeks for longer windows', async () => {
        // 70 days: 35 days or 5 weeks left
        const report = await paceOf({ from: WINDOW.from, to: WINDOW.from + 70 * DAY }, WINDOW.from + 35 * DAY);
        expect(report.paceUnit).toBe('week');
        expect(report.trackers[0].perUnitLeft!.toNumber()).toBe(12);
      });

      it('has no projection before the window, but a pace over all of it', async () => {
        const report = await paceOf({ from: WINDOW.from, to: WINDOW.from + 20 * DAY }, WINDOW.from - 5 * DAY);
        const [fun] = report.trackers;
        expect(report.elapsed).toBe(0);
        expect(fun.projected).toBeUndefined();
        expect(fun.perUnitLeft!.toNumber()).toBe(3);
      });

      it('has neither projection nor pace once the window is over', async () => {
        const report = await paceOf({ from: WINDOW.from, to: WINDOW.from + 20 * DAY }, WINDOW.from + 20 * DAY);
        const [fun] = report.trackers;
        expect(report.elapsed).toBe(1);
        expect(fun.projected).toBeUndefined();
        expect(fun.perUnitLeft).toBeUndefined();
      });
    });

    describe('query options', () => {
      const LOAN = [
        '2026-01-05 Borrow',
        '  \tAsset.Checking\t5000 USD',
        '  \tLiability.Loan',
        ...spend('2026-02-10', 'Liability.Loan', '1000 USD'),
        ...spend('2026-03-10', 'Liability.Loan', '1000 USD'),
      ];
      const MARCH = { window: { from: date('2026-03-01'), to: date('2026-04-01') }, now: date('2026-03-16') };

      it('measures a negative balance from START to TARGET with --cumulative', async () => {
        const { journal, budget } = await load(LOAN, '[L]\nfrom = 2026-01-01\nperiod = monthly\ncurrency = USD\ngoal Loan = -5000..0');
        const [loan] = reportOf(journal, budget, { ...MARCH, account: 'liability.loan', policy: p => p.withCumulative(true) }).trackers;

        expect(loan.used.toNumber()).toBe(-3000);
        expect(loan.ratio).toBeCloseTo(0.4);
        expect(loan.remaining.toNumber()).toBe(3000);
      });

      it('sums only the window without --cumulative', async () => {
        const { journal, budget } = await load(LOAN, '[L]\nfrom = 2026-01-01\nperiod = monthly\ncurrency = USD\ngoal Paid = 1000');
        const [paid] = reportOf(journal, budget, { ...MARCH, account: 'liability.loan' }).trackers;
        expect(paid.used.toNumber()).toBe(1000);
        expect(paid.ratio).toBe(1);
      });

      it('flips the sign with --invert', async () => {
        const salary = ['2026-03-05 Pay', '  \tAsset.Checking\t3000 USD', '  \tIncome.Salary'];
        const { journal, budget } = await load(salary, '[I]\nfrom = 2026-01-01\nperiod = monthly\ncurrency = USD\ngoal Income = 3000');

        const plain = reportOf(journal, budget, { ...MARCH, account: 'income.salary' }).trackers[0];
        expect(plain.used.toNumber()).toBe(-3000);
        expect(plain.status).toBe('bad');

        const inverted = reportOf(journal, budget, { ...MARCH, account: 'income.salary', policy: p => p.withInversion(true) }).trackers[0];
        expect(inverted.used.toNumber()).toBe(3000);
        expect(inverted.ratio).toBe(1);
        expect(inverted.status).toBe('good');
      });

      it('flips account budgets with --invert too', async () => {
        const salary = ['2026-03-05 Pay', '  \tAsset.Checking\t3000 USD', '  \tIncome.Salary'];
        const { journal, budget } = await load(salary, '[I]\nfrom = 2026-01-01\nperiod = monthly\ncurrency = USD\nIncome.Salary = 4000');
        const rows = reportOf(journal, budget, { ...MARCH, policy: p => p.withInversion(true) }).accounts;
        expect(rows.map(row => [row.label, row.used.toNumber()])).toEqual([['Income', 3000], ['Income.Salary', 3000]]);
      });

      it('sums by the secondary date with --date2', async () => {
        const late = ['2026-02-27=2026-03-02 Late groceries', '  \tExpense.Food.Groceries\t40 USD', '  \tAsset.Checking'];
        const { journal, budget } = await load(late,
          '[D]\nfrom = 2026-01-01\nperiod = monthly\ncurrency = USD\nlimit Food = 100\nExpense.Food.Groceries = 100');

        const byDate = reportOf(journal, budget, { ...MARCH, account: 'expense.food.*' });
        expect(byDate.trackers[0].used.toNumber()).toBe(0);
        expect(byDate.accounts.at(-1)!.used.toNumber()).toBe(0);

        const byDate2 = reportOf(journal, budget, { ...MARCH, account: 'expense.food.*', policy: p => p.withUseDate('date2') });
        expect(byDate2.trackers[0].used.toNumber()).toBe(40);
        expect(byDate2.accounts.at(-1)!.used.toNumber()).toBe(40);
      });

      it('converts at the primary date with --date2, as other reports do', async () => {
        const late = [
          'P 2026-01-01 EUR 2 USD',
          'P 2026-12-01 EUR 3 USD',
          '2026-11-30=2026-12-02 Late ticket', '  \tExpense.Travel\t10 EUR', '  \tAsset.Checking\t-20 USD',
        ];
        const { journal, budget } = await load(late, '[T]\nfrom = 2026-01-01\nperiod = monthly\ncurrency = USD\nlimit Travel = 100');
        const [travel] = reportOf(journal, budget, {
          window: { from: date('2026-12-01'), to: date('2027-01-01') },
          now: date('2026-12-16'),
          account: 'expense.travel',
          policy: p => p.withUseDate('date2'),
        }).trackers;

        expect(travel.used.toNumber()).toBe(20);
      });

      it('applies --real and modifiers to trackers and account budgets', async () => {
        const lines = [
          ...spend('2026-03-02', 'Expense.Fun', '10 USD'),
          '2026-03-03 Planned', '  \t[Expense.Fun]\t20 USD', '  \t[Asset.Checking]',
        ];
        const { journal, budget } = await load(lines, '[R]\nfrom = 2026-01-01\nperiod = monthly\ncurrency = USD\nlimit Fun = 100\nExpense.Fun = 100');

        const all = reportOf(journal, budget, MARCH);
        expect([all.trackers[0].used.toNumber(), all.accounts.at(-1)!.used.toNumber()]).toEqual([30, 30]);

        const real = reportOf(journal, budget, { ...MARCH, policy: p => p.withRealOnly(true) });
        expect([real.trackers[0].used.toNumber(), real.accounts.at(-1)!.used.toNumber()]).toEqual([10, 10]);
      });
    });

    describe('currencies', () => {
      const PRICED = [
        'P 2026-01-01 EUR 2 USD',
        'P 2026-11-20 EUR 3 USD',
        '2026-11-12 Train', '  \tExpense.Travel\t10 EUR', '  \tAsset.Checking\t-20 USD',
      ];
      const NOVEMBER = { window: { from: date('2026-11-01'), to: date('2026-12-01') }, now: date('2026-11-16') };

      it.each([
        ['txnDate', 'txnDate', 20],
        ['eop', 'eop', 30],
        ['a fixed date before the change', date('2026-06-01'), 20],
        ['a fixed date after the change', date('2026-11-25'), 30],
      ] as const)('converts postings at %s', async (_, strategy, used) => {
        const { journal, budget } = await load(PRICED,
          '[C]\nfrom = 2026-01-01\nperiod = monthly\ncurrency = USD\nlimit Travel = 100\nExpense.Travel = [50 USD]');
        const report = reportOf(journal, budget, { ...NOVEMBER, account: 'expense.travel', policy: p => p.withValuationStrategy(strategy) });

        expect(report.trackers[0].used.toNumber()).toBe(used);
        expect(report.accounts.find(row => row.label === 'Expense.Travel')!.used.toNumber()).toBe(used);
      });

      it('sums a tracker in the currency of its target', async () => {
        const { journal, budget } = await load(PRICED, '[C]\nfrom = 2026-01-01\nperiod = monthly\nlimit Travel = [20 EUR]');
        const [travel] = reportOf(journal, budget, { ...NOVEMBER, account: 'expense.travel' }).trackers;
        expect(travel.currency.id).toBe('EUR');
        expect(travel.used.toNumber()).toBe(10);
        expect(travel.ratio).toBe(0.5);
      });

      it('rolls budgets up at the price at the end of the window', async () => {
        const { journal, budget } = await load(PRICED, '[C]\nfrom = 2026-01-01\nperiod = monthly\ncurrency = USD\nExpense.Travel = [20 EUR]');
        const rows = reportOf(journal, budget, NOVEMBER).accounts;

        expect(rows.map(row => [row.label, row.currency.id, row.target.toNumber(), row.used.toNumber()])).toEqual([
          ['Expense', 'USD', 60, 20],
          ['Expense.Travel', 'EUR', 20, 10],
        ]);
      });

      it('gives a parent without a budget of its own the currency of the budget', async () => {
        const { journal, budget } = await load(PRICED, '[C]\nfrom = 2026-01-01\nperiod = monthly\ncurrency = EUR\nExpense.Food.Dining = [30 USD]');
        const rows = reportOf(journal, budget, { window: { from: date('2026-10-01'), to: date('2026-11-01') }, now: date('2026-10-16') }).accounts;
        expect(rows.map(row => [row.label, row.currency.id, row.target.toNumber(), row.budgeted])).toEqual([
          ['Expense', 'EUR', 15, false],
          ['Expense.Food', 'EUR', 15, false],
          ['Expense.Food.Dining', 'USD', 30, true],
        ]);
      });

      it("gives a parent its first child's currency when the budget has none", async () => {
        const lines = ['P 2026-01-01 EUR 2 USD', ...spend('2026-10-20', 'Expense.Food.Dining', '10 USD')];
        const { journal, budget } = await load(lines, [
          '[C]', 'from = 2026-01-01', 'period = monthly',
          'Expense.Food.Groceries = [100 EUR]',
          'Expense.Food.Dining = [50 USD]',
        ].join('\n'));
        const rows = reportOf(journal, budget, { window: { from: date('2026-10-01'), to: date('2026-11-01') }, now: date('2026-10-16') }).accounts;

        expect(rows.map(row => [row.label, row.currency.id, row.target.toNumber(), row.used.toNumber()])).toEqual([
          ['Expense', 'EUR', 125, 5],
          ['Expense.Food', 'EUR', 125, 5],
          ['Expense.Food.Dining', 'USD', 50, 10],
          ['Expense.Food.Groceries', 'EUR', 100, 0],
        ]);
      });

      it('reports a budget that cannot be rolled up at the line of the child', async () => {
        const { journal, budget } = await load(PRICED, [
          '[C]', 'from = 2026-01-01', 'period = monthly', 'currency = USD',
          'Expense.Fun = 10',
          'Expense.Travel = [2000 JPY]',
        ].join('\n'));
        const result = compute(journal, budget, NOVEMBER);

        expect(result).toBeInstanceOf(BudgetResolutionError);
        expect((result as Error).message).toBe(
          'There is no price to convert JPY into USD on 2026-11-30, to add the budget of "Expense.Travel" to "Expense".',
        );
        expect(lineOf(result as BudgetResolutionError)).toBe(5);
      });

      it('reports a posting that cannot be converted at the line of the tracker', async () => {
        const lines = ['2026-11-05 Arcade', '  \tExpense.Fun\t500 JPY', '  \tAsset.Checking'];
        const { journal, budget } = await load(lines, '[C]\nfrom = 2026-01-01\nperiod = monthly\ncurrency = USD\n\nlimit Fun = 100');
        const result = compute(journal, budget, NOVEMBER);

        expect(result).toBeInstanceOf(BudgetResolutionError);
        expect((result as Error).message).toMatch(
          /^There is no price to convert .*500.* into USD on 2026-11-05 \(posting to "Expense\.Fun" on 2026-11-05\)\.$/,
        );
        expect(lineOf(result as BudgetResolutionError)).toBe(5);
      });
    });

    describe('account tree', () => {
      const SPENDING = [
        ...spend('2026-03-02', 'Expense.Food.Groceries', '30 USD'),
        ...spend('2026-03-03', 'Expense.Food.Dining', '20 USD'),
        ...spend('2026-03-04', 'Expense.Fun', '5 USD'),
        ...spend('2026-03-05', 'Expense.Travel', '7 USD'),
        ...spend('2026-03-06', 'Asset.Savings', '100 USD'),
      ];

      it('orders parents before children, and children by name', async () => {
        const { journal, budget } = await load(SPENDING, [
          '[T]', 'from = 2026-01-01', 'period = monthly', 'currency = USD',
          'Expense.Travel = 50',
          'Expense.Food.Groceries = 200',
          'Asset.Savings = 300',
          'Expense.Food.Dining = 100',
        ].join('\n'));
        const rows = reportOf(journal, budget).accounts;

        expect(rows.map(row => [row.label, row.depth, row.budgeted])).toEqual([
          ['Asset', 0, false],
          ['Asset.Savings', 1, true],
          ['Expense', 0, false],
          ['Expense.Food', 1, false],
          ['Expense.Food.Dining', 2, true],
          ['Expense.Food.Groceries', 2, true],
          ['Expense.Travel', 1, true],
        ]);
      });

      it('lists unbudgeted subaccounts with --subaccounts, leaving totals and projections alone', async () => {
        const { journal, budget } = await load(SPENDING, [
          '[T]', 'from = 2026-01-01', 'period = monthly', 'currency = USD',
          'Expense = 100',
          'Expense.Travel = 50',
        ].join('\n'));
        const plain = reportOf(journal, budget).accounts;
        const rows = reportOf(journal, budget, { subaccounts: true }).accounts;

        expect(rows.map(row => [row.label, row.depth, row.kind, row.used.toNumber()])).toEqual([
          ['Expense', 0, 'limit', 62],
          ['Expense.Food', 1, 'track', 50],
          ['Expense.Food.Dining', 2, 'track', 20],
          ['Expense.Food.Groceries', 2, 'track', 30],
          ['Expense.Fun', 1, 'track', 5],
          ['Expense.Travel', 1, 'limit', 7],
        ]);
        expect(rows[0].projected?.toNumber()).toBe(plain[0].projected?.toNumber());
        expect(rows[0].target.toNumber()).toBe(plain[0].target.toNumber());
      });

      it('lists the accounts in a tracker\'s sum with --subaccounts', async () => {
        const { journal, budget } = await load(SPENDING, [
          '[T]', 'from = 2026-01-01', 'period = monthly', 'currency = USD',
          'limit Food = 100',
        ].join('\n'));
        const [food] = reportOf(journal, budget, { account: 'expense.food.*', subaccounts: true }).trackers;

        expect(food.used.toNumber()).toBe(50);
        expect(food.subaccounts?.map(row => [row.label, row.kind, row.used.toNumber()])).toEqual([
          ['Expense.Food.Dining', 'track', 20],
          ['Expense.Food.Groceries', 'track', 30],
        ]);
        expect(reportOf(journal, budget, { account: 'expense.food.*' }).trackers[0].subaccounts).toBeUndefined();
      });

      it('adds a budget of its own to those of its children', async () => {
        const { journal, budget } = await load(SPENDING, [
          '[T]', 'from = 2026-01-01', 'period = monthly', 'currency = USD',
          'Expense = 50',
          'Expense.Food.Groceries = 200',
        ].join('\n'));
        const rows = reportOf(journal, budget).accounts;

        // Expense counts all spending under it: 30 + 20 + 5 + 7
        expect(rows.map(row => [row.label, row.target.toNumber(), row.used.toNumber(), row.budgeted])).toEqual([
          ['Expense', 250, 62, true],
          ['Expense.Food', 200, 50, false],
          ['Expense.Food.Groceries', 200, 30, true],
        ]);
      });

      it('projects a parent from its children, so that rent paid up front is not projected twice', async () => {
        const lines = [...spend('2026-03-01', 'Expense.Housing', '1000 USD'), ...SPENDING];
        const { journal, budget } = await load(lines, [
          '[T]', 'from = 2026-01-01', 'period = monthly', 'currency = USD',
          'Expense.Housing = 1000',
          'Expense.Food.Groceries = 200',
        ].join('\n'));
        const rows = reportOf(journal, budget).accounts;

        // Groceries head for 60; Food adds the pace of dining, 20 so far; Expense
        // adds rent as paid and the pace of the rest, 12 so far
        expect(rows.map(row => [row.label, row.used.toNumber(), row.projected?.toNumber(), row.status])).toEqual([
          ['Expense', 1062, 1124, 'good'],
          ['Expense.Food', 50, 100, 'good'],
          ['Expense.Food.Groceries', 30, 60, 'good'],
          ['Expense.Housing', 1000, undefined, 'good'],
        ]);
      });

      it('projects account budgets only while the window runs', async () => {
        const { journal, budget } = await load(SPENDING, '[T]\nfrom = 2026-01-01\nperiod = monthly\ncurrency = USD\nExpense.Food.Groceries = 200');
        for (const now of [dayOf(-1), dayOf(100)]) {
          expect(reportOf(journal, budget, { now }).accounts.map(row => row.projected)).toEqual([undefined, undefined, undefined]);
        }
      });

      it('marks account rows as limits, with their account', async () => {
        const { journal, budget } = await load(SPENDING, '[T]\nfrom = 2026-01-01\nperiod = monthly\ncurrency = USD\nExpense.Fun = 4');
        const rows = reportOf(journal, budget).accounts;

        expect(rows.map(row => [row.kind, row.account?.identifier, row.status])).toEqual([
          ['limit', undefined, 'bad'],
          ['limit', 'Expense.Fun', 'bad'],
        ]);
      });

      it('scales account budgets but not the amounts used', async () => {
        const { journal, budget } = await load(SPENDING, '[T]\nfrom = 2026-01-01\nperiod = monthly\ncurrency = USD\nExpense.Fun = 40');
        const rows = reportOf(journal, budget, { scale: 0.25 }).accounts;
        // Expense counts all spending under it
        expect(rows.map(row => [row.target.toNumber(), row.used.toNumber()])).toEqual([[10, 62], [10, 5]]);
      });

      it('has no account rows without account budgets', async () => {
        const { journal, budget } = await load(SPENDING, '[T]\nfrom = 2026-01-01\nperiod = monthly\ncurrency = USD\nlimit Fun = 10');
        expect(reportOf(journal, budget).accounts).toEqual([]);
      });

      it('reports the window, scale and elapsed time', async () => {
        const { journal, budget } = await load(SPENDING, '[T]\nfrom = 2026-01-01\nperiod = monthly\ncurrency = USD\nlimit Fun = 10');
        const report = reportOf(journal, budget, { scale: 0.5, now: dayOf(25) });
        expect(report).toMatchObject({ budget, window: WINDOW, scale: 0.5, elapsed: 0.25, paceUnit: 'week' });
      });
    });

    it('passes on an error from the tracker policy', async () => {
      const { journal, budget } = await load([], '[E]\nfrom = 2026-01-01\nperiod = monthly\ncurrency = USD\nlimit Fun = 10');
      const error = new BudgetResolutionError('Nope.', budget.trackers[0].source);
      expect(compute(journal, budget, { trackerPolicy: () => error })).toBe(error);
    });
  });
  describe('projections from the start of the window', () => {
    it('projects a balance from where it stood when the window began', async () => {
      const { journal, budget } = await load(
        spend('2026-01-10', 'Asset.Savings', '2000 USD'),
        '[S]\nfrom = 2026-03-01\nto = 2026-06-09\ncurrency = USD\ngoal Fund = 3000\ntrack Balance = -a x',
      );
      const [fund, balance] = reportOf(journal, budget, { account: 'asset.savings', policy: p => p.withCumulative(true) }).trackers;

      // nothing saved in the window: heading for 2000, not twice that
      expect(fund.used.toNumber()).toBe(2000);
      expect(fund.projected!.toNumber()).toBe(2000);
      expect(fund.status).toBe('bad');
      expect(balance.projected!.toNumber()).toBe(2000);
    });

    it('projects a loan paid down in the window from its balance at the start', async () => {
      const { journal, budget } = await load(
        [...spend('2026-01-10', 'Liability.Loan', '-5000 USD'), ...spend('2026-03-11', 'Liability.Loan', '1000 USD')],
        '[S]\nfrom = 2026-03-01\nto = 2026-06-09\ncurrency = USD\ngoal Loan = -5000..0',
      );
      const [loan] = reportOf(journal, budget, { account: 'liability.loan', policy: p => p.withCumulative(true) }).trackers;
      expect(loan.used.toNumber()).toBe(-4000);
      expect(loan.projected!.toNumber()).toBe(-3000);
    });
  });

  describe('parent projections', () => {
    it('projects a parent at its budget from its children, which head over', async () => {
      const { journal, budget } = await load(
        [...spend('2026-03-02', 'Expense.Food.Groceries', '50 USD'), ...spend('2026-03-02', 'Expense.Food.Dining', '150 USD')],
        '[S]\nfrom = 2026-03-01\nto = 2026-06-09\ncurrency = USD\nExpense.Food.Groceries = 100\nExpense.Food.Dining = 100',
      );
      const food = reportOf(journal, budget).accounts.find(row => row.label === 'Expense.Food')!;
      expect(food.ratio).toBe(1);
      expect(food.projected!.toNumber()).toBe(400);
      expect(food.status).toBe('bad');
    });

    it('does not count a change in exchange rates as a parent\'s own pace', async () => {
      const { journal, budget } = await load(
        ['P 2026-01-01 EUR 1.1 USD', 'P 2026-03-20 EUR 1.2 USD', ...spend('2026-03-05', 'Expense.Travel', '100 EUR')],
        '[S]\nfrom = 2026-03-01\nto = 2026-06-09\ncurrency = USD\nExpense.Travel = [500 EUR]\nExpense.Housing = 100',
      );
      const expense = reportOf(journal, budget).accounts.find(row => row.label === 'Expense')!;
      // Travel used 100 EUR, 110 USD at the posting's price, and is projected to
      // use another 100 EUR, 120 USD at the end of the window; Housing heads for 0
      expect(expense.projected!.toNumber()).toBeCloseTo(230);
    });
  });

  it('reports a missing price for an account budget at its line', async () => {
    const { journal, budget } = await load(
      spend('2026-03-02', 'Expense.Food.Groceries', '50 USD'),
      '[S]\nfrom = 2026-03-01\nto = 2026-06-09\ncurrency = USD\nExpense.Food.Groceries = [100 GBP]',
    );
    const error = compute(journal, budget);
    expect(error).toBeInstanceOf(BudgetResolutionError);
    expect(lineOf(error as BudgetResolutionError)).toBe(4);
  });
});

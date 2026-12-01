import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { Budget, BudgetDefinition } from '../../../core/budget/budget.ts';
import { BudgetProcessor } from '../../../core/budget/budgetProcessor.ts';
import { BudgetReport, BudgetReportRequest, reportBudget } from '../../../core/budget/budgetReport.ts';
import { BudgetResolutionError } from '../../../core/budget/budgetResolver.ts';
import { Journal } from '../../../core/data/journal.ts';
import { BudgetFileReader } from '../../../core/parsing/budget/budgetFileReader.ts';
import { InputStreamJournalReader, InputStreamSourceDescriptor } from '../../../core/parsing/journal/inputStreamJournalReader.ts';
import { JournalReaderAdapter } from '../../../core/pipelines/adapters/journalReaderAdapter.ts';
import { DefaultTransactionPipeline } from '../../../core/pipelines/transactionPipeline.ts';
import { ReportPeriodInterval, ReportPolicy } from '../../../core/reports/reportPolicy.ts';
import { Ok } from '../../../core/types.ts';
import { hiddenBudgetsHint, notYetIncluded, selectBudgets } from './budget.ts';
import { BudgetQueryCommand } from './budgetQuery.ts';

const date = (s: string) => Date.parse(s + 'T00:00:00Z');

const JOURNAL = [
  '2020-01-01 open Asset.Cash',
  '2020-01-01 open Income.Salary',
  '2020-01-01 open Expense.Food.Groceries',
  '2020-01-01 open Expense.Food.Dining',
  '2020-01-01 open Expense.Rent',
  '2020-03-01 Rent',
  '  \tExpense.Rent\t1000 USD',
  '  \tAsset.Cash',
  '2020-03-02 Market',
  '  \tExpense.Food.Groceries\t90 USD',
  '  \tAsset.Cash',
  '2020-03-05 Ramen',
  '  \tExpense.Food.Dining\t30 USD',
  '  \tAsset.Cash',
  '2020-03-06 Planned dinner',
  '  \t[Expense.Food.Dining]\t20 USD',
  '  \t[Asset.Cash]',
  '2020-03-10 Pay',
  '  \tAsset.Cash\t3000 USD',
  '  \tIncome.Salary',
];

describe('reportBudget with budget query options', () => {
  async function load(budgetText: string, journalText = JOURNAL.join('\n')): Promise<{ journal: Journal, budget: Budget }> {
    const journal = Journal.create();
    const pipeline = DefaultTransactionPipeline.fromJournal(journal);
    const loaded = await new JournalReaderAdapter(InputStreamJournalReader.fromString(journalText), pipeline, pipeline).promisifyAndBegin();
    if (loaded !== Ok) throw loaded;

    const definitions: BudgetDefinition[] = [];
    const read = await new BudgetFileReader({ filePath: 'cli.budgets.ledg2', text: budgetText })
      .setOnBudget((definition) => { definitions.push(definition); return Ok; })
      .promisifyAndBegin();
    if (read !== Ok) throw read;

    const processed = new BudgetProcessor(journal).processBudgets(definitions);
    if (processed instanceof Error) throw processed;
    return { journal, budget: journal.budgetStore.all()[0] };
  }

  function request(journal: Journal, budget: Budget, overrides: Partial<BudgetReportRequest> = {}) {
    return reportBudget(journal, budget, {
      at: date('2020-03-10'),
      now: date('2020-03-16'),
      prorate: true,
      commandPolicy: new ReportPolicy(),
      parseOptions: BudgetQueryCommand.apply,
      ...overrides,
    });
  }

  function reportOf(...args: Parameters<typeof request>): BudgetReport {
    const result = request(...args);
    if (result instanceof Error) throw result;
    return result;
  }

  const MONTHLY = ['[M]', 'from = 2020-01-01', 'period = monthly', 'currency = USD'];
  const lineOf = (error: unknown) => ((error as BudgetResolutionError).source as InputStreamSourceDescriptor).lineStart;

  it('combines the command\'s -m with a tracker\'s of the same name', async () => {
    const { journal, budget } = await load([
      ...MONTHLY,
      'limit Dining = 100 | -a exp.food.* -m desc:ramen|planned',
    ].join('\n'));

    expect(reportOf(journal, budget).trackers[0].used.toNumber()).toBe(50);
    // both patterns must match: the command cannot widen the tracker's query
    const planned = reportOf(journal, budget, { commandPolicy: new ReportPolicy().withModifier('description', /plan/i) });
    expect(planned.trackers[0].used.toNumber()).toBe(20);
    const neither = reportOf(journal, budget, { commandPolicy: new ReportPolicy().withModifier('description', /market/i) });
    expect(neither.trackers[0].used.toNumber()).toBe(0);
  });

  it('applies the command\'s filters on top of a tracker\'s own', async () => {
    const { journal, budget } = await load([...MONTHLY, 'limit Dining = 100 | -a exp.food.dining --real=false'].join('\n'));
    // the command's --real still leaves out the virtual dinner the tracker counts
    expect(reportOf(journal, budget).trackers[0].used.toNumber()).toBe(50);
    expect(reportOf(journal, budget, { commandPolicy: new ReportPolicy().withRealOnly(true) }).trackers[0].used.toNumber()).toBe(30);

    // a description cannot both match and be absent
    const matched = await load([...MONTHLY, 'limit Dining = 100 | -a exp.food.* -m desc:ramen'].join('\n'));
    expect(reportOf(matched.journal, matched.budget, { commandPolicy: new ReportPolicy().withModifier('description', false) })
      .trackers[0].used.toNumber()).toBe(0);
  });

  it('adds bare numbers to amounts in the budget currency, and reads a quoted value whole', async () => {
    const { journal, budget } = await load([
      ...MONTHLY,
      'limit Dining = "100 | -a exp.food.*"',
      'Expense.Rent = [1] + [2 USD]',
    ].join('\n'));
    const report = reportOf(journal, budget);
    expect(report.trackers[0].target.toNumber()).toBe(100);
    expect(report.trackers[0].used.toNumber()).toBe(140);
    expect(report.accounts.find(row => row.label === 'Expense.Rent')!.target.toNumber()).toBe(3);
  });

  it('reads bare numbers in a target with references in the tracker currency', async () => {
    const { journal, budget } = await load([...MONTHLY, 'track Food = -a exp.food.*', 'limit More = {Food} + [5] | -a exp.food.*'].join('\n'));
    expect(reportOf(journal, budget).trackers[1].target.toNumber()).toBe(145);
  });

  it('reads braces inside an amount literal as its currency, not a reference', async () => {
    const definitions = load([...MONTHLY, 'limit Odd = [20 {USD}] | -a exp.rent'].join('\n'));
    await expect(definitions).resolves.toBeDefined();
  });

  it('reports the period that contains --from, or the end of --to', async () => {
    const { journal, budget } = await load([...MONTHLY, 'Expense.Rent = 1000'].join('\n'));

    expect(reportOf(journal, budget, { from: date('2020-05-10') }).window).toEqual({ from: date('2020-05-10'), to: date('2020-06-01') });
    expect(reportOf(journal, budget, { to: date('2020-02-10') }).window).toEqual({ from: date('2020-02-01'), to: date('2020-02-10') });
    // two whole months are twice the monthly amount
    const two = reportOf(journal, budget, { from: date('2020-01-01'), to: date('2020-03-01') });
    expect(two.accounts.find(row => row.label === 'Expense.Rent')!.target.toNumber()).toBe(2000);
  });

  it('layers the options of the command, the budget and the tracker', async () => {
    const { journal, budget } = await load([
      ...MONTHLY,
      'options = --real',
      'limit Dining = 100 | -a exp.food.dining',
      'goal Income = 3000 | -a income.* --invert',
      'Expense.Food.Dining = 100',
    ].join('\n'));

    // --real from the budget leaves out the planned dinner, for trackers and accounts
    const report = reportOf(journal, budget);
    expect(report.trackers.map(row => [row.label, row.used.toNumber()])).toEqual([['Dining', 30], ['Income', 3000]]);
    expect(report.accounts.at(-1)!.used.toNumber()).toBe(30);

    // a modifier from the command applies to every line
    const ramen = reportOf(journal, budget, { commandPolicy: new ReportPolicy().withModifier('description', /ramen/i) });
    expect(ramen.trackers.map(row => row.used.toNumber())).toEqual([30, 0]);
  });

  it('sums the accounts of the budget options for trackers without their own, but not for account budgets', async () => {
    const { journal, budget } = await load([
      ...MONTHLY,
      'options = -a exp.food.groceries',
      'limit Groceries = 300',
      'limit Rent = 1000 | -a exp.rent',
      'Expense.Food.Dining = 100',
    ].join('\n'));
    const report = reportOf(journal, budget);

    expect(report.trackers.map(row => [row.label, row.used.toNumber()])).toEqual([['Groceries', 90], ['Rent', 1000]]);
    expect(report.accounts.at(-1)!.used.toNumber()).toBe(50);
  });

  it('rejects a tracker without accounts to sum, at its line', async () => {
    const { journal, budget } = await load([...MONTHLY, 'goal Save = 100 | --invert'].join('\n'));
    const result = request(journal, budget);

    expect(result).toBeInstanceOf(BudgetResolutionError);
    expect((result as Error).message).toBe('Tracker "Save" needs accounts to sum, as in "goal Save = … | -a expense.*".');
    expect(lineOf(result)).toBe(4);
  });

  it('rejects invalid budget options at the options line', async () => {
    const { journal, budget } = await load([...MONTHLY, 'options = --no-such-option', 'Expense.Rent = 5'].join('\n'));
    const result = request(journal, budget);

    expect(result).toBeInstanceOf(BudgetResolutionError);
    expect((result as Error).message).toMatch(/^Invalid options: .*no-such-option/);
    expect(lineOf(result)).toBe(4);
  });

  it('rejects invalid tracker options at the tracker line', async () => {
    const { journal, budget } = await load([...MONTHLY, '', 'limit Rent = 5 | -a exp.rent stray'].join('\n'));
    const result = request(journal, budget);

    expect(result).toBeInstanceOf(BudgetResolutionError);
    expect((result as Error).message).toBe('Invalid options for "Rent": Unexpected "stray" in query options.');
    expect(lineOf(result)).toBe(5);
  });

  describe('cumulative budgets while running', () => {
    // 10 EUR held since January, with a price from February 5 only
    const EUROS = [
      '2024-01-01 open Asset', '2024-01-01 open Equity',
      '2024-01-02 Deposit', '  \tAsset\t10 EUR', '  \tEquity',
      'P 2024-02-05 EUR 2 USD',
    ].join('\n');
    const HEADER = ['[B]', 'from = 2024-02-01', 'to = 2024-03-01', 'currency = USD'];

    it('values the balance before the window at the window\'s end with --eop', async () => {
      const { journal, budget } = await load([...HEADER, 'track Balance = -a Asset --cumulative --eop'].join('\n'), EUROS);
      const report = reportOf(journal, budget, { at: date('2024-02-15'), now: date('2024-02-15') });
      expect(report.trackers[0].used.toNumber()).toBe(20);
      // Nothing was posted in February, and so the balance is projected to stay as it is
      expect(report.trackers[0].projected!.toNumber()).toBe(20);
    });

    // Balances in two currencies, with a February price that differs from January's
    const TREE = [
      '2024-01-01 open Asset', '2024-01-01 open Asset.Euro', '2024-01-01 open Asset.Unlisted.Cash', '2024-01-01 open Equity',
      'P 2024-01-01 EUR 2 USD', 'P 2024-02-01 EUR 1 USD',
      '2024-01-05 Opening', '  \tAsset\t7 USD', '  \tAsset.Unlisted.Cash\t12 USD', '  \tEquity',
      '2024-01-05 Opening euros', '  \tAsset.Euro\t10 EUR', '  \tEquity',
      '2024-02-02 Spending', '  \tAsset\t3 USD', '  \tAsset.Unlisted.Cash\t-12 USD', '  \tEquity',
    ].join('\n');
    const TREE_BUDGET = (valuation: string) => ['[B]', 'from = 2024-02-01', 'to = 2024-02-11', 'currency = USD',
      `options = --cumulative ${valuation}`, 'Asset = 80', 'Asset.Euro = [50 EUR]', 'goal Total = 130 | -a Asset*'].join('\n');
    const RUNNING = { at: date('2024-02-06'), now: date('2024-02-06') };
    const accountRow = (report: BudgetReport, label: string) => report.accounts.find(row => row.label === label)!;

    it('projects a parent from its balance and the changes of children in other currencies', async () => {
      const euros = [
        '2024-01-01 open Asset', '2024-01-01 open Asset.Euro', '2024-01-01 open Equity',
        'P 2024-01-01 EUR 2 USD', 'P 2024-02-01 EUR 1 USD',
        '2024-01-05 Opening euros', '  \tAsset.Euro\t10 EUR', '  \tEquity',
      ].join('\n');
      const { journal, budget } = await load(TREE_BUDGET('--vs=txnDate'), euros);
      const report = reportOf(journal, budget, RUNNING);
      // 10 EUR held since January, valued at 2 USD and so 20 USD, with no change in February
      expect(accountRow(report, 'Asset').projected!.toNumber()).toBe(20);
      expect(report.trackers[0].projected!.toNumber()).toBe(20);
    });

    it('projects a parent at what it used when a child in another currency has reached its budget', async () => {
      const settled = [
        '2024-01-01 open Asset', '2024-01-01 open Asset.Euro', '2024-01-01 open Equity',
        'P 2024-01-01 EUR 2 USD', 'P 2024-02-01 EUR 1 USD', 'P 2024-02-08 EUR 1.5 USD',
        '2024-01-05 Opening euros', '  \tAsset.Euro\t10 EUR', '  \tEquity',
        '2024-02-02 Deposit', '  \tAsset.Euro\t10 EUR', '  \tEquity',
      ].join('\n');
      const text = ['[B]', 'from = 2024-02-01', 'to = 2024-02-11', 'currency = USD',
        'options = --cumulative --vs=txnDate', 'Asset = 80', 'Asset.Euro = [20 EUR]'].join('\n');
      const { journal, budget } = await load(text, settled);
      const report = reportOf(journal, budget, RUNNING);
      // 20 USD and 10 USD at the postings' prices, and nothing more projected
      expect(accountRow(report, 'Asset').used.toNumber()).toBe(30);
      expect(accountRow(report, 'Asset').projected!.toNumber()).toBe(30);
    });

    it('lists an unbudgeted account with a balance at the start and nothing used', async () => {
      const { journal, budget } = await load(TREE_BUDGET('--eop'), TREE);
      const report = reportOf(journal, budget, { ...RUNNING, subaccounts: true });
      // 12 USD at the start and 0 halfway through, and so -12 USD projected at the end
      expect(accountRow(report, 'Asset.Unlisted.Cash').projected!.toNumber()).toBe(-12);
    });

    it('projects an account budget from its balance, as for a tracker', async () => {
      const { journal, budget } = await load([...HEADER, 'options = --cumulative --eop', 'Asset = 58', 'goal Balance = 58 | -a Asset'].join('\n'), EUROS);
      const report = reportOf(journal, budget, { at: date('2024-02-15'), now: date('2024-02-15') });
      expect(report.accounts[0].projected!.toNumber()).toBe(20);
      expect(report.trackers[0].projected!.toNumber()).toBe(20);
    });
  });

  describe('dates', () => {
    const TEXT = [...MONTHLY, 'limit Dining = 100 | -a exp.food.dining', 'goal Saved = 0..3000 | -a income.* --invert --cumulative'].join('\n');

    it('reports the period that contains "at"', async () => {
      const { journal, budget } = await load(TEXT);
      expect(reportOf(journal, budget, { at: date('2020-02-29') }).window).toEqual({ from: date('2020-02-01'), to: date('2020-03-01') });
      expect(reportOf(journal, budget).window).toEqual({ from: date('2020-03-01'), to: date('2020-04-01') });
    });

    it('scales flows, not balances, to custom dates', async () => {
      const { journal, budget } = await load(TEXT);
      const report = reportOf(journal, budget, { from: date('2020-03-01'), to: date('2020-03-16') });

      expect(report.window).toEqual({ from: date('2020-03-01'), to: date('2020-03-16') });
      expect(report.scale).toBeCloseTo(15 / 31);
      expect(report.trackers.map(row => row.target.toNumber())).toEqual([expect.closeTo(100 * 15 / 31), 3000]);
      // Only the flow is marked as scaled
      expect(report.trackers.map(row => row.scaled)).toEqual([true, false]);
    });

    it('does not mark a target as scaled when scaling leaves it unchanged', async () => {
      const { journal, budget } = await load([...MONTHLY, 'track Food = -a exp.food.*', 'limit Fixed = 100..100 | -a exp.food.*'].join('\n'));
      const report = reportOf(journal, budget, { from: date('2020-03-01'), to: date('2020-03-16') });
      expect(report.trackers.map(row => row.scaled)).toEqual([false, false]);
    });

    it('scales by the length of the period that contains the custom start', async () => {
      const { journal, budget } = await load(TEXT);
      // two weeks of February, a 29-day month
      expect(reportOf(journal, budget, { from: date('2020-02-01'), to: date('2020-02-15') }).scale).toBeCloseTo(14 / 29);
      // only --to: from the start of the period of "at"
      expect(reportOf(journal, budget, { to: date('2020-03-11') }).scale).toBeCloseTo(10 / 31);
    });

    it('does not scale the period itself, or with prorate off', async () => {
      const { journal, budget } = await load(TEXT);
      expect(reportOf(journal, budget, { from: date('2020-03-01'), to: date('2020-04-01') }).scale).toBe(1);
      expect(reportOf(journal, budget, { from: date('2020-03-01'), to: date('2020-03-16'), prorate: false }).scale).toBe(1);
    });

    it('rejects an end before the start', async () => {
      const { journal, budget } = await load(TEXT);
      for (const dates of [{ from: date('2020-03-10'), to: date('2020-03-10') }, { from: date('2020-03-10'), to: date('2020-03-01') }]) {
        const result = request(journal, budget, dates);
        expect(result).toBeInstanceOf(Error);
        expect((result as Error).message).toMatch(/^The end date must be after the start date \(budget "[^"]+"\)\.$/);
      }
    });
  });
});

describe.sequential('ledg budget', () => {
  const DIR = resolve('~testout/BudgetCommand');
  const ENTRY = fileURLToPath(new URL('../../entry.js', import.meta.url));

  const HOME = [
    '[Food]',
    'from = 2020-01-01',
    'period = monthly',
    'currency = USD',
    'limit Dining = 100 | -a exp.food.dining --real',
    'Expense.Food.Groceries = 300',
    'Expense.Food.Dining = 100',
    'Expense.Rent = 1000',
    '',
    '[Food trip]',
    'from = 2020-03-01',
    'to = 2020-03-15',
    'currency = USD',
    'Expense.Food = 200',
    '',
    '[Seafood]',
    'from = 2020-01-06',
    'to = 2020-12-28',
    'period = weekly',
    'goal Fish = [50 USD] | -a exp.food.*',
  ];

  beforeAll(() => {
    mkdirSync(resolve(DIR, 'extra'), { recursive: true });
    writeFileSync(resolve(DIR, 'book.ledg'), [...JOURNAL, 'include home.budgets.ledg2', ''].join('\n'));
    writeFileSync(resolve(DIR, 'home.budgets.ledg2'), HOME.join('\n'));
    writeFileSync(resolve(DIR, 'plain.ledg'), JOURNAL.join('\n'));
    writeFileSync(resolve(DIR, 'extra/periods.budgets.ledg2'), [
      '[Days]', 'from = 2020-01-01', 'period = daily',
      '[Fortnight]', 'from = 2020-01-06', 'period = 2 weeks',
      '[Tens]', 'from = 2020-01-01', 'period = 10 days',
      '[Quarters]', 'from = 2020-01-01', 'period = quarterly', 'currency = EUR',
      '[Halves]', 'from = 2020-01-01', 'period = 6 months',
      '[Years]', 'from = 2020-01-01', 'to = 2030-01-01', 'period = yearly',
      '[Decades]', 'from = 2020-01-01', 'period = 10 years',
    ].join('\n'));
    writeFileSync(resolve(DIR, 'extra/bad.budgets.ledg2'), '[Bad]\nfrom = 2020-01-01\nperiod = monthly\nExpense.Gone = [5 USD]\n');
    writeFileSync(resolve(DIR, 'extra/untracked.budgets.ledg2'), '[Untracked]\nfrom = 2020-01-01\nperiod = monthly\n\nlimit Fun = [5 USD]\n');
  });

  /** Runs the CLI on `book` and returns its output, without colours. */
  function ledg(args: string[], book = 'book.ledg') {
    const env: NodeJS.ProcessEnv = { ...process.env, HOME: DIR, COLUMNS: '100', NO_COLOR: '1' };
    delete env.FORCE_COLOR;
    const result = spawnSync(process.execPath, [ENTRY, 'budget', '--file', resolve(DIR, book), ...args], { cwd: DIR, env, encoding: 'utf8' });
    // eslint-disable-next-line no-control-regex
    const plain = (text: string) => text.replace(/\x1b\[[0-9;]*m/g, '');
    return { status: result.status, stdout: plain(result.stdout), stderr: plain(result.stderr) };
  }

  /** Budget names in the titles of a report. */
  function titles(stdout: string): string[] {
    return stdout.split('\n').flatMap(line => /^(\S.*?) {2}\d{4}-\d\d-\d\d to \d{4}-\d\d-\d\d/.exec(line)?.[1] ?? []);
  }

  /** Lines of a --simple report as cells, with the tree prefix as the first cell. */
  function cells(stdout: string): string[][] {
    return stdout.split('\n').filter(line => line.trim()).map(line => {
      const [, prefix, rest] = /^([│├└ ]*)(.*)$/.exec(line.trimEnd())!;
      return [prefix, ...rest.split(/ {2,}/)];
    });
  }

  it('lists the budgets', () => {
    const { status, stdout } = ledg(['--list']);
    expect(status).toBe(0);
    expect(stdout.trimEnd().split('\n').map(line => line.trim().split(/ {2,}/))).toEqual([
      ['Budget', 'Dates', 'Currency', 'Trackers', 'Accounts'],
      ['Food', 'monthly from 2020-01-01', 'USD', '1', '3'],
      // the last day, as report titles show it
      ['Food trip', '2020-03-01 to 2020-03-14', 'USD', '0', '1'],
      ['Seafood', 'weekly from 2020-01-06 to 2020-12-27', '1', '0'], // no currency of its own
    ]);
  });

  it('names the positional argument in --help', () => {
    expect(ledg(['--help']).stdout).toContain('Usage: ledg budget [options] [NAME...]');
  });

  it('reads only budget files from a --budgets glob', () => {
    mkdirSync(resolve(DIR, 'mixed'), { recursive: true });
    writeFileSync(resolve(DIR, 'mixed/more.budgets.ledg2'), '[More]\nfrom = 2020-01-01\nperiod = monthly\n');
    writeFileSync(resolve(DIR, 'mixed/journal.ledg2'), '2020-01-01 open Expense.More\n');
    const { status, stdout } = ledg(['--list', '--budgets', 'mixed/*.ledg2']);
    expect(status).toBe(0);
    expect(stdout).toContain('More');
  });

  it('reads a budget file given as the book', () => {
    writeFileSync(resolve(DIR, 'solo.budgets.ledg2'), '[Solo]\nfrom = 2020-01-01\nto = 2020-02-01\n');
    const { status, stdout } = ledg(['--list'], 'solo.budgets.ledg2');
    expect(status).toBe(0);
    expect(stdout).toContain('Solo');
  });

  it('describes every kind of period in the list', () => {
    const { stdout } = ledg(['--list', '--budgets', 'extra/periods.budgets.ledg2'], 'plain.ledg');
    expect(stdout.trimEnd().split('\n').slice(1).map(line => line.trim().split(/ {2,}/).slice(0, 2))).toEqual([
      ['Days', 'daily from 2020-01-01'],
      ['Fortnight', 'every 2 weeks from 2020-01-06'],
      ['Tens', 'every 10 days from 2020-01-01'],
      ['Quarters', 'quarterly from 2020-01-01'],
      ['Halves', 'every 6 months from 2020-01-01'],
      ['Years', 'yearly from 2020-01-01 to 2029-12-31'],
      ['Decades', 'every 10 years from 2020-01-01'],
    ]);
  });

  it.each([
    [['food'], ['Food']], // exact, though others start with it
    [['FOOD'], ['Food']],
    [['food t'], ['Food trip']], // start
    [['foo'], ['Food', 'Food trip']],
    [['afoo'], ['Seafood']], // inside
    [['seafood', 'food'], ['Food', 'Seafood']], // in the order of the files
    [['food', 'Food'], ['Food']],
  ])('picks budgets by name: %j', (names, expected) => {
    const { status, stdout } = ledg([...names, '--at', '2020-03-10', '--simple']);
    expect(status).toBe(0);
    expect(titles(stdout)).toEqual(expected);
  });

  it('rejects a name that matches no budget', () => {
    const { status, stderr } = ledg(['food', 'pasta']);
    expect(status).toBe(1);
    expect(stderr).toContain('No budget matches "pasta". Budgets: Food, Food trip, Seafood.');
  });

  it.each([
    ['2020-03-10', ['Food', 'Food trip', 'Seafood']],
    ['2020-03-15', ['Food', 'Seafood']],
    ['2020-12-28', ['Food']],
  ])('reports the budgets that include --at %s without names', (at, expected) => {
    expect(titles(ledg(['--at', at, '--simple']).stdout)).toEqual(expected);
  });

  it('rejects a date that no budget includes', () => {
    const { status, stderr } = ledg(['--at', '2019-06-01']);
    expect(status).toBe(1);
    expect(stderr).toContain('No budget includes 2019-06-01. Name one of: Food, Food trip, Seafood.');
  });

  it('reports the --default budgets when none is named, whatever the date', () => {
    expect(titles(ledg(['--default', 'Seafood, food trip', '--at', '2019-06-01', '--simple']).stdout)).toEqual(['Food trip', 'Seafood']);
    expect(titles(ledg(['food', '--default', 'Seafood', '--at', '2020-03-10', '--simple']).stdout)).toEqual(['Food']);
    expect(ledg(['--default', 'pasta']).stderr).toContain('No budget matches "pasta".');
  });

  it('separates budgets with a blank line', () => {
    const { stdout } = ledg(['food', 'seafood', '--at', '2020-03-10', '--simple']);
    const lines = stdout.split('\n');
    expect(lines[lines.findIndex(line => line.startsWith('Seafood')) - 1]).toBe('');
  });

  it('reports a finished period with --simple', () => {
    const { status, stdout } = ledg(['food', '--at', '2020-03-10', '--simple']);
    expect(status).toBe(0);
    expect(cells(stdout)).toEqual([
      ['', 'Food', '2020-03-01 to 2020-03-31', 'ended'],
      ['', 'Limits', 'Used', 'Budget', '%', 'Left'],
      ['', 'Dining', '30.00 USD', '100.00 USD', '30%', '70.00 USD'],
      ['', 'Accounts', 'Used', 'Budget', '%', 'Left'],
      ['', 'Expense', '1,140.00 USD', '1,400.00 USD', '81%', '260.00 USD'],
      ['├ ', 'Food', '140.00 USD', '400.00 USD', '35%', '260.00 USD'],
      ['│  ├ ', 'Dining', '50.00 USD', '100.00 USD', '50%', '50.00 USD'],
      ['│  └ ', 'Groceries', '90.00 USD', '300.00 USD', '30%', '210.00 USD'],
      ['└ ', 'Rent', '1,000.00 USD', '1,000.00 USD', '100%', '0'],
    ]);
  });

  it('shows goals with a target, and nothing left once reached', () => {
    const { stdout } = ledg(['seafood', '--at', '2020-03-04', '--simple']);
    expect(cells(stdout).slice(1)).toEqual([
      ['', 'Goals', 'Used', 'Target', '%', 'Left'],
      ['', 'Fish', '140.00 USD', '50.00 USD', '280%'],
    ]);
  });

  it('applies --real and other query options to every line', () => {
    const all = cells(ledg(['food', '--at', '2020-03-10', '--simple']).stdout);
    const real = cells(ledg(['food', '--at', '2020-03-10', '--simple', '--real']).stdout);
    const dining = (rows: string[][]) => rows.find(row => row[0] === '│  ├ ')![2];
    expect([dining(all), dining(real)]).toEqual(['50.00 USD', '30.00 USD']);
  });

  it.each([
    ['1', ['Expense']],
    ['2', ['Expense', 'Food', 'Rent']],
    ['3', ['Expense', 'Food', 'Dining', 'Groceries', 'Rent']],
  ])('hides accounts deeper than --max-depth %s', (depth, expected) => {
    const rows = cells(ledg(['food', '--at', '2020-03-10', '--simple', '--max-depth', depth]).stdout);
    expect(rows.slice(rows.findIndex(row => row[1] === 'Accounts') + 1).map(row => row[1])).toEqual(expected);
  });

  it('rejects --max-depth below 1', () => {
    const { status, stderr } = ledg(['food', '--max-depth', '0']);
    expect(status).toBe(1);
    expect(stderr).toContain('Option "--max-depth" must be at least 1.');
  });

  it('shows the bar, but no pace, for a finished period', () => {
    const { stdout } = ledg(['food', '--at', '2020-03-10']);
    const lines = stdout.split('\n');
    expect(lines[1].trim().split(/ {2,}/)).toEqual(['Limits', 'Used', 'Budget', 'Progress', '%', 'Left']);
    // 100% of the rent is a full bar, without a marker
    const rent = lines.find(line => line.startsWith('└ Rent'))!;
    expect(rent).toMatch(/█+ +100%/);
    expect(rent).not.toContain('│');
  });

  it('scales amounts to --from and --to, and says so in the title', () => {
    const { stdout } = ledg(['food', '--from', '2020-03-01', '--to', '2020-03-16', '--simple']);
    const rows = cells(stdout);
    expect(rows[0]).toEqual(['', 'Food', '2020-03-01 to 2020-03-15', 'ended', '(amounts scaled by 0.484)']);
    expect(rows[2]).toEqual(['', 'Dining', '30.00 USD', '48.39 USD', '62%', '18.39 USD']);
  });

  it('keeps amounts as written with --prorate=false', () => {
    const rows = cells(ledg(['food', '--from', '2020-03-01', '--to', '2020-03-16', '--simple', '--prorate=false']).stdout);
    expect(rows[0]).toEqual(['', 'Food', '2020-03-01 to 2020-03-15', 'ended']);
    expect(rows[2]).toEqual(['', 'Dining', '30.00 USD', '100.00 USD', '30%', '70.00 USD']);
  });

  it('rejects --to before --from', () => {
    const { status, stderr } = ledg(['food', '--from', '2020-03-20', '--to', '2020-03-10']);
    expect(status).toBe(1);
    expect(stderr).toMatch(/The end date must be after the start date \(budget "[^"]+"\)\./);
  });

  it('writes CSV without the bar column', () => {
    const { status, stdout } = ledg(['food', '--at', '2020-03-10', '--format', 'csv']);
    expect(status).toBe(0);
    const lines = stdout.split('\n');
    expect(lines).toContain('"Limits","Used","Budget","%","Left"');
    expect(lines).toContain('"Dining","30.00 USD","100.00 USD","30%","70.00 USD"');
  });

  it('writes CSV with --simple as it is', () => {
    const lines = ledg(['food', '--at', '2020-03-10', '--format', 'csv', '--simple']).stdout.split('\n');
    expect(lines).toContain('"Limits","Used","Budget","%","Left"');
    expect(lines).toContain('"Dining","30.00 USD","100.00 USD","30%","70.00 USD"');
  });

  it('says how to add budgets when there are none', () => {
    const { status, stderr } = ledg([], 'plain.ledg');
    expect(status).toBe(1);
    expect(stderr).toContain('There are no budgets. Include a budget file (*.budgets.ledg2) in the journal, or pass --budgets.');
  });

  it('reads more budget files with --budgets', () => {
    const { status, stdout } = ledg(['--list', '--budgets', 'extra/periods.budgets.ledg2']);
    expect(status).toBe(0);
    expect(stdout.split('\n').map(line => line.split(/ {2,}/)[0])).toEqual(expect.arrayContaining(['Food', 'Days', 'Decades']));
  });

  it('rejects a --budgets glob that matches nothing', () => {
    const { status, stderr } = ledg(['--budgets', 'nothing/*.budgets.ledg2'], 'plain.ledg');
    expect(status).toBe(1);
    expect(stderr).toContain('--budgets "nothing/*.budgets.ledg2" matched no budget files.');
  });

  it('reports errors in --budgets files at their line', () => {
    const { status, stderr } = ledg(['--budgets', 'extra/bad.budgets.ledg2'], 'plain.ledg');
    expect(status).toBe(1);
    expect(stderr).toContain(resolve(DIR, 'extra/bad.budgets.ledg2'));
    expect(stderr).toContain('(Line 4)');
    expect(stderr).toContain('Account "Expense.Gone" does not exist.');
  });

  it('rejects --budgets files that define a budget again', () => {
    writeFileSync(resolve(DIR, 'extra/again.budgets.ledg2'), '[Food]\nfrom = 2020-01-01\nperiod = monthly\n');
    const { status, stderr } = ledg(['--budgets', 'extra/again.budgets.ledg2']);
    expect(status).toBe(1);
    expect(stderr).toContain('Budget "Food" is defined twice.');
  });

  it('reports errors found while reporting, at the line of the budget file', () => {
    const { status, stderr } = ledg(['--budgets', 'extra/untracked.budgets.ledg2', 'untracked'], 'plain.ledg');
    expect(status).toBe(1);
    expect(stderr).toContain(resolve(DIR, 'extra/untracked.budgets.ledg2'));
    expect(stderr).toContain('(Line 5)');
    expect(stderr).toContain('Tracker "Fun" needs accounts to sum, as in "limit Fun = … | -a expense.*".');
  });
});

describe('choosing budgets', () => {
  function makeBudget(name: string, from: string, to?: string, file = '/books/budgets.budgets.ledg2'): Budget {
    const source = new InputStreamSourceDescriptor(`[${name}]`, file, '\n', 0, 0);
    const period = to ? undefined : new ReportPeriodInterval(0, 1, 0);
    return new Budget(name, source, date(from), to ? date(to) : undefined, period, undefined, undefined, [], []);
  }

  const SUMMER_2024 = makeBudget('Summer Internship 2024', '2024-05-05', '2024-08-15');
  const SUMMER_2023 = makeBudget('Summer Internship 2023', '2023-05-25', '2023-08-15');
  const MONTHLY = makeBudget('Monthly', '2024-01-01');
  const HOLIDAYS = makeBudget('Holidays', '2026-12-20', '2027-01-05');
  const ALL = [SUMMER_2024, SUMMER_2023, MONTHLY, HOLIDAYS];
  const AT = date('2026-11-28');

  describe('selectBudgets', () => {
    it('reports the budgets that include the date when none is named', () => {
      expect(selectBudgets(ALL, [], AT)).toEqual([MONTHLY]);
      expect(selectBudgets(ALL, [], date('2024-06-01'))).toEqual([SUMMER_2024, MONTHLY]);
    });

    it('reports every budget with all', () => {
      expect(selectBudgets(ALL, [], AT, { all: true })).toEqual(ALL);
    });

    it('matches names exactly, then by prefix, then by substring, ignoring case', () => {
      expect(selectBudgets(ALL, ['monthly'], AT)).toEqual([MONTHLY]);
      expect(selectBudgets(ALL, ['summer'], AT)).toEqual([SUMMER_2024, SUMMER_2023]);
      expect(selectBudgets(ALL, ['2023'], AT)).toEqual([SUMMER_2023]);
      expect(selectBudgets(ALL, ['2023', 'hol'], AT)).toEqual([SUMMER_2023, HOLIDAYS]);
    });

    it('uses the default names when none is given', () => {
      expect(selectBudgets(ALL, [], AT, { defaults: 'holidays, 2024' })).toEqual([SUMMER_2024, HOLIDAYS]);
      expect(selectBudgets(ALL, ['monthly'], AT, { defaults: 'holidays' })).toEqual([MONTHLY]);
    });

    it.each([
      [['nope'], 'No budget matches "nope". Budgets: Summer Internship 2024, Summer Internship 2023, Monthly, Holidays.'],
      [[], 'No budget includes 2020-01-01. Name one of: Summer Internship 2024, Summer Internship 2023, Monthly, Holidays.'],
    ])('explains when nothing matches %j', (names, message) => {
      const result = selectBudgets(ALL, names, names.length ? AT : date('2020-01-01'));
      expect(result).toBeInstanceOf(Error);
      expect((result as Error).message).toBe(message);
    });
  });

  describe('hiddenBudgetsHint', () => {
    it('counts the budgets left out, by whether they ended or have not started', () => {
      expect(hiddenBudgetsHint(ALL, [MONTHLY], AT))
        .toBe('3 other budgets (2 ended, 1 not started); --all shows them, --list names them.');
      expect(hiddenBudgetsHint(ALL, [MONTHLY, SUMMER_2023, HOLIDAYS], AT))
        .toBe('1 other budget (1 ended); --all shows them, --list names them.');
    });

    it('says nothing when every budget is shown', () => {
      expect(hiddenBudgetsHint(ALL, ALL, AT)).toBeUndefined();
    });
  });

  describe('notYetIncluded', () => {
    it('skips files the journal already includes', () => {
      expect(notYetIncluded(['/books/budgets.budgets.ledg2', '/books/trip.budgets.ledg2'], ALL))
        .toEqual(['/books/trip.budgets.ledg2']);
    });
  });
});

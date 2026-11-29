import { describe, expect, it } from 'vitest';
import { Account } from '../../core/accounting/account.ts';
import { BudgetDefinition } from '../../core/budget/budget.ts';
import { BudgetProcessor } from '../../core/budget/budgetProcessor.ts';
import { Journal } from '../../core/data/journal.ts';
import { BudgetFileReader } from '../../core/parsing/budget/budgetFileReader.ts';
import { InputStreamJournalReader } from '../../core/parsing/journal/inputStreamJournalReader.ts';
import { JournalReaderAdapter } from '../../core/pipelines/adapters/journalReaderAdapter.ts';
import { DefaultTransactionPipeline } from '../../core/pipelines/transactionPipeline.ts';
import { ReportPolicy } from '../../core/reports/reportPolicy.ts';
import { Ok } from '../../core/types.ts';
import { AmountDisplayPolicy } from '../../render/amount.ts';
import { CompletionItemKind, range } from '../protocol/types.ts';
import { completeBudget, hoverBudget } from './budgetInfo.ts';

const JOURNAL = [
  '2026-01-01 open Asset.Checking',
  '2026-01-01 open Expense.Food.Dining',
  '2026-01-01 open Expense.Food.Groceries',
  '2026-11-05 Dinner',
  '  \tExpense.Food.Dining\t40 USD',
  '  \tAsset.Checking',
];

const BUDGETS = [
  '[Monthly]',
  'period = monthly',
  'from = 2026-01-01',
  'currency = USD',
  'limit Eating out = round([100 USD] * 1.5, 0) | -a exp..dining',
  'Expense.Food.Groceries = 200',
];

const ACCOUNTS = ['Asset.Checking', 'Expense.Food.Dining', 'Expense.Food.Groceries'].map(id => new Account(id));
const SOURCE = { accounts: ACCOUNTS, isOpen: () => true };

async function load(): Promise<Journal> {
  const journal = Journal.create();
  const pipeline = DefaultTransactionPipeline.fromJournal(journal);
  await new JournalReaderAdapter(InputStreamJournalReader.fromString(JOURNAL.join('\n')), pipeline, pipeline).promisifyAndBegin();

  const definitions: BudgetDefinition[] = [];
  await new BudgetFileReader({ filePath: 'b.budgets.ledg2', text: BUDGETS.join('\n') })
    .setOnBudget((d) => { definitions.push(d); return Ok; })
    .promisifyAndBegin();
  new BudgetProcessor(journal).processBudgets(definitions);
  return journal;
}

async function hover(line: number, character: number) {
  const journal = await load();
  return hoverBudget(BUDGETS, line, character, {
    journal,
    amountDisplayPolicy: new AmountDisplayPolicy(journal.currencyProvider),
    parseOptions: (base, text) => base.copy().withAccount(text.replace(/^-a /, '')) as ReportPolicy,
    now: Date.parse('2026-11-16T00:00:00Z'),
    path: 'b.budgets.ledg2',
  })?.contents.value;
}

const labels = (line: string, character = line.length) => {
  const result = completeBudget(line, 0, character, SOURCE);
  return result && [...new Set(result.items.map(item => item.textEdit?.newText ?? item.label))];
};

describe('completeBudget', () => {
  it('offers settings, tracker keywords and accounts as keys', () => {
    expect(labels('')).toEqual(expect.arrayContaining(['from = ', 'period = ', 'goal ', 'limit ', 'Expense']));
    expect(labels('li')).toEqual(['limit ']);
    expect(labels('exp.fo')).toEqual(['Expense.Food']);
    expect(labels('Expense.Food.G')?.[0]).toBe('Expense.Food.Groceries');
  });

  it('offers periods, and accounts after -a', () => {
    expect(labels('period = mo')).toEqual(['monthly']);
    expect(labels('limit X = 5 | -a exp.food.d')).toEqual(['Expense.Food.Dining']);
    expect(labels('limit X = 5 | --account "exp.')).toEqual(['Expense.Food']);
  });

  it('offers nothing in names, comments and other values', () => {
    expect(labels('goal Sav')).toBeNull();
    expect(labels('[Mon')).toBeNull();
    expect(labels('; exp')).toBeNull();
    expect(labels('from = 2026')).toBeNull();
  });
});

describe('hoverBudget', () => {
  it('shows the current period of a budget on its name', async () => {
    const value = await hover(0, 3);
    expect(value).toContain('**Monthly**');
    expect(value).toContain('2026-11-01 to 2026-11-30, day 16 of 30');
    expect(value).toContain('- Eating out: `40.00 USD` of `150.00 USD` (27%)');
  });

  it('shows a tracker or an account line', async () => {
    const tracker = await hover(4, 8);
    expect(tracker).toContain('**Eating out** (limit)');
    expect(tracker).toContain('Used `40.00 USD` of `150.00 USD` (27%)');
    expect(tracker).toContain('per day');
    expect(tracker).toContain('Projected `80.00 USD`');

    expect(await hover(5, 3)).toContain('Used `0` of `200.00 USD` (0%)');
  });

  it('resolves amount expressions in values', async () => {
    expect(await hover(4, 22)).toBe('Resolves to `150.00 USD`');
    expect(await hover(5, 26)).toBeUndefined();
  });
});

describe('completeBudget edits', () => {
  const complete = (line: string, character = line.length) => completeBudget(line, 3, character, SOURCE);

  it('replaces the whole key being typed', () => {
    const item = complete('  fr')!.items.find(i => i.label === 'from')!;
    expect(item.textEdit).toEqual({ range: range(3, 2, 4), newText: 'from = ' });

    // the cursor inside a word replaces all of it
    const middle = complete('  frxx = 5', 4)!.items.find(i => i.label === 'from')!;
    expect(middle.textEdit?.range).toEqual(range(3, 2, 6));
  });

  it('adds a space after tracker keywords, and " = " after settings', () => {
    const texts = complete('')!.items.filter(i => i.kind === CompletionItemKind.Keyword).map(i => i.textEdit?.newText);
    expect(texts).toEqual(['from = ', 'to = ', 'period = ', 'currency = ', 'options = ', 'goal ', 'limit ', 'track ']);
  });

  it('matches keywords in any case', () => {
    expect(labels('PER')).toEqual(['period = ']);
    expect(labels('Cu')).toEqual(['currency = ']);
  });

  it('offers no accounts once the key has a space', () => {
    expect(complete('Expense Fo')).toEqual({ isIncomplete: true, items: [] });
  });

  it('offers nothing in the name of a tracker, in any case', () => {
    expect(labels('GOAL Sav')).toBeNull();
    expect(labels('Limit ')).toBeNull();
  });

  it('offers every period, replacing what is typed after "="', () => {
    expect(labels('period = ')).toEqual(['daily', 'weekly', 'monthly', 'quarterly', 'yearly']);
    const item = complete('Period =  W')!.items[0];
    expect(item).toMatchObject({ label: 'weekly', textEdit: { range: range(3, 10, 11), newText: 'weekly' } });
    expect(labels('period = 2 w')).toEqual([]);
  });

  it('offers accounts after -a in budget options and in quotes', () => {
    expect(labels('options = --real -a exp.fo')).toEqual(['Expense.Food']);
    expect(labels("goal X = 5 | -a 'ast.ch")).toEqual(['Asset.Checking']);
    expect(labels('limit X = 5 | --real')).toBeNull();
  });

  it('offers nothing in other values', () => {
    expect(labels('currency = U')).toBeNull();
    expect(labels('Expense.Food.Dining = 1')).toBeNull();
    expect(labels('to = 2026-')).toBeNull();
  });

  it('offers nothing in comments and budget names, even indented', () => {
    expect(labels('  ; exp')).toBeNull();
    expect(labels('# from')).toBeNull();
    expect(labels('  [Mon')).toBeNull();
  });
});

describe('hoverBudget edge cases', () => {
  const LINES = [
    '[Trip]', // 0
    'from = 2026-12-01',
    'to = 2026-12-11',
    'currency = USD',
    'Expense.Food.Dining = 100',
    'Expense.Food.Groceries = 50 ; snacks', // 5
    '',
    '[Past]',
    'from = 2026-01-01',
    'to = 2026-02-01',
    'goal Far = [10 USD] * 2..[100 USD] * 2 | -a exp..dining', // 10
    '; a comment',
    '[Broken]',
    'from = 2026-01-01',
    'period = monthly',
    'limit Odd = 5 USD | -a exp..dining --bogus', // 15
    'Expense.Food.Dining = [5 USD]',
  ];

  async function hoverAt(lines: readonly string[], line: number, character: number, now = '2026-11-16') {
    const journal = Journal.create();
    const pipeline = DefaultTransactionPipeline.fromJournal(journal);
    await new JournalReaderAdapter(InputStreamJournalReader.fromString(JOURNAL.join('\n')), pipeline, pipeline).promisifyAndBegin();

    const definitions: BudgetDefinition[] = [];
    await new BudgetFileReader({ filePath: 'e.budgets.ledg2', text: LINES.join('\n') })
      .setOnBudget((d) => { definitions.push(d); return Ok; })
      .promisifyAndBegin();
    const processed = new BudgetProcessor(journal).processBudgets(definitions);
    if (processed instanceof Error) throw processed;

    return hoverBudget(lines, line, character, {
      journal,
      amountDisplayPolicy: new AmountDisplayPolicy(journal.currencyProvider),
      parseOptions: (base, text) => text.includes('--bogus') ?
        new Error('Unknown option "--bogus".') :
        base.copy().withAccount(text.replace(/^-a /, '')) as ReportPolicy,
      now: Date.parse(now + 'T00:00:00Z'),
      path: 'e.budgets.ledg2',
    });
  }

  it.each([
    ['2026-11-16', '2026-12-01 to 2026-12-10, starts in 15 days'],
    ['2026-11-30', '2026-12-01 to 2026-12-10, starts in 1 day'],
    ['2026-12-01', '2026-12-01 to 2026-12-10, day 1 of 10'],
    ['2026-12-11', '2026-12-01 to 2026-12-10, ended'],
  ])('says where a budget stands on %s', async (now, expected) => {
    expect((await hoverAt(LINES, 0, 2, now))?.contents.value.split('\n\n')[1]).toBe(expected);
  });

  it('lists trackers and only the top accounts on the name', async () => {
    const value = (await hoverAt(LINES, 0, 2))!.contents.value;
    expect(value).toBe('**Trip**\n\n2026-12-01 to 2026-12-10, starts in 15 days\n\n- Expense: `0` of `150.00 USD` (0%)');
  });

  it('covers the name only', async () => {
    expect((await hoverAt(LINES, 0, 2))?.range).toEqual(range(0, 1, 5));
    expect(await hoverAt(LINES, 0, 0)).toBeNull();
    expect(await hoverAt(LINES, 0, 5)).not.toBeNull();
    expect(await hoverAt(LINES, 0, 6)).toBeNull();
  });

  it('shows nothing on blank lines, comments and settings', async () => {
    expect(await hoverAt(LINES, 6, 0)).toBeNull();
    expect(await hoverAt(LINES, 11, 3)).toBeNull();
    expect(await hoverAt(LINES, 1, 2)).toBeNull();
  });

  it('shows nothing for a budget the journal does not have', async () => {
    const lines = [...LINES, '[Unsaved]', 'Expense.Food.Dining = 5'];
    expect(await hoverAt(lines, lines.length - 2, 3)).toBeNull();
    expect(await hoverAt(lines, lines.length - 1, 3)).toBeNull();
  });

  it('shows nothing for a budget that cannot be reported', async () => {
    expect(await hoverAt(LINES, 12, 3)).toBeNull();
    expect(await hoverAt(LINES, 16, 3)).toBeNull();
  });

  it('shows a finished tracker without pace or projection', async () => {
    const value = (await hoverAt(LINES, 10, 6))!.contents.value;
    expect(value).toBe('**Far** (goal)\n\nUsed `0` of `200.00 USD` (-11%)\n\nLeft `200.00 USD`');
  });

  it('shows a tracker line that has not started with its pace', async () => {
    const value = (await hoverAt(LINES, 4, 3))!.contents.value;
    expect(value).toBe('**Expense.Food.Dining**\n\nUsed `0` of `100.00 USD` (0%)\n\nLeft `100.00 USD`, `10.00 USD` per day');
  });

  it('resolves both ends of a range', async () => {
    const hover = await hoverAt(LINES, 10, 14);
    expect(hover?.contents.value).toBe('Resolves to `20.00 USD` to `200.00 USD`');
    expect(hover?.range).toEqual(range(10, 11, 38));
  });

  it('resolves nothing for plain numbers and broken expressions', async () => {
    expect(await hoverAt(LINES, 5, 26)).toBeNull();
    expect(await hoverAt(['[X]', 'limit X = round([1 USD] | -a x'], 1, 12)).toBeNull();
  });
});

describe('hoverBudget sums', () => {
  it('shows the sum of a "track" line and its projection', async () => {
    const lines = ['[Sums]', 'from = 2026-01-01', 'period = monthly', 'currency = USD', 'track Dining = -a exp..dining'];
    const journal = Journal.create();
    const pipeline = DefaultTransactionPipeline.fromJournal(journal);
    await new JournalReaderAdapter(InputStreamJournalReader.fromString(JOURNAL.join('\n')), pipeline, pipeline).promisifyAndBegin();
    const definitions: BudgetDefinition[] = [];
    await new BudgetFileReader({ filePath: 's.budgets.ledg2', text: lines.join('\n') })
      .setOnBudget((d) => { definitions.push(d); return Ok; })
      .promisifyAndBegin();
    new BudgetProcessor(journal).processBudgets(definitions);

    const value = hoverBudget(lines, 4, 8, {
      journal,
      amountDisplayPolicy: new AmountDisplayPolicy(journal.currencyProvider),
      parseOptions: (base, text) => base.copy().withAccount(text.replace(/^-a /, '')) as ReportPolicy,
      now: Date.parse('2026-11-16T00:00:00Z'),
      path: 's.budgets.ledg2',
    })?.contents.value;

    expect(value).toContain('**Dining** (track)');
    expect(value).toContain('Sum `40.00 USD`');
    expect(value).toContain('Projected `80.00 USD`');
    expect(value).not.toContain('Used');
  });
});

describe('hoverBudget in another file', () => {
  it('shows nothing for a budget of the same name read from another file', async () => {
    const journal = await load();
    const hoverIn = (path: string) => hoverBudget(BUDGETS, 0, 3, {
      journal,
      amountDisplayPolicy: new AmountDisplayPolicy(journal.currencyProvider),
      parseOptions: (base, text) => base.copy().withAccount(text.replace(/^-a /, '')) as ReportPolicy,
      now: Date.parse('2026-11-16T00:00:00Z'),
      path,
    });

    expect(hoverIn('b.budgets.ledg2')).not.toBeNull();
    expect(hoverIn('draft.budgets.ledg2')).toBeNull();
  });
});

describe('hoverBudget on a last period cut short', () => {
  it('scales the amounts as the report does', async () => {
    const lines = ['[Cut]', 'from = 2026-01-01', 'to = 2026-11-16', 'period = monthly', 'currency = USD', 'limit Dining = 300 | -a exp..dining'];
    const journal = Journal.create();
    const pipeline = DefaultTransactionPipeline.fromJournal(journal);
    await new JournalReaderAdapter(InputStreamJournalReader.fromString(JOURNAL.join('\n')), pipeline, pipeline).promisifyAndBegin();
    const definitions: BudgetDefinition[] = [];
    await new BudgetFileReader({ filePath: 'cut.budgets.ledg2', text: lines.join('\n') })
      .setOnBudget((d) => { definitions.push(d); return Ok; })
      .promisifyAndBegin();
    new BudgetProcessor(journal).processBudgets(definitions);

    const value = hoverBudget(lines, 5, 8, {
      journal,
      amountDisplayPolicy: new AmountDisplayPolicy(journal.currencyProvider),
      parseOptions: (base, text) => base.copy().withAccount(text.replace(/^-a /, '')) as ReportPolicy,
      now: Date.parse('2026-11-10T00:00:00Z'),
      path: 'cut.budgets.ledg2',
    })?.contents.value;

    // November runs to the 16th: half of the 300
    expect(value).toContain('of `150.00 USD`');
  });
});

describe('budget amount hovers and key edits', () => {
  it('resolves bare numbers in the budget currency, only on the target', async () => {
    const lines = ['[Euro]', 'from = 2026-01-01', 'period = monthly', 'currency = EUR', 'Expense.Food.Groceries = 950 * 2', 'limit Trip = [600 USD] * 2 | -a exp.food -m desc:dinner'];
    const journal = Journal.create();
    const pipeline = DefaultTransactionPipeline.fromJournal(journal);
    await new JournalReaderAdapter(InputStreamJournalReader.fromString(JOURNAL.join('\n')), pipeline, pipeline).promisifyAndBegin();
    const definitions: BudgetDefinition[] = [];
    await new BudgetFileReader({ filePath: 'eur.budgets.ledg2', text: lines.join('\n') })
      .setOnBudget((d) => { definitions.push(d); return Ok; })
      .promisifyAndBegin();
    new BudgetProcessor(journal).processBudgets(definitions);

    const hoverAt = (line: number, character: number) => hoverBudget(lines, line, character, {
      journal,
      amountDisplayPolicy: new AmountDisplayPolicy(journal.currencyProvider),
      parseOptions: (base, text) => base.copy().withAccount(text.replace(/^-a (\S+).*$/, '$1')) as ReportPolicy,
      now: Date.parse('2026-11-16T00:00:00Z'),
      path: 'eur.budgets.ledg2',
    })?.contents.value;

    expect(hoverAt(4, 28)).toBe('Resolves to `1,900.00 EUR`');
    expect(hoverAt(5, 16)).toBe('Resolves to `1,200.00 USD`');
    // on the query options, nothing
    expect(hoverAt(5, 45)).toBeUndefined();
  });

  it('completes a key that already has its "=" without adding another', () => {
    const items = completeBudget('fr = 2024-01-01', 0, 2, SOURCE)!.items;
    expect(items.find(item => item.label === 'from')!.textEdit!.newText).toBe('from');
  });
});

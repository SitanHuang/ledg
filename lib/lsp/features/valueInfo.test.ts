import { describe, expect, it } from 'vitest';
import { Journal } from '../../core/data/journal.ts';
import { InputStreamJournalReader } from '../../core/parsing/journal/inputStreamJournalReader.ts';
import { JournalReaderAdapter } from '../../core/pipelines/adapters/journalReaderAdapter.ts';
import { DefaultTransactionPipeline } from '../../core/pipelines/transactionPipeline.ts';
import { AmountDisplayPolicy } from '../../render/amount.ts';
import { hoverValue } from './valueInfo.ts';

const PATH = 'memory://unknown';

async function load(lines: string[]): Promise<Journal> {
  const journal = Journal.create();
  const pipeline = DefaultTransactionPipeline.fromJournal(journal);
  await new JournalReaderAdapter(InputStreamJournalReader.fromString(lines.join('\n')), pipeline, pipeline).promisifyAndBegin();
  return journal;
}

async function hover(lines: string[], lineNumber: number, character: number) {
  const journal = await load(lines);
  const policy = new AmountDisplayPolicy(journal.currencyProvider);
  return hoverValue(lines, lineNumber, character, { journal, amountDisplayPolicy: policy, path: PATH })?.contents.value;
}

const BOOK = [
  '2024-01-01 open a',
  '2024-01-01 open b',
  '2024-01-02 deposit',
  '  \ta\tround([1.13213 USD] / 0.13, 2) + [1.32 USD]',
  '  \tb',
  '2024-01-03 thirds',
  '  \ta\t[1 USD] / 3 = [10.03 USD] + [1 USD] / 3',
  '  \tb',
  '2024-01-04 assert a = [10.03 USD] + [1 USD] / 3',
  '2024-01-05=2024-01-10 cleared later',
  '  \ta\t-1 USD',
  '  \tb',
  '2024-01-06 assert a = 5 USD',
  '2024-01-07 hold',
  '  ;virt:true',
  '  \ta\t-2 USD',
  '  \tb',
  '2024-01-11 assert [a] == [7.03 USD] + [1 USD] / 3',
];

describe('hoverValue', () => {
  it('resolves amount expressions', async () => {
    expect(await hover(BOOK, 3, 6)).toBe('Resolves to `10.03 USD`');
  });

  it('shows the exact value when the display rounds it', async () => {
    expect(await hover(BOOK, 6, 5)).toBe('Resolves to `0.33333 USD`\n\nExactly `1 / 3 USD`');
  });

  it('does not resolve plain amounts', async () => {
    expect(await hover(BOOK, 10, 5)).toBeUndefined();
  });

  it('shows a holding posting assertion with its balance', async () => {
    expect(await hover(BOOK, 6, 20)).toBe([
      '**Balance assertion holds**',
      'Expected `10.36333 USD`',
      'Real balance `10.36333 USD`',
    ].join('\n\n'));
  });

  it('shows a holding directive assertion', async () => {
    expect(await hover(BOOK, 8, 22)).toContain('**Balance assertion holds**');
  });

  it('shows a failing directive assertion, by view when the views differ', async () => {
    expect(await hover(BOOK, 12, 22)).toBe([
      '**Balance assertion fails**',
      'Expected `5.00 USD`',
      'Real balance by date `9.36333 USD`, difference `+4.36333 USD`',
      'Real balance by date2 `10.36333 USD`, difference `+5.36333 USD`',
    ].join('\n\n'));
  });

  it('shows how real and virtual postings add up', async () => {
    expect(await hover(BOOK, 17, 25)).toBe([
      '**Balance assertion holds**',
      'Expected `7.36333 USD`',
      'Total balance `7.36333 USD`',
      'Real `9.36333 USD`, virtual `-2.00 USD`, total `7.36333 USD`',
    ].join('\n\n'));
  });

  it('shows only the expected value without a compiled assertion at the line', async () => {
    const lines = [...BOOK];
    const journal = await load(lines);
    const policy = new AmountDisplayPolicy(journal.currencyProvider);
    const value = hoverValue(['2024-01-07 assert a = 3 USD'], 0, 22, { journal, amountDisplayPolicy: policy, path: PATH });
    expect(value?.contents.value).toBe('**Balance assertion**\n\nExpected `3.00 USD`');
  });

  it('ignores an assertion compiled from a line that has changed since', async () => {
    const journal = await load(BOOK);
    const policy = new AmountDisplayPolicy(journal.currencyProvider);
    const edited = [...BOOK];
    edited[6] = '2024-01-04 assert b = 3 USD';
    const value = hoverValue(edited, 6, 22, { journal, amountDisplayPolicy: policy, path: PATH });
    expect(value?.contents.value).toBe('**Balance assertion**\n\nExpected `3.00 USD`');
  });

  it('is empty outside amounts and for invalid expressions', async () => {
    expect(await hover(BOOK, 3, 4)).toBeUndefined();
    expect(await hover([...BOOK, '  \ta\t(1 +'], BOOK.length, 6)).toBeUndefined();
  });
});

import { describe, expect, it } from 'vitest';
import { Journal } from '../data/journal.ts';
import { InputStreamJournalReader } from '../parsing/journal/inputStreamJournalReader.ts';
import { JournalReaderAdapter } from '../pipelines/adapters/journalReaderAdapter.ts';
import { DefaultTransactionPipeline } from '../pipelines/transactionPipeline.ts';
import { Ok } from '../types.ts';
import { getErrorMessages } from '../utils/debugErrorTools.ts';

async function parseSrc(src: string[], journal?: Journal) {
  journal = journal ?? Journal.create();

  const journalReader = InputStreamJournalReader.fromString(src.join("\n"));
  const transactionPipeline = DefaultTransactionPipeline.fromJournal(journal);
  const journalReaderAdapter = new JournalReaderAdapter(journalReader, transactionPipeline, transactionPipeline);

  return await journalReaderAdapter.promisifyAndBegin();
}

async function errorOf(src: string[]): Promise<string> {
  const result = await parseSrc(src);
  expect(result).not.toBe(Ok);
  return getErrorMessages(result as Error);
}

const OPENING = [
  '2024-01-01 open a',
  '2024-01-01 open b',
  '2024-01-02 deposit',
  '  \ta\t10 USD',
  '  \tb',
];

const CLOSING = [
  '2024-01-10 close a',
  '  \ta\t-10 USD',
  '  \tb',
];

describe.sequential('Integration: balance assertions and account events by posting date', () => {
  it('counts a posting dated before a close even when its transaction is dated after it', async () => {
    const message = await errorOf([
      ...OPENING,
      ...CLOSING,
      '2024-01-20 dated after the close',
      '  \ta\t5 USD',
      '  ; 2024-01-05=2024-01-05',
      '  \tb',
    ]);

    expect(message).toMatch(/Account "a" cannot be closed due to non-strictly-zero balance of \[5 \/ 1 USD; 5 \/ 1 USD\]/);
  });

  it('rejects a posting dated after a close even when its transaction is dated before it', async () => {
    const message = await errorOf([
      ...OPENING,
      ...CLOSING,
      '2024-01-03 dated before the close',
      '  \ta\t5 USD',
      '  ; 2024-01-20=2024-01-20',
      '  \tb',
    ]);

    expect(message).toMatch(/Account "a" is closed/);
  });

  it('accepts a posting dated after an open even when its transaction is dated before it', async () => {
    expect(await parseSrc([
      '2024-01-01 open b',
      '2024-01-15 open a',
      '2024-01-01 dated before the open',
      '  \ta\t5 USD',
      '  ; 2024-02-01=2024-02-01',
      '  \tb',
    ])).toBe(Ok);
  });

  it('lets the closing transaction and earlier same-instant postings zero the account', async () => {
    expect(await parseSrc([
      ...OPENING,
      '2024-01-10 same instant, read before the close',
      '  \ta\t-4 USD',
      '  \tb',
      '2024-01-10 close a',
      '  \ta\t-6 USD',
      '  \tb',
    ])).toBe(Ok);
  });

  it('retraces the last postings of a failed assertion', async () => {
    const message = await errorOf([
      ...OPENING,
      '2024-01-05 Groceries',
      '  \ta\t-3 USD',
      '  \tb',
      '2024-01-06 Payroll',
      '  Own description\ta\t1 USD',
      '  \tb',
      '2024-01-10 close a',
    ]);

    expect(message).toContain('Last postings by date and date2:');
    expect(message).toMatch(/2024-01-02 +deposit +10(\.0+)? USD +10(\.0+)? USD/);
    expect(message).toMatch(/2024-01-05 +Groceries +-3(\.0+)? USD +7(\.0+)? USD/);
    expect(message).toMatch(/2024-01-06 +Own description +1(\.0+)? USD +8(\.0+)? USD/);
  });
});

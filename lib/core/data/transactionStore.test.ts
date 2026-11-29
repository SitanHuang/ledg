import { describe, expect, it } from 'vitest';
import { InputStreamJournalReader } from '../parsing/journal/inputStreamJournalReader.ts';
import { JournalReaderAdapter } from '../pipelines/adapters/journalReaderAdapter.ts';
import { DefaultTransactionPipeline } from '../pipelines/transactionPipeline.ts';
import { Ok } from '../types.ts';
import { Journal } from './journal.ts';

async function load(lines: string[]): Promise<Journal> {
  const journal = Journal.create();
  const pipeline = DefaultTransactionPipeline.fromJournal(journal);
  const result = await new JournalReaderAdapter(InputStreamJournalReader.fromString(lines.join('\n')), pipeline, pipeline).promisifyAndBegin();
  if (result !== Ok) throw result;
  return journal;
}

describe('DefaultTransactionStore', () => {
  it('reports the earliest and latest dates, auxiliary dates included', async () => {
    const journal = await load([
      '2024-01-01 open Asset.Cash',
      '2024-01-01 open Expense.Food',
      '2024-03-01=2024-04-15 lunch',
      '  \tExpense.Food\t5 USD',
      '  \tAsset.Cash',
      '2024-02-01 dinner',
      '  \tExpense.Food\t7 USD',
      '  \tAsset.Cash',
    ]);
    expect(journal.transactionStore.getDataRangeExtremes()).toEqual([Date.parse('2024-01-01Z'), Date.parse('2024-04-15Z')]);
  });

  it('reports zeros for an empty journal', async () => {
    expect((await load([])).transactionStore.getDataRangeExtremes()).toEqual([0, 0]);
  });
});

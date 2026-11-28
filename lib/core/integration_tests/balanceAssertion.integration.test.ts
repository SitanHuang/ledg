import { describe, expect, it } from 'vitest';
import { Journal } from '../data/journal.ts';
import { InputStreamJournalReader } from '../parsing/journal/inputStreamJournalReader.ts';
import { JournalReaderAdapter } from '../pipelines/adapters/journalReaderAdapter.ts';
import { DefaultTransactionPipeline } from '../pipelines/transactionPipeline.ts';
import { Ok } from '../types.ts';
import { serializeTransaction } from '../serialize/transaction.ts';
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

    expect(message).toContain('Account "a" cannot be closed: its real balance is 5 USD, not zero.');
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

    expect(message).toContain('Last real postings by date and date2:');
    expect(message).toMatch(/2024-01-02 +deposit +\+10 USD +10 USD\n/);
    expect(message).toMatch(/2024-01-05 +Groceries +-3 USD +7 USD\n/);
    expect(message).toMatch(/2024-01-06 +Own description +\+1 USD +8 USD/);
  });

  describe('posting assertions', () => {
    it('checks the balance after the posting', async () => {
      expect(await parseSrc([
        ...OPENING.slice(0, 3),
        '  \ta\t10 USD = 10 USD',
        '  \tb',
      ])).toBe(Ok);

      const message = await errorOf([
        ...OPENING.slice(0, 3),
        '  \ta\t10 USD = 9 USD',
        '  \tb',
      ]);
      expect(message).toContain('Balance assertion for "a" failed: expected 9 USD, but the real balance is 10 USD (difference +1 USD).');
      // located at the posting line
      expect(message).toMatch(/\(Line 3\)\n\s*\ta\t10 USD = 9 USD/);
    });

    it('counts the postings of its own transaction up to and including itself', async () => {
      expect(await parseSrc([
        ...OPENING,
        '2024-01-05 two postings',
        '  \ta\t1 USD = 11 USD',
        '  \ta\t2 USD = 13 USD',
        '  \tb',
      ])).toBe(Ok);

      expect(await errorOf([
        ...OPENING,
        '2024-01-05 two postings',
        '  \ta\t1 USD = 13 USD',
        '  \ta\t2 USD',
        '  \tb',
      ])).toMatch(/expected 13 USD, but the real balance is 11/);
    });

    it('breaks ties at the same instant by read order', async () => {
      const src = [
        ...OPENING,
        '2024-01-05 read first',
        '  \ta\t1 USD',
        '  \tb',
        '2024-01-05 asserting',
        '  \ta\t1 USD = 12 USD',
        '  \tb',
        '2024-01-05 read after',
        '  \ta\t1 USD',
        '  \tb',
      ];
      expect(await parseSrc(src)).toBe(Ok);
    });

    it('moves with posting date overrides', async () => {
      const src = (expected: string) => [
        ...OPENING,
        '2024-01-03 dated earlier than its posting',
        '  \ta\t5 USD = ' + expected,
        '  ; 2024-01-20=2024-01-20',
        '  \tb',
        '2024-01-10 in between',
        '  \ta\t1 USD',
        '  \tb',
      ];
      expect(await parseSrc(src('16 USD'))).toBe(Ok);
      expect(await errorOf(src('15 USD'))).toMatch(/expected 15 USD, but the real balance is 16/);
    });

    it('checks both views, and retraces only the failing one', async () => {
      const message = await errorOf([
        ...OPENING,
        '2024-01-05=2024-01-15 cleared later',
        '  \ta\t-10 USD = 0',
        '  \tb',
        '2024-01-10 in between',
        '  \ta\t1 USD',
        '  \tb',
      ]);

      expect(message).toContain('but the real balance is 1 USD by date2 (difference +1 USD).');
      expect(message).not.toContain('Last real postings by date:');
      expect(message).toContain('Last real postings by date2:');
    });

    it('compares every currency exactly', async () => {
      const src = (expected: string) => [
        ...OPENING,
        '2024-01-05 euros',
        '  \ta\t[1 EUR] / 3',
        '  \tb',
        '2024-01-06 more euros',
        '  \ta\t[2 EUR] / 3 = ' + expected,
        '  \tb',
      ];
      expect(await parseSrc(src('[10 USD] + [1 EUR]'))).toBe(Ok);
      expect(await errorOf(src('10 USD'))).toContain('(difference +1 EUR)');
      expect(await errorOf(src('[10 USD] + [0.9999999999 EUR]'))).toMatch(/Balance assertion for "a" failed/);
    });

    it('auto-balances an empty amount before asserting', async () => {
      const src = (expected: string) => [
        ...OPENING,
        '2024-01-05 auto-balanced',
        '  \tb\t-3 USD',
        '  \ta\t= ' + expected,
      ];
      expect(await parseSrc(src('13 USD'))).toBe(Ok);
      expect(await errorOf(src('7 USD'))).toMatch(/expected 7 USD, but the real balance is 13/);
    });

    it('reports invalid assertion expressions', async () => {
      expect(await errorOf([
        ...OPENING.slice(0, 3),
        '  \ta\t10 USD = (',
        '  \tb',
      ])).not.toMatch(/Balance assertion for/);

      expect(await errorOf([
        ...OPENING.slice(0, 3),
        '  \ta\t10 USD = 1 = 2',
        '  \tb',
      ])).toMatch(/Multiple balance assertions/);
    });

    it('serializes assertions', async () => {
      const journal = Journal.create();
      expect(await parseSrc([
        ...OPENING.slice(0, 2),
        '2024-01-02 deposit #aaaaaaaa',
        '  \ta\t[20 USD] / 2 = [10 USD]',
        '  \tb\t= -10 USD',
        '2024-01-03 euros #bbbbbbbb',
        '  \ta\t1 EUR = [10 USD] + [1 EUR]',
        '  \tb',
      ], journal)).toBe(Ok);

      const store = journal.transactionStore;
      const deposit = store.getTransactionById('aaaaaaaa')!;
      const euros = store.getTransactionById('bbbbbbbb')!;

      expect(serializeTransaction(deposit, { lineDelimiter: '\n', useSourceText: true }))
        .toBe('2024-01-02 deposit #aaaaaaaa\n  \ta\t[20 USD] / 2 = [10 USD]\n  \tb\t= -10 USD\n\n');

      expect(serializeTransaction(deposit, { lineDelimiter: '\n', useSourceText: false }))
        .toBe('2024-01-02 deposit #aaaaaaaa\n  \ta\t10 USD = 10 USD\n  \tb\t-10 USD = -10 USD\n\n');

      // hledger and Ledger count virtual postings in every assertion
      const ledger = serializeTransaction(deposit, { lineDelimiter: '\n', ledgerCompatible: true });
      expect(ledger).toMatch(/ {2}a +10 USD\n {2}; ledg balance assertion: = 10 USD\n/);

      // nor can they assert several commodities on one posting
      const ledgerEuros = serializeTransaction(euros, { lineDelimiter: '\n', ledgerCompatible: true });
      expect(ledgerEuros).toMatch(/ {2}a +1 EUR\n {2}; ledg balance assertion: = 10 USD, 1 EUR\n/);
    });

    it('serializes total assertions', async () => {
      const journal = Journal.create();
      expect(await parseSrc([
        ...OPENING.slice(0, 2),
        '2024-01-02 deposit #aaaaaaaa',
        '  \ta\t10 USD == 10 USD',
        '  \tb\t== -10 USD',
      ], journal)).toBe(Ok);

      const deposit = journal.transactionStore.getTransactionById('aaaaaaaa')!;
      expect(serializeTransaction(deposit, { lineDelimiter: '\n', useSourceText: true }))
        .toBe('2024-01-02 deposit #aaaaaaaa\n  \ta\t10 USD == 10 USD\n  \tb\t== -10 USD\n\n');
      expect(serializeTransaction(deposit, { lineDelimiter: '\n', ledgerCompatible: true }))
        .toMatch(/ {2}a +10 USD == 10 USD\n/);
    });
  });

  describe('assert directives', () => {
    it('checks the balance at the directive', async () => {
      expect(await parseSrc([...OPENING, '2024-01-03 assert a = 10 USD'])).toBe(Ok);
      expect(await parseSrc([...OPENING, '2024-01-03 assert a = [20 USD] / 2'])).toBe(Ok);

      const message = await errorOf([...OPENING, '2024-01-03 assert a = 9 USD']);
      expect(message).toMatch(/\(Line 5\)\n2024-01-03 assert a = 9 USD\n/);
      expect(message).toContain('Balance assertion for "a" failed: expected 9 USD, but the real balance is 10 USD (difference +1 USD).');
    });

    it('breaks ties at the same instant by read order', async () => {
      expect(await parseSrc([...OPENING, '2024-01-02 assert a = 10 USD'])).toBe(Ok);
      expect(await parseSrc(['2024-01-02 assert a = 0', ...OPENING])).toBe(Ok);
      expect(await errorOf(['2024-01-02 assert a = 10 USD', ...OPENING])).toContain('but the real balance is 0');
    });

    it('checks the date view at date and the date2 view at date2', async () => {
      const src = (header: string) => [
        ...OPENING,
        '2024-01-05=2024-01-15 cleared later',
        '  \ta\t-10 USD',
        '  \tb',
        header,
      ];

      expect(await parseSrc(src('2024-01-10=2024-01-20 assert a = 0'))).toBe(Ok);
      expect(await errorOf(src('2024-01-10 assert a = 0'))).toContain('but the real balance is 10 USD by date2 (difference +10 USD).');
    });

    it('compares every currency', async () => {
      const src = (amount: string) => [
        ...OPENING,
        '2024-01-05 euros',
        '  \ta\t1 EUR',
        '  \tb',
        '2024-01-06 assert a = ' + amount,
      ];
      expect(await parseSrc(src('[10 USD] + [1 EUR]'))).toBe(Ok);
      expect(await errorOf(src('10 USD'))).toContain('(difference +1 EUR)');
    });

    it.each([
      ['2024-01-03 assert zzz = 0', /Account "zzz" was never opened/],
      ['2024-01-03 assert a', /require "=" or "==" before the expected balance/],
      ['2024-01-03 assert a 10 USD', /require "=" or "==" before the expected balance/],
      ['2024-01-03 assert = 10 USD', /require an account/],
      ['2024-01-03 assert a [=] 10 USD', /Unknown balance assertion operator "\[=\]"/],
      ['2024-01-03 assert a = (', /Balance assertion|parse|expect|Unexpected/i],
      ['2024-01-03 ! assert a = 0', /cannot be pending/],
      ['2024-01-03 ! open c', /cannot be pending/],
    ])('rejects %j', async (line, message) => {
      expect(await errorOf([...OPENING, line])).toMatch(message);
    });

    it('rejects postings under the directive', async () => {
      expect(await errorOf([
        ...OPENING,
        '2024-01-03 assert a = 10 USD',
        '  \ta\t1 USD',
        '  \tb',
      ])).toMatch(/cannot have postings/);
    });

    it('serializes the directive', async () => {
      const journal = Journal.create();
      expect(await parseSrc([
        ...OPENING,
        '2024-01-03=2024-01-04 assert a = [20 USD] / 2 #cccccccc',
        '2024-01-03 assert a = [10 USD] + [0 EUR] #dddddddd',
      ], journal)).toBe(Ok);

      const directive = journal.transactionStore.getTransactionById('cccccccc')!;
      expect(directive.balanceAssertion?.account).toBe('a');

      expect(serializeTransaction(directive, { lineDelimiter: '\n', useSourceText: true }))
        .toBe('2024-01-03=2024-01-04 assert a = [20 USD] / 2 #cccccccc\n\n');
      expect(serializeTransaction(directive, { lineDelimiter: '\n', useSourceText: false }))
        .toBe('2024-01-03=2024-01-04 assert a = 10 USD #cccccccc\n\n');
      expect(serializeTransaction(directive, { lineDelimiter: '\n', ledgerCompatible: true }))
        .toMatch(/\n {2}; ledg balance assertion: a = 10 USD\n/);
    });

    it('serializes virtual and total directives', async () => {
      const journal = Journal.create();
      expect(await parseSrc([
        ...OPENING,
        '2024-01-03 assert [a] = 0 #cccccccc',
        '2024-01-03 assert a == 10 USD #dddddddd',
      ], journal)).toBe(Ok);

      const store = journal.transactionStore;
      const virtual = store.getTransactionById('cccccccc')!;
      const total = store.getTransactionById('dddddddd')!;

      expect(serializeTransaction(virtual, { lineDelimiter: '\n', useSourceText: true }))
        .toBe('2024-01-03 assert [a] = 0 #cccccccc\n\n');
      expect(serializeTransaction(total, { lineDelimiter: '\n', useSourceText: true }))
        .toBe('2024-01-03 assert a == 10 USD #dddddddd\n\n');
      expect(serializeTransaction(virtual, { lineDelimiter: '\n', ledgerCompatible: true }))
        .toMatch(/\n {2}; ledg balance assertion: \[a\] = 0\n/);
      expect(serializeTransaction(total, { lineDelimiter: '\n', ledgerCompatible: true }))
        .toMatch(/\n {2}a {2}0 == 10 USD\n/);
    });
  });

  describe('real, virtual and total balances', () => {
    // a holds 10 USD in real postings and -4 USD in virtual ones
    const HOLD = [
      ...OPENING,
      '2024-01-01 open c',
      '2024-01-03 Minimum balance',
      '  ;virt:true',
      '  \ta\t-4 USD',
      '  \tc',
    ];

    it('asserts the balance of the posting\'s kind with "="', async () => {
      expect(await parseSrc([
        ...HOLD,
        '2024-01-04 more',
        '  \ta\t1 USD = 11 USD',
        '  \tb',
        '2024-01-05 more hold',
        '  ;virt:true',
        '  \ta\t-1 USD = -5 USD',
        '  \tc',
        '2024-01-06 more',
        '  \ta\t1 USD',
        '  \t[a]\t-1 USD = -6 USD',
        '  \t[c]\t1 USD',
        '  \tb',
      ])).toBe(Ok);
    });

    it('asserts the total of both with "=="', async () => {
      expect(await parseSrc([
        ...HOLD,
        '2024-01-04 more',
        '  \ta\t1 USD == 7 USD',
        '  \tb',
        '2024-01-05 more hold',
        '  ;virt:true',
        '  \ta\t-1 USD == 6 USD',
        '  \tc',
      ])).toBe(Ok);
    });

    it('asserts the virtual balance of a bracketed account in directives', async () => {
      expect(await parseSrc([...HOLD, '2024-01-04 assert a = 10 USD'])).toBe(Ok);
      expect(await parseSrc([...HOLD, '2024-01-04 assert [a] = -4 USD'])).toBe(Ok);
      expect(await parseSrc([...HOLD, '2024-01-04 assert a == 6 USD'])).toBe(Ok);
      expect(await parseSrc([...HOLD, '2024-01-04 assert [a] == 6 USD'])).toBe(Ok);
      expect(await parseSrc([...HOLD, '2024-01-04 assert [c] = 4 USD'])).toBe(Ok);
      expect(await parseSrc([...HOLD, '2024-01-04 assert c = 0'])).toBe(Ok);
    });

    it('names the layer, shows how the layers add up, and retraces only its postings', async () => {
      const message = await errorOf([...HOLD, '2024-01-04 assert a == 10 USD']);
      expect(message).toContain('expected 10 USD, but the total balance is 6 USD (difference -4 USD).\n' +
        'Real postings sum to 10 USD and virtual postings to -4 USD, a total of 6 USD.\n' +
        'Last postings by date and date2:\n');
      expect(message).toMatch(/Minimum balance +-4 USD +6 USD/);

      const virtual = await errorOf([...HOLD, '2024-01-04 assert [a] = 0']);
      expect(virtual).toContain('but the virtual balance is -4 USD');
      expect(virtual).toContain('Last virtual postings by date and date2:\n');
      expect(virtual).not.toContain('deposit');

      const real = await errorOf([...OPENING, '2024-01-04 assert a = 9 USD']);
      expect(real).not.toContain('virtual postings');
    });

    it('shows amounts exactly', async () => {
      const message = await errorOf([...OPENING, '2024-01-04 assert a = [10 USD] - [1 USD] / 2000000']);
      expect(message).toContain('(difference +0.0000005 USD)');
      expect(await errorOf([...OPENING, '2024-01-04 assert a = [10 USD] - [1 USD] / 3']))
        .toContain('(difference 1 / 3 USD)');
    });

    it('closes only accounts with no real and no virtual balance', async () => {
      const closing = [
        '2024-01-10 close a',
        '  \ta\t-10 USD',
        '  \tb',
      ];
      expect(await errorOf([...HOLD, ...closing]))
        .toContain('Account "a" cannot be closed: its virtual balance is -4 USD, not zero.');

      expect(await parseSrc([
        ...HOLD, ...closing,
        '  \t[a]\t4 USD',
        '  \t[c]\t-4 USD',
      ])).toBe(Ok);
    });
  });
});

import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it } from 'vitest';

const ENTRY = fileURLToPath(new URL('./entry.js', import.meta.url));
const BASE = '2024-01-01 open Asset.Cash\n2024-01-01 open Income\n';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ledg-cli-'));
});

function write(name: string, text: string) {
  mkdirSync(join(dir, name, '..'), { recursive: true });
  writeFileSync(join(dir, name), text);
}

function ledg(args: string[], opts: { input?: string, cwd?: string } = {}) {
  const env = { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' };
  const result = spawnSync(process.execPath, [ENTRY, ...args], { cwd: opts.cwd ?? dir, env, input: opts.input ?? '', encoding: 'utf8' });
  return { out: result.stdout, err: result.stderr, status: result.status };
}

function sale(header = '2024-01-02 Sale', amount = '10', metadata?: string) {
  return BASE + `${header} #abcdefgh\n` + (metadata ? `  ; ${metadata}\n` : '') + `  \tAsset.Cash\t${amount}\n  \tIncome\n`;
}

describe('add', () => {
  it('writes bare amounts in the book\'s default currency', () => {
    write('books/main', BASE);
    write('books/.ledg2rc', 'default-currency = EUR\n');
    write('work/.ledg2rc', `[add]\nfile = ${join(dir, 'books/main')}\n`);
    ledg(['add', '--no-config=false', '--resolve', '--date', '2024-01-02', 'Sale', 'Asset.Cash', '10', 'Income'], { input: 'y\n', cwd: join(dir, 'work') });
    expect(readFileSync(join(dir, 'books/main'), 'utf8')).toContain('10 EUR');
  });

  it('keeps an expression starting with "-(" as an amount', () => {
    write('j', BASE);
    ledg(['add', '--file', 'j', '--no-config', '--pending', '--date', '2024-01-02', 'Sale', 'Asset.Cash', '-([10 USD] * 2)', 'Income'], { input: 'y\n' });
    expect(ledg(['reg', '--file', 'j', '--no-config', '--pending']).out).toContain('-20.00 USD');
  });

  it('checks the description without its leading spaces', () => {
    write('j', BASE);
    const result = ledg(['add', '--file', 'j', '--no-config', '--date', '2024-01-02', ' ! paid', 'Asset.Cash', '10', 'Income'], { input: 'y\n' });
    expect(result.err).toContain('cannot start with "! "');
    expect(readFileSync(join(dir, 'j'), 'utf8')).toBe(BASE);
  });

  it('rejects a description with a line break', () => {
    write('j', BASE);
    const result = ledg(['add', '--file', 'j', '--no-config', '--date', '2024-01-02', 'Station\nCafe', 'Asset.Cash', '10', 'Income'], { input: 'y\n' });
    expect(result.err).toContain('cannot contain a line break');
    expect(readFileSync(join(dir, 'j'), 'utf8')).toBe(BASE);
  });

  it('accepts a description starting with "* "', () => {
    write('j', BASE);
    const result = ledg(['add', '--file', 'j', '--no-config', '--date', '2024-01-02', '* bonus', 'Asset.Cash', '10', 'Income'], { input: 'y\n' });
    expect(result.out).toContain('Entry added.');
    expect(ledg(['print', '--file', 'j', '--no-config']).out).toContain('2024-01-02 * bonus');
  });

  it('keeps tags as written', () => {
    write('j', sale('2024-01-02 Sale', '10', 'tags:"food"'));
    ledg(['add', '--file', 'j', '--no-config', '--date', '2024-01-03', '--modifier', 'tags:"food"', 'Lunch', 'Asset.Cash', '1', 'Income'], { input: 'y\n' });
    expect(ledg(['tags', '--file', 'j', '--no-config']).out).toMatch(/food\s+2/);
  });

  it('keeps piped answers for later prompts', () => {
    write('j', BASE + '2024-01-01 open Asset.Card\n');
    const result = ledg(['add', '--file', 'j', '--no-config', '--date', '2024-01-02', 'Sale', 'Asset.*', '10', 'Income'], { input: '1\ny\n' });
    expect(result.out).toContain('Entry added.');
    expect(ledg(['reg', '--file', 'j', '--no-config']).out).toContain('Asset.Card');
  });

  it('fails when the input ends before an answer', () => {
    write('j', BASE);
    const result = ledg(['add', '--file', 'j', '--no-config', '--date', '2024-01-02', 'Sale', 'Asset.Cash', '10', 'Income']);
    expect(result.status).toBe(1);
    expect(result.err).toContain('The input ended before an answer was given.');
  });
});

describe('print round trips', () => {
  function roundTrip(text: string) {
    write('j', text);
    write('copy', ledg(['print', '--file', 'j', '--no-config']).out);
  }

  it('writes the time when the description starts with one', () => {
    roundTrip(sale('2024-01-02 00:00:00 12:34:56 train'));
    for (const f of ['j', 'copy']) {
      expect(ledg(['reg', '--file', f, '--no-config', '-t', '2024-01-02 01:00']).out).toContain('+10.00');
    }
  });

  it('keeps a transaction\'s explicit "pending: false"', () => {
    roundTrip(sale('2024-01-02 Sale', '10', 'pending:false'));
    expect(readFileSync(join(dir, 'copy'), 'utf8')).toContain('pending:false');
  });

  it('writes an event with a line break as metadata', () => {
    roundTrip('2024-01-02 Holiday #abcdefgh\n  ; event:"School\\nHoliday"\n');
    expect(ledg(['print', '--file', 'copy', '--no-config']).out).toContain('event:"School\\nHoliday"');
  });

  it('reads "!" at the end of a header as pending', () => {
    roundTrip(BASE + '2024-01-02 !\n  \tAsset.Cash\t10 USD\n  \tIncome\n');
    for (const f of ['j', 'copy']) {
      expect(ledg(['reg', '--file', f, '--no-config', '--pending']).out).toContain('+10.00 USD');
    }
  });
});

describe('journal files', () => {
  it('includes files from a directory named like a pattern', () => {
    write('d[1]/inc', sale());
    write('d[1]/j', 'include inc\n');
    write('d1/inc', '2024-01-01 open Other\n');
    write('e{a,b}/inc', sale());
    write('e{a,b}/j', 'include inc\n');
    write('ea/inc', '2024-01-01 open Other\n');
    for (const f of ['d[1]/j', 'e{a,b}/j']) {
      expect(ledg(['accounts', '--file', f, '--no-config', '--names']).out.trim().split('\n')).toEqual(['Asset.Cash', 'Income']);
    }
  });

  it('checks an assertion after ")" in an account name', () => {
    write('j', BASE + '2024-01-01 open a)\n2024-01-02 x\n  \ta)\t1 USD = 5 USD\n  \tIncome\n');
    expect(ledg(['accounts', '--file', 'j', '--no-config']).err).toContain('5 USD');
  });

  it('shows the sign of an unresolved balance', () => {
    write('j', BASE + '2024-01-02 x\n  \tAsset.Cash\t-1 USD\n  \tIncome\t0\n');
    expect(ledg(['accounts', '--file', 'j', '--no-config']).err).toContain('Unresolved balance of: -1');
  });
});

describe('query options', () => {
  it('finds --no-config after an empty argument', () => {
    write('prefs/j', sale());
    write('prefs/.ledg2rc', '[register]\ninvert = true\n');
    const result = ledg(['reg', '--file', 'prefs/j', '--date-format', '', '--no-config', '-a', 'Asset.Cash']);
    expect(result.out).toContain('+10.00');
  });

  it('counts tags of postings that pass --cleared', () => {
    write('j', BASE + '2024-01-02 Deposit\n  ; tags: "fund"\n  \tAsset.Cash\t10 USD\n  ; !\n  \tIncome\n');
    expect(ledg(['tags', '--file', 'j', '--no-config', '--cleared', '-a', 'Asset']).out).not.toContain('fund');
    expect(ledg(['tags', '--file', 'j', '--no-config', '--cleared', '-a', 'Income']).out).toContain('fund');
  });

  it('passes a second "--" to git', () => {
    write('j', BASE);
    spawnSync('git', ['init', '-q'], { cwd: dir });
    expect(ledg(['git', '--file', 'j', '--no-config', 'ls-files', '--', '--sample']).status).toBe(0);
  });
});

describe('budget files', () => {
  const HEADER = '[B]\nfrom = 2024-01-01\nto = 2024-02-01\ncurrency = USD\n';

  function budget(text: string, journal = sale('2024-01-02 Sale', '10 USD')) {
    write('j', journal);
    write('b.budgets.ledg2', HEADER + text);
    return ledg(['budget', '--file', 'j', '--no-config', '--budgets', 'b.budgets.ledg2', '--all', '--simple']);
  }

  it('reads --budgets relative to a directory named like a pattern', () => {
    write('books[1]/j', BASE);
    write('books[1]/b.budgets.ledg2', HEADER + 'Asset.Cash = 50\n');
    write('books1/b.budgets.ledg2', HEADER + 'Asset.Cash = 900\n');
    const result = ledg(['budget', '--file', 'j', '--no-config', '--budgets', 'b.budgets.ledg2', '--all', '--simple'], { cwd: join(dir, 'books[1]') });
    expect(result.out).toContain('50.00 USD');
    expect(result.out).not.toContain('900');
  });

  it('adds bare numbers to amounts in the budget currency before rounding', () => {
    expect(budget('Asset.Cash = round([0.49] + [0.49 USD])\n').out).toContain('1.00 USD');
  });

  it('rejects a tracker target in more than one currency', () => {
    let result = budget('track X = -a Asset\nlimit Y = {X} - [1 EUR] + [0 USD] | -a Asset\n');
    expect(result.err).toContain('"{X} - [1 EUR] + [0 USD]" has more than one currency');
    // The sums cancel out when each is replaced by one unit
    result = budget('track D = -a Asset\nlimit E = [20 EUR] | -a Income\nlimit N = {D} - [1 USD] + {E} - [1 EUR] | -a Asset\n');
    expect(result.err).toContain('"{D} - [1 USD] + {E} - [1 EUR]" has more than one currency');
  });

  it('reads a target and options quoted separately', () => {
    expect(budget('limit Lunch = "20" | -a "Asset.Cash"\n').out).toMatch(/Lunch.*20\.00 USD/);
  });
});

describe('balances of closed accounts', () => {
  const CLOSED = [
    '2024-01-01 open Asset', '2024-01-01 open Equity',
    '2024-01-02 Deposit', '  \tAsset\t10 EUR', '  \tEquity',
    '2024-01-03 close Asset', '  \tAsset\t-10 EUR', '  \tEquity',
    'P 2024-01-01 EUR 1 USD', 'P 2024-01-03 EUR 2 USD', '',
  ].join('\n');

  /** A balance sheet's cells, by the name of each row. */
  function rows(journal: string, from: string, ...args: string[]) {
    write('j', journal);
    const result = ledg(['bs', '--file', 'j', '--no-config', '-f', from, '-t', '2024-04-01', '--monthly', ...args]);
    expect(result.status).toBe(0);
    const out = result.out;
    expect(out).toContain('Net');
    return new Map(out.split('\n').map(line => line.trim().split(/\s{2,}/)).map(cells => [cells[0], cells.slice(1)]));
  }

  it('keeps a balance left by valuation at posting dates, whether the report starts before or after the close', () => {
    // At posting dates, 10 EUR went in as 10 USD and out as 20 USD
    for (const from of ['2024-01-02', '2024-02-02']) {
      const table = rows(CLOSED, from, '-c', 'USD', '--vs=txnDate');
      expect(table.get('Asset')?.at(-1)).toBe('-10.00 USD');
      expect(table.get('Net')?.at(-1)).toBe('-10.00 USD');
    }
  });

  it('hides a closed account with nothing left', () => {
    expect(rows(CLOSED, '2024-02-02').has('Asset')).toBe(false);
    expect(rows(CLOSED, '2024-02-02', '-c', 'USD', '--vs=eop').has('Asset')).toBe(false);
  });

  it('hides a closed account whose starting balance is zero once valued', () => {
    const journal = [
      '2024-01-01 open Asset', '2024-01-01 open Equity', 'P 2024-01-01 EUR 2 USD',
      '2024-01-02 Selected deposit', '  \tAsset\t10 EUR', '  \tEquity',
      '2024-01-03 Selected withdrawal', '  \tAsset\t-20 USD', '  \tEquity',
      '2024-01-04 Reverse deposit', '  \tAsset\t-10 EUR', '  \tEquity',
      '2024-01-05 close Asset', '  \tAsset\t20 USD', '  \tEquity', '',
    ].join('\n');
    expect(rows(journal, '2024-02-01', '-m', 'desc:Selected', '-c', 'USD', '--vs=eop').has('Asset')).toBe(false);
  });
});

describe('cumulative budgets with --to', () => {
  it('keeps account budgets as written', () => {
    write('b.budgets.ledg2', '[B]\nfrom = 2024-01-01\nto = 2024-02-01\ncurrency = USD\noptions = --cumulative\nExpense.Food = 310\nExpense.Other = 31\n');
    write('j', '2024-01-01 open Expense.Food\n2024-01-01 open Expense.Other\n2024-01-01 open Asset\n2024-01-02 Lunch\n  \tExpense.Food\t10 USD\n  \tAsset\n');
    const out = ledg(['budget', '--file', 'j', '--no-config', '--budgets', 'b.budgets.ledg2', '--all', '--simple', '--to', '2024-01-11']).out;
    expect(out).toMatch(/Food\s+10\.00 USD\s+310\.00 USD/);
    expect(out).toMatch(/Other\s+0\s+31\.00 USD/);
    // Nothing was scaled, and so the title shows no factor
    expect(out).not.toContain('scaled');
  });
});

describe('posting dates', () => {
  it('shows a refund at its posting date under --date2', () => {
    write('j', [
      '2026-11-01 open Expense', '2026-11-01 open Card',
      '2026-11-27 Shopping', '  \tExpense\t100', '  \tCard\t-100',
      '  Refund\tExpense\t-20', '  ; 2026-12-07', '  Refund\tCard\t20', '  ; 2026-12-07',
      '2026-11-27 assert Card = -100', '2026-12-07 assert Card = -80', '',
    ].join('\n'));
    expect(ledg(['accounts', '--file', 'j', '--no-config']).err).toBe('');
    expect(ledg(['reg', '--file', 'j', '--no-config', '--date2', '-a', 'Card']).out).toMatch(/2026-12-07\s+Refund/);
  });
});

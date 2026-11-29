import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Readable } from 'node:stream';
import { beforeAll, describe, expect, it } from 'vitest';
import { BudgetDefinition } from '../../budget/budget.ts';
import { Ok } from '../../types.ts';
import { getErrorMessages } from '../../utils/debugErrorTools.ts';
import { InputStreamJournalReaderParseError, InputStreamSourceDescriptor } from '../journal/inputStreamJournalReader.ts';
import { BudgetFileReader, isBudgetFile } from './budgetFileReader.ts';

const DIR = resolve('~testout/BudgetFileReader');

async function read(options: ConstructorParameters<typeof BudgetFileReader>[0]) {
  const definitions: BudgetDefinition[] = [];
  const result = await new BudgetFileReader(options)
    .setOnBudget((definition) => { definitions.push(definition); return Ok; })
    .promisifyAndBegin();
  return { definitions, result };
}

const readText = (text: string) => read({ filePath: 'test.budgets.ledg2', text });

/** Each budget as [name, section line, [key, value, line]…]. */
function summary(definitions: BudgetDefinition[]) {
  const line = (source: unknown) => (source as InputStreamSourceDescriptor).lineStart;
  return definitions.map(d => [d.name, line(d.source), d.entries.map(e => [e.key, e.value, line(e.source)])]);
}

describe('isBudgetFile', () => {
  it.each([
    ['home.budgets.ledg2', true],
    ['/books/2026/Home.BUDGETS.Ledg2', true],
    ['.budgets.ledg2', true],
    ['home.budget.ledg2', false],
    ['budgets.ledg2', false],
    ['home.ledg2', false],
    ['home.budgets.ledg2.bak', false],
  ])('%j: %s', (path, expected) => {
    expect(isBudgetFile(path)).toBe(expected);
  });
});

describe('BudgetFileReader', () => {
  beforeAll(() => {
    mkdirSync(DIR, { recursive: true });
    writeFileSync(resolve(DIR, 'disk.budgets.ledg2'), '[On disk]\nfrom = 2026-01-01\n');
  });

  it('passes each budget with its lines, as written, at their line numbers', async () => {
    const { definitions, result } = await readText([
      '; household budgets',
      '',
      '[Monthly]',
      'period = monthly   ; resets on the 1st',
      '  Expense.Food  =  300',
      '',
      '[ Summer trip ]',
      'goal   Save  up = 1000 | -a ast.sav',
    ].join('\n'));

    expect(result).toBe(Ok);
    expect(summary(definitions)).toEqual([
      ['Monthly', 2, [['period', 'monthly', 3], ['Expense.Food', '300', 4]]],
      ['Summer trip', 6, [['goal   Save  up', '1000 | -a ast.sav', 7]]],
    ]);
  });

  it('keeps the source text of each line, and whether it may be modified', async () => {
    const { definitions } = await read({ filePath: 'ro.budgets.ledg2', text: '[B]\nfrom = 2026-01-01', sourceModifiable: false });
    const source = definitions[0].entries[0].source as InputStreamSourceDescriptor;

    expect(source.sourceText).toBe('from = 2026-01-01');
    expect(source.filePath).toBe('ro.budgets.ledg2');
    expect(source.modifiable).toBe(false);
  });

  it.each([
    ['CRLF', '\r\n'],
    ['CR', '\r'],
    ['LF', '\n'],
  ])('reads %s line endings', async (_, delimiter) => {
    const { definitions, result } = await readText(['[A]', 'from = 2026-01-01', '', '[B]', 'to = 2026-02-01', ''].join(delimiter));

    expect(result).toBe(Ok);
    expect(summary(definitions)).toEqual([
      ['A', 0, [['from', '2026-01-01', 1]]],
      ['B', 3, [['to', '2026-02-01', 4]]],
    ]);
    expect((definitions[0].source as InputStreamSourceDescriptor).delimiter).toBe(delimiter);
  });

  it.each([
    ['an empty file', ''],
    ['only blank lines', '\n\n   \n'],
    ['only comments', '; nothing here yet\n# [Not a budget]\n  ; indented\n'],
  ])('reads %s as no budgets', async (_, text) => {
    const { definitions, result } = await readText(text);
    expect(result).toBe(Ok);
    expect(definitions).toEqual([]);
  });

  it('passes a budget without lines', async () => {
    const { definitions, result } = await readText('[Empty]\n; to do\n[Next]\nfrom = 2026-01-01');
    expect(result).toBe(Ok);
    expect(summary(definitions)).toEqual([['Empty', 0, []], ['Next', 2, [['from', '2026-01-01', 3]]]]);
  });

  it.each([
    ['from = 2026-01-01\n[B]', 0, 'Every key must belong to a budget; start one with "[Budget name]".'],
    ['; intro\n\nfrom = 2026-01-01', 2, 'Every key must belong to a budget; start one with "[Budget name]".'],
    ['[B]\nfrom = 2026-01-01\n[Unclosed', 2, 'A budget name must be closed with "]".'],
    ['[B]\nperiod monthly', 1, 'Expected "key = value" or "[Budget name]".'],
    ['[B]\nfrom =', 1, 'Missing value after "from =".'],
    ['[B]\n= 5', 1, 'Missing key before "=".'],
    ['[]\nfrom = 2026-01-01', 0, 'Empty budget name.'],
  ])('rejects %j at line %i', async (text, line, message) => {
    const { definitions, result } = await readText(text);

    expect(result).toBeInstanceOf(InputStreamJournalReaderParseError);
    const error = result as InputStreamJournalReaderParseError;
    expect(error.reason).toBe(message);
    expect(error.line).toBe(line);
    expect(error.filePath).toBe('test.budgets.ledg2');
    expect(error.sourceString).toBe(text.split('\n')[line]);
    // nothing is passed on from a file that cannot be read
    expect(definitions).toEqual([]);
  });

  it('stops at the first budget that onBudget rejects', async () => {
    const seen: string[] = [];
    const result = await new BudgetFileReader({ filePath: 'x.budgets.ledg2', text: '[A]\n[B]\n[C]' })
      .setOnBudget((definition) => {
        seen.push(definition.name);
        return definition.name === 'B' ? new Error('B is not welcome') : Ok;
      })
      .promisifyAndBegin();

    expect(seen).toEqual(['A', 'B']);
    expect((result as Error).message).toBe('B is not welcome');
  });

  it('reads from the stream provider in place of the file', async () => {
    const asked: string[] = [];
    const { definitions, result } = await read({
      filePath: '/unsaved/home.budgets.ledg2',
      streamProvider: (path) => {
        asked.push(path);
        return Readable.from(['[Uns', 'aved]\r\nfrom = 2026-01-01\r\n']);
      },
    });

    expect(result).toBe(Ok);
    expect(asked).toEqual(['/unsaved/home.budgets.ledg2']);
    expect(summary(definitions)).toEqual([['Unsaved', 0, [['from', '2026-01-01', 1]]]]);
  });

  it('reads the file from disk when the stream provider has nothing for it', async () => {
    const { definitions, result } = await read({ filePath: resolve(DIR, 'disk.budgets.ledg2'), streamProvider: () => undefined });
    expect(result).toBe(Ok);
    expect(definitions.map(d => d.name)).toEqual(['On disk']);
  });

  it('prefers the given text over the stream provider and the file', async () => {
    const { definitions } = await read({
      filePath: resolve(DIR, 'disk.budgets.ledg2'),
      text: '[Given]',
      streamProvider: () => Readable.from(['[Streamed]']),
    });
    expect(definitions.map(d => d.name)).toEqual(['Given']);
  });

  it('reports a file that cannot be read', async () => {
    const { result } = await read({ filePath: resolve(DIR, 'missing.budgets.ledg2') });

    expect(result).toBeInstanceOf(InputStreamJournalReaderParseError);
    expect((result as InputStreamJournalReaderParseError).reason).toBe('Stream error');
    expect(getErrorMessages(result as Error)).toContain('ENOENT');
  });
});

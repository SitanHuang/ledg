import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Journal } from '../core/data/journal.ts';
import { DateFormat } from '../core/reports/dateFormat.ts';
import { AmountDisplayPolicy } from '../render/amount.ts';
import { pathToUri } from './documents.ts';
import { CompletionList, Hover, Location, PublishDiagnosticsParams } from './protocol/types.ts';
import { LedgBookStatus, LedgLanguageServer } from './server.ts';

const DIR = resolve('~testout/LedgLanguageServer/');
const MAIN = resolve(DIR, 'main.ledg');
const JAN = resolve(DIR, 'books/jan.ledg');
const STRAY = resolve(DIR, 'stray.ledg');

const JAN_TEXT = [
  '2024-01-02 Groceries',
  '  \tExpense.Food\t12',
  '  \tAsset.Cash',
  '',
].join('\n');

/** Speaks the base protocol to the server over in-memory streams. */
class TestClient {
  readonly toServer = new PassThrough();
  readonly fromServer = new PassThrough();
  readonly diagnostics: PublishDiagnosticsParams[] = [];

  private nextId = 1;
  private buffer = Buffer.alloc(0);
  private readonly pending = new Map<number, (result: unknown) => void>();
  private readonly waiters: (() => void)[] = [];

  constructor() {
    this.fromServer.on('data', (chunk: Buffer) => {
      this.buffer = Buffer.concat([this.buffer, chunk]);
      let headerEnd: number;
      while ((headerEnd = this.buffer.indexOf('\r\n\r\n')) >= 0) {
        const length = Number(/Content-Length: (\d+)/.exec(this.buffer.subarray(0, headerEnd).toString())![1]);
        if (this.buffer.length < headerEnd + 4 + length) return;
        const message = JSON.parse(this.buffer.subarray(headerEnd + 4, headerEnd + 4 + length).toString());
        this.buffer = this.buffer.subarray(headerEnd + 4 + length);
        this.receive(message);
      }
    });
  }

  private receive(message: { id?: number, method?: string, params?: unknown, result?: unknown }) {
    if (message.id !== undefined && this.pending.has(message.id)) {
      this.pending.get(message.id)!(message.result);
      this.pending.delete(message.id);
    } else if (message.method === 'textDocument/publishDiagnostics') {
      this.diagnostics.push(message.params as PublishDiagnosticsParams);
      this.waiters.splice(0).forEach(wake => wake());
    }
  }

  private send(message: object) {
    const body = JSON.stringify({ jsonrpc: '2.0', ...message });
    this.toServer.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
  }

  request<R>(method: string, params?: unknown): Promise<R> {
    const id = this.nextId++;
    return new Promise((resolvePromise) => {
      this.pending.set(id, resolvePromise as (result: unknown) => void);
      this.send({ id, method, params });
    });
  }

  notify(method: string, params?: unknown) {
    this.send({ method, params });
  }

  /** Resolves with the next diagnostics published for `path`. */
  async nextDiagnostics(path: string): Promise<PublishDiagnosticsParams> {
    const seen = this.diagnostics.length;
    while (true) {
      const found = this.diagnostics.slice(seen).find(d => d.uri === pathToUri(path));
      if (found) return found;
      await new Promise<void>(wake => this.waiters.push(wake));
    }
  }

  change(path: string, version: number, text: string) {
    this.notify('textDocument/didChange', {
      textDocument: { uri: pathToUri(path), version },
      contentChanges: [{ text }],
    });
  }

  /** Polls until the book has loaded once, by asking for completions. */
  async completion(path: string, line: number, character: number): Promise<CompletionList | null> {
    for (let attempt = 0; attempt < 100; attempt++) {
      const list = await this.request<CompletionList | null>('textDocument/completion', {
        textDocument: { uri: pathToUri(path) }, position: { line, character },
      });
      if (list?.items.length) return list;
      await new Promise(wake => setTimeout(wake, 20));
    }
    return null;
  }
}

describe('LedgLanguageServer', () => {
  const client = new TestClient();
  let server: LedgLanguageServer;
  let exitCode: Promise<number>;

  beforeAll(async () => {
    mkdirSync(resolve(DIR, 'books'), { recursive: true });
    writeFileSync(MAIN, [
      '2024-01-01 open Asset.Cash',
      '2024-01-01 open Expense.Food',
      '2024-01-01 open Equity.OpeningBalances',
      'include books/*.ledg',
      '',
    ].join('\n'));
    writeFileSync(JAN, JAN_TEXT);
    writeFileSync(STRAY, '2024-01-01 Not part of the book\n');

    server = new LedgLanguageServer({
      input: client.toServer,
      output: client.fromServer,
      resolveBook: () => MAIN,
      createJournal: () => Journal.create(),
      amountDisplayPolicy: new AmountDisplayPolicy(Journal.create().currencyProvider),
      dateFormat: new DateFormat(),
      reloadDelayMs: 10,
    });
    exitCode = server.listen();

    const init = await client.request<{ capabilities: { completionProvider: unknown } }>('initialize', { rootUri: null });
    expect(init.capabilities.completionProvider).toBeDefined();
    client.notify('initialized', {});

    client.notify('textDocument/didOpen', {
      textDocument: { uri: pathToUri(JAN), languageId: 'ledg', version: 1, text: JAN_TEXT },
    });
  });

  afterAll(async () => {
    await client.request('shutdown');
    client.notify('exit');
    expect(await exitCode).toBe(0);
  });

  it('completes accounts from the whole book', async () => {
    const list = await client.completion(JAN, 1, 3);
    expect(list?.items.map(item => item.label)).toEqual(['Asset', 'Equity', 'Expense']);
  });

  it('reports parse errors live, at the line in the included file', async () => {
    const diagnostics = client.nextDiagnostics(JAN);
    client.change(JAN, 2, JAN_TEXT.replace('  \tAsset.Cash', '  Asset.Cash'));

    const { diagnostics: [diagnostic] } = await diagnostics;
    expect(diagnostic.message).toBe('Malformed posting syntax.');
    expect(diagnostic.range.start.line).toBe(2);
  });

  it('keeps completing from the last good journal while the book is broken', async () => {
    const list = await client.completion(JAN, 1, 3);
    expect(list?.items.length).toBeGreaterThan(0);
  });

  it('clears diagnostics once the error is fixed', async () => {
    const diagnostics = client.nextDiagnostics(JAN);
    client.change(JAN, 3, JAN_TEXT);

    expect((await diagnostics).diagnostics).toEqual([]);
  });

  it('reports errors raised while committing a transaction, with their reason', async () => {
    const diagnostics = client.nextDiagnostics(JAN);
    client.change(JAN, 4, JAN_TEXT.replace('Expense.Food', 'Expense.Unopened'));

    const { diagnostics: [diagnostic] } = await diagnostics;
    expect(diagnostic.range.start.line).toBe(0);
    expect(diagnostic.message).toContain('Expense.Unopened');

    const cleared = client.nextDiagnostics(JAN);
    client.change(JAN, 5, JAN_TEXT);
    await cleared;
  });

  it('shows the balance of an account on hover', async () => {
    const hover = await client.request<Hover>('textDocument/hover', {
      textDocument: { uri: pathToUri(JAN) }, position: { line: 1, character: 5 },
    });
    expect(hover.contents.value).toContain('**Expense.Food**');
    expect(hover.contents.value).toContain('Balance through 2024-01-02: `12.00`');
  });

  it('locates a failing balance assertion and explains it on hover', async () => {
    const diagnostics = client.nextDiagnostics(JAN);
    client.change(JAN, 6, JAN_TEXT.replace('\t12\n', '\t12 = 13\n'));

    const { diagnostics: [diagnostic] } = await diagnostics;
    expect(diagnostic.range.start.line).toBe(1);
    expect(diagnostic.message).toContain('Balance assertion for "Expense.Food" failed');

    // The journal that failed only its assertions still has the balances
    const hover = await client.request<Hover>('textDocument/hover', {
      textDocument: { uri: pathToUri(JAN) }, position: { line: 1, character: 22 },
    });
    expect(hover.contents.value).toBe('**Balance assertion fails**\n\nExpected `13.00`\n\nReal balance `12.00`, difference `-1.00`');

    const cleared = client.nextDiagnostics(JAN);
    client.change(JAN, 7, JAN_TEXT);
    await cleared;
  });

  it('ignores documents that are not files', async () => {
    client.notify('textDocument/didOpen', { textDocument: { uri: 'untitled:Untitled-1', languageId: 'ledg', version: 1, text: '2024-01-01 x' } });
    const hover = await client.request('textDocument/hover', {
      textDocument: { uri: 'untitled:Untitled-1' }, position: { line: 0, character: 1 },
    });
    expect(hover).toBeNull();
  });

  it("goes to an account's open directive", async () => {
    const locations = await client.request<Location[]>('textDocument/definition', {
      textDocument: { uri: pathToUri(JAN) }, position: { line: 2, character: 4 },
    });
    expect(locations).toEqual([{
      uri: pathToUri(MAIN),
      range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
    }]);
  });

  it('reports the status of a document\'s book', async () => {
    const status = await client.request<LedgBookStatus>('ledg/status', { textDocument: { uri: pathToUri(JAN) } });
    expect(status).toMatchObject({ book: MAIN, ok: true, transactions: 4, accounts: 3 });
  });

  it('notes open documents the book does not include', async () => {
    const diagnostics = client.nextDiagnostics(STRAY);
    client.notify('textDocument/didOpen', {
      textDocument: { uri: pathToUri(STRAY), languageId: 'ledg', version: 1, text: '2024-01-01 Stray\n' },
    });

    const { diagnostics: [diagnostic] } = await diagnostics;
    expect(diagnostic.message).toBe('Not included by main.ledg; this file is not checked.');
  });
});

describe('LedgLanguageServer with budget files', () => {
  const BUDGET_DIR = resolve('~testout/LedgLanguageServerBudgets/');
  const BOOK = resolve(BUDGET_DIR, 'book.ledg');
  const BUDGET = resolve(BUDGET_DIR, 'home.budgets.ledg2');
  const BUFFER = [
    '[Buffer]',
    'from = 2024-01-01',
    'to = 2024-02-01',
    'currency = USD',
    'Expense.Food = 100',
    '',
  ].join('\n');

  const client = new TestClient();
  let server: LedgLanguageServer;
  let exitCode: Promise<number>;

  beforeAll(async () => {
    mkdirSync(BUDGET_DIR, { recursive: true });
    writeFileSync(BOOK, [
      '2024-01-01 open Asset.Cash',
      '2024-01-01 open Expense.Food',
      '2024-01-02 Groceries',
      '  \tExpense.Food\t12 USD',
      '  \tAsset.Cash',
      'include home.budgets.ledg2',
      '',
    ].join('\n'));
    // the saved file differs from the editor's buffer
    writeFileSync(BUDGET, '[Disk]\nfrom = 2024-01-01\nto = 2024-02-01\ncurrency = USD\n');

    server = new LedgLanguageServer({
      input: client.toServer,
      output: client.fromServer,
      resolveBook: () => BOOK,
      createJournal: () => Journal.create(),
      amountDisplayPolicy: new AmountDisplayPolicy(Journal.create().currencyProvider),
      dateFormat: new DateFormat(),
      reloadDelayMs: 10,
      parseBudgetOptions: (base, text) => base.copy().withAccount(text.replace(/^-a /, '')) as typeof base,
    });
    exitCode = server.listen();

    await client.request('initialize', { rootUri: null });
    client.notify('initialized', {});
    client.notify('textDocument/didOpen', {
      textDocument: { uri: pathToUri(BUDGET), languageId: 'ledgbudget', version: 1, text: BUFFER },
    });
  });

  afterAll(async () => {
    await client.request('shutdown');
    client.notify('exit');
    expect(await exitCode).toBe(0);
  });

  const hover = (line: number, character: number) => client.request<Hover | null>('textDocument/hover', {
    textDocument: { uri: pathToUri(BUDGET) }, position: { line, character },
  });

  it('completes settings, trackers and accounts of the book in a budget file', async () => {
    let labels: string[] = [];
    for (let attempt = 0; attempt < 100 && !labels.includes('Expense'); attempt++) {
      labels = (await client.completion(BUDGET, 5, 0))?.items.map(item => item.label) ?? [];
      if (!labels.includes('Expense')) await new Promise(wake => setTimeout(wake, 20));
    }
    expect(labels).toEqual(expect.arrayContaining(['from', 'period', 'goal', 'limit', 'Asset', 'Expense']));
  });

  it("shows a budget from the editor's buffer on hover", async () => {
    const result = await hover(0, 3);
    expect(result?.contents.value).toBe(
      '**Buffer**\n\n2024-01-01 to 2024-01-31, ended\n\n- Expense: `12.00 USD` of `100.00 USD` (12%)',
    );
  });

  it('reports budget errors live, at the line in the budget file', async () => {
    const diagnostics = client.nextDiagnostics(BUDGET);
    client.change(BUDGET, 2, BUFFER.replace('Expense.Food = 100', 'Expense.Nope = 100'));

    const { diagnostics: [diagnostic] } = await diagnostics;
    expect(diagnostic.range.start.line).toBe(4);
    expect(diagnostic.message).toMatch(/^Account "Expense\.Nope" does not exist\. Keys other than "period", .* are account names\.$/);

    const cleared = client.nextDiagnostics(BUDGET);
    client.change(BUDGET, 3, BUFFER);
    expect((await cleared).diagnostics).toEqual([]);
  });

  it('reports syntax errors in a budget file at their line', async () => {
    const diagnostics = client.nextDiagnostics(BUDGET);
    client.change(BUDGET, 4, BUFFER.replace('to = 2024-02-01', 'to 2024-02-01'));

    const { diagnostics: [diagnostic] } = await diagnostics;
    expect(diagnostic.range.start.line).toBe(2);
    expect(diagnostic.message).toBe('Expected "key = value" or "[Budget name]".');

    const cleared = client.nextDiagnostics(BUDGET);
    client.change(BUDGET, 5, BUFFER);
    await cleared;
  });

  it('formats a budget file without turning aligned keys into postings', async () => {
    const text = '[Buffer]\nfrom = 2024-01-01\nto = 2024-02-01   \ncurrency = USD\n  Expense.Food    = 100\n';
    client.change(BUDGET, 6, text);

    const edits = await client.request<{ range: unknown, newText: string }[]>('textDocument/formatting', {
      textDocument: { uri: pathToUri(BUDGET) }, options: { tabSize: 2, insertSpaces: true },
    });
    expect(edits.map(edit => edit.newText)).toEqual(['to = 2024-02-01']);
  });
});

import { basename, resolve } from "node:path";
import { Readable, Writable } from "node:stream";
import { Account } from "../core/accounting/account.ts";
import { ACCOUNT_OPEN } from "../core/accounting/accountManager.ts";
import { Journal } from "../core/data/journal.ts";
import { DateFormat } from "../core/reports/dateFormat.ts";
import { isSome } from "../core/types.ts";
import { AmountDisplayPolicy } from "../render/amount.ts";
import { Book } from "./book.ts";
import { pathToUri, TextDocument, TextDocuments, uriToPath } from "./documents.ts";
import { accountDefinitions, hoverAccount } from "./features/accountInfo.ts";
import { hoverValue } from "./features/valueInfo.ts";
import { completeAccount } from "./features/completion.ts";
import { completeBudget, formatBudget, hoverBudget } from "./features/budgetInfo.ts";
import { isBudgetFile } from "../core/parsing/budget/budgetFileReader.ts";
import { BudgetOptionsParser } from "../core/budget/budgetReport.ts";
import { ReportPolicy } from "../core/reports/reportPolicy.ts";
import { relabelLocalDateAsUtc } from "../core/utils/dateUtils.ts";
import { diagnosticForError } from "./features/diagnostics.ts";
import { formatDocument } from "./features/formatting.ts";
import { JsonRpcConnection } from "./protocol/jsonRpc.ts";
import {
  Diagnostic, DiagnosticSeverity, range,
  DidChangeTextDocumentParams, DidCloseTextDocumentParams, DidOpenTextDocumentParams,
  DidSaveTextDocumentParams, DocumentFormattingParams, InitializeParams, InitializeResult, TextDocumentPositionParams,
  TextDocumentSyncKind,
} from "./protocol/types.ts";
import { openedAccounts, transactionDateAt } from "./syntax.ts";

/** Sent as the `ledg/status` notification after every load of a book. */
export interface LedgBookStatus {
  /** Absolute path of the book's root journal. */
  readonly book: string;
  readonly ok: boolean;
  /** Reason of the load error, when not ok. */
  readonly error?: string;
  /** Counts of the last journal that loaded without errors. */
  readonly transactions: number;
  readonly accounts: number;
  readonly loadMs: number;
}

export interface LedgLanguageServerOptions {
  readonly input: Readable;
  readonly output: Writable;
  /**
   * The root journal ("book") of a document, unless the client overrides it
   * with `initializationOptions.bookFile`.
   */
  readonly resolveBook: (documentPath: string) => string;
  /** Creates an empty journal configured like the CLI (e.g. from .ledg2rc). */
  readonly createJournal: () => Journal;
  /**
   * Display options for amounts in hovers. Currency-specific overrides only
   * apply to the currencies of the journal the policy was configured with.
   */
  readonly amountDisplayPolicy: AmountDisplayPolicy;
  readonly dateFormat: DateFormat;
  /** Delay after the last edit before the journal is recompiled. */
  readonly reloadDelayMs?: number;
  /** Parses the query options of budgets and trackers, for budget hovers. */
  readonly parseBudgetOptions?: BudgetOptionsParser;
}

/**
 * Language server for ledg journals: live diagnostics, account completion,
 * hover balances and resolved amounts, go to an account's `open` directive, and whitespace
 * formatting. Uses full document sync.
 */
export class LedgLanguageServer {
  private readonly connection: JsonRpcConnection;
  private readonly documents = new TextDocuments();
  private readonly books = new Map<string, Book>();
  private readonly reloadTimers = new Map<Book, NodeJS.Timeout>();
  /** Files that currently have diagnostics published, per book. */
  private readonly diagnosedFiles = new Map<Book, ReadonlySet<string>>();

  private shutdownRequested = false;
  private bookOverride?: string;

  constructor(private readonly options: LedgLanguageServerOptions) {
    this.connection = new JsonRpcConnection(options.input, options.output);
    this.registerHandlers();
  }

  /** Serves until the client exits; resolves with the process exit code. */
  async listen(): Promise<number> {
    await this.connection.listen();

    for (const timer of this.reloadTimers.values()) clearTimeout(timer);
    this.reloadTimers.clear();

    return this.shutdownRequested ? 0 : 1;
  }

  private registerHandlers(): void {
    this.connection
      .onRequest<InitializeParams, InitializeResult>("initialize", ({ rootUri, initializationOptions }) => {
        const bookFile = initializationOptions?.bookFile;
        if (bookFile) {
          this.bookOverride = resolve(rootUri ? uriToPath(rootUri) : process.cwd(), bookFile);
        }
        return this.capabilities();
      })
      .onRequest("shutdown", () => {
        this.shutdownRequested = true;
        return null;
      })
      .onNotification("exit", () => this.options.input.destroy())
      .onNotification<DidOpenTextDocumentParams>("textDocument/didOpen", ({ textDocument }) => {
        const document = this.documents.open(textDocument.uri, textDocument.version, textDocument.text);
        if (document) this.scheduleReload(this.bookOf(document), 0);
      })
      .onNotification<DidChangeTextDocumentParams>("textDocument/didChange", ({ textDocument, contentChanges }) => {
        const text = contentChanges.at(-1)?.text;
        if (text === undefined) return;
        const document = this.documents.open(textDocument.uri, textDocument.version, text);
        if (document) this.scheduleReload(this.bookOf(document), this.options.reloadDelayMs ?? 300);
      })
      .onNotification<DidSaveTextDocumentParams>("textDocument/didSave", ({ textDocument }) => {
        const document = this.documents.get(textDocument.uri);
        if (document) this.scheduleReload(this.bookOf(document), 0);
      })
      .onNotification<DidCloseTextDocumentParams>("textDocument/didClose", ({ textDocument }) => {
        const document = this.documents.get(textDocument.uri);
        this.documents.close(textDocument.uri);
        // The file on disk replaces the closed buffer's unsaved contents.
        if (document) this.scheduleReload(this.bookOf(document), 0);
      })
      .onRequest<TextDocumentPositionParams, unknown>("textDocument/completion", (params) =>
        this.withDocument(params, (document, book) => {
          const { line, character } = params.position;
          if (isBudgetFile(document.path)) {
            const accounts = this.accountsOf(document, book);
            return completeBudget(document.lines[line] ?? "", line, character, { accounts, isOpen: () => true });
          }
          return completeAccount(document.lines[line] ?? "", line, character, this.completionSource(document, book, line));
        }))
      .onRequest<TextDocumentPositionParams, unknown>("textDocument/hover", (params) =>
        this.withDocument(params, (document, book) => {
          const { line, character } = params.position;
          const amountDisplayPolicy = this.options.amountDisplayPolicy;

          if (isBudgetFile(document.path)) {
            const journal = book.lastGood;
            return journal ? hoverBudget(document.lines, line, character, {
              journal,
              amountDisplayPolicy,
              parseOptions: this.options.parseBudgetOptions ?? ((base: ReportPolicy) => base),
              now: relabelLocalDateAsUtc(new Date()),
              path: document.path,
            }) : null;
          }

          // A journal that failed only its balance assertions still has the
          // balances that an assertion's hover explains
          const latest = book.latest ?? book.lastGood;
          const value = latest && hoverValue(document.lines, line, character, {
            journal: latest, amountDisplayPolicy, path: document.path,
          });
          if (value) return value;

          const journal = book.lastGood;
          if (!journal) return null;
          return hoverAccount(document.lines, line, character, {
            journal,
            amountDisplayPolicy,
            dateFormat: this.options.dateFormat,
          });
        }))
      .onRequest<TextDocumentPositionParams, unknown>("textDocument/definition", (params) =>
        this.withDocument(params, (document, book) => book.lastGood ?
          accountDefinitions(document.lines, params.position.line, params.position.character, book.lastGood) :
          []))
      .onRequest<DocumentFormattingParams, unknown>("textDocument/formatting", (params) =>
        this.withDocument(params, (document, book) => isBudgetFile(document.path) ?
          formatBudget(document.lines) :
          formatDocument(document.lines, new Set(this.accountsOf(document, book).map(a => a.identifier)))))
      .onRequest<{ textDocument: { uri: string } }, unknown>("ledg/status", (params) =>
        this.withDocument(params, (_, book) => this.statusOf(book)));
  }

  private capabilities(): InitializeResult {
    return {
      capabilities: {
        textDocumentSync: { openClose: true, change: TextDocumentSyncKind.Full, save: true },
        completionProvider: { triggerCharacters: [".", "\t", "[", "*"] },
        hoverProvider: true,
        definitionProvider: true,
        documentFormattingProvider: true,
      },
      serverInfo: { name: "ledg" },
    };
  }

  /** Summary of a book for status displays, also sent as `ledg/status`. */
  private statusOf(book: Book): LedgBookStatus {
    const journal = book.lastGood;
    return {
      book: book.rootPath,
      ok: !book.error,
      error: book.error && diagnosticForError(book.error, path => this.documents.readLines(path))?.diagnostic.message,
      transactions: journal?.transactionStore.size() ?? 0,
      accounts: journal?.accountManager.getAccountsList().length ?? 0,
      loadMs: Math.round(book.loadMs),
    };
  }

  private withDocument<R>(
    params: { textDocument: { uri: string } },
    handler: (document: TextDocument, book: Book) => R,
  ): R | null {
    const document = this.documents.get(params.textDocument.uri);
    return document ? handler(document, this.bookOf(document)) : null;
  }

  private bookOf(document: TextDocument): Book {
    const rootPath = this.bookOverride ?? this.options.resolveBook(document.path);
    let book = this.books.get(rootPath);
    if (!book) {
      book = new Book(rootPath, this.documents, this.options.createJournal, this.options.parseBudgetOptions);
      this.books.set(rootPath, book);
    }
    return book;
  }

  /** Known accounts, plus those opened in the document but not yet loaded. */
  private accountsOf(document: TextDocument, book: Book): Account[] {
    const accounts = [...(book.lastGood?.accountManager.getAccountsList() ?? [])];
    const known = new Set(accounts.map(account => account.identifier));
    for (const identifier of openedAccounts(document.lines)) {
      if (!known.has(identifier)) {
        known.add(identifier);
        accounts.push(new Account(identifier));
      }
    }
    return accounts;
  }

  private completionSource(document: TextDocument, book: Book, lineNumber: number) {
    const accountManager = book.lastGood?.accountManager;
    const date = transactionDateAt(document.lines, lineNumber);

    return {
      accounts: this.accountsOf(document, book),
      isOpen: (account: Account) => {
        if (date === undefined || !accountManager) return true;
        // Accounts opened only in unsaved text are not known to the manager yet.
        if (!isSome(accountManager.getAccount(account.identifier))) return true;
        return accountManager.getAccountStatusByDateRange(account.identifier, date) === ACCOUNT_OPEN;
      },
    };
  }

  private scheduleReload(book: Book, delayMs: number): void {
    clearTimeout(this.reloadTimers.get(book));
    this.reloadTimers.set(book, setTimeout(() => {
      this.reloadTimers.delete(book);
      void book.reload().then(() => {
        this.publishDiagnostics(book);
        this.connection.notify("ledg/status", this.statusOf(book));
      });
    }, delayMs));
  }

  /**
   * Publishes the book's load error, or, after a successful load, notes the
   * open documents the book does not include. Clears what is no longer true.
   */
  private publishDiagnostics(book: Book): void {
    const diagnostics = new Map<string, Diagnostic[]>();

    if (book.error) {
      const located = diagnosticForError(book.error, path => this.documents.readLines(path));
      if (located) {
        diagnostics.set(located.path, [located.diagnostic]);
      } else {
        // An error without a source location, e.g. a missing root file.
        this.connection.notify("window/logMessage", { type: 1, message: book.error.message });
      }
    } else {
      for (const document of this.documents.all()) {
        if (this.bookOf(document) === book && !book.files.has(document.path)) {
          diagnostics.set(document.path, [{
            range: range(0, 0, 0),
            severity: DiagnosticSeverity.Information,
            source: "ledg",
            message: `Not included by ${basename(book.rootPath)}; this file is not checked.`,
          }]);
        }
      }
    }

    for (const path of this.diagnosedFiles.get(book) ?? []) {
      if (!diagnostics.has(path)) diagnostics.set(path, []);
    }
    this.diagnosedFiles.set(book, new Set([...diagnostics].filter(([, list]) => list.length).map(([path]) => path)));

    for (const [path, list] of diagnostics) {
      this.connection.notify("textDocument/publishDiagnostics", { uri: pathToUri(path), diagnostics: list });
    }
  }
}

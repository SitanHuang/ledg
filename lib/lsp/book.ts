import { Readable } from "node:stream";
import { BalanceAssertionError } from "../core/accounting/balanceAssertionService.ts";
import { Journal } from "../core/data/journal.ts";
import { InputStreamJournalReader } from "../core/parsing/journal/inputStreamJournalReader.ts";
import { BudgetProcessor } from "../core/budget/budgetProcessor.ts";
import { BudgetFileReader, isBudgetFile } from "../core/parsing/budget/budgetFileReader.ts";
import { BudgetOptionsParser } from "../core/budget/budgetReport.ts";
import { JournalReaderAdapter } from "../core/pipelines/adapters/journalReaderAdapter.ts";
import { DefaultTransactionPipeline } from "../core/pipelines/transactionPipeline.ts";
import { isOk } from "../core/types.ts";
import { TextDocuments } from "./documents.ts";

/**
 * A journal rooted at one file, loaded with the editor's unsaved documents in
 * place of their files on disk.
 */
function failedOnlyAssertions(error: Error): boolean {
  for (let cause: unknown = error; cause instanceof Error; cause = cause.cause) {
    if (cause instanceof BalanceAssertionError) return true;
  }
  return false;
}

export class Book {
  /** The most recent journal that loaded without errors. */
  lastGood?: Journal;
  /**
   * The most recent journal whose transactions were all committed: the last
   * good one, or a newer one that only failed its balance assertions.
   */
  latest?: Journal;
  /** The error of the most recent load, if it failed. */
  error?: Error;
  /** Files read by the most recent load (complete only if it succeeded). */
  files: ReadonlySet<string> = new Set();
  /** Duration of the most recent load. */
  loadMs = 0;

  private loading?: Promise<void>;
  private stale = false;

  constructor(
    public readonly rootPath: string,
    private readonly documents: TextDocuments,
    private readonly createJournal: () => Journal,
    /** Checks the query options of budgets, so that editors show their errors. */
    private readonly parseBudgetOptions?: BudgetOptionsParser,
  ) { }

  /**
   * Reloads the journal. Requests made while a load is running are coalesced
   * into a single follow-up load, so the result reflects the latest documents.
   */
  reload(): Promise<void> {
    if (this.loading) {
      this.stale = true;
      return this.loading;
    }

    this.loading = (async () => {
      do {
        this.stale = false;
        await this.load();
      } while (this.stale);
    })().finally(() => {
      this.loading = undefined;
    });

    return this.loading;
  }

  private async load(): Promise<void> {
    const begin = performance.now();
    const journal = this.createJournal();
    const files = new Set<string>();

    const streamProvider = (path: string) => {
      files.add(path);
      const document = this.documents.getByPath(path);
      return document ? Readable.from([document.text]) : undefined;
    };
    // A budget file that is its own book is read as one
    const reader = isBudgetFile(this.rootPath) ?
      new BudgetFileReader({ filePath: this.rootPath, sourceModifiable: false, streamProvider }) :
      new InputStreamJournalReader({ filePath: this.rootPath, sourceModifiable: false, streamProvider });
    const pipeline = DefaultTransactionPipeline.fromJournal(journal);
    const result = await new JournalReaderAdapter(reader, pipeline, pipeline, new BudgetProcessor(journal, this.parseBudgetOptions)).promisifyAndBegin();

    this.files = files;
    this.loadMs = performance.now() - begin;

    if (isOk(result)) {
      this.lastGood = this.latest = journal;
      this.error = undefined;
    } else {
      this.error = result;
      if (failedOnlyAssertions(result)) this.latest = journal;
    }
  }
}

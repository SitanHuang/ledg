import { Readable } from "node:stream";
import { Journal } from "../core/data/journal.ts";
import { InputStreamJournalReader } from "../core/parsing/journal/inputStreamJournalReader.ts";
import { JournalReaderAdapter } from "../core/pipelines/adapters/journalReaderAdapter.ts";
import { DefaultTransactionPipeline } from "../core/pipelines/transactionPipeline.ts";
import { isOk } from "../core/types.ts";
import { TextDocuments } from "./documents.ts";

/**
 * A journal rooted at one file, loaded with the editor's unsaved documents in
 * place of their files on disk.
 */
export class Book {
  /** The most recent journal that loaded without errors. */
  lastGood?: Journal;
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

    const reader = new InputStreamJournalReader({
      filePath: this.rootPath,
      sourceModifiable: false,
      streamProvider: (path) => {
        files.add(path);
        const document = this.documents.getByPath(path);
        return document ? Readable.from([document.text]) : undefined;
      },
    });
    const pipeline = DefaultTransactionPipeline.fromJournal(journal);
    const result = await new JournalReaderAdapter(reader, pipeline, pipeline).promisifyAndBegin();

    this.files = files;
    this.loadMs = performance.now() - begin;

    if (isOk(result)) {
      this.lastGood = journal;
      this.error = undefined;
    } else {
      this.error = result;
    }
  }
}

import { hasMagic } from "glob";
import { matchIncludePattern } from "./includePattern.ts";
import { createReadStream } from "node:fs";
import { open } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { createInterface, Interface } from "node:readline";
import { Readable, Transform } from "node:stream";
import { PostingBuilder } from "../../accounting/posting.ts";
import { TransactionBuilder } from "../../accounting/transaction.ts";
import { LedgObject, LedgObjectBuilder, Metadata, validateMetadataKeyValPair } from "../../data/ledgObject.ts";
import { SourceDescriptor } from "../../data/sourceDescriptor.ts";
import { SourceableError } from "../../errors.ts";
import { hasResult, isOk, Maybe, Ok, timestamp } from "../../types.ts";
import { parseStrictIsoUtc } from "../../utils/dateUtils.ts";
import { JournalReader } from "./journalReader.ts";
import { parseAssertDirectiveBody, parsePostingLine } from "./postingLine.ts";
import { BudgetFileReader, isBudgetFile } from "../budget/budgetFileReader.ts";

export class InputStreamSourceDescriptor implements SourceDescriptor {

  constructor(
    public readonly sourceText: string,
    public readonly filePath: string,
    public readonly delimiter: LINE_ENDING,
    public readonly lineStart: number,
    public readonly lineEnd: number,
    public readonly modifiable = true,
  ) { }
}

export class InputStreamJournalReaderParseError extends SourceableError {
  /** The message without file and line decorations. */
  public readonly reason: string;

  constructor(
    public readonly filePath: string,
    public readonly source: string,
    public readonly line: number,
    message: string,
    public readonly cause?: Error
  ) {
    super(
      `Error in "${filePath}: ${message || cause?.message}`,
      source,
      line,
    );
    this.reason = message;
  }
}

export type LINE_ENDING = "\r" | "\n" | "\r\n";

/**
 * Supplies the contents of a journal file in place of reading it from disk,
 * e.g. an editor's unsaved buffer. Returns undefined to read the file from
 * disk. Paths are absolute for included files.
 */
export type JournalStreamProvider = (filePath: string) => Readable | undefined;

/**
 * Parses a Journal input file.
 */
export class InputStreamJournalReader extends JournalReader {
  protected readonly originalFilePath: string;
  protected upstream!: Readable;
  protected readonly sourceModifiable: boolean;
  protected readonly streamProvider?: JournalStreamProvider;
  /** This file and the files that include it, which an include must not read again. */
  protected readonly ancestors: ReadonlySet<string>;

  private rl!: Interface;

  /** When true, incoming lines are parked in `dripBuffer`. */
  private isPaused = false;
  private dripBuffer: string[] = [];
  private dripBufferStartInd = 0;

  private pendingChildren = 0; // active include readers
  private sourceEnded = false; // did parent stream finish?

  constructor({
    filePath = '',
    readStream,
    sourceModifiable = true,
    streamProvider,
    ancestors,
  }: {
    filePath: string,
    readStream?: Readable,
    sourceModifiable: boolean,
    /** Also applies to every included file. */
    streamProvider?: JournalStreamProvider,
    ancestors?: ReadonlySet<string>,
  }) {
    super();

    this.originalFilePath = filePath;
    this.ancestors = new Set([...(ancestors ?? []), resolve(filePath)]);

    if (readStream) {
      this.upstream = readStream;
    }

    this.sourceModifiable = sourceModifiable;
    this.streamProvider = streamProvider;
  }

  static fromString(src: string): InputStreamJournalReader {
    return new InputStreamJournalReader({ filePath: 'memory://unknown', readStream: Readable.from([src]), sourceModifiable: false });
  }

  override begin(): void {
    try {
      this.upstream = this.upstream ??
        this.streamProvider?.(this.originalFilePath) ??
        createReadStream(this.originalFilePath);
    } catch (err) {
      this.haltWithError(
        new InputStreamJournalReaderParseError(this.originalFilePath, "", 0, "Stream error", err as Error)
      );
      return;
    }

    this.upstream.once("error", (err) => {
      this.haltWithError(
        new InputStreamJournalReaderParseError(this.originalFilePath, "", 0, "Stream error", err as Error),
      );
    });

    // Man-in-the-middel delimiter sniffer
    const sniffer = new DelimiterSniffer((d) => { this.detectedDelimiter = d; });

    const snifferOut = this.upstream.pipe(sniffer);

    this.rl = createInterface({
      input: snifferOut,
      crlfDelay: Infinity,
    }).pause();

    this.rl.on("error", (err: Error) => {
      this.haltWithError(
        new InputStreamJournalReaderParseError(this.originalFilePath, "", 0, "Readline error", err),
      );
    });

    this.rl.on('line', this.onLine.bind(this));

    this.rl.on("close", () => {
      this.flushCurrentTxn();
      this.sourceEnded = true;
      this.maybeFireEnd();
    });

    this.rl.resume();
  }

  private detectedDelimiter: LINE_ENDING = "\n";
  private lineCount = -1;
  private currentTxn: TransactionBuilder | null = null;
  private currentTxnLine = 0;
  private currentTxnLines: string[] = [];
  private currentPosting: PostingBuilder | null = null;
  private currentPostingLine = 0;
  private currentPostingLines: string[] = []
  private lastMeaningfulLine = 0;
  private currentLine = '';

  private onLine(line: string): void {
    if (this.isPaused) {
      this.dripBuffer.push(line);
      return;
    }

    const result = this.procLine(line);

    if (!isOk(result)) {
      this.haltWithError(result);
    }
  }

  private procLine(line: string): Maybe {
    this.lineCount++;
    this.currentLine = line;

    const trimmedLine = line.trim();

    if (trimmedLine.length == 0 || line.startsWith(';')) {
      // pass down
    } else if (line[4] == '-' && line[7] == '-' && isDigit(line.charCodeAt(0))) { // start transaction
      return this.parseTransaction();
    } else if (this.currentPosting && line.startsWith("  ;")) { // posting metadata
      return this.parsePostingMetadata(this.currentPosting, line);
    } else if (this.currentTxn && line.startsWith("  ;")) { // transaction metadata
      this.currentTxnLines.push(line);

      return this.parseMetadata(this.currentTxn, line.substring(3).trim());
    } else if (this.currentTxn && line.startsWith("  ")) { // start posting
      this.flushCurrentPosting();

      return this.parsePosting(this.currentTxn);
    } else if (line.startsWith("P ")) {
      this.flushCurrentTxn();

      return this.parsePricing(trimmedLine);
    } else if (line.startsWith("include ")) {
      this.flushCurrentTxn();

      this.includeFile(line.substring(8).trim());
      return Ok;
    } else {
      return this.raiseError(line, "Unknown directive.");
    }

    if (this.currentTxn) {
      this.currentTxnLines.push(line);
    }

    if (this.currentPosting) {
      this.currentPostingLines.push(line);
    }

    return Ok;
  }

  private flushCurrentPosting() {
    if (!this.currentPosting) return;

    const trimEnd = this.lastMeaningfulLine - this.currentPostingLine;
    const finalText = this.currentPostingLines.slice(0, trimEnd + 1).join(this.detectedDelimiter);

    this.currentPosting.withSource(new InputStreamSourceDescriptor(
      finalText,
      this.originalFilePath,
      this.detectedDelimiter,
      this.currentPostingLine, this.lastMeaningfulLine,
      this.sourceModifiable
    ));

    this.currentPosting = null;
  }

  private flushCurrentTxn() {
    if (!this.currentTxn) return;

    this.flushCurrentPosting();

    const trimEnd = this.lastMeaningfulLine - this.currentTxnLine;
    const finalText = this.currentTxnLines.slice(0, trimEnd + 1).join(this.detectedDelimiter);

    this.currentTxn.withSource(new InputStreamSourceDescriptor(
      finalText,
      this.originalFilePath,
      this.detectedDelimiter,
      this.currentTxnLine, this.lastMeaningfulLine,
      this.sourceModifiable
    ));

    const result = this.onData(this.currentTxn);
    if (!isOk(result)) {
      return this.haltWithError(this.raiseError(finalText, "Error committing TransactionBuilder.", result)); // re-throw error
    }

    this.currentTxn = null;
    this.currentPosting = null;
  }

  private static readonly PRICE_REGEX = /^P\s+(\d{4}-\d{2}-\d{2})([T ]\d{2}:\d{2}:\d{2})?\s+([^\d\s,*./@]+)\s+(.+)$/;

  private parsePricing(trimmedLine: string): Maybe {
    const match = InputStreamJournalReader.PRICE_REGEX.exec(trimmedLine);

    if (match?.length !== 5) {
      return this.raiseError(this.currentLine, "Malformed pricing directive.");
    }

    const dateStr = match[2] ? (match[1] + match[2]) : match[1];
    const date: timestamp = parseStrictIsoUtc(dateStr + 'Z');

    if (isNaN(date)) {
      return this.raiseError(this.currentLine, `Date "${dateStr}" is not a valid ISO date.`);
    }

    const cur1 = match[3];
    const valueExpr = match[4];

    const priced = this.onPricing(date, cur1, valueExpr);
    // Report it at this line, like other errors
    return isOk(priced) ? priced :
      this.raiseError(this.currentLine, (priced as Error).message.split("\n")[0].replace(/ \(Line [^)]*\)$/, ""));
  }

  private parsePostingMetadata(currentPosting: PostingBuilder, line: string): Maybe {
    this.currentTxnLines.push(line);
    this.currentPostingLines.push(line);

    const inner = line.substring(3).trim();
    const firstChar = inner.charCodeAt(0);

    if (inner === '!') {
      currentPosting.metadata.pending = true;
      return Ok;
    }

    //  desc\tExpense\t1USD
    //   ; ! 2025-01-01
    // Override pending status
    if (inner.startsWith('! ')) {
      let firstNonZeroInd = 2;
      while (inner[firstNonZeroInd] == ' ') firstNonZeroInd++;

      currentPosting.metadata.pending = true;

      return this.parsePostingDate(currentPosting, inner.substring(firstNonZeroInd));
    }

    // Metadata keys must not start with digit/equal sign: if it is, it's a date
    if ((firstChar >= 48 && firstChar <= 57) || firstChar === 61) {
      return this.parsePostingDate(currentPosting, inner);
    } else {
      return this.parseMetadata(currentPosting, inner);
    }
  }

  private parsePostingDate(posting: PostingBuilder, inner: string): Maybe {
    this.lastMeaningfulLine = this.lineCount;

    // inner may be:
    //   YYYY-MM-DD[T..] or YYYY-MM-DD[T..]=YYYY-MM-DD[T..]
    //   or           =YYYY-MM-DD[T..]  (only aux override)

    // Case 1: only auxiliary date override
    if (inner.startsWith('=')) {
      const ts2 = parseStrictIsoUtc(inner.substring(1) + 'Z');

      if (isNaN(ts2)) {
        return this.raiseError(this.currentLine, "Auxiliary date is not a valid ISO date.");
      }

      posting.withDate2(ts2);
      return Ok;
    }

    // Case 2: primary (and maybe aux) override
    // parse primary
    let ts1: number;
    let primaryLen: number;
    if (inner.charCodeAt(13) === 0x3A && inner.charCodeAt(16) === 0x3A) {
      ts1 = parseStrictIsoUtc(inner.substring(0, 19) + 'Z');
      primaryLen = 19;
    } else {
      ts1 = parseStrictIsoUtc(inner.substring(0, 10) + 'Z');
      primaryLen = 10;
    }

    if (isNaN(ts1)) {
      return this.raiseError(this.currentLine, "Primary date is not a valid ISO date.");
    }

    // As in hledger, the posting's auxiliary date follows its primary date
    // unless the transaction sets its own
    const date2FollowsDate = posting.date2 === posting.date;
    posting.withDate(ts1);
    if (date2FollowsDate) posting.withDate2(ts1);

    // if there's an '=' right after the primary
    if (inner[primaryLen] === '=') {
      const start2 = primaryLen + 1;
      const ts2 = parseStrictIsoUtc(inner.substring(start2) + 'Z');

      if (isNaN(ts2)) {
        return this.raiseError(this.currentLine, "Auxiliary date is not a valid ISO date.");
      }

      posting.withDate2(ts2);
    } else if (inner.length > primaryLen) {
      return this.raiseError(this.currentLine, "Invalid date syntax.");
    }

    return Ok;
  }


  private parsePosting(currentTxn: TransactionBuilder): Maybe {
    const line = this.currentLine;

    const postingLine = parsePostingLine(line);
    if (!hasResult(postingLine)) {
      return this.raiseError(line, postingLine.message);
    }

    const posting = this.currentPosting = new PostingBuilder()
      .fromTransaction(currentTxn); // inherit properties & metadata

    this.lastMeaningfulLine = this.currentPostingLine = this.lineCount;
    this.currentTxnLines.push(line);
    this.currentPostingLines = [line];

    if (postingLine.virtual) {
      posting.metadata.virt = true; // set to virtual
    }

    posting.withAccountIdentifier(postingLine.account);

    const trimmedDesc = postingLine.description.trim();
    if (trimmedDesc) {
      // don't want to override the description we inherited from the transaction
      posting.withDescription(trimmedDesc);
    }

    // Per spec, when user leaves empty, it is "".
    posting.withAmountString(postingLine.amount ?? "");

    if (postingLine.assertion !== undefined) {
      posting.withBalanceAssertionString(postingLine.assertion, postingLine.assertionOperator);
    }

    currentTxn.appendPostingBuilder(posting);

    return Ok;
  }

  private parseMetadata<T extends LedgObject>(obj: LedgObjectBuilder<T>, inner: string): Maybe {
    this.lastMeaningfulLine = this.lineCount;

    let colonIndex = inner.indexOf(':');
    if (colonIndex < 0) {
      colonIndex = inner.length;
      inner += ':""';
    }

    try {
      const key = inner.substring(0, colonIndex);
      const val = JSON.parse(inner.substring(colonIndex + 1)) as unknown;
      const errMsg = validateMetadataKeyValPair(key, val);
      if (errMsg)
        return this.raiseError(this.currentLine, errMsg);
      obj.metadata[key] = val;
    } catch (e) {
      return this.raiseError(this.currentLine, "Invalid metadata JSON.", e as Error);
    }

    return Ok;
  }

  private parseTransaction(): Maybe {
    this.flushCurrentTxn();

    const line = this.currentLine;

    // Valid transaction lines (hash contains 8-char optional ID; optional second datetime after equal sign is date2, which must default to first date if not provided):
    // 2024-01-01T33:11:22 desc
    // 2024-01-01T33:11:22 desc #zzzzzzzz
    // 2024-01-01 33:11:22 desc #zzzzzzzz
    // 2024-01-01 desc #zzzzzzzz
    // 2024-01-01 33:11:22=2024-01-32 desc #zzzzzzzz
    // 2024-01-01=2024-01-32 33:11:22 desc #zzzzzzzz
    // 2024-01-01=2024-01-32 33:11:22 desc #zzzzzzzz
    // 0123456789012345678901234567890123456789
    // 0         1         2

    const txn = this.currentTxn = new TransactionBuilder();
    const metadata: Metadata = {};

    this.lastMeaningfulLine = this.currentTxnLine = this.lineCount;
    this.currentTxnLines = [line];

    // Extract Primary Date
    let date1End = 0;
    let timestamp = NaN;
    if (hasTimeAt(line, 10)) {
      timestamp = parseStrictIsoUtc(line.substring(0, 19) + 'Z');
      date1End = 19;
      if (isNaN(timestamp)) {
        return this.raiseError(line, "Date or time is not valid; write YYYY-MM-DD HH:MM:SS.");
      }
    } else if ((line.charCodeAt(12) === 58 || line.charCodeAt(13) === 58) && /^\d{4}-\d{2}-\d{2}[ T]\d{1,2}:\d{2}(?!:\d)/.test(line)) {
      return this.raiseError(line, "Write times as HH:MM:SS, with seconds.");
    }

    if (isNaN(timestamp)) { // fall back to date only
      timestamp = parseStrictIsoUtc(line.substring(0, 10) + 'Z');
      date1End = 10;
    }

    if (isNaN(timestamp)) {
      return this.raiseError(line, "Primary date is not a valid ISO date.");
    }
    if (line[date1End] !== undefined && !/[\s=]/.test(line[date1End])) {
      return this.raiseError(line, "A date must be followed by a space.");
    }

    // Extract Aux Date
    let date2End = date1End;
    let timestamp2 = NaN;
    if (line[date1End] == '=') {
      if (line[date1End + 1 + 13] == ':' && line[date1End + 1 + 16] == ':') {
        timestamp2 = parseStrictIsoUtc(line.substring(date1End + 1, date1End + 1 + 19) + 'Z');
        date2End = date1End + 1 + 19;
      }

      if (isNaN(timestamp2)) { // fall back to date only
        timestamp2 = parseStrictIsoUtc(line.substring(date1End + 1, date1End + 1 + 10) + 'Z');
        date2End = date1End + 1 + 10;
      }
    } else {
      timestamp2 = timestamp;
    }

    if (isNaN(timestamp2)) {
      return this.raiseError(line, "Auxiliary date is not a valid ISO date.");
    }

    let descEnd = line.length;

    let lastNonEmptyInd = line.length;

    // Find last non whitespace ind:
    while (line[--lastNonEmptyInd] == ' ' || line[lastNonEmptyInd] == '\t');

    // Extract UUID
    if (line[lastNonEmptyInd - 8] == '#' && isIdAt(line, lastNonEmptyInd - 8)) {
      descEnd = lastNonEmptyInd - 8;
      txn.withId(line.substring(lastNonEmptyInd - 7, lastNonEmptyInd + 1));
    } else {
      // Auto gen so that PostingBuilder gets assigned a transaction ID immediately
      txn.genId();
    }

    // Ignore whitespace between date and description
    let descInd = date2End + 1;
    while (descInd < descEnd && line[descInd] == ' ') descInd++;

    let desc = line.substring(descInd, descEnd);
    // Trailing spaces, as left before a removed id, are ignored, so that a
    // description of "open" alone is not a directive
    const keyword = desc.trimEnd();

    if (keyword.startsWith("open ")) {
      if (date2End !== date1End) {
        return this.raiseError(line, "Account opening directives cannot have an auxiliary date.");
      }

      txn.withAccountOpened(desc.substring(5).trim());
    } else if (keyword.startsWith("close ")) {
      if (date2End !== date1End) {
        return this.raiseError(line, "Account closing directives cannot have an auxiliary date.");
      }

      txn.withAccountClosed(desc.substring(6).trim());
    } else if (keyword.startsWith("assert ")) {
      // assert <account> =|== <value expression>
      const body = parseAssertDirectiveBody(desc.substring(7));
      if (!hasResult(body)) {
        return this.raiseError(line, body.message);
      }

      txn.withBalanceAssertion(body.account, body.assertion, body.operator, body.virtual);
    } else {
      // "!" ends the header when there is no description
      if (desc.startsWith("! ") || desc === "!") {
        metadata.pending = true;
        desc = desc.substring(2);

        if (/^(open|close|assert) /.test(desc.trimStart())) {
          return this.raiseError(line, "Account and balance assertion directives cannot be pending.");
        }
      }

      if (/^event(\s|$)/.test(desc)) {
        desc = this.parseEventDescription(desc, metadata);
      }
    }

    txn.withDate(timestamp).withDate2(timestamp2).withDescription(desc.trim()).withMetadata(metadata);

    return Ok;
  }

  /**
   * Attempts to parse event string. Returns original description if failed.
   */
  private parseEventDescription(desc: string, metadata: Metadata): string {
    // Below code is faster than REGEX

    const LEN = desc.length;
    let i = 5; // position right after 'event'
    // skip spaces
    while (i < LEN && desc[i] === ' ') i++;
    if (i >= LEN) return desc;

    // start of eventType
    const start1 = i;
    // find end of eventType (first space after start1)
    const end1 = desc.indexOf(' ', start1);
    if (end1 === -1) return desc;

    // skip spaces to start of desc
    i = end1;
    while (i < LEN && desc[i] === ' ') i++;
    if (i > LEN) return desc;

    metadata.event = desc.slice(start1, end1);
    return desc.slice(i);
  }

  /**
   * Pause the current reader, parse `includePath` with a child reader, then
   * resume.  Any lines emitted after `rl.pause()` are parked in `dripBuffer`
   * and replayed in FIFO order before resuming the parent stream.
   */
  private includeFile(includePath: string): void {
    const windowsPathsNoEscape = process.platform === "win32";
    const paths = matchIncludePattern(dirname(resolve(this.originalFilePath)), includePath);

    if (paths.length === 0) {
      this.haltWithError(this.raiseError(
        this.currentLine,
        `Include pattern "${includePath}" matched no files.`
      ));
      return;
    }

    // A glob may match this file or one that includes it, which would be read
    // forever; those are skipped, and naming one outright is an error
    const repeated = paths.filter(path => this.ancestors.has(resolve(path)));
    if (repeated.length && !hasMagic(includePath, { windowsPathsNoEscape, magicalBraces: true })) {
      this.haltWithError(this.raiseError(this.currentLine, `"${includePath}" includes itself, directly or through other files.`));
      return;
    }
    paths.splice(0, paths.length, ...paths.filter(path => !repeated.includes(path)));
    // A pattern that matched only this file or files that include it includes
    // nothing
    if (paths.length === 0) return;

    // Treat the whole sequence as one logical child
    this.isPaused = true;
    this.pendingChildren++;
    this.rl.pause();

    const processNext = () => {
      if (paths.length === 0) {
        this.pendingChildren--;
        this.isPaused = false;

        const len = this.dripBuffer.length;

        for (let i = this.dripBufferStartInd; i < len; i++) {
          this.onLine(this.dripBuffer[i]);

          // we've hit another include in the drip -> just need to hand off
          // this function to the end callback of the other child reader
          if (this.isPaused) {
            this.dripBufferStartInd = i + 1;
            return;
          }
        }

        this.dripBuffer.length = 0;
        this.dripBufferStartInd = 0;

        // readline is closed once the file has ended, as when the file's last
        // line is an include
        if (!this.sourceEnded) this.rl.resume();
        this.maybeFireEnd();
        return;
      }

      // start next child
      const nextPath = paths.shift()!;
      const options = {
        filePath: nextPath,
        sourceModifiable: this.sourceModifiable,
        streamProvider: this.streamProvider,
        ancestors: this.ancestors,
      };
      // Budget files have their own syntax and reader
      const child = (isBudgetFile(nextPath) ?
        new BudgetFileReader(options) :
        new InputStreamJournalReader(options)
      ).forkFrom(this);

      child.setOnEnd(processNext);
      child.setOnError((error) => {
        this.haltWithError(this.raiseError(
          this.currentLine,
          `Error while processing included file "${nextPath}"`,
          error
        ));
      });

      child.begin();
    };

    processNext();
  }

  private haltWithError(error: Error) {
    this.isPaused = true;
    this.pendingChildren = Infinity; // we'll never call onEnd

    // we will stop committing immediately
    this.onData = () => Ok;
    this.onPricing = () => Ok;
    this.onBudget = () => Ok;

    this.rl.close();
    this.upstream.destroy();
    this.onError(error);
  }

  private maybeFireEnd() {
    if (this.sourceEnded && this.pendingChildren == 0) {
      this.onEnd();
    }
  }

  private raiseError(line: string, message?: string, cause?: Error) {
    return new InputStreamJournalReaderParseError(this.originalFilePath, line, this.lineCount, message ?? cause?.message ?? '', cause);
  }
}

class DelimiterSniffer extends Transform {
  private detected = false;

  constructor(private readonly onDetect: (d: LINE_ENDING) => void) { super(); }

  override _transform(chunk: Buffer, _enc: BufferEncoding, cb: () => void) {
    if (!this.detected) {
      const s = chunk.toString("utf8");
      let d: LINE_ENDING | null = null;
      if (s.includes("\r\n")) d = "\r\n";
      else if (s.includes("\n")) d = "\n";
      else if (s.includes("\r")) d = "\r";
      if (d) { this.detected = true; this.onDetect(d); }
    }

    this.push(chunk);

    cb();
  }
}

export async function sniffLineEnding(
  filePath: string,
  maxBytes = 1024 * 4,
): Promise<LINE_ENDING | undefined> {
  try {
    const fh = await open(filePath, "r");
    const buffer = Buffer.allocUnsafe(maxBytes);
    const { bytesRead } = await fh.read(buffer, 0, maxBytes, 0);
    const slice = buffer.subarray(0, bytesRead).toString("utf8");

    await fh.close();

    if (slice.includes("\r\n")) return "\r\n";
    if (slice.includes("\n")) return "\n";
    if (slice.includes("\r")) return "\r";
    return "\n";
  } catch {
    return undefined;
  }
}

const isDigit = (code: number) => code >= 48 && code <= 57;

/** Whether " HH:MM:SS" or "THH:MM:SS" starts at `i`, by character codes. */
function hasTimeAt(line: string, i: number): boolean {
  const separator = line.charCodeAt(i);
  return (separator === 32 || separator === 84) &&
    isDigit(line.charCodeAt(i + 1)) && isDigit(line.charCodeAt(i + 2)) && line.charCodeAt(i + 3) === 58 &&
    isDigit(line.charCodeAt(i + 4)) && isDigit(line.charCodeAt(i + 5)) && line.charCodeAt(i + 6) === 58 &&
    isDigit(line.charCodeAt(i + 7)) && isDigit(line.charCodeAt(i + 8));
}

/**
 * Whether an id starts at `i`: "#" after a space or tab, then eight letters
 * or digits, as ids are generated.
 */
function isIdAt(line: string, i: number): boolean {
  const before = line.charCodeAt(i - 1);
  if (before !== 32 && before !== 9) return false;
  for (let j = i + 1; j <= i + 8; j++) {
    const code = line.charCodeAt(j);
    const alphanumeric = (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
    if (!alphanumeric) return false;
  }
  return true;
}

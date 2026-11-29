import { dirname, resolve } from "path";
import { ACCOUNT_OPEN } from "../../../core/accounting/accountManager.ts";
import { PostingBuilder } from "../../../core/accounting/posting.ts";
import { TransactionBuilder } from "../../../core/accounting/transaction.ts";
import { validateMetadataKeyValPair } from "../../../core/data/ledgObject.ts";
import { NullSourceDescriptor } from "../../../core/data/sourceDescriptor.ts";
import { sniffLineEnding } from "../../../core/parsing/journal/inputStreamJournalReader.ts";
import { splitBalanceAssertion } from "../../../core/parsing/journal/postingLine.ts";
import { DefaultTransactionPipeline } from "../../../core/pipelines/transactionPipeline.ts";
import { QueryEngine } from "../../../core/reports/query/queryEngine.ts";
import { QueryPolicy } from "../../../core/reports/query/queryPolicy.ts";
import { SerializationOptions, serializeTransaction, serializeTransactionDate } from "../../../core/serialize/transaction.ts";
import { hasResult, isOk, Maybe, Ok, timestamp } from "../../../core/types.ts";
import { getUTCTodayMidnight } from "../../../core/utils/dateUtils.ts";
import { renderable } from "../../../render/embeddable.ts";
import { Span } from "../../../render/span.ts";
import { Stylable } from "../../../render/stylable.ts";
import { ArgParseError, Positionals } from "../../argparse/argparse.ts";
import { Option, OptionValue } from "../../argparse/option.ts";
import { ExitCode } from "../../context.ts";
import { LedgCommand } from "../ledg.ts";
import { appendFileSync, statSync } from "fs";
import { compareText } from "../../../core/utils/compareText.ts";
import { isBudgetFile } from "../../../core/parsing/budget/budgetFileReader.ts";

export class AddCommand extends LedgCommand {

  readonly txnBuilder = new TransactionBuilder()
    .withSource(new NullSourceDescriptor())
    .genId();

  protected readonly appendToOption = new Option({
    name: "append-to",
    alias: 'dist',
    type: "string",
    description: "File for which the transaction is to be appended to. Relative path is resolved with respect to the input file.",
    defaultValueDisplay: "<input file>",
  });

  protected readonly dateOption = new Option({
    name: "date",
    type: "datetime",
    description: "Transaction primary date.",
    defaultValueDisplay: "today",
  });
  protected readonly date2Option = new Option({
    name: "date2",
    type: "datetime",
    description: "Transaction auxiliary date.",
  });

  protected readonly resolveOption = new Option({
    name: "resolve",
    type: "boolean",
    description: "Instead of outputting the user's amount source text, resolve the numerical amount put to 10 decimal places.",
  });

  protected readonly modifierOption = new Option({
    name: "modifier",
    alias: "m",
    type: "string",
    description: `Specify a modifier of the transaction using "modifierName:JSON Value" format.`,
  });

  protected readonly pendingOption = new Option({
    name: "pending",
    alias: "!",
    type: "boolean",
    description: `Set pending.`,
  });
  protected readonly clearedOption = new Option({
    name: "cleared",
    alias: "*",
    type: "boolean",
    description: `Set pending = false.`,
  });
  protected readonly virtualOption = new Option({
    name: "virtual",
    alias: "virt",
    type: "boolean",
    description: `Set virtual.`,
  });

  private appendToVal?: string;
  private dateVal: timestamp = getUTCTodayMidnight();
  private date2Val?: timestamp;
  private resolveVal = false;
  private pendingVal = false;
  private clearedVal = false;
  private virtualVal = false;

  constructor() {
    super(
      "add",
      "Append a transaction to file. Wrap account glob in brackets (\"[...]\") for virtual postings.",
      "<txn desc> [ [<account glob> [desc:<posting desc>] <amount expr>[ =|== <balance>]] ... ] [<account glob> [desc:<posting desc>] [amount expr][ =|== <balance>]]]"
    );
  }

  override build(): void {
    super.build();

    const keep = [
      this.helpOption,
      this.fileOption,
      this.noConfigOption,
      this.debugOption,
      this.showDefaultCurrencyOption,
      // Bare amounts are written in the book's default currency
      this.defaultCurrencyOption,
      this.dpOption
    ];

    for (const key in this) {
      const val = this[key];

      if (val instanceof Option && !keep.includes(val)) {
        this.removeOption(val);
      }
    }

    this.setOption(this.appendToOption);
    this.setOption(this.dateOption);
    this.setOption(this.date2Option);
    this.setOption(this.resolveOption);
    this.setOption(this.pendingOption);
    this.setOption(this.clearedOption);
    this.setOption(this.virtualOption);
    this.setOption(this.modifierOption);

    this.unknownOptsAsPositional = true;
  }

  protected override consumeOption(opt: Option, val: OptionValue): Maybe<ArgParseError> {
    const result = super.consumeOption(opt, val);
    if (!isOk(result)) return result;

    this.appendToVal = this.appendToOption.extractValue(opt, val) ?? this.appendToVal;
    this.dateVal = this.dateOption.extractValue(opt, val) ?? this.dateVal;
    this.date2Val = this.date2Option.extractValue(opt, val) ?? this.date2Val;
    this.resolveVal = this.resolveOption.extractValue(opt, val) ?? this.resolveVal;
    this.pendingVal = this.pendingOption.extractValue(opt, val) ?? this.pendingVal;
    this.virtualVal = this.virtualOption.extractValue(opt, val) ?? this.virtualVal;

    this.clearedOption.extractValue(opt, val, opt => {
      if (opt) {
        this.pendingVal = false;
        this.clearedVal = true;
      }
    });

    const modSpec = this.modifierOption.extractValue(opt, val);

    if (modSpec) {
      const colonIdx = modSpec.indexOf(':');
      const modError = new ArgParseError(`Option "--${this.modifierOption.name}" requires "modifierName:JSON" syntax.`);

      if (colonIdx < 1) {
        return modError;
      }

      const name = modSpec.substring(0, colonIdx);
      let value: string | number | object;

      try {
        value = JSON.parse(modSpec.substring(colonIdx + 1));
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      } catch {
        // force cast into string
        value = modSpec.substring(colonIdx + 1);
      }

      const error = validateMetadataKeyValPair(name, value);

      if (error != null) {
        modError.cause = error;
        return modError;
      }

      this.txnBuilder.metadata[name] = value;
    }

    return Ok;
  }

  override async run(positionals: Positionals): Promise<Maybe> {
    const context = await this.getCLIContext();
    if (!hasResult(context)) return context;

    context.releaseConsoleBuffer(true);

    const { journal } = context;
    const { accountManager } = journal;

    const printlnRenderable = context.printlnRenderable.bind(context);

    const invalidSyntaxError = new ArgParseError("Invalid syntax. Synopsis: " + this.synopsis);

    if (positionals.length < 1) {
      return invalidSyntaxError;
    }

    if (this.isFromStdin && !this.appendToVal) {
      return new ArgParseError("--append-to cannot be neglected when --file is STDIN.");
    } else if (!this.isFromStdin && this.appendToVal) {
      this.appendToVal = resolve(dirname(this.inputFile ?? ''), this.appendToVal);
    } else if (!this.inputFile && !this.appendToVal) {
      return new ArgParseError("--append-to must be specified.");
    }

    const distFile = resolve(this.appendToVal ?? this.inputFile!);
    if (isBudgetFile(distFile)) {
      return new Error(`"${distFile}" is a budget file, which cannot hold transactions.`);
    }

    if (!statSync(distFile, { throwIfNoEntry: false })?.isFile()) {
      const answer = await context.promptLine(`"${distFile}" is not a file. Continue? `);
      if (!['y', 'yes'].includes(answer.toLowerCase().trim())) {
        console.error("Abort.");
        return new ExitCode(1);
      }
    }

    // --cleared also overrides "-m pending:true"
    if (this.clearedVal) {
      delete this.txnBuilder.metadata.pending;
    }
    if (this.pendingVal) {
      this.txnBuilder.metadata.pending = true;
    }
    if (this.virtualVal) {
      this.txnBuilder.metadata.virt = true;
    }

    this.date2Val = this.date2Val ?? this.dateVal;

    const date = this.dateVal;
    const date2 = this.date2Val;

    // A description starting with a directive keyword would be parsed as a
    // directive once written
    // Leading spaces are skipped when the journal is read
    const description = positionals[0].raw.trimStart();
    if (/^(open|close|assert|event) /.test(description)) {
      return new Error(`Description "${description}" cannot start with the word "open", "close", "assert" or "event", since it would be parsed as a directive.`);
    }
    if (/^! |^\d{1,2}:\d{2}/.test(description)) {
      return new Error(`Description "${description}" cannot start with "! " or a time, since it would be parsed as part of the header.`);
    }
    if (description.includes("\n") || description.includes("\r")) {
      return new Error(`Description "${description}" cannot contain a line break, since the header is written on one line.`);
    }

    const txnBuilder = this.txnBuilder
      .withDate(date)
      .withDate2(date2)
      .withDescription(description)
      // The new transaction is appended to the journal, and so it is read last.
      // Its insertion order is set before accounts are looked up, so that an
      // account opened on the same date is treated as open.
      .withInsertionOrder(journal.transactionStore.size());

    for (let i = 1; i < positionals.length; i++) {

      const posting = new PostingBuilder()
        .fromTransaction(txnBuilder); // copy over all metadata, including description

      // Match Account

      let acc = positionals[i].raw;

      if (acc.startsWith('[') && acc.endsWith(']')) {
        acc = acc.slice(1, -1);
        posting.metadata.virt = true;
      }

      const accStylable = new Stylable(new Span(acc)).bold(true);

      const accounts = QueryEngine.create(
        new QueryPolicy().withAccount(acc)
      ).compile().queryAccounts(journal).filter(x =>
        accountManager.getAccountStatusByContext(x.identifier, txnBuilder) === ACCOUNT_OPEN
      ).sort((a, b) => compareText(a.identifier, b.identifier));

      if (accounts.length === 0) {
        const dateStr = serializeTransactionDate(date) + (date2 !== date ? '=' + serializeTransactionDate(date2) : '');
        printlnRenderable(renderable`Error: "${accStylable}" did not match any accounts currently open at ${dateStr}.`);
        return new ExitCode(1);
      }

      let matchedAcc: string;

      if (accounts.length > 1) {
        printlnRenderable(renderable`Multiple accounts matched for: "${accStylable}"\n`);

        const padLen = Number(accounts.length).toString().length;

        accounts.forEach((acc, idx) => {
          const bulletPt = new Span((idx + 1).toString().padStart(padLen, ' '));
          printlnRenderable(renderable`  ${new Stylable(bulletPt).color('cyan')}. ${acc.identifier}`);
        });

        printlnRenderable(renderable``);

        matchedAcc = accounts[Number(await context.promptLine("Choose one: ", {
          validator: (ans: string) => !!(ans && accounts[Number(ans) - 1]),
          outputReplacer: (ans: string) => new Stylable(new Span(accounts[Number(ans) - 1].identifier)).color('greenBright'),
        })) - 1].identifier;

        printlnRenderable(renderable``);
      } else {
        matchedAcc = accounts[0].identifier;
      }

      posting.withAccountIdentifier(matchedAcc);

      // Description lookahead

      let lookahead: string | undefined = positionals[++i]?.raw; // consume

      if (lookahead?.startsWith("desc:")) {
        const description = lookahead.slice(5);
        if (description.trimStart().startsWith(";")) {
          return new Error(`Posting description "${description}" cannot start with ";", since it would be parsed as metadata.`);
        }
        posting.withDescription(description);
        lookahead = positionals[++i]?.raw; // consume another
      }

      // Per spec, when user leaves empty, it is "". The amount may end in a
      // balance assertion, as in journal files: "<amount expr> =|== <balance>"
      // Tabs become spaces, since a tab would end the posting's amount field
      const amount = splitBalanceAssertion((lookahead ?? "").replaceAll("\t", " "));
      if (amount instanceof Error) {
        return amount;
      }

      posting.withAmountString(amount.amount);
      if (amount.assertion !== undefined) {
        posting.withBalanceAssertionString(amount.assertion, amount.operator);
      }

      txnBuilder.appendPostingBuilder(posting);
    }

    const transactionPipeline = DefaultTransactionPipeline.fromJournal(journal);

    const result = transactionPipeline.processTransactions([txnBuilder]);

    if (!isOk(result)) {
      return result;
    }

    const txn = journal.transactionStore.getTransactionById(txnBuilder.id!);

    if (!txn) {
      return new Error("FATAL: New transaction is not found in memory!");
    }

    const useSourceText = !this.resolveVal;

    const format: SerializationOptions = {
      lineDelimiter: await sniffLineEnding(distFile) ?? context.lineDelimiter,
      ledgerCompatible: false,
      useSourceText,
      newLineAtStart: true,
      newLineAtEnd: false,
    };

    const serialized = serializeTransaction(txn, format);

    printlnRenderable(renderable`Append to ${new Stylable(distFile).bold(true)}:`);

    serialized.split(/\r\n|\n|\r/).forEach(line => {
      printlnRenderable(new Stylable('+ ' + line).color('green'));
    });

    const answer = await context.promptLine(`Proceed? `);
    if (!['y', 'yes'].includes(answer.toLowerCase().trim())) {
      console.error("Abort.");
      return new ExitCode(1);
    }

    try {
      appendFileSync(distFile, serialized);

      printlnRenderable(renderable`${new Stylable('Entry added.').color('greenBright').bold(true)}`);
    } catch (err) {
      return err as Error;
    }

    return Ok;
  }
}
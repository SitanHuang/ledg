import { TransactionBuilder } from "../../accounting/transaction.ts";
import { BudgetDefinition } from "../../budget/budget.ts";
import { BudgetProcessor } from "../../budget/budgetProcessor.ts";
import { BudgetResolutionError } from "../../budget/budgetResolver.ts";
import { SourceDescriptor } from "../../data/sourceDescriptor.ts";
import { InputStreamJournalReaderParseError, InputStreamSourceDescriptor } from "../../parsing/journal/inputStreamJournalReader.ts";
import { JournalReader } from "../../parsing/journal/journalReader.ts";
import { Maybe, Ok } from "../../types.ts";
import { PriceDirectiveProcessor } from "../priceDirectiveProcessor.ts";
import { TransactionProcessingError, TransactionProcessor } from "../transactionProcessor.ts";

export type JournalReaderAdapterErrorHandler = (e: Error) => void;
export type JournalReaderAdapterEndHandler = () => void;

export class JournalReaderAdapter {
  // eslint-disable-next-line @typescript-eslint/no-empty-function
  public onEnd: JournalReaderAdapterEndHandler = () => { };
  // eslint-disable-next-line @typescript-eslint/no-empty-function
  public onError: JournalReaderAdapterErrorHandler = () => { };

  setOnError(handler: JournalReaderAdapterErrorHandler) {
    this.onError = handler;
    return this;
  }
  setOnEnd(handler: JournalReaderAdapterEndHandler) {
    this.onEnd = handler;
    return this;
  }

  constructor(
    private readonly reader: JournalReader,
    private readonly txnProcessor: TransactionProcessor,
    private readonly priceDirectiveProcessor: PriceDirectiveProcessor,
    /** Resolves the budgets of included budget files; without it, they are an error. */
    private readonly budgetProcessor?: BudgetProcessor,
  ) { }

  begin(): void {
    // All pricing directives get processed first
    this.reader.setOnPricing(this.priceDirectiveProcessor.processPriceDirective.bind(this.priceDirectiveProcessor));

    const txnBuilders: TransactionBuilder[] = [];
    this.reader.setOnData((builder) => {
      txnBuilders.push(builder.withInsertionOrder(txnBuilders.length));
      return Ok;
    });

    const budgets: BudgetDefinition[] = [];
    this.reader.setOnBudget((budget) => {
      if (!this.budgetProcessor) {
        return new BudgetResolutionError("Budget files cannot be read here.", budget.source);
      }
      budgets.push(budget);
      return Ok;
    });

    this.reader
      .setOnError(err => this.onError(err instanceof BudgetResolutionError ? locate(err.source, "", err) : err))
      .setOnEnd(() => {
        const result = this.txnProcessor.processTransactions(txnBuilders);
        if (result instanceof TransactionProcessingError) {
          this.onError(locate(result.source, "Error committing TransactionBuilder.", result.cause as Error));
          return;
        }

        // Budgets refer to accounts and prices, so they come last
        const budgetResult = this.budgetProcessor?.processBudgets(budgets) ?? Ok;
        if (budgetResult instanceof BudgetResolutionError) {
          this.onError(locate(budgetResult.source, "", budgetResult));
          return;
        }

        this.onEnd();
      });

    this.reader.begin();
  }

  public promisify(): Promise<Maybe> {
    return new Promise((resolve) => {
      this.onEnd = () => {
        resolve(Ok);
      };
      this.onError = (error) => {
        resolve(error);
      };
    });
  }
  public promisifyAndBegin(): Promise<Maybe> {
    const promise = this.promisify();
    this.begin();
    return promise;
  }
}

/** An error at the source line it refers to. */
function locate(source: SourceDescriptor, message: string, cause: Error): InputStreamJournalReaderParseError {
  return new InputStreamJournalReaderParseError(
    source instanceof InputStreamSourceDescriptor ? source.filePath : '<unknown source>',
    source.sourceText ?? '<null>',
    source instanceof InputStreamSourceDescriptor ? source.lineStart : -1,
    message, cause,
  );
}

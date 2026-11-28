import { Maybe } from "../types.ts";
import { TransactionBuilder } from "../accounting/transaction.ts";
import { SourceDescriptor } from "../data/sourceDescriptor.ts";

/** An error raised while processing transactions, located at its source. */
export class TransactionProcessingError extends Error {
  protected readonly __transactionProcessingErrorBrand = undefined;

  constructor(public readonly source: SourceDescriptor, cause: Error) {
    super("Error committing TransactionBuilder.");
    this.cause = cause;
  }
}

export interface TransactionProcessor {
  /**
   * Fully validates and persists a batch of TransactionBuilders, including
   * the balance assertions that the whole journal must satisfy afterwards.
   */
  processTransactions(builders: TransactionBuilder[]): Maybe<TransactionProcessingError>;
}

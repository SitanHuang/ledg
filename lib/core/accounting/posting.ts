import { SourceDescriptor } from "../data/sourceDescriptor.ts";
import { Account, AccountIdentifier } from "./account.ts";
import { Amount } from "./amount.ts";
import { BalanceAssertionOperator, TransactionID } from "./types.ts";
import { LedgObject, LedgObjectBuilder, Metadata, UUID } from "../data/ledgObject.ts";
import { isOk, Maybe, Ok, Result, timestamp } from "../types.ts";
import { AccountAssignmentError, AccountManager } from "./accountManager.ts";
import { Transaction, TransactionBuilder } from "./transaction.ts";

export class Posting implements LedgObject {
  constructor(
    public readonly id: UUID,
    public readonly date: timestamp,
    public readonly date2: timestamp,
    public readonly description: string,
    public readonly transactionID: TransactionID,
    public readonly account: Account,
    public readonly amount: Amount,
    public readonly source: SourceDescriptor,
    public readonly metadata: Metadata = {},
    /** Expected balance of the account after this posting, if asserted. */
    public readonly balanceAssertion: Amount | undefined = undefined,
    public readonly balanceAssertionOperator: BalanceAssertionOperator = "=",
  ) {}

  /**
   * Whether the account is in brackets, or the posting or its transaction has
   * `virt: true`.
   */
  get isVirtual(): boolean {
    return this.metadata.virt === true;
  }
}

export class BoundPosting extends Posting {
  public readonly transaction: Transaction;
  constructor(
    posting: Posting,
    transaction: Transaction,
  ) {
    super(
      posting.id,
      posting.date,
      posting.date2,
      posting.description,
      posting.transactionID,
      posting.account,
      posting.amount,
      posting.source,
      posting.metadata,
      posting.balanceAssertion,
      posting.balanceAssertionOperator,
    );

    this.transaction = transaction;
  }
}

export class PostingBuilder extends LedgObjectBuilder<Posting> {
  protected transactionID?: TransactionID;
  protected accountIdentifier?: AccountIdentifier;
  protected amount?: Amount;
  protected amountString?: string;
  protected balanceAssertion?: Amount;
  protected balanceAssertionString?: string;
  protected balanceAssertionOperator: BalanceAssertionOperator = "=";
  public accountManager?: AccountManager

  constructor(
    accountManager?: AccountManager
  ) {
    super();

    this.accountManager = accountManager;
  }

  attachAccountManager(accountManager: AccountManager): this {
    this.accountManager = accountManager;
    return this;
  }

  public getTransactionID() {
    return this.transactionID;
  }
  public getAccountIdentifier() {
    return this.accountIdentifier;
  }
  public getAmount() {
    return this.amount;
  }
  public getAmountString() {
    return this.amountString;
  }
  public getBalanceAssertion() {
    return this.balanceAssertion;
  }
  public getBalanceAssertionOperator() {
    return this.balanceAssertionOperator;
  }
  public getBalanceAssertionString() {
    return this.balanceAssertionString;
  }
  /**
   * Inherits date, date2, desc, and metadata (shallow copy) from a TransactionBuilder.
   */
  fromTransaction(transaction: TransactionBuilder): this {
    this.date = transaction.date;
    this.date2 = transaction.date2;
    this.description = transaction.description;
    this.metadata = { ...transaction.metadata };
    return this;
  }

  /**
   * Read order of the posting's transaction, which places the posting among
   * account events at the same instant (see AccountAssignableObject).
   */
  public insertionOrder?: number;

  withInsertionOrder(insertionOrder: number): this {
    this.insertionOrder = insertionOrder;
    return this;
  }

  withTransactionID(transactionID: TransactionID): this {
    this.transactionID = transactionID;
    return this;
  }

  withAccountIdentifier(account: AccountIdentifier): this {
    this.accountIdentifier = account;
    return this;
  }

  withAmountString(amountString: string): this {
    this.amountString = amountString;
    return this;
  }

  withAmount(amount: Amount): this {
    this.amount = amount;
    return this;
  }

  /** Expression of the account's expected balance after this posting. */
  withBalanceAssertionString(balanceAssertionString: string, operator: BalanceAssertionOperator = "="): this {
    this.balanceAssertionString = balanceAssertionString;
    this.balanceAssertionOperator = operator;
    return this;
  }

  withBalanceAssertion(balanceAssertion: Amount): this {
    this.balanceAssertion = balanceAssertion;
    return this;
  }

  private assignedAccount?: Account;

  override isBuildable(): Maybe<Error> {
    const parentBuildable = super.isBuildable();
    if (!isOk(parentBuildable)) {
      return parentBuildable;
    }

    if (!this.accountManager)
      return new Error("AccountManager is null.");

    if (this.transactionID == null) {
      return new Error("Attempting to build a Posting with empty transactionId.");
    }
    if (this.accountIdentifier == null) {
      return new Error("Attempting to build a Posting with empty account identifier.");
    }
    if (this.amount == null) {
      return new Error("Attempting to build a Posting with empty Amount");
    }
    if (this.balanceAssertionString !== undefined && this.balanceAssertion === undefined) {
      return new Error("Attempting to build a Posting with an unevaluated balance assertion.");
    }

    const result = this.accountManager.requestAccountAssignment(this.accountIdentifier, this);
    if (result instanceof AccountAssignmentError)
      return result;

    this.assignedAccount = result;

    return Ok;
  }

  override build(): Result<Posting, Error> {
    const buildable = this.isBuildable();

    if (!isOk(buildable))
      return buildable;

    return this.buildChecked();
  }

  /**
   * Builds the posting without running isBuildable() again. Call it only after
   * isBuildable() returns Ok, which also assigns the account.
   * TransactionBuilder.build() uses it because its own isBuildable() has
   * checked every posting.
   */
  buildChecked(): Posting {
    return this.result = new Posting(
      this.id!,
      this.date!,
      this.date2!,
      this.description,
      this.transactionID!,
      this.assignedAccount!,
      this.amount!,
      this.source,
      this.metadata,
      this.balanceAssertion,
      this.balanceAssertionOperator,
    );
  }
}
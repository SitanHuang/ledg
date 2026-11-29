import { Account } from "../accounting/account.ts";
import { AccountManager } from "../accounting/accountManager.ts";
import { Amount } from "../accounting/amount.ts";
import { BalanceAssertionError, BalanceAssertionService } from "../accounting/balanceAssertionService.ts";
import { Transaction, TransactionBuilder } from "../accounting/transaction.ts";
import { balanceLayerOf } from "../accounting/types.ts";
import { TransactionAutoBalancer } from "../accounting/transactionAutoBalancer.ts";
import { TransactionValidationService } from "../accounting/transactionValidationService.ts";
import { CommitRegistry } from "../data/commitRegistry.ts";
import { Journal } from "../data/journal.ts";
import { TransactionStore } from "../data/transactionStore.ts";
import { Rational } from "../math/rational.ts";
import { AmountParseError } from "../parsing/parseErrors.ts";
import { endsWithSign, isSpace, ValueExpressionParser } from "../parsing/valueExpressionParser.ts";
import { Maybe, Ok, isNone, isOk, isSome, timestamp, unwrap } from "../types.ts";
import { CurrencyConversionService } from "../valuation/currencyConversionService.ts";
import { CurrencyProvider } from "../valuation/currencyProvider.ts";
import { PriceDirectiveProcessor } from "./priceDirectiveProcessor.ts";
import { TransactionProcessingError, TransactionProcessor } from "./transactionProcessor.ts";

export class DefaultTransactionPipeline implements TransactionProcessor, PriceDirectiveProcessor {
  constructor(
    private readonly valueParser: ValueExpressionParser,
    private readonly autoBalancer: TransactionAutoBalancer,
    private readonly validator: TransactionValidationService,
    private readonly accountManager: AccountManager,
    private readonly commitRegistry: CommitRegistry,
    private readonly store: TransactionStore,
    private readonly currencyProvider: CurrencyProvider,
    private readonly balanceAssertionService: BalanceAssertionService,
    private readonly currencyConversionService: CurrencyConversionService,
  ) { }

  static fromJournal(journal: Journal): DefaultTransactionPipeline {
    return new DefaultTransactionPipeline(
      journal.valueExpressionParser,
      journal.transactionAutoBalancer,
      journal.transactionValidationService,
      journal.accountManager,
      journal.commitRegistry,
      journal.transactionStore,
      journal.currencyProvider,
      journal.balanceAssertionService,
      journal.currencyConversionService,
    );
  }

  /**
   * Commits transactions in chronological order, with ties broken by read
   * order, in three phases:
   *
   *   1. account events: every open and close directive, so that the account
   *      status of any posting is checked against the complete timeline,
   *      whatever the date of its transaction;
   *   2. transactions: amounts, auto-balancing, account assignment, insertion;
   *   3. balance assertions: verified once every posting is known, so that a
   *      posting dated before an assertion is counted even when its
   *      transaction is dated after it.
   */
  processTransactions(builders: TransactionBuilder[]): Maybe<TransactionProcessingError> {
    const sorted = [...builders].sort((a, b) => a.date! - b.date! || a.insertionOrder - b.insertionOrder);

    for (const builder of sorted) {
      const result = this.registerAccountEvents(builder);
      if (!isOk(result)) {
        return new TransactionProcessingError(builder.source, result);
      }
    }

    for (const builder of sorted) {
      const result = this.commitTransaction(builder);
      if (!isOk(result)) {
        return new TransactionProcessingError(builder.source, result);
      }
    }

    const verified = this.balanceAssertionService.verify();
    if (verified instanceof BalanceAssertionError) {
      return new TransactionProcessingError(verified.assertion.source, verified);
    }

    return Ok;
  }

  private registerAccountEvents(builder: TransactionBuilder): Maybe<Error> {
    if (builder.accountOpened && builder.accountClosed) {
      return new Error("A transaction cannot open and close accounts at the same time.");
    }

    if (!builder.accountOpened && !builder.accountClosed) {
      return Ok;
    }

    if (builder.date === undefined) {
      return new Error("Account open/close directives require a date.");
    }

    if (builder.accountOpened) {
      if (isNone(this.accountManager.openAccount(builder.accountOpened, builder.date, builder.insertionOrder))) {
        return new Error(`Account "${builder.accountOpened}" is already open, or another directive opens or closes it at the same time.`);
      }
      return Ok;
    }

    const identifier = builder.accountClosed!;

    if (isNone(this.accountManager.closeAccount(identifier, builder.date, builder.insertionOrder))) {
      return new Error("Account cannot be closed at this time in history.");
    }

    // A closed account must be strictly zero, including the postings of the
    // closing transaction itself, by real and by virtual postings separately
    for (const layer of ["real", "virtual"] as const) {
      this.balanceAssertionService.register({
        kind: "close",
        layer,
        account: unwrap(this.accountManager.getAccount(identifier)),
        date: builder.date,
        date2: builder.date,
        order: builder.insertionOrder,
        index: Number.POSITIVE_INFINITY,
        expected: Amount.ZERO,
        source: builder.source,
      });
    }

    return Ok;
  }

  private commitTransaction(builder: TransactionBuilder): Maybe<Error> {
    builder.attachTransactionValidationService(this.validator);

    const directive = builder.balanceAssertion;
    let assertedAccount: Account | undefined;

    if (directive) {
      const account = this.accountManager.getAccount(directive.account);
      if (isNone(account)) {
        return new Error(`Account "${directive.account}" was never opened.`);
      }
      assertedAccount = account;

      const expected = this.valueParser.evaluateValueExpression(directive.amountString, this.currencyProvider);
      if (!isSome(expected))
        return expected;

      builder.withBalanceAssertionAmount(expected as Amount);
    }

    for (const pb of builder.getPostingBuilders()) {
      pb.attachAccountManager(this.accountManager);
      pb.withInsertionOrder(builder.insertionOrder);

      pb.genId();

      const amntString = pb.getAmountString();

      // evaluate amountString only if an explicit Amount object is not yet set
      if (!pb.getAmount() && amntString) {
        const amtRes = this.valueParser.evaluateValueExpression(
          amntString,
          this.currencyProvider,
        );
        if (!isSome(amtRes))
          return amtRes;

        const amnt = amtRes as Amount;

        pb.withAmount(amnt);
      }

      const assertionString = pb.getBalanceAssertionString();

      if (!pb.getBalanceAssertion() && assertionString !== undefined) {
        const assertionRes = this.valueParser.evaluateValueExpression(
          assertionString,
          this.currencyProvider,
        );
        if (!isSome(assertionRes))
          return assertionRes;

        pb.withBalanceAssertion(assertionRes as Amount);
      }
    }

    const balanceMaybe = builder.autoBalance(this.autoBalancer);
    if (!isOk(balanceMaybe)) {
      return balanceMaybe; // TransactionAutoBalanceError
    }

    const txnResult = builder.build();
    if (!isSome(txnResult)) {
      return txnResult; // Build‑time Error
    }
    const txn = txnResult as Transaction;

    builder.commitChanges(this.commitRegistry);

    const inserted = this.store.insertTransaction(txn);
    if (!isOk(inserted)) {
      return inserted;
    }

    this.registerPostingAssertions(txn);

    if (txn.balanceAssertion && assertedAccount) {
      this.balanceAssertionService.register({
        kind: "assert",
        layer: balanceLayerOf(txn.balanceAssertion.operator, txn.balanceAssertion.virtual),
        account: assertedAccount,
        date: txn.date,
        date2: txn.date2,
        order: txn.insertionOrder,
        index: Number.POSITIVE_INFINITY,
        expected: txn.balanceAssertion.expected,
        source: txn.source,
      });
    }

    return Ok;
  }

  /**
   * Registers the balance assertions written on postings; each one includes
   * the postings of its own transaction up to and including itself.
   */
  private registerPostingAssertions(txn: Transaction): void {
    const postings = txn.postings;

    for (let i = 0; i < postings.length; i++) {
      const posting = postings[i];

      if (posting.balanceAssertion === undefined) continue;

      this.balanceAssertionService.register({
        kind: "posting",
        layer: balanceLayerOf(posting.balanceAssertionOperator, posting.isVirtual),
        account: posting.account,
        date: posting.date,
        date2: posting.date2,
        order: txn.insertionOrder,
        index: i,
        expected: posting.balanceAssertion,
        source: posting.source,
      });
    }
  }

  processPriceDirective(date: timestamp, cur1Id: string, rateExpr: string): Maybe {
    const cur1 = this.currencyProvider.getOrCreateCurrencyById(cur1Id);

    let quantityStr: string;
    let cur2Id: string;
    const firstChar = rateExpr[0];

    if (firstChar === '+' || firstChar === '-' || firstChar === '.' || (firstChar >= '0' && firstChar <= '9')) {
      const quantityMatch = rateExpr.match(ValueExpressionParser.QUANTITY_REGEX);

      if (!quantityMatch) {
        return new AmountParseError(`Invalid amount format, expected quantity first in "${rateExpr}"`, rateExpr);
      }

      quantityStr = quantityMatch[0];
      cur2Id = rateExpr.slice(quantityStr.length).trim();

      if (cur2Id && !cur2Id.match(ValueExpressionParser.CURRENCY_REGEX_FULL)) {
        return new AmountParseError(`Invalid amount format, improper currency format in "${rateExpr}"`, rateExpr);
      }
    } else {
      const currencyMatch = rateExpr.match(ValueExpressionParser.CURRENCY_REGEX);

      if (!currencyMatch) {
        return new AmountParseError(`Invalid amount format, expected currency first in "${rateExpr}"`, rateExpr);
      }

      cur2Id = currencyMatch[0];

      let rest = rateExpr.slice(cur2Id.length).trim();
      if (!rest) {
        return new AmountParseError(`Missing quantity after currency in "${rateExpr}"`, rateExpr);
      }

      // a sign at the end of <currency> belongs to the quantity, as in "$-5";
      // followed by a space, as in "A- 10", it is part of the currency
      const signed = endsWithSign(cur2Id) && !isSpace(rateExpr.charCodeAt(cur2Id.length));
      if (signed) {
        if (cur2Id.endsWith("-")) rest = "-" + rest;
        cur2Id = cur2Id.substring(0, cur2Id.length - 1);
      }

      const quantityMatch = rest.match(ValueExpressionParser.QUANTITY_REGEX_FULL);
      if (!quantityMatch) {
        return new AmountParseError(`Invalid quantity format in "${rateExpr}"`, rateExpr);
      }

      quantityStr = quantityMatch[0];
    }

    const cur2 = this.currencyProvider.getOrCreateCurrencyById(cur2Id);
    const rate = Rational.parse(quantityStr); // assume by this point the quantity string has valid syntax

    this.currencyConversionService.registerConversion(cur1, cur2, rate, date);

    return Ok;
  }
}

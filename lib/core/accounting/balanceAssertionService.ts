import { SourceDescriptor } from "../data/sourceDescriptor.ts";
import { TransactionStore } from "../data/transactionStore.ts";
import { Maybe, Ok, timestamp } from "../types.ts";
import { isUtcMidnight, toUTCDatetimeString, toUTCDateString } from "../utils/dateUtils.ts";
import { Account } from "./account.ts";
import { Amount } from "./amount.ts";
import { BoundPosting } from "./posting.ts";

export type BalanceAssertionKind = "close" | "posting" | "assert";

/**
 * A claim that an account's balance equals `expected` at a position of the
 * journal, in both the primary date view (at `date`) and the auxiliary date
 * view (at `date2`).
 *
 * Positions are ordered by time, then by the read order of transactions
 * (`order`), then by the posting's line within its transaction (`index`). A
 * balance at a position includes every posting at or before it; directive
 * assertions use an `index` of Infinity so that they include all postings of
 * their own transaction.
 */
export interface BalanceAssertion {
  readonly kind: BalanceAssertionKind;
  readonly account: Account;
  readonly date: timestamp;
  readonly date2: timestamp;
  readonly order: number;
  readonly index: number;
  /** Compared exactly on every currency, without conversions. */
  readonly expected: Amount;
  readonly source: SourceDescriptor;
}

export class BalanceAssertionError extends Error {
  protected readonly __balanceAssertionErrorBrand = undefined;

  constructor(message: string, public readonly assertion: BalanceAssertion) {
    super(message);
  }
}

export class AccountClosureAssertionError extends BalanceAssertionError {
  protected readonly __accountClosureAssertionErrorBrand = undefined;
}

export type View = "date" | "date2";

const VIEWS: readonly View[] = ["date", "date2"];

/** Postings retraced in the message of a failed assertion. */
const TRACE_LENGTH = 5;
const TRACE_DESCRIPTION_LENGTH = 40;

function truncate(description: string): string {
  return description.length > TRACE_DESCRIPTION_LENGTH ?
    description.substring(0, TRACE_DESCRIPTION_LENGTH - 1) + "…" :
    description;
}

interface Position {
  time: timestamp;
  order: number;
  index: number;
}

function comparePositions(a: Position, b: Position): number {
  return a.time - b.time || a.order - b.order || a.index - b.index;
}

interface ViewBalance {
  readonly balance: Amount;
  /** Postings in the view's order, and how many of them the balance includes. */
  readonly postings: readonly BoundPosting[];
  readonly count: number;
}

interface Failure {
  readonly assertion: BalanceAssertion;
  readonly views: Record<View, ViewBalance>;
}

/**
 * Collects balance assertions while a journal is committed, and verifies them
 * once all postings are known, so that the outcome does not depend on the
 * order in which transactions were committed.
 */
export class BalanceAssertionService {
  private readonly assertions: BalanceAssertion[] = [];

  constructor(
    public readonly transactionStore: TransactionStore
  ) {}

  register(assertion: BalanceAssertion): void {
    this.assertions.push(assertion);
  }

  /**
   * The balances an assertion at the given position would compare, by date
   * and by date2.
   */
  balancesAt(
    account: Account,
    position: Pick<BalanceAssertion, "date" | "date2" | "order" | "index">,
  ): Record<View, Amount> {
    const balances: Record<View, Amount> = { date: Amount.ZERO, date2: Amount.ZERO };

    this.transactionStore.iteratePostingsByAccount(account, (posting) => {
      for (const view of VIEWS) {
        const at = { time: position[view], order: position.order, index: position.index };
        if (comparePositions(postingPosition(posting, view), at) <= 0) {
          balances[view] = balances[view].plus(posting.amount);
        }
      }
    });

    return balances;
  }

  /**
   * Verifies every registered assertion against the transaction store, and
   * returns the error of the earliest failing one.
   */
  verify(): Maybe<BalanceAssertionError> {
    const byAccount = new Map<Account, BalanceAssertion[]>();
    for (const assertion of this.assertions) {
      const group = byAccount.get(assertion.account);
      if (group) group.push(assertion);
      else byAccount.set(assertion.account, [assertion]);
    }

    let earliest: Failure | undefined;

    for (const [account, assertions] of byAccount) {
      const postings: BoundPosting[] = [];
      this.transactionStore.iteratePostingsByAccount(account, (posting) => {
        postings.push(posting);
      });

      const balances = new Map<BalanceAssertion, Partial<Record<View, ViewBalance>>>();
      for (const view of VIEWS) {
        for (const [assertion, balance] of sweep(view, postings, assertions)) {
          const entry = balances.get(assertion) ?? {};
          entry[view] = balance;
          balances.set(assertion, entry);
        }
      }

      for (const assertion of assertions) {
        const views = balances.get(assertion) as Record<View, ViewBalance>;
        const holds = VIEWS.every(view => views[view].balance.minus(assertion.expected).isStrictlyZero());

        if (!holds && (!earliest || comparePositions(positionOf(assertion, "date"), positionOf(earliest.assertion, "date")) < 0)) {
          earliest = { assertion, views };
        }
      }
    }

    return earliest ? errorFor(earliest) : Ok;
  }
}

function positionOf(assertion: BalanceAssertion, view: View): Position {
  return { time: assertion[view], order: assertion.order, index: assertion.index };
}

function postingPosition(posting: BoundPosting, view: View): Position {
  return {
    time: posting[view],
    order: posting.transaction.insertionOrder,
    index: posting.transaction.postings.indexOf(posting),
  };
}

/**
 * Computes the balance at each assertion in one pass over the account's
 * postings, both sorted by position in the given view.
 */
function sweep(
  view: View,
  postings: readonly BoundPosting[],
  assertions: readonly BalanceAssertion[],
): Map<BalanceAssertion, ViewBalance> {
  const sortedPostings = postings
    .map(posting => ({ posting, position: postingPosition(posting, view) }))
    .sort((a, b) => comparePositions(a.position, b.position));
  const sortedAssertions = [...assertions]
    .sort((a, b) => comparePositions(positionOf(a, view), positionOf(b, view)));

  const ordered = sortedPostings.map(x => x.posting);
  const result = new Map<BalanceAssertion, ViewBalance>();

  let balance = Amount.ZERO;
  let count = 0;
  for (const assertion of sortedAssertions) {
    const position = positionOf(assertion, view);
    while (count < sortedPostings.length && comparePositions(sortedPostings[count].position, position) <= 0) {
      balance = balance.plus(sortedPostings[count].posting.amount);
      count++;
    }
    result.set(assertion, { balance, postings: ordered, count });
  }

  return result;
}

const AMOUNT_FORMAT = { minFractionDigits: 0 };
const CHANGE_FORMAT = { minFractionDigits: 0, showPlus: true };

function formatAmount(amount: Amount, format = AMOUNT_FORMAT): string {
  return amount.toString(format) || "0";
}

function formatDate(time: timestamp): string {
  return isUtcMidnight(time) ? toUTCDateString(time) : toUTCDatetimeString(time);
}

function errorFor({ assertion, views }: Failure): BalanceAssertionError {
  const failing = VIEWS.filter(view => !views[view].balance.minus(assertion.expected).isStrictlyZero());
  const lines: string[] = [];

  if (assertion.kind === "close") {
    // Kept verbatim from the original closure check
    lines.push(
      `Account "${assertion.account.identifier}" cannot be closed due to non-strictly-zero balance ` +
      `of [${VIEWS.map(view => views[view].balance.toFractionString() || "ZERO").join("; ")}] ` +
      `for evaluation methods ["primary-date-only"; "auxiliary-date-only"].`
    );
  } else {
    // Name the views only when they disagree
    const agree = failing.length === 2 && views.date.balance.minus(views.date2.balance).isStrictlyZero();
    const found = agree ?
      formatAmount(views.date.balance) :
      failing.map(view => `${formatAmount(views[view].balance)} by ${view}`).join(" and ");
    const difference = (agree ? failing.slice(0, 1) : failing)
      .map(view => formatAmount(views[view].balance.minus(assertion.expected), CHANGE_FORMAT))
      .join(" and ");
    lines.push(
      `Balance assertion for "${assertion.account.identifier}" failed: expected ` +
      `${formatAmount(assertion.expected)}, but the balance is ${found} (difference ${difference}).`
    );
  }

  // Retrace the postings that make up each failing balance; views that agree
  // on every posting are shown once
  const traces = failing.map(view => ({ label: view as string, lines: traceLines(views[view], view) }));
  if (traces.length === 2 && traces[0].lines.join("\n") === traces[1].lines.join("\n")) {
    traces.splice(1, 1);
    traces[0].label = "date and date2";
  }

  for (const trace of traces) {
    if (trace.lines.length) {
      lines.push(`Last postings by ${trace.label}:`, ...trace.lines);
    } else {
      lines.push(`No postings by ${trace.label}.`);
    }
  }

  const ErrorClass = assertion.kind === "close" ? AccountClosureAssertionError : BalanceAssertionError;
  return new ErrorClass(lines.join("\n"), assertion);
}

function traceLines({ postings, count }: ViewBalance, view: View): string[] {
  const shown = postings.slice(Math.max(0, count - TRACE_LENGTH), count);
  if (!shown.length) return [];

  // Running balances, ending at the balance of the assertion
  let running = Amount.ZERO;
  for (let i = 0; i < count - shown.length; i++) {
    running = running.plus(postings[i].amount);
  }

  const rows = shown.map(posting => {
    running = running.plus(posting.amount);
    return [formatDate(posting[view]), truncate(posting.description), formatAmount(posting.amount, CHANGE_FORMAT), formatAmount(running)];
  });

  const widths = [0, 1, 2, 3].map(i => Math.max(...rows.map(row => row[i].length)));
  return rows.map(([date, description, change, total]) =>
    `  ${date.padEnd(widths[0])}  ${description.padEnd(widths[1])}  ${change.padStart(widths[2])}  ${total.padStart(widths[3])}`
  );
}

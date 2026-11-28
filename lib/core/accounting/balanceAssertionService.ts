import { SourceDescriptor } from "../data/sourceDescriptor.ts";
import { TransactionStore } from "../data/transactionStore.ts";
import { Maybe, Ok, timestamp } from "../types.ts";
import { isUtcMidnight, toUTCDatetimeString, toUTCDateString } from "../utils/dateUtils.ts";
import { Account } from "./account.ts";
import { Amount } from "./amount.ts";
import { BoundPosting } from "./posting.ts";
import { BalanceLayer } from "./types.ts";

export type BalanceAssertionKind = "close" | "posting" | "assert";

/**
 * A claim that an account's balance equals `expected` at a position of the
 * journal, in both the primary date view (at `date`) and the auxiliary date
 * view (at `date2`). The balance is the sum of the postings in `layer`: real
 * postings, virtual postings, or both.
 *
 * Positions are ordered by time, then by the read order of transactions
 * (`order`), then by the posting's line within its transaction (`index`). A
 * balance at a position includes every posting at or before it; directive
 * assertions use an `index` of Infinity so that they include all postings of
 * their own transaction.
 */
export interface BalanceAssertion {
  readonly kind: BalanceAssertionKind;
  readonly layer: BalanceLayer;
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

export function isInLayer(posting: BoundPosting, layer: BalanceLayer): boolean {
  return layer === "total" || posting.isVirtual === (layer === "virtual");
}

/** Sums of an account's real and virtual postings up to a position. */
export class LayeredBalance {
  real = Amount.ZERO;
  virtual = Amount.ZERO;
  /** Whether a virtual posting was added, even if virtual postings sum to zero. */
  hasVirtual = false;

  add(posting: BoundPosting): void {
    if (posting.isVirtual) {
      this.virtual = this.virtual.plus(posting.amount);
      this.hasVirtual = true;
    } else {
      this.real = this.real.plus(posting.amount);
    }
  }

  of(layer: BalanceLayer): Amount {
    return layer === "real" ? this.real : layer === "virtual" ? this.virtual : this.real.plus(this.virtual);
  }

  copy(): LayeredBalance {
    return Object.assign(new LayeredBalance(), this);
  }
}

interface ViewBalance {
  readonly balances: LayeredBalance;
  /** Postings in the view's order, and how many of them the balance includes. */
  readonly postings: readonly BoundPosting[];
  readonly count: number;
}

interface Failure {
  readonly assertion: BalanceAssertion;
  readonly views: Record<View, ViewBalance>;
}

function holdsIn(assertion: BalanceAssertion, view: ViewBalance): boolean {
  return view.balances.of(assertion.layer).minus(assertion.expected).isStrictlyZero();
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
   * and by date2, for each layer.
   */
  balancesAt(
    account: Account,
    position: Pick<BalanceAssertion, "date" | "date2" | "order" | "index">,
  ): Record<View, LayeredBalance> {
    const balances: Record<View, LayeredBalance> = { date: new LayeredBalance(), date2: new LayeredBalance() };

    this.transactionStore.iteratePostingsByAccount(account, (posting) => {
      for (const view of VIEWS) {
        const at = { time: position[view], order: position.order, index: position.index };
        if (comparePositions(postingPosition(posting, view), at) <= 0) {
          balances[view].add(posting);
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
        const holds = VIEWS.every(view => holdsIn(assertion, views[view]));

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
 * Computes the balances at each assertion in one pass over the account's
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

  const balances = new LayeredBalance();
  let count = 0;
  for (const assertion of sortedAssertions) {
    const position = positionOf(assertion, view);
    while (count < sortedPostings.length && comparePositions(sortedPostings[count].position, position) <= 0) {
      balances.add(sortedPostings[count].posting);
      count++;
    }
    result.set(assertion, { balances: balances.copy(), postings: ordered, count });
  }

  return result;
}

const AMOUNT_FORMAT = { minFractionDigits: 0 };
const CHANGE_FORMAT = { minFractionDigits: 0, showPlus: true };

/** Decimal places tried in turn; an amount that needs more is shown as a fraction. */
const SHORT_PRECISION = 5;
const LONG_PRECISION = 10;

/**
 * Formats an amount without hiding a difference: amounts that do not fit in
 * a few decimal places are shown with more, or as exact fractions.
 */
function formatAmount(amount: Amount, format: typeof AMOUNT_FORMAT & { showPlus?: boolean } = AMOUNT_FORMAT): string {
  const fits = (precision: number) =>
    amount.getEntries().every(({ value }) => value.eq(value.round(precision)));

  if (fits(SHORT_PRECISION)) {
    return amount.toString({ ...format, displayPrecision: SHORT_PRECISION }) || "0";
  }
  return fits(LONG_PRECISION) ?
    amount.toString({ ...format, displayPrecision: LONG_PRECISION }) :
    amount.toFractionString();
}

function formatDate(time: timestamp): string {
  return isUtcMidnight(time) ? toUTCDateString(time) : toUTCDatetimeString(time);
}

function errorFor({ assertion, views }: Failure): BalanceAssertionError {
  const { layer, expected } = assertion;
  const failing = VIEWS.filter(view => !holdsIn(assertion, views[view]));
  const balanceIn = (view: View) => views[view].balances.of(layer);

  // Name the views only when they disagree
  const agree = failing.length === 2 && balanceIn("date").minus(balanceIn("date2")).isStrictlyZero();
  const found = agree ?
    formatAmount(balanceIn("date")) :
    failing.map(view => `${formatAmount(balanceIn(view))} by ${view}`).join(" and ");

  const lines: string[] = [];

  if (assertion.kind === "close") {
    lines.push(`Account "${assertion.account.identifier}" cannot be closed: its ${layer} balance is ${found}, not zero.`);
  } else {
    const difference = (agree ? failing.slice(0, 1) : failing)
      .map(view => formatAmount(balanceIn(view).minus(expected), CHANGE_FORMAT))
      .join(" and ");
    lines.push(
      `Balance assertion for "${assertion.account.identifier}" failed: expected ` +
      `${formatAmount(expected)}, but the ${layer} balance is ${found} (difference ${difference}).`
    );
  }

  // Give the real and virtual sums when the account has virtual postings
  lines.push(...perView(failing, view => hintLines(views[view].balances)));

  // Retrace the postings that make up each failing balance; views that agree
  // on every posting are shown once
  const traces = failing.map(view => ({ label: view as string, lines: traceLines(views[view], view, layer) }));
  if (traces.length === 2 && traces[0].lines.join("\n") === traces[1].lines.join("\n")) {
    traces.splice(1, 1);
    traces[0].label = "date and date2";
  }

  const kind = layer === "total" ? "" : `${layer} `;
  for (const trace of traces) {
    if (trace.lines.length) {
      lines.push(`Last ${kind}postings by ${trace.label}:`, ...trace.lines);
    } else {
      lines.push(`No ${kind}postings by ${trace.label}.`);
    }
  }

  const ErrorClass = assertion.kind === "close" ? AccountClosureAssertionError : BalanceAssertionError;
  return new ErrorClass(lines.join("\n"), assertion);
}

/**
 * Lines for each failing view, prefixed "By <view>: ", or once unprefixed when
 * both views give the same lines.
 */
function perView(failing: readonly View[], linesOf: (view: View) => string[]): string[] {
  const all = failing.map(linesOf);
  if (all.length === 2 && all[0].join("\n") !== all[1].join("\n")) {
    return failing.flatMap((view, i) => all[i].map(line => `By ${view}: ${line}`));
  }
  return all[0] ?? [];
}

function hintLines(balances: LayeredBalance): string[] {
  const lines: string[] = [];

  if (balances.hasVirtual) {
    lines.push(
      `Real postings sum to ${formatAmount(balances.real)} and virtual postings to ` +
      `${formatAmount(balances.virtual)}, a total of ${formatAmount(balances.of("total"))}.`
    );
  }

  return lines;
}

function traceLines({ postings, count }: ViewBalance, view: View, layer: BalanceLayer): string[] {
  const counted = postings.slice(0, count).filter(posting => isInLayer(posting, layer));
  const shown = counted.slice(Math.max(0, counted.length - TRACE_LENGTH));
  if (!shown.length) return [];

  // Running balances, ending at the balance of the assertion
  let running = Amount.ZERO;
  for (let i = 0; i < counted.length - shown.length; i++) {
    running = running.plus(counted[i].amount);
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

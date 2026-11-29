import { Account } from "../accounting/account.ts";
import { Amount } from "../accounting/amount.ts";
import { SourceDescriptor } from "../data/sourceDescriptor.ts";
import { Maybe, Ok, timestamp } from "../types.ts";
import { Currency } from "../valuation/currency.ts";
import { Period, PeriodCalculator, ReportPeriodInterval } from "../reports/reportPolicy.ts";
import { Rational } from "../math/rational.ts";

/** A `key = value` line of a budget file, as written. */
export interface BudgetEntry {
  readonly key: string;
  readonly value: string;
  readonly source: SourceDescriptor;
}

/** A `[section]` of a budget file and its lines, as written. */
export interface BudgetDefinition {
  readonly name: string;
  readonly source: SourceDescriptor;
  readonly entries: readonly BudgetEntry[];
}

export type TrackerKind = "goal" | "limit" | "track";

/** Query options written in a budget file, and where. */
export interface BudgetOptions {
  readonly text: string;
  readonly source: SourceDescriptor;
}

/**
 * A tracker sums the postings matched by its own query, in its currency, and
 * measures the sum against a range from `start` to `target`. A tracker of
 * kind "track" has no target and shows only the sum.
 */
export interface Tracker {
  readonly kind: TrackerKind;
  readonly name: string;
  readonly start: Amount;
  readonly target: Amount;
  /**
   * A target that uses `{Name}` for the sum of another tracker; it is
   * evaluated when the budget is reported.
   */
  readonly targetExpression?: string;
  readonly currency: Currency;
  readonly options?: BudgetOptions;
  readonly source: SourceDescriptor;
}

/** The budget of one account; repeated lines add up. */
export interface AccountBudget {
  readonly account: Account;
  readonly amount: Amount;
  readonly currency: Currency;
  readonly sources: readonly SourceDescriptor[];
}

export interface BudgetWindow {
  readonly from: timestamp;
  readonly to: timestamp;
}

export class Budget {
  constructor(
    public readonly name: string,
    public readonly source: SourceDescriptor,
    /** Start of the budget, or of its first period. */
    public readonly from: timestamp,
    /** Exclusive end of the budget, or of its last period. */
    public readonly to: timestamp | undefined,
    /** Set for budgets that repeat. */
    public readonly period: ReportPeriodInterval | undefined,
    public readonly currency: Currency | undefined,
    public readonly options: BudgetOptions | undefined,
    public readonly trackers: readonly Tracker[],
    public readonly accounts: readonly AccountBudget[],
  ) { }

  /**
   * The window of the budget that contains `at`: the whole budget, or the
   * period of a repeating budget. Before the first period, the first period;
   * after the last, the last.
   */
  windowAt(at: timestamp): BudgetWindow {
    if (!this.period) {
      return { from: this.from, to: this.to! };
    }

    const periods = this.periods(at);
    const found = periods.find(period => period.contains(at)) ??
      (at < this.from ? periods[0] : periods[periods.length - 1]);

    return { from: found.from!, to: found.to! };
  }

  /**
   * How many periods' worth of the amounts the dates [from, to) cover: 1 for
   * a whole budget or period, 2 for two whole months of a monthly budget, and
   * a fraction for part of one, such as a last period that `to` cuts short.
   */
  share(from: timestamp, to: timestamp): Rational {
    // As fractions, so that a sixth of an amount is not rounded first
    const ratio = (part: number, whole: number) => new Rational(BigInt(part), BigInt(whole)).reduce();
    if (!this.period) {
      return ratio(to - from, this.to! - this.from);
    }

    const periods = this.periods(to, true);
    const length = (p: Period) => p.to! - p.from!;
    let share = new Rational(0n);

    for (const period of periods) {
      const overlap = Math.min(period.to!, to) - Math.max(period.from!, from);
      if (overlap > 0) share = share.plus(ratio(overlap, length(period)));
    }
    // Before the first period, at the first period's length
    if (from < this.from) {
      share = share.plus(ratio(Math.min(this.from, to) - from, length(periods[0])));
    }
    return share;
  }

  isActiveAt(at: timestamp): boolean {
    return at >= this.from && (this.to === undefined || at < this.to);
  }

  private periods(at: timestamp, ignoreEnd = false): readonly Period[] {
    const period = this.period!;
    const lengthGuess = (period.dayInterval + period.monthInterval * 31 + period.yearInterval * 366) * 86_400_000;
    const open = Math.max(at, this.from) + 2 * lengthGuess;
    const end = this.to === undefined ? open : ignoreEnd ? Math.max(this.to, open) : this.to;

    return new PeriodCalculator(this.from, end, period).build();
  }
}

export class BudgetStore {
  private readonly budgets = new Map<string, Budget>();

  add(budget: Budget): Maybe<Error> {
    if (this.budgets.has(budget.name)) {
      return new Error(`Budget "${budget.name}" is defined twice.`);
    }

    this.budgets.set(budget.name, budget);
    return Ok;
  }

  get(name: string): Budget | undefined {
    return this.budgets.get(name);
  }

  all(): Budget[] {
    return [...this.budgets.values()];
  }

  size(): number {
    return this.budgets.size;
  }
}

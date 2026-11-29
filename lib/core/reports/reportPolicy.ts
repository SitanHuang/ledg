import { timestamp } from "../types.ts";
import { AccountGlob } from "./query/accountGlob.ts";
import { QueryPolicy } from "./query/queryPolicy.ts";

export type ValuationStrategy = "eop" | "txnDate" | timestamp;
export type SortStrategy = "accountId" | "asc" | "desc";

export class ReportPolicy extends QueryPolicy {
  /**
   * Inclusive, min date. Can NOT be plus/minus infinity. This differs from
   * QueryPolicy.from, which is the low-level filtering for postings, as the
   * report's starting period date.
   */
  reportFrom?: timestamp;
  /**
   * Exclusive, max date. Can NOT be plus/minus infinity. This differs from
   * QueryPolicy.to, which is the low-level filtering for postings, as the
   * report's ending period date.
   */
  reportTo?: timestamp;

  /**
   * The period interval within the `from` -> `to` window.
   */
  reportPeriodInterval?: ReportPeriodInterval;

  /**
   * The currency that all amounts should be convert to in a report. Undefined
   * value leaves amounts unconverted.
   */
  valuationCurrencyId?: string;

  /**
   * Valuation strategy that amount conversions should occur.
   *   - eop - at End of Reporting Period
   *   - txnDate - at the primary date of the transaction (since
   *     TransactionValidationService mandates that the transaction must balance
   *     at transaction primary date)
   *   - `timestamp` - any custom valuation date
   */
  valuationStrategy: ValuationStrategy = "txnDate";

  /**
   * A cumulative report aggregates the sum of each period from all periods
   * before it.
   */
  cumulative = false;

  /**
   * Accumulates sub-account totals to their parents.
   *
   * Tree view example:
   *   ```
   *   Expense         0
   *     Car           1
   *       Gas         2
   *       Maintenance 1
   *   ```
   *
   *   With sumParent=true, becomes:
   *   ```
   *   Expense         4
   *     Car           4
   *       Gas         2
   *       Maintenance 1
   *   ```
   *
   * Under `tree`=false, all parent accounts will be shown in the report,
   * including accounts that do not exist (e.g., never explicitly opened/created
   * by the user.).
   */
  sumParent = false;

  /**
   * Maximum depth of account levels displayed. Regardless of the `sumParent`
   * option, accounts below the `maxDepth` will be summed to their parents.
   *
   * Tree view example:
   *   ```
   *   Expense 0
   *     Car   1
   *       Gas 2
   *   ```
   *
   *   With maxDepth=2, becomes:
   *   ```
   *   Expense 0
   *     Car   3
   *   ```
   *
   */
  maxDepth = Infinity;

  /**
   * Minimum depth of top-level display items.
   *
   * Tree-view example:
   *   ```
   *   Expense 0
   *     Car   1
   *       Gas 2
   *   ```
   *
   *   With minDepth=2, becomes:
   *   ```
   *   Expense.Car  1
   *     Gas        2
   *   ```
   *
   * In non-tree-view mode, `minDepth` has no effects UNLESS `sumParent` is
   * enabled. In that case, the sumParent will stop at the requested `minDepth`.
   * Example:
   *
   *   ```
   *   Expense.Car     1
   *   Expense.Car.Gas 2
   *   ```
   *
   *   With minDepth=2 & sumParent=true, becomes:
   *   ```
   *   Expense.Car     3
   *   Expense.Car.Gas 2
   *   ```
   *   With minDepth=0 & sumParent=true, becomes:
   *   ```
   *   Expense         3
   *   Expense.Car     3
   *   Expense.Car.Gas 2
   *   ```
   *
   */
  minDepth = 0;

  /**
   * Hides any entries with zero amounts, regardless of account status.
   */
  hideZero = false;

  /**
   * Enables account tree view.
   */
  tree = false;

  /**
   * Sorting strategy of the report.
   *   - "accountId" - sorts by account identifier in ascending order
   *   - "asc" | "desc" - sorts by total aggregate amount in
   *     ascending/descending order across all periods
   */
  sortStrategy: SortStrategy = "accountId";

  /**
   * Flips the sign of amounts.
   */
  inversion = false;

  withSortStrategy(strategy: SortStrategy): this {
    this.sortStrategy = strategy;
    return this;
  }

  withInversion(inversion: boolean): this {
    this.inversion = inversion;
    return this;
  }

  withValuationCurrencyId(currencyId: string): this {
    this.valuationCurrencyId = currencyId;
    return this;
  }

  withValuationStrategy(strategy: ValuationStrategy): this {
    this.valuationStrategy = strategy;
    return this;
  }

  withReportPeriodInterval(dayInterval: timestamp, monthInterval: timestamp, yearInterval: timestamp): this {
    this.reportPeriodInterval = dayInterval == 0 && monthInterval == 0 && yearInterval == 0 ? undefined : new ReportPeriodInterval(dayInterval, monthInterval, yearInterval);
    return this;
  }

  withSingleReportPeriod(): this {
    this.reportPeriodInterval = ReportPeriodInterval.SINGLE_PERIOD_INTERVAL;
    return this
  }

  withSumParent(sumParent: boolean): this {
    this.sumParent = sumParent;
    return this;
  }

  withMaxDepth(maxDepth: number): this {
    this.maxDepth = maxDepth;
    return this;
  }

  withMinDepth(minDepth: number): this {
    this.minDepth = minDepth;
    return this;
  }

  withCumulative(cumulative: boolean): this {
    this.cumulative = cumulative;
    return this;
  }

  withHideZero(hideZero: boolean): this {
    this.hideZero = hideZero;
    return this;
  }

  withTree(tree: boolean): this {
    this.tree = tree;
    return this;
  }

  withReportFrom(reportFrom: timestamp): this {
    this.reportFrom = reportFrom;
    return this;
  }

  withReportTo(reportTo: timestamp): this {
    this.reportTo = reportTo;
    return this;
  }

  private _periods?: Period[];
  private _indexer?: PeriodIndexer;

  /**
   * Returns immutable list of period buckets, lazily computed.
   * Each bucket is `[from, to)` capped to [`this.reportFrom`, `this.reportTo`].
   */
  periods(): readonly Period[] {
    if (this.reportFrom === undefined || this.reportTo === undefined) {
      // Unbounded period

      if (this.reportPeriodInterval?.isFinite()) {
        throw new Error("Repeating periods, such as --monthly, need both --from and --to.");
      }
      this.withSingleReportPeriod();

      const singlePeriod = new Period(this.reportFrom, this.reportTo);
      this._periods = [singlePeriod];

      this._indexer = {
        indexOf: (ts) => singlePeriod.contains(ts) ? 0 : -1
      };

      return this._periods;
    }

    if (!this.reportPeriodInterval) {
      throw new Error("reportPeriodInterval not set");
    }

    if (!this._periods) {
      const periods = this._periods = new PeriodCalculator(
        this.reportFrom,
        this.reportTo,
        this.reportPeriodInterval,
      ).build();
      this._indexer = new BoundedPeriodIndexer(periods, this.reportPeriodInterval);
    }
    return this._periods;
  }

  /**
   * O(1) bucket index for a timestamp, or -1 if outside the report range.
   */
  bucketIndex(ts: timestamp): number {
    if (!this._indexer) this.periods(); // triggers lazy build
    return this._indexer!.indexOf(ts);
  }

  override copy(): ReportPolicy {
    const copy = new ReportPolicy();

    // copy.from = this.from;
    // copy.to = this.to;
    // copy.useDate = this.useDate;
    // copy.realOnly = this.realOnly;
    // copy.clearedOnly = this.clearedOnly;
    // copy.pendingOnly = this.pendingOnly;
    Object.assign(copy, this);
    copy.modifiers = new Map(this.modifiers);
    if (this.accountGlob) {
      copy.accountGlob = new AccountGlob(this.accountGlob.pattern);
    }

    // copy.reportFrom = this.reportFrom;
    // copy.reportTo = this.reportTo;
    copy.reportPeriodInterval = this.reportPeriodInterval
      ? new ReportPeriodInterval(
        this.reportPeriodInterval.dayInterval,
        this.reportPeriodInterval.monthInterval,
        this.reportPeriodInterval.yearInterval,
      )
      : undefined;
    // copy.valuationCurrencyId = this.valuationCurrencyId;
    // copy.valuationStrategy = this.valuationStrategy;
    // copy.cumulative = this.cumulative;
    // copy.sumParent = this.sumParent;
    // copy.maxDepth = this.maxDepth;
    // copy.minDepth = this.minDepth;
    // copy.hideZero = this.hideZero;
    // copy.tree = this.tree;
    // copy.sortStrategy = this.sortStrategy;
    // copy.inversion = this.inversion;
    return copy;
  }
}

export class ReportPeriodInterval {
  constructor(
    public dayInterval = 0,
    public monthInterval = 0,
    public yearInterval = 0,
  ) {}

  public static readonly SINGLE_PERIOD_INTERVAL = new ReportPeriodInterval(Infinity, Infinity, Infinity);

  isFinite() {
    return Number.isFinite(this.dayInterval) && Number.isFinite(this.monthInterval) && Number.isFinite(this.yearInterval);
  }
}

export class Period {
  readonly from?: timestamp; // inclusive
  readonly to?: timestamp; // exclusive

  constructor(from: timestamp | undefined, to: timestamp | undefined) {
    if (from && to && to <= from) {
      throw new RangeError("Period `to` must be after `from`");
    }

    this.from = from;
    this.to = to;
  }

  contains(ts: timestamp): boolean {
    return !(
      (this.from !== undefined && ts < this.from) ||
      (this.to !== undefined && ts >= this.to)
    );
  }
}

function addToDate(
  d: Date,
  years = 0,
  months = 0,
  days = 0,
): Date {
  const nd = new Date(d.getTime());

  nd.setUTCFullYear(nd.getUTCFullYear() + years);
  nd.setUTCMonth(nd.getUTCMonth() + months);
  nd.setUTCDate(nd.getUTCDate() + days);

  return nd;
}

/** Adds years and months to a date, clamping the day to the end of a shorter month. */
function addToDateClamped(d: Date, years: number, months: number): Date {
  const totalMonths = d.getUTCFullYear() * 12 + d.getUTCMonth() + years * 12 + months;
  const year = Math.floor(totalMonths / 12);
  const month = totalMonths - year * 12;
  const lastDay = daysInMonth(year, month);

  const nd = new Date(d.getTime());
  nd.setUTCFullYear(year, month, Math.min(d.getUTCDate(), lastDay));
  return nd;
}

// function monthsBetween(a: Date, b: Date): number {
//   return (b.getUTCFullYear() - a.getUTCFullYear()) * 12 + // year
//     (b.getUTCMonth() - a.getUTCMonth()) // month
//     - (b.getUTCDate() < a.getUTCDate() ? 1 : 0); // if end's day is before start’s day, it isn't a full month yet
// }

const MS_PER_DAY = 86_400_000;

/**
 * Builds an array of consecutive Period objects that exactly cover the window
 * [`from`, `to`) using the supplied interval.
 */
export class PeriodCalculator {
  private readonly start: Date;
  private readonly end: Date;
  private readonly intv: ReportPeriodInterval;

  constructor(from: timestamp, to: timestamp, intv: ReportPeriodInterval) {
    if (to <= from) {
      throw new RangeError("`to` must be > `from`");
    }
    this.start = new Date(from);
    this.end = new Date(to);
    this.intv = intv;
  }

  build(): Required<Period>[] {
    const { yearInterval, monthInterval, dayInterval } = this.intv;
    if (yearInterval === 0 && monthInterval === 0 && dayInterval === 0) {
      throw new Error("ReportPeriodInterval cannot be all zeros");
    }

    if (
      dayInterval === Infinity ||
      monthInterval === Infinity ||
      yearInterval === Infinity
    ) {
      // exactly one bucket – from start (inclusive) to end (exclusive)
      return [new Period(this.start.getTime(), this.end.getTime()) as Required<Period>];
    }

    const periods: Required<Period>[] = [];
    let curStart = this.start;

    // Month and year intervals start a whole number of intervals after
    // this.start, so that monthly periods from Jan 31 start on Feb 28, then
    // Mar 31, instead of drifting. Intervals with days step from the previous
    // start, as they always have.
    const anchored = dayInterval === 0;
    for (let k = 1; curStart < this.end; k++) {
      const nxt = anchored ?
        addToDateClamped(this.start, yearInterval * k, monthInterval * k) :
        addToDate(curStart, yearInterval, monthInterval, dayInterval);
      const curEndMs = Math.min(nxt.getTime(), this.end.getTime());
      periods.push(new Period(curStart.getTime(), curEndMs) as Required<Period>);
      curStart = nxt;
    }
    return periods;
  }
}

interface PeriodIndexer {
  indexOf(ts: timestamp): number;
}

class BoundedPeriodIndexer implements PeriodIndexer {
  /**
   * Sorted periods.
   */
  private readonly periods: readonly Required<Period>[];
  private readonly intv: ReportPeriodInterval;
  private readonly msPerDayIntv: number; // pre‑calc for day‑only path
  private readonly totalMonthsIntv: number;

  constructor(periods: readonly Required<Period>[], intv: ReportPeriodInterval) {
    this.periods = periods;
    this.intv = intv;
    this.msPerDayIntv = intv.dayInterval * MS_PER_DAY;
    this.totalMonthsIntv = intv.yearInterval * 12 + intv.monthInterval;

    // this is needed for binary search
    for (let i = 1;i < periods.length;i++) {
      if (periods[i].from <= periods[i - 1].from || periods[i].to <= periods[i - 1].to) {
        throw new Error("Report periods must be increasing.")
      }
    }
  }

  /**
   * Returns -1 when ts is out of range.
   */
  indexOf(ts: timestamp): number {
    if (ts < this.periods[0].from || ts >= this.periods[this.periods.length - 1].to) {
      return -1;
    }

    // Fast, O(1) path - uniform *day* intervals; experimentally proven to be
    // faster than binary search at all period lengths
    if (this.intv.dayInterval > 0 && this.totalMonthsIntv === 0) {
      const idx = Math.floor((ts - this.periods[0].from) / this.msPerDayIntv);
      return idx < this.periods.length && this.periods[idx].contains(ts) ? idx : -1;
    }

    // if (this.periods.length > 131072) { // 131072 is experimentally proven lmao
    //   // O(1) path - uniform month/year intervals (no day component)
    //   if (this.intv.dayInterval === 0 && this.totalMonthsIntv > 0) {
    //     const tsDate = new Date(ts);
    //     const mDiff = monthsBetween(this.baseDate, tsDate);
    //     const idx = Math.floor(mDiff / this.totalMonthsIntv);
    //     return idx < this.periods.length && this.periods[idx].contains(ts) ? idx : -1;
    //   }
    // }

    // Mixed interval fallback - O(log(n))
    return this.mapFallback(ts);
  }

  /**
   * Binary search over periods.
   */
  private mapFallback(ts: number): number {
    const periods = this.periods;
    let lo = 0;
    let hi = periods.length - 1;

    while (lo <= hi) {
      // unsigned right-shift is a fast way to floor((lo + hi) / 2)
      const mid = (lo + hi) >>> 1;
      const p = periods[mid];

      if (ts < p.from) {
        hi = mid - 1;
      } else if (ts >= p.to) {
        lo = mid + 1;
      } else {
        return mid;
      }
    }

    return -1;
  }
}

/**
 * The number of days in a month (0 to 11), computed rather than taken from
 * Date.UTC, since it reads years 0 to 99 as 1900 to 1999.
 */
function daysInMonth(year: number, month: number): number {
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  return month === 1 ? (leap ? 29 : 28) : [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month];
}

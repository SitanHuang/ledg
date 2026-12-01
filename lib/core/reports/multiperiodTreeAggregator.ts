import { Account, AccountIdentifier } from "../accounting/account.ts";
import { Amount } from "../accounting/amount.ts";
import { Journal } from "../data/journal.ts";
import { Rational } from "../math/rational.ts";
import { isNone, isOk, isSome, Maybe, Ok, Result, timestamp } from "../types.ts";
import { ValuationPolicy } from "../valuation/policy.ts";
import { QueryEngineExecutor } from "./query/queryEngineExecutor.ts";
import { Period, ReportPolicy } from "./reportPolicy.ts";
import { compareText } from "../utils/compareText.ts";

export class MultiperiodTreeAggregator {
  private periods: readonly Period[];
  private rootItem!: MultiperiodTreeItem;

  constructor(
    public readonly journal: Journal,
    private readonly queryEngineExecutor: QueryEngineExecutor,
    private readonly reportPolicy: ReportPolicy,
  ) {
    this.periods = this.reportPolicy.periods();
  }

  execute(): Result<MultiperiodTreeItem> {
    const table = new MultiperiodTable(this.periods, this.reportPolicy);

    this.populateAllAccounts(table);
    this.executeQuery(table);

    // An account that was not open during the reported dates is shown only
    // when its starting balance, once valued, is not zero in some period,
    // which a closed account can have with --vs=txnDate. Balances are
    // checked before buckets are made, since there can be many such accounts
    for (const [identifier, base] of this.notOpenBalances) {
      if (!this.isZeroInEveryPeriod(base)) {
        table.getOrCreateBucket(identifier).baseAmount = base;
      }
    }

    // accumulate table buckets
    // valuate
    // invert
    // sum to root bucket
    // max-depth
    // min-depth
    // sum-parent
    // hide-zero
    // put to struct

    this.rootItem = new MultiperiodTreeItem(this.reportPolicy, table);

    // invert
    // accumulate table buckets
    this.invertAccumulate(table);

    // valuate
    const result = this.valuate(table);
    if (!isOk(result)) {
      return result;
    }

    // sum to root bucket
    this.sumToRootBuckets(table);

    // max depth
    if (Number.isFinite(this.reportPolicy.maxDepth)) {
      table.maxDepth();
    }

    // min-depth
    if (this.reportPolicy.minDepth > 1) {
      table.minDepth();
    }

    // sum-parent
    if (this.reportPolicy.sumParent) {
      table.sumParents();
    }

    // hide-zero
    if (this.reportPolicy.hideZero) {
      table.hideZero();
    }

    // put to struct
    table.map.keys().forEach((key) => {
      this.rootItem.putAccount(key);
    });

    this.rootItem.build();

    return this.rootItem;
  }

  debugCSV(dp: number) {
    return this.rootItem.debugCSV(this.reportPolicy, dp);
  }

  private valuate(table: MultiperiodTable): Maybe {
    const { currencyConversionService, currencyProvider } = this.journal;
    const { valuationStrategy, valuationCurrencyId } = this.reportPolicy;
    const valuationCurrency = valuationCurrencyId ? currencyProvider.getOrCreateCurrencyById(valuationCurrencyId) : undefined;

    if (!valuationCurrency || valuationStrategy === "txnDate") { // txnDate performed at query time
      return Ok;
    }

    for (const val of table.map.values()) {
      const { buckets, periods } = val;
      for (let i = 0; i < buckets.length; i++) {
        const valuationDate = this.valuationDateOf(periods[i]);
        if (valuationDate === undefined) {
          return new Error("Valuation at end of period cannot occur for unbounded period end dates.");
        }

        const result = buckets[i].convertToAmount(valuationCurrency, currencyConversionService, new ValuationPolicy(valuationDate));

        if (isNone(result)) {
          // error = new SourceableError(`Failed to convert amount "${amount.toFractionString()}" to currency ${valuationCurrency.id} at transaction primary date.`, posting.transaction.source.sourceText ?? '[Unknown source]');
          // return "stop";

          // ignore
          continue;
        }

        buckets[i] = result;
      }
    }

    return Ok;
  }

  /** The date at which the amounts of a period are valued, or undefined when a period without an end is valued at its end. */
  private valuationDateOf(period: Period): timestamp | undefined {
    const { valuationStrategy } = this.reportPolicy;
    if (typeof valuationStrategy === 'number') return valuationStrategy;
    if (period.to === undefined) return undefined;
    return period.from !== undefined ? Math.max(period.to - 1, period.from) : period.to - 1;
  }

  /**
   * Whether a starting balance is zero in every period once valued. The
   * balance is the same in every period, and so only its valuation differs.
   */
  private isZeroInEveryPeriod(base: Amount): boolean {
    if (base.isStrictlyZero()) return true;

    const { currencyConversionService, currencyProvider } = this.journal;
    const { valuationStrategy, valuationCurrencyId } = this.reportPolicy;
    // Without valuation, or with valuation at posting dates, the balance is already as reported and so not zero
    if (!valuationCurrencyId || valuationStrategy === "txnDate") return false;

    const currency = currencyProvider.getOrCreateCurrencyById(valuationCurrencyId);
    return this.periods.every((period) => {
      const date = this.valuationDateOf(period);
      if (date === undefined) return false;
      const valued = base.convertToAmount(currency, currencyConversionService, new ValuationPolicy(date));
      return isSome(valued) && valued.isStrictlyZero();
    });
  }

  private invertAccumulate(table: MultiperiodTable) {
    table.map.values().forEach((buckets) => {
      if (this.reportPolicy.cumulative) {
        buckets.accumulate();
      }
      if (this.reportPolicy.inversion) {
        buckets.invert();
      }
    });
  }

  private sumToRootBuckets(table: MultiperiodTable) {
    this.rootItem.buckets.clear();

    table.map.values().forEach((buckets) => {
      this.rootItem.buckets.addBucketsFrom(buckets);
    });
  }

  private executeQuery(table: MultiperiodTable) {
    const { queriedAccounts } = this;
    const { currencyConversionService, currencyProvider } = this.journal;
    const { valuationStrategy, valuationCurrencyId } = this.reportPolicy;
    const useLedgObjDate = this.reportPolicy.useLedgObjDate.bind(this.reportPolicy);

    const valuationPolicy = new ValuationPolicy(0);
    const valuationCurrency = valuationCurrencyId ? currencyProvider.getOrCreateCurrencyById(valuationCurrencyId) : undefined;

    this.queryEngineExecutor.executePostings(this.journal, (posting) => {
      let amount = posting.amount;

      const date = useLedgObjDate(posting);

      if (!queriedAccounts.has(posting.account.identifier)) {
        return;
      }

      if (valuationCurrency && valuationStrategy == "txnDate") {
        // TRANSACTION PRIMARY DATE BY SPEC
        valuationPolicy.valuationDate = posting.transaction.date;

        const result = amount.convertToAmount(valuationCurrency, currencyConversionService, valuationPolicy);

        if (isNone(result)) {
          // error = new SourceableError(`Failed to convert amount "${amount.toFractionString()}" to currency ${valuationCurrency.id} at transaction primary date.`, posting.transaction.source.sourceText ?? '[Unknown source]');
          // return "stop";

          // ignore
        } else {
          amount = result;
        }
      }

      // An account that was not open has no postings during the reported
      // dates, and so only its starting balance is kept, rather than a bucket
      // for each period
      if (this.notOpenAccounts.has(posting.account.identifier)) {
        const { cumulative, reportFrom } = this.reportPolicy;
        if (cumulative && reportFrom !== undefined && date < reportFrom) {
          const identifier = posting.account.identifier;
          this.notOpenBalances.set(identifier, (this.notOpenBalances.get(identifier) ?? Amount.ZERO).plus(amount));
        }
        return;
      }

      table.accept(posting.account.identifier, date, amount)
    });
  }

  private queriedAccounts = new Set<AccountIdentifier>();
  /** Queried accounts that were not open during the reported dates. */
  private notOpenAccounts = new Set<AccountIdentifier>();
  private notOpenBalances = new Map<AccountIdentifier, Amount>();

  private populateAllAccounts(table: MultiperiodTable) {
    const { accountManager } = this.journal;
    const { reportPolicy } = this;

    const matchedAccounts = new Set(this.queryEngineExecutor.queryAccounts(this.journal));
    const openedAccounts = reportPolicy.reportFrom !== undefined && reportPolicy.reportTo !== undefined ?
      accountManager.getAccountsEverOpenedDuringRange(reportPolicy.reportFrom, reportPolicy.reportTo) : undefined;

    // Postings to every queried account are summed, since an account closed
    // before the report still counts toward the report's starting balances
    this.queriedAccounts = new Set();
    this.notOpenAccounts = new Set();
    this.notOpenBalances = new Map();
    for (const account of matchedAccounts) {
      this.queriedAccounts.add(account.identifier);
      if (!openedAccounts || openedAccounts.has(account)) {
        table.getOrCreateBucket(account.identifier);
      } else {
        this.notOpenAccounts.add(account.identifier);
      }
    }
  }
}

export type MultiperiodTableKey = typeof MultiperiodTable.MinDepthHiddenKeys | string;

export function isMinDepthHiddenKey(x: unknown) {
  return MultiperiodTable.isMinDepthHiddenKey(x);
}

class MultiperiodTable {
  static readonly MinDepthHiddenKeys: unique symbol = Symbol("(Upper-level accounts)");

  static isMinDepthHiddenKey(x: unknown): x is typeof MultiperiodTable.MinDepthHiddenKeys {
    return x === MultiperiodTable.MinDepthHiddenKeys;
  }

  map = new Map<MultiperiodTableKey, MultiperiodTableBuckets>();

  constructor(
    readonly periods: readonly Period[],
    readonly policy: ReportPolicy,
  ) {}

  getOrCreateBucket(key: MultiperiodTableKey): MultiperiodTableBuckets {
    let result = this.map.get(key);
    if (!result) {
      this.map.set(key, result = new MultiperiodTableBuckets(this.periods, this.policy));
    }
    return result;
  }

  accept(accountId: AccountIdentifier, ts: timestamp, amount: Amount) {
    this.getOrCreateBucket(accountId).accept(ts, amount);
  }

  sumParents() {
    const copy = new MultiperiodTable(this.periods, this.policy);

    for (const [key, buckets] of this.map.entries()) {
      if (MultiperiodTable.isMinDepthHiddenKey(key)) {
        // there's no parent to the "(Upper-level accounts)"
        copy.map.set(key, buckets);
        continue;
      }

      const splitGroups = Account.splitIdentifier(key);

      // Recursively put a single entire path to tree
      const currentPath = [];
      for (let i = 0; i < splitGroups.length; i++) {
        currentPath.push(splitGroups[i]);

        const distKey = Account.joinDelimitedGroups(currentPath);
        copy.getOrCreateBucket(distKey).addBucketsFrom(buckets);
      }
    }

    this.map = copy.map;
  }

  hideZero() {
    for (const [key, buckets] of this.map.entries()) {
      if (buckets.isAllZero()) {
        this.map.delete(key);
      }
    }
  }

  minDepth() {
    const copy = new MultiperiodTable(this.periods, this.policy);

    const depth = this.policy.minDepth;

    const hiddenBuckets = copy.getOrCreateBucket(MultiperiodTable.MinDepthHiddenKeys);

    let hasAccount = false;

    for (const [key, buckets] of this.map.entries()) {
      if (MultiperiodTable.isMinDepthHiddenKey(key)) {
        continue;
      }

      const splitGroups = Account.splitIdentifier(key);
      if (splitGroups.length < depth) {
        hasAccount = true;

        hiddenBuckets.addBucketsFrom(buckets);
      } else {
        // Accounts that strip to the same name are added together
        copy.getOrCreateBucket(Account.joinDelimitedGroups(splitGroups.slice(depth - 1))).addBucketsFrom(buckets);
      }
    }

    if (!hasAccount) {
      // ^ We shouldn't rely on hide-zero since if user has --hz=false, we still
      // shouldn't show this if there's no depth < min-depth accounts. But if
      // there's accounts, we should show them and whether they have amounts in
      // them is hide-zero's job.
      copy.map.delete(MultiperiodTable.MinDepthHiddenKeys);
    }

    this.map = copy.map;
  }

  maxDepth() {
    const copy = new MultiperiodTable(this.periods, this.policy);

    const depth = this.policy.maxDepth;

    for (const [key, buckets] of this.map.entries()) {
      if (MultiperiodTable.isMinDepthHiddenKey(key)) {
        // there's no parent to the "(Upper-level accounts)"
        copy.map.set(key, buckets);
        continue;
      }

      const splitGroups = Account.splitIdentifier(key);
      let dist = key;
      if (splitGroups.length > depth) {
        dist = Account.joinDelimitedGroups(splitGroups.slice(0, depth))
      }

      copy.getOrCreateBucket(dist).addBucketsFrom(buckets);
    }

    this.map = copy.map;
  }
}


export class MultiperiodTableBuckets {
  baseAmount: Amount = Amount.ZERO;
  readonly buckets: Amount[] = [];

  constructor(
    readonly periods: readonly Period[],
    readonly policy: ReportPolicy,
  ) {
    this.clear();
  }

  clear() {
    this.baseAmount = Amount.ZERO;
    for (let i = 0;i < this.periods.length;i++) {
      this.buckets[i] = Amount.ZERO;
    }
  }

  accept(ts: timestamp, amount: Amount) {
    const policy = this.policy;

    const bucketIdx = policy.bucketIndex(ts);

    if (bucketIdx >= 0) {
      this.buckets[bucketIdx] = this.buckets[bucketIdx].plus(amount);
    }

    if (policy.cumulative && policy.reportFrom !== undefined && ts < policy.reportFrom) {
      this.baseAmount = this.baseAmount.plus(amount);
    }
  }

  accumulate() {
    for (let i = 0; i < this.buckets.length; i++) {
      this.buckets[i] = this.buckets[i].plus(i == 0 ? this.baseAmount : this.buckets[i - 1]);
    }
  }
  invert() {
    this.baseAmount = this.baseAmount.times(Rational.NEGATIVE_ONE);
    for (let i = 0; i < this.buckets.length; i++) {
      this.buckets[i] = this.buckets[i].times(Rational.NEGATIVE_ONE);
    }
  }

  addBucketsFrom(buckets: MultiperiodTableBuckets | Amount[], multiplier?: Rational) {
    (buckets instanceof MultiperiodTableBuckets ? buckets.buckets : buckets).forEach((val, idx) => {
      if (multiplier) {
        val = val.times(multiplier);
      }

      this.buckets[idx] = this.buckets[idx].plus(val);
    });
  }

  bucketsTotal(): Amount {
    return this.buckets.reduce((prev, cur) => prev.plus(cur), Amount.ZERO);
  }

  debugStrings() {
    return this.buckets.map(a => a.toString());
  }

  isAllZero(): boolean {
    for (const a of this.buckets) {
      if (!a.isStrictlyZero()) {
        return false;
      }
    }
    return true;
  }
}

export class MultiperiodTreeItem {
  public buckets: MultiperiodTableBuckets;
  public readonly periods: readonly Period[];

  public selfTotal: Amount = Amount.ZERO;
  public childrenTotal: Amount = Amount.ZERO;
  public grandTotal: Amount = Amount.ZERO;

  public children = new Map<MultiperiodTableKey, MultiperiodTreeItem>();

  constructor(
    public readonly reportPolicy: ReportPolicy,
    public readonly trackingTable: MultiperiodTable,
    public readonly trackKey?: MultiperiodTableKey,
    public depth = 0,
  ) {
    this.periods = reportPolicy.periods();
    this.buckets = new MultiperiodTableBuckets(this.periods, reportPolicy);
  }

  putAccount(key: MultiperiodTableKey) {
    if (MultiperiodTable.isMinDepthHiddenKey(key)) {
      if (this.depth !== 0) throw 'FATAL. ParentSymbol encountered at sub-root level.';

      this.children.set(key, this.getOrCreateDirectChild(key));
      return;
    }

    if (!this.reportPolicy.tree) {
      this.children.set(key, this.getOrCreateDirectChild(key));
      return;
    }

    const splitGroups = Account.splitIdentifier(key);

    // Recursively put a single entire path to tree
    const parentGroups = [];
    let parent: MultiperiodTreeItem = this;
    for (let i = 0;i < splitGroups.length;i++) {
      parentGroups.push(splitGroups[i]);

      const childKey = Account.joinDelimitedGroups(parentGroups);
      parent = parent.getOrCreateDirectChild(childKey);
    }
  }

  build() {
    this.buckets = this.trackKey ?
      this.trackingTable.getOrCreateBucket(this.trackKey) :
      this.buckets; // retain root-level buckets summed by Aggregator

    this.selfTotal = this.buckets.bucketsTotal();

    this.walkChildrenInternal(x => {
      x.build();

      this.childrenTotal = this.childrenTotal.plus(x.grandTotal);
    });

    this.grandTotal = this.selfTotal.plus(this.childrenTotal);
  }

  get displayedName(): MultiperiodTableKey {
    if (!this.trackKey) {
      return "";
    }

    if (MultiperiodTable.isMinDepthHiddenKey(this.trackKey)) {
      return this.trackKey;
    }

    if (!this.reportPolicy.tree) {
      return this.trackKey;
    }

    return Account.splitIdentifier(this.trackKey).at(-1) ?? this.trackKey;
  }

  get displayedAmounts(): Amount[] {
    return this.buckets.buckets;
  }

  walkChildrenRecursive(fn: (c: MultiperiodTreeItem) => void) {
    const children = this.sortedChildren();
    for (const child of children) {
      fn(child); // Top-down order
      child.walkChildrenRecursive(fn);
    }
  }

  private sortedChildren(): MultiperiodTreeItem[] {
    const kids = Array.from(this.children.values());
    const { sortStrategy } = this.reportPolicy;

    if (sortStrategy === "accountId") {
      // "(Upper-level accounts)" is last
      kids.sort((a, b) => typeof a.trackKey == 'symbol' ? 1 : typeof b.trackKey == 'symbol' ? -1 : compareText(a.trackKey!, b.trackKey!))
    } else {
      const asc = sortStrategy === "asc";
      // With --sum-parent, an account's own total already includes its children
      const total = (item: MultiperiodTreeItem) => this.reportPolicy.sumParent ? item.selfTotal : item.grandTotal;
      kids.sort((a, b) => {
        const cmp = total(a).naiveCompareTo(total(b));
        return asc ? cmp : -cmp;
      });
    }
    return kids;
  }

  private walkChildrenInternal(fn: (c: MultiperiodTreeItem) => void) {
    for (const child of this.children.values()) {
      fn(child);
    }
  }

  private getOrCreateDirectChild(key: MultiperiodTableKey): MultiperiodTreeItem {
    let result = this.children.get(key);
    if (!result) {
      this.children.set(key, result = new MultiperiodTreeItem(
        this.reportPolicy,
        this.trackingTable,
        key,
        this.depth + 1
      ));
    }
    return result;
  }

  debugCSV(policy: ReportPolicy, displayPrecision: number): string {
    const headers = [
      `"Account"`,
      `"Depth"`,
      ...this.periods.map(p => `"${p.from ? new Date(p.from).toISOString() : '-inf'} => ${p.to ? new Date(p.to).toISOString() : 'inf'}"`)
    ];
    const lines: string[] = [headers.join(",")];

    const treeMode = policy.tree;

    const walk = (node: MultiperiodTreeItem) => {
      if (node.depth > 0) {
        const depth = treeMode ? node.depth : 1;
        const row = [
          `"${node.displayedName.toString()}"`,
          `"${depth}"`,
          ...node.displayedAmounts.map(a => `"${displayPrecision < Infinity ? a.toString({ displayPrecision }) : a.toFractionString()}"`)
        ];
        lines.push(row.join(","));
      }
    };

    this.walkChildrenRecursive(walk);

    return lines.join("\n");
  }
}
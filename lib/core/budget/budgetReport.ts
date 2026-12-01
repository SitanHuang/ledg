import { Account } from "../accounting/account.ts";
import { Amount } from "../accounting/amount.ts";
import { BoundPosting } from "../accounting/posting.ts";
import { Journal } from "../data/journal.ts";
import { SourceDescriptor } from "../data/sourceDescriptor.ts";
import { Rational } from "../math/rational.ts";
import { QueryEngine } from "../reports/query/queryEngine.ts";
import { QueryPolicy } from "../reports/query/queryPolicy.ts";
import { ReportPolicy } from "../reports/reportPolicy.ts";
import { isNone, timestamp } from "../types.ts";
import { toUTCDateString } from "../utils/dateUtils.ts";
import { Currency } from "../valuation/currency.ts";
import { ValuationPolicy } from "../valuation/policy.ts";
import { Budget, BudgetWindow, TrackerKind } from "./budget.ts";
import { BudgetResolutionError, evaluateBudgetAmount, plainMessage, replaceReferences } from "./budgetResolver.ts";
import { compareText } from "../utils/compareText.ts";

export type BudgetStatus = "good" | "warn" | "bad" | "neutral";
export type PaceUnit = "day" | "week" | "month";

export interface BudgetRow {
  readonly kind: TrackerKind;
  readonly label: string;
  readonly currency: Currency;
  readonly start: Rational;
  readonly target: Rational;
  readonly used: Rational;
  /** Progress from start to target; 1 when the target is reached. */
  readonly ratio: number;
  readonly remaining: Rational;
  /** Where the line ends up at the current rate; undefined before or after the window. */
  readonly projected?: Rational;
  /** What is left per remaining pace unit; undefined once the window is over. */
  readonly perUnitLeft?: Rational;
  readonly status: BudgetStatus;
  /** Account rows only: depth in the tree, and whether the row has its own budget. */
  readonly depth: number;
  readonly account?: Account;
  readonly budgeted: boolean;
  /** With --subaccounts, the accounts a tracker's sum is made of. */
  readonly subaccounts?: readonly BudgetRow[];
  /** Whether the target was scaled to the length of the reported dates. */
  readonly scaled?: boolean;
}

export interface BudgetReport {
  readonly budget: Budget;
  readonly window: BudgetWindow;
  /** Factor the amounts were scaled by for a custom window. */
  readonly scale: number;
  /** Elapsed fraction of the window, from 0 to 1. */
  readonly elapsed: number;
  readonly paceUnit: PaceUnit;
  readonly trackers: readonly BudgetRow[];
  /** Account rows in tree order, parents before children. */
  readonly accounts: readonly BudgetRow[];
}

export interface BudgetReportOptions {
  readonly window: BudgetWindow;
  readonly scale: number | Rational;
  readonly now: timestamp;
  /** Query options of the budget and of the command, for account budgets. */
  readonly accountPolicy: ReportPolicy;
  /** Query options of the budget, of the tracker and of the command. */
  readonly trackerPolicy: (index: number) => ReportPolicy | BudgetResolutionError;
  /** Also list the unbudgeted accounts under each budgeted account, and those in each tracker's sum. */
  readonly subaccounts?: boolean;
  /** The command's filters, which every line must also pass. */
  readonly commandFilters?: QueryPolicy;
}

const DAY = 86_400_000;
const ZERO = new Rational(0n);

/** Before this much of the window has passed, projections are too noisy to color by. */
const MIN_ELAPSED_FOR_PACE = 0.05;

/** How far past the target a projection may go before a limit turns from yellow to red. */
const LIMIT_TOLERANCE = 1.2;
/** How short of the target a projection may fall before a goal turns from yellow to red. */
const GOAL_TOLERANCE = 0.8;

export function computeBudgetReport(
  journal: Journal,
  budget: Budget,
  options: BudgetReportOptions,
): BudgetReport | BudgetResolutionError {
  const { window, now } = options;
  const length = window.to - window.from;
  const elapsed = Math.min(Math.max((now - window.from) / length, 0), 1);
  const paceUnit: PaceUnit = length <= 62 * DAY ? "day" : length <= 400 * DAY ? "week" : "month";
  const unitsLeft = (window.to - Math.max(now, window.from)) / unitLength(paceUnit);
  const scale = options.scale instanceof Rational ? options.scale : Rational.fromNumber(options.scale);

  const pace = { elapsed, unitsLeft, started: now >= window.from, ended: now >= window.to };

  // Trackers: every sum first, since targets may refer to them
  const sums: { used: Rational, cumulative: boolean, baseline: Rational, byAccount: Map<Account, Rational> }[] = [];
  for (let i = 0; i < budget.trackers.length; i++) {
    const tracker = budget.trackers[i];
    const policy = options.trackerPolicy(i);
    if (policy instanceof BudgetResolutionError) return policy;

    const byAccount = new Map<Account, Rational>();
    const used = sumPostings(journal, policy, options.commandFilters, window, tracker.currency, tracker.source, () => true,
      options.subaccounts ? (posting, value) => {
        byAccount.set(posting.account, (byAccount.get(posting.account) ?? ZERO).plus(value));
      } : undefined);
    if (used instanceof BudgetResolutionError) return used;

    // A balance projects from where it stood when the window began; only a
    // running window is projected
    let baseline = ZERO;
    if (policy.cumulative && pace.started && !pace.ended) {
      // With --eop, the balance is valued at the end of the window as the sum
      // is, and so a price is needed for that date only
      const before = sumPostings(journal, policy, options.commandFilters, { from: window.from, to: window.from }, tracker.currency, tracker.source, () => true,
        undefined, window.to - 1);
      if (before instanceof BudgetResolutionError) return before;
      baseline = before.total;
    }
    sums.push({ used: used.total, cumulative: policy.cumulative, baseline, byAccount });
  }

  const trackers: BudgetRow[] = [];
  for (let i = 0; i < budget.trackers.length; i++) {
    const tracker = budget.trackers[i];
    const { used, cumulative, baseline, byAccount } = sums[i];
    const start = valueIn(tracker.start, tracker.currency);

    let target: Rational;
    let scaled = false;
    if (tracker.targetExpression) {
      // Sums already cover the reported dates, so these targets are not scaled
      const evaluated = evaluateTarget(journal, budget, i, sums.map(s => s.used));
      if (evaluated instanceof BudgetResolutionError) return evaluated;
      target = valueIn(evaluated, tracker.currency);
    } else {
      target = valueIn(tracker.target, tracker.currency);
      // A balance is not scaled with the window; a flow is
      if (!cumulative) {
        const written = target;
        target = start.plus(target.minus(start).times(scale));
        scaled = !target.minus(written).isZero();
      }
    }

    const tracked = row(tracker.kind, tracker.name, tracker.currency, start, target, used, pace, { baseline, scaled });
    if (!options.subaccounts) {
      trackers.push(tracked);
      continue;
    }

    // Sorted by name. A balance's accounts have no baseline of their own, so they are not projected
    const subaccounts = [...byAccount]
      .filter(([, value]) => !value.isZero())
      .sort(([a], [b]) => compareText(a.identifier, b.identifier))
      .map(([account, value]) => {
        const sub = row("track", account.identifier, tracker.currency, ZERO, ZERO, value, pace, { depth: 1, budgeted: false, account });
        return cumulative ? { ...sub, projected: undefined } : sub;
      });
    trackers.push({ ...tracked, subaccounts });
  }

  // Account budgets, as a tree
  const accounts = accountRows(journal, budget, options, scale, pace);
  if (accounts instanceof BudgetResolutionError) return accounts;

  return { budget, window, scale: scale.toNumber(), elapsed, paceUnit, trackers, accounts };
}

interface Pace {
  readonly elapsed: number;
  readonly unitsLeft: number;
  readonly started: boolean;
  readonly ended: boolean;
}

/** Evaluates a target that refers to other trackers' sums as `{Name}`. */
function evaluateTarget(
  journal: Journal,
  budget: Budget,
  index: number,
  sums: readonly Rational[],
): Amount | BudgetResolutionError {
  const tracker = budget.trackers[index];

  const text = replaceReferences(tracker.targetExpression!, (name) => {
    const referred = budget.trackers.findIndex(t => t.name === name);
    const { numerator, denominator } = sums[referred];
    // As a fraction, without rounding
    return `([${numerator} ${budget.trackers[referred].currency.id}] / ${denominator})`;
  });

  // Bare numbers, as in "{Food} + [5]", are in the tracker's currency
  const value = evaluateBudgetAmount(journal, text, tracker.currency);
  if (value instanceof Error) {
    return new BudgetResolutionError(`The target of "${tracker.name}" is invalid: ${plainMessage(value)}`, tracker.source);
  }
  return value;
}

function row(
  kind: TrackerKind,
  label: string,
  currency: Currency,
  start: Rational,
  target: Rational,
  used: Rational,
  pace: Pace,
  extra: RowExtra = {},
): BudgetRow {
  const { depth = 0, budgeted = true, account, projected: projectedOverride, baseline = ZERO, scaled = false } = extra;
  const running = pace.started && !pace.ended && pace.elapsed > 0;
  // At the current pace from where the line stood when the window began
  const linear = () => baseline.plus(used.minus(baseline).div(Rational.fromNumber(pace.elapsed)));

  // A sum without a target only shows the sum, and where it is heading
  if (kind === "track") {
    const projected = running ? linear() : undefined;
    return {
      kind, label, currency, start, target, used, ratio: NaN, remaining: ZERO, projected,
      status: "neutral", depth, account, budgeted, scaled,
    };
  }

  const span = target.minus(start);
  const moved = used.minus(start);
  // With no span, any move past the start is infinitely far, in its direction
  const ratio = span.isZero() ? (moved.isZero() ? 1 : moved.toNumber() > 0 ? Infinity : -Infinity) : moved.div(span).toNumber();
  const remaining = target.minus(used);

  let projected: Rational | undefined;
  let perUnitLeft: Rational | undefined;
  // A limit used in full is not projected, unless it is a parent whose
  // children head elsewhere
  const settledAtTarget = kind === "limit" && remaining.isZero() && !projectedOverride;
  if (running && !settledAtTarget) {
    projected = projectedOverride ?? linear();
  }
  if (!pace.ended && pace.unitsLeft > 0) {
    // With less than one unit left, all that is left is for this unit
    perUnitLeft = remaining.div(Rational.fromNumber(Math.max(pace.unitsLeft, 1)));
  }

  const projectedRatio = projected && !span.isZero() ? projected.minus(start).div(span).toNumber() : ratio;
  const status = statusOf(kind, ratio, projectedRatio, pace, projected !== undefined);

  return { kind, label, currency, start, target, used, ratio, remaining, projected, perUnitLeft, status, depth, account, budgeted, scaled };
}

interface RowExtra {
  /** Account rows: depth in the tree, and whether the row has its own budget. */
  readonly depth?: number;
  readonly budgeted?: boolean;
  readonly account?: Account;
  /** For parents: the total of their children's projections and their own pace. */
  readonly projected?: Rational;
  /** Where the line stood when the window began: 0 for a change, the balance for --cumulative. */
  readonly baseline?: Rational;
  readonly scaled?: boolean;
}

function statusOf(kind: TrackerKind, ratio: number, projectedRatio: number, pace: Pace, projected: boolean): BudgetStatus {
  const settled = pace.ended || pace.elapsed >= MIN_ELAPSED_FOR_PACE;

  if (kind === "limit") {
    if (ratio > 1) return "bad";
    // Used in full, as with rent paid at the start of a month
    if (ratio === 1 && !projected) return "good";
    if (!settled) return "neutral";
    const outlook = pace.ended ? ratio : projectedRatio;
    return outlook <= 1 ? "good" : outlook <= LIMIT_TOLERANCE ? "warn" : "bad";
  }

  if (ratio >= 1) return "good";
  if (!settled) return "neutral";
  const outlook = pace.ended ? ratio : projectedRatio;
  return outlook >= 1 ? "good" : outlook >= GOAL_TOLERANCE ? "warn" : "bad";
}

interface Node {
  readonly id: string;
  readonly depth: number;
  account?: Account;
  currency?: Currency;
  own?: { amount: Amount, sources: readonly SourceDescriptor[] };
  readonly children: Node[];
  budget: Rational;
  used: Rational;
  /** Used by postings to the account itself, or to unlisted accounts under it. */
  ownUsed: Rational;
  /** With --cumulative, `used` when the window began. */
  baseline: Rational;
  /** With --cumulative, `ownUsed` when the window began. */
  ownBaseline: Rational;
  /** An unlisted account under a listed one, shown with --subaccounts. */
  readonly unlisted?: boolean;
}

function accountRows(
  journal: Journal,
  budget: Budget,
  options: BudgetReportOptions,
  scale: Rational,
  pace: Pace,
): BudgetRow[] | BudgetResolutionError {
  if (!budget.accounts.length) return [];

  // Every budgeted account and its parents
  const nodes = new Map<string, Node>();
  const roots: Node[] = [];

  const nodeFor = (id: string): Node => {
    let node = nodes.get(id);
    if (node) return node;

    const segments = Account.splitIdentifier(id);
    node = { id, depth: segments.length - 1, children: [], budget: ZERO, used: ZERO, ownUsed: ZERO, baseline: ZERO, ownBaseline: ZERO };
    nodes.set(id, node);

    if (segments.length > 1) {
      nodeFor(segments.slice(0, -1).join(Account.DELIMITER)).children.push(node);
    } else {
      roots.push(node);
    }
    return node;
  };

  for (const line of budget.accounts) {
    const node = nodeFor(line.account.identifier);
    node.account = line.account;
    node.currency = line.currency;
    node.own = { amount: line.amount, sources: line.sources };
  }

  for (const node of nodes.values()) {
    const account = journal.accountManager.getAccount(node.id);
    if (account instanceof Account) node.account ??= account;
  }

  // A parent without its own line takes the budget's currency, or its first child's
  const currencyOf = (node: Node): Currency => {
    node.currency ??= budget.currency ?? currencyOf(node.children[0]);
    return node.currency;
  };
  for (const node of nodes.values()) currencyOf(node);

  // A balance is not scaled with the window, as with cumulative trackers
  const cumulative = options.accountPolicy.cumulative;
  const ownScale = cumulative ? Rational.ONE : scale;
  const scaling = !ownScale.minus(Rational.ONE).isZero();
  const running = pace.started && !pace.ended && pace.elapsed > 0;

  // Budgets roll up into parents, converted at the end of the window
  const valuationDate = options.window.to - 1;
  const rollUp = (node: Node): BudgetResolutionError | undefined => {
    let total = node.own ? valueIn(node.own.amount, node.currency!).times(ownScale) : ZERO;

    for (const child of node.children) {
      const error = rollUp(child);
      if (error) return error;

      const converted = convert(journal, child.budget, child.currency!, node.currency!, valuationDate);
      if (converted === undefined) {
        return new BudgetResolutionError(
          `There is no price to convert ${child.currency!.id} into ${node.currency!.id} on ` +
          `${toUTCDateString(valuationDate)}, to add the budget of "${child.id}" to "${node.id}".`,
          child.own?.sources[0] ?? budget.source,
        );
      }
      total = total.plus(converted);
    }

    node.budget = total;
    return undefined;
  };
  for (const root of roots) {
    const error = rollUp(root);
    if (error) return error;
  }

  // Used amounts: every posting counts toward its account and each listed parent
  const byCurrency = new Map<Currency, Node[]>();
  for (const node of nodes.values()) {
    const list = byCurrency.get(node.currency!) ?? [];
    list.push(node);
    byCurrency.set(node.currency!, list);
  }

  const unlisted = new Map<string, Node>();
  for (const [currency, list] of byCurrency) {
    const wanted = new Set(list.map(node => node.id));
    // A missing price is reported at a line in this currency
    const source = list.find(node => node.own)?.own?.sources[0] ?? budget.source;
    const accept = (posting: BoundPosting) => Account.splitIdentifier(posting.account.identifier).some((_, i, segments) =>
      wanted.has(segments.slice(0, i + 1).join(Account.DELIMITER)));
    const add = (field: "used" | "baseline", ownField: "ownUsed" | "ownBaseline") => (posting: BoundPosting, value: Rational) => {
      const segments = Account.splitIdentifier(posting.account.identifier);
      let deepest: Node | undefined;
      for (let i = 0; i < segments.length; i++) {
        const node = nodes.get(segments.slice(0, i + 1).join(Account.DELIMITER));
        if (!node) continue;
        deepest = node;
        if (node.currency === currency) node[field] = node[field].plus(value);
      }
      // Postings to an account itself, or to unlisted accounts under it
      if (deepest?.currency !== currency) return;
      deepest[ownField] = deepest[ownField].plus(value);

      // Add each unlisted account between the listed one and the posting's account, in the listed one's currency
      if (!options.subaccounts) return;
      let parent = deepest;
      for (let i = deepest.depth + 1; i < segments.length; i++) {
        const id = segments.slice(0, i + 1).join(Account.DELIMITER);
        let node = unlisted.get(id);
        if (!node) {
          const account = journal.accountManager.getAccount(id);
          node = {
            id, depth: i, children: [], budget: ZERO, used: ZERO, ownUsed: ZERO, baseline: ZERO, ownBaseline: ZERO, currency, unlisted: true,
            account: account instanceof Account ? account : undefined,
          };
          unlisted.set(id, node);
          parent.children.push(node);
        }
        node[field] = node[field].plus(value);
        parent = node;
      }
    };

    const sum = sumPostings(journal, options.accountPolicy, options.commandFilters, options.window, currency, source, accept, add("used", "ownUsed"));
    if (sum instanceof BudgetResolutionError) return sum;

    // A balance is projected from where it stood when the window began, with
    // the same valuation as the sum
    if (cumulative && running) {
      const window = options.window;
      const before = sumPostings(journal, options.accountPolicy, options.commandFilters, { from: window.from, to: window.from }, currency, source,
        accept, add("baseline", "ownBaseline"), window.to - 1);
      if (before instanceof BudgetResolutionError) return before;
    }
  }

  // A parent heads where its children head, plus the pace of postings to
  // itself and to unlisted accounts under it; so rent paid at the start of a
  // month is not projected twice
  const projections = new Map<Node, Rational>();
  if (running) {
    const elapsed = Rational.fromNumber(pace.elapsed);
    const linear = (baseline: Rational, used: Rational) => baseline.plus(used.minus(baseline).div(elapsed));
    const project = (node: Node): Rational => {
      const own = node.used.minus(node.budget).isZero() && node.own ? node.used : undefined;
      if (!node.children.some(child => !child.unlisted)) {
        return own ?? linear(node.baseline, node.used);
      }

      // Only what children are projected to add beyond what they used is
      // converted, since the parent's sum already includes what they used
      let children = ZERO;
      for (const child of node.children.filter(child => !child.unlisted)) {
        const change = project(child).minus(child.used);
        children = children.plus(convert(journal, change, child.currency!, node.currency!, valuationDate) ?? change);
      }

      const total = node.used.plus(children).plus(linear(node.ownBaseline, node.ownUsed).minus(node.ownUsed));
      projections.set(node, total);
      return total;
    };
    roots.forEach(project);
  }

  // Tree order: parents first, children by name
  const rows: BudgetRow[] = [];
  const visit = (node: Node) => {
    // Unlisted accounts show only what they used and where it is heading
    if (node.unlisted) {
      if (isZeroBranch(node)) return;
      rows.push(row("track", node.id, node.currency!, ZERO, ZERO, node.used, pace, {
        depth: node.depth, budgeted: false, account: node.account, baseline: node.baseline,
      }));
    } else {
      rows.push(row("limit", node.id, node.currency!, ZERO, node.budget, node.used, pace, {
        depth: node.depth, budgeted: !!node.own, account: node.account, projected: projections.get(node), baseline: node.baseline,
        scaled: scaling && !node.budget.isZero(),
      }));
    }
    [...node.children].sort((a, b) => compareText(a.id, b.id)).forEach(visit);
  };
  [...roots].sort((a, b) => compareText(a.id, b.id)).forEach(visit);

  return rows;
}

/**
 * Sums the postings matched by `policy` in the window (or up to its end, for
 * cumulative policies), converted into `currency`.
 */
function sumPostings(
  journal: Journal,
  policy: ReportPolicy,
  filters: QueryPolicy | undefined,
  window: BudgetWindow,
  currency: Currency,
  source: SourceDescriptor,
  accept: (posting: BoundPosting) => boolean,
  onValue?: (posting: BoundPosting, value: Rational) => void,
  /** The date of --eop valuation. */
  eopDate = window.to - 1,
): { total: Rational } | BudgetResolutionError {
  const query = policy.copy();
  query.from = policy.cumulative ? undefined : window.from;
  query.to = window.to;

  const strategy = policy.valuationStrategy;
  const sign = policy.inversion ? Rational.fromNumber(-1) : Rational.fromNumber(1);
  let total = ZERO;
  let error: BudgetResolutionError | undefined;

  const executor = filters ? QueryEngine.and(query, filters) : QueryEngine.create(query).compile();
  executor.executePostings(journal, (posting) => {
    if (!accept(posting)) return;

    // Converted at the primary date, as in other reports, whichever date is queried
    const date = strategy === "txnDate" ? posting.date :
      strategy === "eop" ? eopDate :
        strategy;

    const value = convertAmount(journal, posting.amount, currency, date);
    if (value === undefined) {
      error = new BudgetResolutionError(
        `There is no price to convert ${posting.amount.toString()} into ${currency.id} on ` +
        `${toUTCDateString(date)} (posting to "${posting.account.identifier}" on ${toUTCDateString(posting.date)}).`,
        source,
      );
      return "stop";
    }

    const signed = value.times(sign);
    total = total.plus(signed);
    onValue?.(posting, signed);
  });

  return error ?? { total };
}

function convertAmount(journal: Journal, amount: Amount, currency: Currency, date: timestamp): Rational | undefined {
  const entries = amount.getEntries();
  if (entries.length === 0) return ZERO;
  if (entries.length === 1 && entries[0].currency === currency) return entries[0].value;

  const converted = amount.convertToAmount(currency, journal.currencyConversionService, new ValuationPolicy(date));
  return isNone(converted) ? undefined : valueIn(converted, currency);
}

function convert(journal: Journal, value: Rational, from: Currency, to: Currency, date: timestamp): Rational | undefined {
  if (from === to || value.isZero()) return value;
  return convertAmount(journal, Amount.create([{ currency: from, value }]), to, date);
}

function valueIn(amount: Amount, currency: Currency): Rational {
  return amount.getEntries().find(entry => entry.currency === currency)?.value ?? ZERO;
}

function unitLength(unit: PaceUnit): number {
  return unit === "day" ? DAY : unit === "week" ? 7 * DAY : 30.4375 * DAY;
}

/** Applies query options written as text on top of a policy. */
export type BudgetOptionsParser = (base: ReportPolicy, text: string) => ReportPolicy | Error;

export interface BudgetReportRequest {
  /** Picks the period of a repeating budget. */
  readonly at: timestamp;
  readonly now: timestamp;
  /** Dates in place of the budget's own. */
  readonly from?: timestamp;
  readonly to?: timestamp;
  /** Scale amounts to custom dates. */
  readonly prorate: boolean;
  /** Query options of the command; the budget's and each tracker's apply on top. */
  readonly commandPolicy: ReportPolicy;
  readonly parseOptions: BudgetOptionsParser;
  /** Also list the unbudgeted accounts under each budgeted account, and those in each tracker's sum. */
  readonly subaccounts?: boolean;
}

/**
 * Reports a budget for a request: works out the dates and scale, and layers
 * the query options of the command, the budget and each tracker.
 */
export function reportBudget(
  journal: Journal,
  budget: Budget,
  request: BudgetReportRequest,
): BudgetReport | BudgetResolutionError | Error {
  // The period that contains --from, or the end of --to, or --at
  const anchor = request.from ?? (request.to !== undefined ? request.to - 1 : request.at);
  const window = budget.windowAt(anchor);
  const from = request.from ?? window.from;
  const to = request.to ?? window.to;
  if (to <= from) {
    return new Error(`The end date must be after the start date (budget "${budget.name}").`);
  }

  // Custom dates, or a last period that "to" cuts short, get their share of
  // the amounts, counted in periods
  const scale = request.prorate ? budget.share(from, to) : 1;

  const policies = resolveBudgetPolicies(budget, request.commandPolicy, request.parseOptions);
  if (policies instanceof BudgetResolutionError) return policies;

  const accountPolicy = policies.budget.copy();
  accountPolicy.accountGlob = undefined;

  return computeBudgetReport(journal, budget, {
    window: { from, to },
    scale,
    now: request.now,
    accountPolicy,
    trackerPolicy: (index) => policies.trackers[index],
    subaccounts: request.subaccounts,
    commandFilters: policies.commandFilters,
  });
}

export interface BudgetPolicies {
  /** For account budgets, and as the base of every tracker. */
  readonly budget: ReportPolicy;
  readonly trackers: readonly ReportPolicy[];
  /** The command's -m patterns and --real, --cleared and --pending, which every line must also pass. */
  readonly commandFilters: QueryPolicy;
}

/**
 * Layers the query options of the command, the budget and each tracker. The
 * command's filters apply to every line, on top of those in the file, and its
 * --date2 wins.
 */
export function resolveBudgetPolicies(
  budget: Budget,
  commandPolicy: ReportPolicy,
  parseOptions: BudgetOptionsParser,
): BudgetPolicies | BudgetResolutionError {
  let budgetPolicy = budget.options ? parseOptions(commandPolicy, budget.options.text) : commandPolicy.copy();
  if (budgetPolicy instanceof Error) {
    return new BudgetResolutionError(`Invalid options: ${budgetPolicy.message}`, budget.options!.source);
  }
  budgetPolicy = withCommandFilters(budgetPolicy, commandPolicy);

  const trackers: ReportPolicy[] = [];
  for (const tracker of budget.trackers) {
    let policy = tracker.options ? parseOptions(budgetPolicy, tracker.options.text) : budgetPolicy.copy();
    if (policy instanceof Error) {
      return new BudgetResolutionError(`Invalid options for "${tracker.name}": ${policy.message}`, tracker.source);
    }
    if (!policy.accountGlob) {
      return new BudgetResolutionError(
        `Tracker "${tracker.name}" needs accounts to sum, as in "${tracker.kind} ${tracker.name} = … | -a expense.*".`,
        tracker.source,
      );
    }
    policy = withCommandFilters(policy, commandPolicy);
    trackers.push(policy);
  }

  // Checked separately from each line's own options, so that both apply
  const commandFilters = new QueryPolicy()
    .withRealOnly(commandPolicy.realOnly)
    .withClearedOnly(commandPolicy.clearedOnly)
    .withPendingOnly(commandPolicy.pendingOnly)
    .withUseDate(budgetPolicy.useDate);
  commandFilters.modifiers = new Map(commandPolicy.modifiers);

  return { budget: budgetPolicy, trackers, commandFilters };
}

function withCommandFilters(policy: ReportPolicy, command: ReportPolicy): ReportPolicy {
  const result = policy.copy();
  if (command.useDate === "date2") result.useDate = "date2";
  return result;
}

/** Whether an account and every account under it used nothing and started at zero. */
function isZeroBranch(node: Node): boolean {
  return node.used.isZero() && node.baseline.isZero() && node.children.every(isZeroBranch);
}

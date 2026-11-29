import { Account } from "../accounting/account.ts";
import { Amount } from "../accounting/amount.ts";
import { SourceDescriptor } from "../data/sourceDescriptor.ts";
import { SourceableError } from "../errors.ts";
import { Journal } from "../data/journal.ts";
import { splitOutside } from "../parsing/budget/budgetLexer.ts";
import { InputStreamJournalReaderParseError, InputStreamSourceDescriptor } from "../parsing/journal/inputStreamJournalReader.ts";
import { ReportPeriodInterval } from "../reports/reportPolicy.ts";
import { hasResult, timestamp } from "../types.ts";
import { parseSmartDate, toUTCMidnight } from "../utils/dateUtils.ts";
import { Rational } from "../math/rational.ts";
import { Currency } from "../valuation/currency.ts";
import { CurrencyProvider } from "../valuation/currencyProvider.ts";
import { AccountBudget, Budget, BudgetDefinition, BudgetOptions, Tracker, TrackerKind } from "./budget.ts";

export class BudgetResolutionError extends Error {
  protected readonly __budgetResolutionErrorBrand = undefined;

  constructor(message: string, public readonly source: SourceDescriptor) {
    super(message);
  }
}

const RESERVED_KEYS = ["period", "from", "to", "currency", "options"] as const;
type ReservedKey = typeof RESERVED_KEYS[number];

const TRACKER_KEY = /^(goal|limit|track)\s+(\S.*)$/i;

/** A reference to another tracker's sum in a target, as in "{Real income} * 0.02". */
export const TRACKER_REFERENCE = /\{([^{}]+)\}/g;

const NAMED_PERIODS: Record<string, [number, number, number]> = {
  daily: [1, 0, 0],
  weekly: [7, 0, 0],
  monthly: [0, 1, 0],
  quarterly: [0, 3, 0],
  yearly: [0, 0, 1],
};

/**
 * Resolves budgets as written against a journal: evaluates amounts, looks up
 * accounts and currencies, and parses dates. Query options are kept as text;
 * they are parsed by the command that reports the budget.
 */
export class BudgetResolver {
  constructor(private readonly journal: Journal) { }

  resolve(definition: BudgetDefinition): Budget | BudgetResolutionError {
    const settings = new Map<ReservedKey, { value: string, source: SourceDescriptor }>();

    for (const entry of definition.entries) {
      const key = entry.key.toLowerCase() as ReservedKey;
      if (!RESERVED_KEYS.includes(key)) continue;

      if (settings.has(key)) {
        return new BudgetResolutionError(`"${entry.key}" is set twice in budget "${definition.name}".`, entry.source);
      }
      settings.set(key, { value: unquote(entry.value), source: entry.source });
    }

    // Currency of bare numbers
    const currencySetting = settings.get("currency");
    const currency = currencySetting ?
      this.journal.currencyProvider.getOrCreateCurrencyById(currencySetting.value) :
      undefined;

    // Dates and period
    const period = settings.get("period");
    let interval: ReportPeriodInterval | undefined;
    if (period) {
      const parsed = parsePeriod(period.value);
      if (!parsed) {
        return new BudgetResolutionError(
          `Unknown period "${period.value}"; use daily, weekly, monthly, quarterly, yearly, or a number of days, weeks, months or years, such as "2 weeks".`,
          period.source,
        );
      }
      interval = parsed;
    }

    const from = this.date(settings.get("from"));
    if (from instanceof BudgetResolutionError) return from;
    const to = this.date(settings.get("to"));
    if (to instanceof BudgetResolutionError) return to;

    if (from === undefined) {
      return new BudgetResolutionError(`Budget "${definition.name}" needs a "from" date.`, definition.source);
    }
    if (to === undefined && !interval) {
      return new BudgetResolutionError(
        `Budget "${definition.name}" needs a "to" date, or a "period" to repeat.`,
        definition.source,
      );
    }
    if (to !== undefined && to <= from) {
      return new BudgetResolutionError(`"to" must be after "from".`, settings.get("to")!.source);
    }

    const optionsSetting = settings.get("options");
    const options: BudgetOptions | undefined = optionsSetting && { text: optionsSetting.value, source: optionsSetting.source };

    // Trackers and account budgets
    const trackers: Tracker[] = [];
    /** Starts of targets that refer to other trackers, parsed once their currency is known. */
    const pendingStarts = new Map<Tracker, string>();
    const accounts = new Map<Account, { amount: Amount, currency: Currency, sources: SourceDescriptor[] }>();

    for (const entry of definition.entries) {
      if (RESERVED_KEYS.includes(entry.key.toLowerCase() as ReservedKey)) continue;

      const tracker = TRACKER_KEY.exec(entry.key);
      if (tracker) {
        // A tracker's name is a label, and so runs of whitespace in it become one
        // space; account keys are kept as written
        const parsed = this.tracker(tracker[1].toLowerCase() as TrackerKind, tracker[2].replace(/\s+/g, " "), entry.value, entry.source, currency);
        if (parsed instanceof BudgetResolutionError) return parsed;
        const { startText, ...result } = parsed;
        if (startText !== undefined) pendingStarts.set(result, startText);

        if (trackers.some(t => t.name === result.name)) {
          return new BudgetResolutionError(`Tracker "${result.name}" is defined twice.`, entry.source);
        }
        trackers.push(result);
        continue;
      }

      const account = this.account(entry.key);
      if (!account) {
        return new BudgetResolutionError(
          `Account "${entry.key}" does not exist. Keys other than ${RESERVED_KEYS.map(k => `"${k}"`).join(", ")}, ` +
          `"goal …", "limit …" and "track …" are account names.`,
          entry.source,
        );
      }

      const amount = this.amount(unquote(entry.value), entry.source, currency);
      if (amount instanceof BudgetResolutionError) return amount;

      const existing = accounts.get(account);
      if (existing) {
        if (existing.currency !== amount.currency) {
          return new BudgetResolutionError(
            `The budget of "${entry.key}" is already in ${existing.currency.id}, not ${amount.currency.id}.`,
            entry.source,
          );
        }
        existing.amount = existing.amount.plus(amount.amount);
        existing.sources.push(entry.source);
      } else {
        accounts.set(account, { amount: amount.amount, currency: amount.currency, sources: [entry.source] });
      }
    }

    // Targets that refer to other trackers take the currency of what they
    // evaluate to, which may depend on trackers further down
    const resolved = new Map<Tracker, Currency>();
    const visiting = new Set<Tracker>();
    const currencyOf = (tracker: Tracker): Currency | BudgetResolutionError => {
      if (!tracker.targetExpression) return tracker.currency;
      const known = resolved.get(tracker);
      if (known) return known;
      if (visiting.has(tracker)) {
        return new BudgetResolutionError(`The target of "${tracker.name}" refers back to itself.`, tracker.source);
      }
      visiting.add(tracker);

      let failure: BudgetResolutionError | undefined;
      const text = replaceReferences(tracker.targetExpression, (name) => {
        const referred = trackers.find(t => t.name === name);
        if (!referred) {
          failure ??= new BudgetResolutionError(
            `"${tracker.name}" refers to "${name}", which is not a tracker of this budget.`,
            tracker.source,
          );
          return "[0]";
        }
        const referredCurrency = currencyOf(referred);
        if (referredCurrency instanceof BudgetResolutionError) {
          failure ??= referredCurrency;
          return "[0]";
        }
        return `[1 ${referredCurrency.id}]`;
      });
      if (failure) return failure;

      const target = this.amount(text, tracker.source, currency, tracker.targetExpression);
      if (target instanceof BudgetResolutionError) return target;
      // Each sum is replaced by one unit here, and so currencies that cancel out
      // in this check may not cancel in the report
      if (target.written.size > 1) {
        return new BudgetResolutionError(
          `"${tracker.targetExpression}" has more than one currency; a budget line has one.`,
          tracker.source,
        );
      }

      visiting.delete(tracker);
      resolved.set(tracker, target.currency);
      return target.currency;
    };

    for (let i = 0; i < trackers.length; i++) {
      const tracker = trackers[i];
      if (!tracker.targetExpression) continue;

      const targetCurrency = currencyOf(tracker);
      if (targetCurrency instanceof BudgetResolutionError) return targetCurrency;

      // A bare START is in the target's currency, now known
      let start = tracker.start;
      const startText = pendingStarts.get(tracker);
      if (startText !== undefined) {
        const parsed = this.amount(startText, tracker.source, targetCurrency);
        if (parsed instanceof BudgetResolutionError) return parsed;
        if (parsed.currency !== targetCurrency) {
          return new BudgetResolutionError(`The start and target of "${tracker.name}" are in different currencies.`, tracker.source);
        }
        start = parsed.amount;
      }
      trackers[i] = { ...tracker, start, currency: targetCurrency };
    }

    const accountBudgets: AccountBudget[] = [...accounts].map(([account, budget]) => ({ account, ...budget }));

    return new Budget(definition.name, definition.source, from, to, interval, currency, options, trackers, accountBudgets);
  }

  /**
   * The account named by a key: an opened account, or a parent of opened
   * accounts, such as "Expense" for "Expense.Food".
   */
  private account(identifier: string): Account | undefined {
    const { accountManager } = this.journal;
    const account = accountManager.getAccount(identifier);
    if (account instanceof Account) return account;

    const prefix = identifier + Account.DELIMITER;
    return accountManager.getAccountsList().some(a => a.identifier.startsWith(prefix)) ?
      (this.parents.get(identifier) ?? this.parents.set(identifier, new Account(identifier)).get(identifier)) :
      undefined;
  }

  /** Parents that are not opened themselves, one instance per identifier. */
  private readonly parents = new Map<string, Account>();

  private date(setting: { value: string, source: SourceDescriptor } | undefined): timestamp | undefined | BudgetResolutionError {
    if (!setting) return undefined;

    const date = parseSmartDate(setting.value);
    if (!hasResult(date)) {
      return new BudgetResolutionError(`"${setting.value}" is not a date.`, setting.source);
    }
    // Budgets run from midnight unless a time is written, so that relative
    // dates such as "1 year ago" do not carry the time of day
    return setting.value.includes(":") || /\d\s*[ap]\.?m\b|\bnoon\b/i.test(setting.value) ? date : toUTCMidnight(date);
  }

  private tracker(
    kind: TrackerKind,
    name: string,
    value: string,
    source: SourceDescriptor,
    defaultCurrency: Currency | undefined,
  ): (Tracker & { startText?: string }) | BudgetResolutionError {
    // track NAME = OPTIONS, with no target
    if (kind === "track") {
      if (!defaultCurrency) {
        return new BudgetResolutionError(
          `"track ${name}" sums in the budget's currency; set "currency" for the budget.`,
          source,
        );
      }
      const whole = unquoteWhole(value);
      const pipe = splitOutside(whole, "|");
      const optionsText = (pipe ? whole.substring(pipe[1]) : whole).trim();
      return {
        kind, name, start: Amount.ZERO, target: Amount.ZERO, currency: defaultCurrency,
        options: optionsText ? { text: optionsText, source } : undefined,
        source,
      };
    }

    // TARGET | OPTIONS, also when the whole value is quoted
    value = unquoteWhole(value);
    const pipe = splitOutside(value, "|");
    const range = pipe ? value.substring(0, pipe[0]).trim() : value;
    const optionsText = pipe ? value.substring(pipe[1]).trim() : undefined;

    if (pipe && !optionsText) {
      return new BudgetResolutionError('Missing query options after "|".', source);
    }

    // START..TARGET
    const dots = splitOutside(unquote(range), "..", false);
    const startText = dots ? unquote(unquote(range).substring(0, dots[0]).trim()) : undefined;
    const targetText = dots ? unquote(unquote(range).substring(dots[1]).trim()) : unquote(range);

    // A target that refers to other trackers is checked once they are all known
    // Braces inside an amount literal, as in "[20 {USD}]", are its currency
    const refers = /\{[^{}]+\}/.test(targetText.replace(/\[[^\]]*\]/g, ""));
    const target = refers ?
      { amount: Amount.ZERO, currency: defaultCurrency ?? NO_CURRENCY } :
      this.amount(targetText, source, defaultCurrency);
    if (target instanceof BudgetResolutionError) return target;

    let start = Amount.ZERO;
    if (startText !== undefined && !refers) {
      const parsed = this.amount(startText, source, target.currency);
      if (parsed instanceof BudgetResolutionError) return parsed;
      if (parsed.currency !== target.currency) {
        return new BudgetResolutionError(
          `The start and target of "${name}" are in different currencies.`,
          source,
        );
      }
      start = parsed.amount;
    }

    return {
      kind,
      name,
      start,
      target: target.amount,
      targetExpression: refers ? targetText : undefined,
      startText: refers ? startText : undefined,
      currency: target.currency,
      options: optionsText ? { text: optionsText, source } : undefined,
      source,
    };
  }

  /** Evaluates an amount, in a single currency: its own, or the budget's for bare numbers. */
  private amount(
    text: string,
    source: SourceDescriptor,
    defaultCurrency: Currency | undefined,
    /** The text as written, shown in messages when parts of `text` are replaced. */
    shown = text,
  ): { amount: Amount, currency: Currency, written: ReadonlySet<Currency> } | BudgetResolutionError {
    // Bare numbers are in the budget's currency rather than the journal's
    // default, and so they add to amounts in it before round() and other
    // functions are applied
    const provider = new BudgetCurrencyProvider(this.journal.currencyProvider, defaultCurrency);
    const value = this.journal.valueExpressionParser.evaluateValueExpression(text, provider);
    if (value instanceof Error) {
      return new BudgetResolutionError(plainMessage(value), source);
    }

    const amount = value;
    const entries = amount.getEntries();
    if (entries.length > 1) {
      return new BudgetResolutionError(
        `"${shown}" has more than one currency; a budget line has one.`,
        source,
      );
    }

    // A zero amount has no entries, but keeps the one currency it was written in
    const written = [...provider.requested];
    const entry = entries[0] ?? (written.length === 1 ? { currency: written[0], value: new Rational(0n) } : undefined);
    if (entry && !entries.length) {
      return { amount: Amount.ZERO, currency: entry.currency, written: provider.requested };
    }
    if (!entry || entry.currency === NO_CURRENCY) {
      if (!defaultCurrency) {
        return new BudgetResolutionError(
          `"${shown}" has no currency; write one, or set "currency" for the budget.`,
          source,
        );
      }
      const inBudgetCurrency = entry ? Amount.create([{ currency: defaultCurrency, value: entry.value }], text) : Amount.ZERO;
      return { amount: inBudgetCurrency, currency: defaultCurrency, written: provider.requested };
    }

    return { amount, currency: entry.currency, written: provider.requested };
  }
}

/**
 * Evaluates an amount of a budget file as the budget reads it: bare numbers
 * are in `currency`, or the journal's default currency without one.
 */
export function evaluateBudgetAmount(journal: Journal, text: string, currency?: Currency): Amount | Error {
  // Bare numbers are in `currency`, so they add to amounts in it
  const bare = currency ?? journal.currencyProvider.getOrCreateCurrencyById("");
  return journal.valueExpressionParser.evaluateValueExpression(text, new BudgetCurrencyProvider(journal.currencyProvider, bare));
}

/** Marks amounts written without a currency. */
const NO_CURRENCY = new Currency("");

/**
 * Resolves currencies through the journal, and bare numbers to the given
 * currency, or to none when it is not known yet.
 */
class BudgetCurrencyProvider extends CurrencyProvider {
  constructor(private readonly base: CurrencyProvider, private readonly bare: Currency = NO_CURRENCY) {
    super(base.valuationConfig);
  }

  /** Currencies written in the evaluated text. */
  readonly requested = new Set<Currency>();

  override getOrCreateCurrencyById(code: string): Currency {
    if (!code) return this.bare;
    const currency = this.base.getOrCreateCurrencyById(code);
    this.requested.add(currency);
    return currency;
  }
}

/**
 * The message of an error without the line and source text that
 * SourceableError adds, for errors that are reported at a budget line.
 */
export function plainMessage(error: Error): string {
  return error instanceof SourceableError ? error.message.split("\n")[0].replace(/ \(Line [^)]*\)$/, "") : error.message;
}

function parsePeriod(text: string): ReportPeriodInterval | undefined {
  const named = NAMED_PERIODS[text.toLowerCase()];
  if (named) return new ReportPeriodInterval(...named);

  const match = /^(\d+)\s*(day|week|month|year)s?$/i.exec(text.trim());
  if (!match) return undefined;

  const n = parseInt(match[1]);
  if (n <= 0) return undefined;

  switch (match[2].toLowerCase()) {
    case "day": return new ReportPeriodInterval(n, 0, 0);
    case "week": return new ReportPeriodInterval(7 * n, 0, 0);
    case "month": return new ReportPeriodInterval(0, n, 0);
    default: return new ReportPeriodInterval(0, 0, n);
  }
}

function unquote(text: string): string {
  return /^(["']).*\1$/.test(text) ? text.substring(1, text.length - 1) : text;
}

/** A budget error at the line of the budget file it refers to. */
export function locateBudgetError(error: BudgetResolutionError): InputStreamJournalReaderParseError {
  const { source } = error;
  return new InputStreamJournalReaderParseError(
    source instanceof InputStreamSourceDescriptor ? source.filePath : "<unknown source>",
    source.sourceText ?? "<null>",
    source instanceof InputStreamSourceDescriptor ? source.lineStart : -1,
    "",
    error,
  );
}

/**
 * Replaces each tracker reference, such as "{Food}", outside a bracketed
 * amount, since braces inside one can be part of a currency, as in
 * "[20 {USD}]".
 */
export function replaceReferences(text: string, replace: (name: string) => string): string {
  return text.split(/(\[[^\]]*\])/).map(part =>
    part.startsWith("[") ? part : part.replace(TRACKER_REFERENCE, (_, name: string) => replace(name.trim())),
  ).join("");
}

/**
 * The value without its surrounding quotes, when they enclose the whole value
 * rather than separate parts, as in `"20" | -a "Asset"`.
 */
function unquoteWhole(value: string): string {
  const quote = value[0];
  if ((quote !== '"' && quote !== "'") || value.length < 2 || !value.endsWith(quote)) return value;
  return value.substring(1, value.length - 1).includes(quote) ? value : value.substring(1, value.length - 1);
}

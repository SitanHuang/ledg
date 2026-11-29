import { globSync } from "glob";
import { resolve } from "node:path";
import { Budget, BudgetDefinition } from "../../../core/budget/budget.ts";
import { BudgetProcessor } from "../../../core/budget/budgetProcessor.ts";
import { reportBudget } from "../../../core/budget/budgetReport.ts";
import { BudgetResolutionError, locateBudgetError } from "../../../core/budget/budgetResolver.ts";
import { Journal } from "../../../core/data/journal.ts";
import { BudgetFileReader, isBudgetFile } from "../../../core/parsing/budget/budgetFileReader.ts";
import { InputStreamSourceDescriptor } from "../../../core/parsing/journal/inputStreamJournalReader.ts";
import { ReportPolicy } from "../../../core/reports/reportPolicy.ts";
import { hasResult, isOk, Maybe, Ok, timestamp } from "../../../core/types.ts";
import { isUtcMidnight, relabelLocalDateAsUtc, toUTCDatetimeString, toUTCDateString } from "../../../core/utils/dateUtils.ts";
import { BudgetRenderer } from "../../../render/budget.ts";
import { Span } from "../../../render/span.ts";
import { Stylable } from "../../../render/stylable.ts";
import { Table } from "../../../render/table.ts";
import { ArgParseError, Positionals } from "../../argparse/argparse.ts";
import { Option, OptionValue } from "../../argparse/option.ts";
import { LedgCLIContext } from "../../context.ts";
import { QueryCommand } from "../query.ts";
import { BudgetQueryCommand } from "./budgetQuery.ts";

export class BudgetCommand extends QueryCommand {
  protected readonly atOption = new Option({
    name: "at",
    type: "datetime",
    description: "Show the periods that include this date.",
    defaultValueDisplay: "today",
  });
  protected atOptionValue?: timestamp;

  protected readonly prorateOption = new Option({
    name: "prorate",
    type: "boolean",
    defaultValue: true,
    description: "Scale amounts to the dates given by --from or --to.",
  });
  protected prorateOptionValue = true;

  protected readonly simpleOption = new Option({
    name: "simple",
    type: "boolean",
    defaultValue: false,
    description: "Hide the progress bar, Left/day and Projected columns.",
  });
  protected simpleOptionValue = false;

  protected readonly allOption = new Option({
    name: "all",
    type: "boolean",
    defaultValue: false,
    description: "Report every budget, including those that ended or have not started.",
  });
  protected allOptionValue = false;

  protected readonly listOption = new Option({
    name: "list",
    type: "boolean",
    defaultValue: false,
    description: "List the budgets instead of reporting them.",
  });
  protected listOptionValue = false;

  protected readonly budgetsOption = new Option({
    name: "budgets",
    type: "string",
    description: "Also read the budget files matching this glob.",
  });
  protected budgetsOptionValue?: string;

  protected readonly defaultOption = new Option({
    name: "default",
    type: "string",
    description: "Budgets to report when none is named, separated by commas.",
    defaultValueDisplay: "budgets that include --at",
  });
  protected defaultOptionValue?: string;

  protected readonly subaccountsOption = new Option({
    name: "subaccounts",
    alias: "sub",
    type: "boolean",
    defaultValue: false,
    description: "Also list the unbudgeted accounts under each budgeted account, and the accounts in each tracker's sum.",
  });
  protected subaccountsOptionValue = false;

  protected readonly maxDepthOption = new Option({
    name: "max-depth",
    alias: "depth",
    type: "int",
    description: "Hide accounts deeper than this many levels.",
  });
  protected maxDepthOptionValue = Infinity;

  constructor() {
    super("budget", "Report budgets and trackers.", "[NAME...]");
  }

  override build(): void {
    super.build();

    this.fromOption.required = false;
    this.fromOption.defaultValue = undefined;
    this.fromOption.description = "Inclusive start, in place of the budget's.";
    this.toOption.required = false;
    this.toOption.defaultValue = undefined;
    this.toOption.description = "Exclusive end, in place of the budget's.";

    this.removeOption(this.accountOption);

    this.setOption(this.atOption);
    this.setOption(this.prorateOption);
    this.setOption(this.simpleOption);
    this.setOption(this.allOption);
    this.setOption(this.listOption);
    this.setOption(this.budgetsOption);
    this.setOption(this.defaultOption);
    this.setOption(this.subaccountsOption);
    this.setOption(this.maxDepthOption);
  }

  protected override consumeOption(option: Option, value: OptionValue): Maybe<ArgParseError> {
    const parent = super.consumeOption(option, value);
    if (!isOk(parent)) return parent;

    this.atOptionValue = this.atOption.extractValue(option, value) ?? this.atOptionValue;
    this.prorateOptionValue = this.prorateOption.extractValue(option, value) ?? this.prorateOptionValue;
    this.simpleOptionValue = this.simpleOption.extractValue(option, value) ?? this.simpleOptionValue;
    this.listOptionValue = this.listOption.extractValue(option, value) ?? this.listOptionValue;
    this.allOptionValue = this.allOption.extractValue(option, value) ?? this.allOptionValue;
    this.budgetsOptionValue = this.budgetsOption.extractValue(option, value) ?? this.budgetsOptionValue;
    this.defaultOptionValue = this.defaultOption.extractValue(option, value) ?? this.defaultOptionValue;
    this.subaccountsOptionValue = this.subaccountsOption.extractValue(option, value) ?? this.subaccountsOptionValue;

    let error: ArgParseError | undefined;
    this.maxDepthOption.extractValue(option, value, (depth: number) => {
      if (depth < 1) error = new ArgParseError(`Option "--${this.maxDepthOption.name}" must be at least 1.`);
      else this.maxDepthOptionValue = depth;
    });

    return error ?? Ok;
  }

  override async run(positionals: Positionals): Promise<Maybe> {
    const result = await super.run([]);
    if (!isOk(result)) return result;

    const context = await this.getCLIContext();
    if (!hasResult(context)) return context;

    const { journal } = context;

    if (this.budgetsOptionValue) {
      const loaded = await this.loadBudgetFiles(journal, this.budgetsOptionValue);
      if (!isOk(loaded)) return loaded;
    }

    if (!journal.budgetStore.size()) {
      return new ArgParseError(
        "There are no budgets. Include a budget file (*.budgets.ledg2) in the journal, or pass --budgets.",
      );
    }

    if (this.listOptionValue) {
      this.printList(context, journal.budgetStore.all());
      return Ok;
    }

    const now = relabelLocalDateAsUtc(new Date());
    const at = this.atOptionValue ?? now;

    const budgets = this.selectBudgets(journal, positionals.map(p => p.raw), at);
    if (budgets instanceof Error) return budgets;

    const renderer = new BudgetRenderer({
      displayPolicy: context.amountDisplayPolicy,
      format: context.renderFormat,
      width: process.stdout.columns || Number(process.env.COLUMNS) || 100,
      simple: this.simpleOptionValue,
      maxDepth: this.maxDepthOptionValue,
    });

    for (let i = 0; i < budgets.length; i++) {
      const budget = budgets[i];
      const report = this.report(journal, budget, at, now);
      if (report instanceof BudgetResolutionError) return locateBudgetError(report);
      if (report instanceof Error) return report;

      if (i > 0) context.printlnRenderable(new Span(""));
      context.printlnRenderable(renderer.title(report, now));
      context.printlnRenderable(renderer.table(report));
    }

    // Say what the default selection left out
    const named = positionals.length > 0 || !!this.defaultOptionValue || this.allOptionValue;
    if (!named) {
      const hint = hiddenBudgetsHint(journal.budgetStore.all(), budgets, at);
      if (hint) {
        context.printlnRenderable(new Span(""));
        context.printlnRenderable(new Stylable(hint).dim(true));
      }
    }

    return Ok;
  }

  private report(journal: Journal, budget: Budget, at: timestamp, now: timestamp) {
    return reportBudget(journal, budget, {
      at,
      now,
      from: this.queryPolicy.from,
      to: this.queryPolicy.to,
      prorate: this.prorateOptionValue,
      commandPolicy: this.commandPolicy(),
      parseOptions: BudgetQueryCommand.apply,
      subaccounts: this.subaccountsOptionValue,
    });
  }

  /** The query options given to this command, without its dates. */
  private commandPolicy(): ReportPolicy {
    const policy = new ReportPolicy();
    const { useDate, realOnly, clearedOnly, pendingOnly, modifiers } = this.queryPolicy;
    policy.useDate = useDate;
    policy.realOnly = realOnly;
    policy.clearedOnly = clearedOnly;
    policy.pendingOnly = pendingOnly;
    policy.modifiers = new Map(modifiers);
    return policy;
  }

  private selectBudgets(journal: Journal, names: string[], at: timestamp): Budget[] | ArgParseError {
    return selectBudgets(journal.budgetStore.all(), names, at, {
      all: this.allOptionValue,
      defaults: this.defaultOptionValue,
    });
  }

  private printList(context: LedgCLIContext, budgets: Budget[]) {
    const table = new Table({ justify: ["left", "left", "left", "right", "right"], alternateColor: false });
    table.addRow(["Budget", "Dates", "Currency", "Trackers", "Accounts"], { header: true });

    for (const budget of budgets) {
      const dates = budget.period ?
        `${describePeriod(budget)} from ${toUTCDateString(budget.from)}` + (budget.to !== undefined ? ` to ${lastDay(budget.to)}` : "") :
        `${toUTCDateString(budget.from)} to ${lastDay(budget.to!)}`;

      table.addRow([
        budget.name,
        dates,
        budget.currency?.id ?? "",
        String(budget.trackers.length),
        String(budget.accounts.length),
      ]);
    }

    context.printlnRenderable(table);
  }

  private async loadBudgetFiles(journal: Journal, pattern: string): Promise<Maybe> {
    // Matched relative to the working directory, so that "[1]" in its path is not read as a pattern
    const paths = globSync(pattern, {
      cwd: this.cwd,
      absolute: true,
      nodir: true,
      windowsPathsNoEscape: process.platform === "win32",
    }).sort().filter(isBudgetFile); // a glob may match journal files too

    if (!paths.length) {
      return new ArgParseError(`--budgets "${pattern}" matched no budget files.`);
    }

    const definitions: BudgetDefinition[] = [];
    for (const filePath of notYetIncluded(paths, journal.budgetStore.all())) {
      const reader = new BudgetFileReader({ filePath }).setOnBudget((definition) => {
        definitions.push(definition);
        return Ok;
      });
      const read = await reader.promisifyAndBegin();
      if (!isOk(read)) return read;
    }

    const processed = new BudgetProcessor(journal, BudgetQueryCommand.apply).processBudgets(definitions);
    return processed instanceof BudgetResolutionError ? locateBudgetError(processed) : Ok;
  }
}

/**
 * The budgets to report: every one with `all`; those matching `names`, or
 * `defaults` when no name is given (exact matches first, then prefixes, then
 * substrings, ignoring case); otherwise those that include `at`.
 */
export function selectBudgets(
  all: Budget[],
  names: string[],
  at: timestamp,
  options: { all?: boolean, defaults?: string } = {},
): Budget[] | ArgParseError {
  if (options.all) {
    return all;
  }

  const listing = all.map(budget => budget.name).join(", ");

  if (!names.length && options.defaults) {
    names = options.defaults.split(",").map(name => name.trim()).filter(Boolean);
  }

  if (!names.length) {
    const active = all.filter(budget => budget.isActiveAt(at));
    if (!active.length) {
      return new ArgParseError(`No budget includes ${toUTCDateString(at)}. Name one of: ${listing}.`);
    }
    return active;
  }

  const selected = new Set<Budget>();
  for (const name of names) {
    const lower = name.toLowerCase();
    const exact = all.filter(budget => budget.name.toLowerCase() === lower);
    const prefix = all.filter(budget => budget.name.toLowerCase().startsWith(lower));
    const partial = all.filter(budget => budget.name.toLowerCase().includes(lower));
    const matches = exact.length ? exact : prefix.length ? prefix : partial;

    if (!matches.length) {
      return new ArgParseError(`No budget matches "${name}". Budgets: ${listing}.`);
    }
    matches.forEach(budget => selected.add(budget));
  }

  return all.filter(budget => selected.has(budget));
}

/** The line under a default report that counts the budgets it left out. */
export function hiddenBudgetsHint(all: Budget[], shown: Budget[], at: timestamp): string | undefined {
  const hidden = all.filter(budget => !shown.includes(budget));
  if (!hidden.length) return undefined;

  const ended = hidden.filter(budget => budget.to !== undefined && at >= budget.to).length;
  const upcoming = hidden.filter(budget => at < budget.from).length;
  const kinds = [ended ? `${ended} ended` : "", upcoming ? `${upcoming} not started` : ""].filter(Boolean).join(", ");

  return `${hidden.length} other ${hidden.length === 1 ? "budget" : "budgets"}` +
    (kinds ? ` (${kinds})` : "") + "; --all shows them, --list names them.";
}

/** The budget files among `paths` that the journal does not already include. */
export function notYetIncluded(paths: string[], budgets: Budget[]): string[] {
  const included = new Set(budgets.map(budget =>
    budget.source instanceof InputStreamSourceDescriptor ? resolve(budget.source.filePath) : ""));
  return paths.filter(path => !included.has(resolve(path)));
}

/** The last day before an exclusive end, as report titles show it. */
function lastDay(to: timestamp): string {
  return isUtcMidnight(to) ? toUTCDateString(to - 86_400_000) : toUTCDatetimeString(to);
}

function describePeriod(budget: Budget): string {
  const { dayInterval: d, monthInterval: m, yearInterval: y } = budget.period!;
  if (y === 1 && !m && !d) return "yearly";
  if (m === 3 && !y && !d) return "quarterly";
  if (m === 1 && !y && !d) return "monthly";
  if (d === 7 && !m && !y) return "weekly";
  if (d === 1 && !m && !y) return "daily";
  return y ? `every ${y} years` : m ? `every ${m} months` : d % 7 === 0 ? `every ${d / 7} weeks` : `every ${d} days`;
}

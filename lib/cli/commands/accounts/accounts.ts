import { DEBUG } from "../../context.ts";
import { Journal } from "../../../core/data/journal.ts";
import { MultiperiodTreeAggregator, QueryEngine, ReportPolicy } from "../../../core/reports/namespace.ts";
import { hasResult, isOk, Maybe, Ok } from "../../../core/types.ts";
import { MultiperiodTreeRenderer } from "../../../render/multiperiodTree.ts";
import { Table } from "../../../render/table.ts";
import { ArgParseError, Positionals } from "../../argparse/argparse.ts";
import { Option, OptionValue } from "../../argparse/option.ts";
import { ReportCommand } from "../report.ts";

export class AccountsCommand extends ReportCommand {
  protected readonly sumOption = new Option({
    name: "sum",
    type: "boolean",
    defaultValue: false,
    description: "Prints out a line of total sum at the end.",
  });

  protected sumOptionValue = false;

  protected readonly percOption = new Option({
    name: "percent",
    alias: "%",
    type: "boolean",
    defaultValue: false,
    description: "Display values as percentages of each subreport's total.",
  });
  protected percOptionValue = false;

  protected readonly namesOption = new Option({
    name: "names",
    type: "boolean",
    defaultValue: false,
    description: "List account identifiers only, one per line.",
    longDescription: [
      "Prints every known account identifier matched by --account, sorted and",
      "uncolored. Intended for editor and shell completion.",
    ].join("\n"),
  });
  protected namesOptionValue = false;

  constructor() {
    super("accounts", "Show account balances.")
  }

  override build(): void {
    super.build();

    this.fromOption.required = false;
    this.fromOption.defaultValueDisplay = "-inf";
    this.fromOption.defaultValue = undefined;
    this.toOption.required = false;
    this.toOption.defaultValue = undefined;
    this.toOption.defaultValueDisplay = "inf";

    this.removeOption(this.periodDayOption);
    this.removeOption(this.periodMonthOption);
    this.removeOption(this.periodYearOption);
    this.removeOption(this.singlePeriodOption);
    this.removeOption(this.dailyOption);
    this.removeOption(this.weeklyOption);
    this.removeOption(this.monthlyOption);
    this.removeOption(this.yearlyOption);
    this.removeOption(this.quarterlyOption);
    this.removeOption(this.quaterlyOption);
    this.removeOption(this.cumulativeOption);

    this.setOption(this.sumOption);
    this.setOption(this.percOption);
    this.setOption(this.namesOption);
  }

  protected override consumeOption(option: Option, value: OptionValue): Maybe<ArgParseError> {
    const parent = super.consumeOption(option, value);
    if (!isOk(parent)) return parent;

    this.sumOption.extractValue(option, value, (v: boolean) => {
      this.sumOptionValue = v;
    });

    this.percOptionValue = this.percOption.extractValue(option, value) ?? this.percOptionValue;
    this.namesOptionValue = this.namesOption.extractValue(option, value) ?? this.namesOptionValue;

    return Ok;
  }

  override async run(positionals: Positionals): Promise<Maybe> {
    const result = await super.run(positionals);
    if (!isOk(result)) {
      return result;
    }

    const policy = this.getReportPolicy()
      .withSingleReportPeriod();

    if (DEBUG) {
      policy.periods();
      console.debug(policy);
    }

    const context = await this.getCLIContext();
    if (!hasResult(context)) {
      return context;
    }

    const { journal } = context;

    if (this.namesOptionValue) {
      this.printAccountNames(journal, policy);
      return Ok;
    }

    const rootItem = new MultiperiodTreeAggregator(
      journal,
      QueryEngine
        .create(policy)
        .compile(),
      policy
    ).execute();

    if (!hasResult(rootItem)) {
      return rootItem;
    }

    const table = new Table({
      justify: ["left", "right"]
    });
    table.addRow(["Accounts", "Balance"], { header: true });

    const renderer = new MultiperiodTreeRenderer(context.amountDisplayPolicy);

    const output = renderer.renderBalances(rootItem, table, false, this.percOptionValue);

    if (!isOk(output)) {
      return output;
    }

    if (this.sumOptionValue) {
      renderer.renderSum(rootItem, table);
    }

    context.printlnRenderable(table);

    return Ok;
  }

  /**
   * Prints every known account identifier matched by the query, one per line.
   * The output is stable and uncolored so that editors and shells can consume
   * it directly.
   */
  protected printAccountNames(journal: Journal, policy: ReportPolicy): void {
    QueryEngine
      .create(policy)
      .compile()
      .queryAccounts(journal)
      .map(account => account.identifier)
      .sort()
      .forEach(identifier => console.log(identifier));
  }
}
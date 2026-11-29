import { ReportPolicy } from "../../../core/reports/reportPolicy.ts";
import { hasResult } from "../../../core/types.ts";
import { ArgParseError } from "../../argparse/argparse.ts";
import { parseArgvFromShellString } from "../../argparse/argvparse.ts";
import { Option } from "../../argparse/option.ts";
import { ReportCommand } from "../report.ts";

/**
 * Parses the query options of a budget or tracker, a subset of the options of
 * `ledg query`. The currency comes from the budget amounts, so -c is not
 * accepted.
 */
export class BudgetQueryCommand extends ReportCommand {
  constructor() {
    super("<budget options>", "Query options of a budget or tracker.");
  }

  override build(): void {
    super.build();

    const keep = [
      this.inversionOption,
      this.cumulativeOption,
      this.eopOption,
      this.valuationStrategyOption,
      this.modifierOption,
      this.accountOption,
      this.pendingOption,
      this.clearedOption,
      this.realOption,
      this.useDateOption,
      this.useDate2Option,
    ];

    for (const key in this) {
      const val = this[key];
      if (val instanceof Option && !keep.includes(val)) {
        this.removeOption(val);
      }
    }
  }

  /** Applies `text` on top of `base` and returns the resulting policy. */
  static apply(base: ReportPolicy, text: string): ReportPolicy | ArgParseError {
    const command = new BudgetQueryCommand();
    command.build();
    command.reportPolicy = command.queryPolicy = base.copy();

    const positionals = command.exec(parseArgvFromShellString(text));
    if (!hasResult(positionals)) {
      return positionals;
    }
    if (positionals.length) {
      return new ArgParseError(`Unexpected "${positionals[0].raw}" in query options.`);
    }

    return command.getReportPolicy();
  }
}

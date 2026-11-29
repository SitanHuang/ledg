import { ReportPolicy } from "../../../core/reports/reportPolicy.ts";
import { hasResult } from "../../../core/types.ts";
import { ArgParseError } from "../../argparse/argparse.ts";
import { Option } from "../../argparse/option.ts";
import { ReportCommand } from "../report.ts";

/**
 * Parses the query options of a budget or tracker, a subset of the options of
 * `ledg query`. The currency comes from the budget amounts, so -c is not
 * accepted.
 */
export class BudgetQueryCommand extends ReportCommand {
  // Parsed on top of a command that has read the configuration
  protected override readonly readsConfig = false;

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

    const argv = splitBudgetOptions(text);
    if (argv instanceof ArgParseError) {
      return argv;
    }

    const positionals = command.exec(argv);
    if (!hasResult(positionals)) {
      return positionals;
    }
    if (positionals.length) {
      return new ArgParseError(`Unexpected "${positionals[0].raw}" in query options.`);
    }

    return command.getReportPolicy();
  }
}

/**
 * Splits query options written in a budget file into arguments: at
 * whitespace, except inside single or double quotes, which are removed.
 * Unlike a shell, it expands no variables and keeps backslashes, so that
 * "-m desc:$5" and "-a \v^Exp" mean what they say.
 */
export function splitBudgetOptions(text: string): string[] | ArgParseError {
  const args: string[] = [];
  let current: string | undefined;
  let quote: string | undefined;

  for (const ch of text) {
    if (quote) {
      if (ch === quote) quote = undefined;
      else current += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      current ??= "";
    } else if (/\s/.test(ch)) {
      if (current !== undefined) args.push(current);
      current = undefined;
    } else {
      current = (current ?? "") + ch;
    }
  }

  if (quote) {
    return new ArgParseError(`Unclosed ${quote} in query options.`);
  }
  if (current !== undefined) args.push(current);
  return args;
}

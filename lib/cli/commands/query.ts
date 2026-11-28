import { QueryPolicy } from "../../core/reports/query/queryPolicy.ts";
import { isOk, Maybe, Ok, timestamp } from "../../core/types.ts";
import { ArgParseError } from "../argparse/argparse.ts";
import { Option, OptionValue } from "../argparse/option.ts";
import { LedgCommand } from "./ledg.ts";

export abstract class QueryCommand extends LedgCommand {

  protected readonly fromOption = new Option({
    name: "from",
    alias: "f",
    type: "datetime",
    description: "Inclusive start smart datetime."
  });

  protected readonly toOption = new Option({
    name: "to",
    alias: "t",
    type: "datetime",
    description: "Exclusive end smart datetime."
  });

  protected readonly useDateOption = new Option({
    name: "date",
    type: "boolean",
    description: "Use primary date."
  });
  protected readonly useDate2Option = new Option({
    name: "date2",
    type: "boolean",
    description: "Use auxiliary date."
  });

  protected readonly realOption = new Option({
    name: "real",
    type: "boolean",
    description: "Exclude virtual txns/postings."
  });
  protected readonly clearedOption = new Option({
    name: "cleared",
    type: "boolean",
    description: "Exclude pending txns/postings."
  });
  protected readonly pendingOption = new Option({
    name: "pending",
    type: "boolean",
    description: "Exclude non-pending txns/postings."
  });

  protected readonly accountOption = new Option({
    name: "account",
    alias: "a",
    type: "string",
    description: "Account glob pattern.",
    longDescription: [
      'AccountGlob matches account names loosely, ignoring case. A',
      'pattern has one part per level of the name, separated by dots,',
      'and each part matches a level that contains its letters in that',
      'order. The pattern must match the whole name.',
      '  ex: exp      =~ Expense',
      '      exp.food =~ Expense.Food',
      '      inc.sl   =~ Income.Salary',
      '      exp.     =~ Expense.Food, but not Expense.Food.Dining',
      '      exp.*    =~ Expense.Food, Expense.Food.Dining',
      '      ..cash   =~ Asset.Current.Cash',
      '      *cash    =~ any account whose last level contains c, a, s, h',
      '',
      '  * matches any characters, including "." (any number of levels)',
      '  {a,b,c} matches one of the literal texts, no nesting',
      '  \\ escapes the next character, which must then follow the',
      '    previous one directly',
      '      ex: acc\\*.cash =~ Acc*.Cash',
      '',
      '  regex mode',
      '    "\\v" at the start of a pattern makes the rest a regular',
      '    expression, matched as typed. Example, every account not',
      '    under Equity:',
      '      \\v^(?!Equity)',
      '',
      '  literal mode',
      '    "!" at the start of a pattern matches the rest exactly as typed.',
      '    Example, the account Equity only:',
      '      !Equity',
    ].join("\n")
  });

  protected readonly modifierOption = new Option({
    name: "modifier",
    alias: "m",
    type: "string",
    description: "modifierName:regex | modifierName:false",
    longDescription: [
      "Modifiers include LedgObject.{description, id}, and other user-specified metadata. " +
      "The value of `false` strictly requires that the " +
      "modifier is undefined for the LedgObject (transaction/posting).",
      "",
      "The `id` refers to `transactionID` for Posting objects. ",
      "The `description` will be searched in an OR condition for both the " +
      "transaction and posting descriptions. `desc` is an alias for `description`.",
      "   *",
      "If `modifierName` was previously set, the new `query` overrides it.",
    ].join("\n")
  });

  protected readonly queryOptions: Option[] = [
    this.fromOption,
    this.toOption,
    this.useDateOption,
    this.useDate2Option,
    this.realOption,
    this.clearedOption,
    this.pendingOption,
    this.accountOption,
    this.modifierOption,
  ];

  protected queryPolicy = new QueryPolicy();

  override build(): void {
    super.build();

    this.queryPolicy = new QueryPolicy();

    this.setOption(this.fromOption);
    this.setOption(this.toOption);
    this.setOption(this.useDateOption);
    this.setOption(this.useDate2Option);
    this.setOption(this.realOption);
    this.setOption(this.clearedOption);
    this.setOption(this.pendingOption);
    this.setOption(this.accountOption);
    this.setOption(this.modifierOption);
  }

  protected override consumeOption(option: Option, value: OptionValue): Maybe<ArgParseError> {
    const parent = super.consumeOption(option, value);
    if (!isOk(parent)) return parent;

    let error: ArgParseError | undefined;

    this.fromOption.extractValue(option, value, (from: timestamp) => {
      this.queryPolicy.withFrom(from);
    });
    this.toOption.extractValue(option, value, (to: timestamp) => {
      this.queryPolicy.withTo(to);
    });
    this.useDateOption.extractValue(option, value, (opt: boolean) => {
      if (!opt) {
        error = new ArgParseError(`Option "--${this.useDateOption.name}" can only be of true value. Use "--${this.useDate2Option.name}" to negate.`)
      }
      this.queryPolicy.withUseDate("date");
    });
    this.useDate2Option.extractValue(option, value, (opt: boolean) => {
      if (!opt) {
        error = new ArgParseError(`Option "--${this.useDate2Option.name}" can only be of true value. Use "--${this.useDateOption.name}" to negate.`)
      }
      this.queryPolicy.withUseDate("date2");
    });
    this.accountOption.extractValue(option, value, (pattern: string) => {
      this.queryPolicy.withAccount(pattern);
    });
    this.realOption.extractValue(option, value, (val: boolean) => {
      this.queryPolicy.withRealOnly(val);
    });
    this.clearedOption.extractValue(option, value, (val: boolean) => {
      this.queryPolicy.withClearedOnly(val);
    });
    this.pendingOption.extractValue(option, value, (val: boolean) => {
      this.queryPolicy.withPendingOnly(val);
    });

    this.modifierOption.extractValue(option, value, (pattern: string) => {
      const colonIdx = pattern.indexOf(':');
      const modError = new ArgParseError(`Option "--${ option.name }" requires "modifierName:regex | modifierName:false" syntax.`);

      if (colonIdx < 1) {
        error = modError;
        return;
      }

      let name = pattern.substring(0, colonIdx);
      const value = pattern.substring(colonIdx + 1);

      if (name === 'desc') {
        name = 'description';
      }

      if (value === 'false') {
        this.queryPolicy.withModifier(name, false);
      } else {
        this.queryPolicy.withModifier(name, new RegExp(value, "i"));
      }
    });

    return error ?? Ok;
  }

  protected getQueryPolicy(): QueryPolicy {
    return this.queryPolicy;
  }
}
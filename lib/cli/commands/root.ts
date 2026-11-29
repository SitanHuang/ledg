import { Result } from "../../core/types.ts";
import { ArgParseError, Positionals } from "../argparse/argparse.ts";
import { Command, ExtensibleCommand } from "../argparse/command.ts";
import { HelpFormatter } from "../argparse/helpFormatter.ts";
import { AccountsCommand } from "./accounts/accounts.ts";
import { BudgetCommand } from "./budget/budget.ts";
import { AddCommand } from "./add/add.ts";
import { BalancesheetCommand } from "./compound_reports/balancesheet.ts";
import { BalancesheetequityCommand } from "./compound_reports/balancesheetequity.ts";
import { CashflowCommand } from "./compound_reports/cashflow.ts";
import { IncomestatementCommand } from "./compound_reports/incomestatement.ts";
import { EventsCommand } from "./events/events.ts";
import { GitCommand } from "./git/git.ts";
import { InfoCommand } from "./info/info.ts";
import { LedgCommand } from "./ledg.ts";
import { LspCommand } from "./lsp/lsp.ts";
import { PrintCommand } from "./print/print.ts";
import { RegisterCommand } from "./register/register.ts";
import { TagsCommand } from "./tags/tags.ts";
import { MultiqueryCommand } from "./multiquery/multiquery.ts";

// The ExtensibleCommand is a **NON-PROCESSING** command that does NOT raise any
// errors on option parsing. It simply takes the argv, guesses the subcommand,
// and sends that argv downstream.
export class RootCommand extends ExtensibleCommand {
  readonly accountsSubcommand = new AccountsCommand();
  readonly budgetSubcommand = new BudgetCommand();
  readonly addSubcommand = new AddCommand();
  readonly infoSubcommand = new InfoCommand();
  readonly registerSubcommand = new RegisterCommand();
  readonly incomestatementSubcommand = new IncomestatementCommand();
  readonly balancesheetSubcommand = new BalancesheetCommand();
  readonly balancesheetequitySubcommand = new BalancesheetequityCommand();
  readonly cashflowSubcommand = new CashflowCommand();
  readonly multiquerySubcommand = new MultiqueryCommand();
  readonly printSubcommand = new PrintCommand();
  readonly gitSubcommand = new GitCommand();
  readonly tagsSubcommand = new TagsCommand();
  readonly eventsSubcommand = new EventsCommand();
  readonly lspSubcommand = new LspCommand();

  constructor() {
    super("ledg", "Accounting software.");
  }

  override exec(argv: readonly string[]): Result<Positionals, ArgParseError> {
    const sham = new RootHelpCommand();
    sham.build();
    // We need LedgCommand to set the piping commands so that --help works
    sham.exec(argv);
    return super.exec(argv);
  }

  override help() {
    let target: Command;

    if (this.detectedSubcommand) {
      target = this.detectedSubcommand;
    } else {
      this.clearOptions();
      const sham = new RootHelpCommand();
      Object.assign(this, sham);
      sham.build.bind(this)();
      target = this;
    }

    console.log(HelpFormatter.format(target, target === this ? [] : [this.name]));
  }

  override build() {
    this.setSubcommand("accounts", ["acc"], this.accountsSubcommand);
    this.setSubcommand("add", [], this.addSubcommand);
    this.setSubcommand("budget", ["bud"], this.budgetSubcommand);
    this.setSubcommand("info", ["inf"], this.infoSubcommand);
    this.setSubcommand("register", ["reg"], this.registerSubcommand);
    this.setSubcommand("incomestatement", ["is"], this.incomestatementSubcommand);
    this.setSubcommand("balancesheet", ["bs"], this.balancesheetSubcommand);
    this.setSubcommand("balancesheetequity", ["bse"], this.balancesheetequitySubcommand);
    this.setSubcommand("cashflow", ["cf"], this.cashflowSubcommand);
    this.setSubcommand("query", [], this.multiquerySubcommand);
    this.setSubcommand("print", [], this.printSubcommand);
    this.setSubcommand("git", [], this.gitSubcommand);
    this.setSubcommand("tags", ["tag"], this.tagsSubcommand);
    this.setSubcommand("events", ["eve"], this.eventsSubcommand);
    this.setSubcommand("lsp", [], this.lspSubcommand);

    this.defaultSubcommand = this.accountsSubcommand;

    return super.build();
  }
}

class RootHelpCommand extends LedgCommand {
  constructor() { super("ledg", "Accounting software."); }
}
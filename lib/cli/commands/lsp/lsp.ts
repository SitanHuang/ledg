import { resolve } from "node:path";
import { BudgetQueryCommand } from "../budget/budgetQuery.ts";
import { Journal } from "../../../core/data/journal.ts";
import { isOk, Maybe, Ok, Result } from "../../../core/types.ts";
import { ArgParseError, Positionals } from "../../argparse/argparse.ts";
import { Option } from "../../argparse/option.ts";
import { ExitCode, LedgCLIContext } from "../../context.ts";
import { extractFileOpt } from "../config.ts";
import { LedgCommand } from "../ledg.ts";
import { BookResolver } from "./bookResolver.ts";

export class LspCommand extends LedgCommand {
  protected readonly stdioOption = new Option({
    name: "stdio",
    type: "boolean",
    description: "Communicate over stdin and stdout (the default and only transport).",
  });

  /** --file given on the command line (as opposed to from a .ledg2rc). */
  private explicitFile?: string;

  constructor() {
    super("lsp", "Run the language server for editors.");
  }

  override build(): void {
    super.build();

    // Documents find their book through .ledg2rc files; see BookResolver.
    this.fileOption.required = false;

    this.setOption(this.stdioOption);
  }

  override exec(argv: readonly string[]): Result<Positionals, ArgParseError> {
    this.explicitFile = extractFileOpt(argv);
    return super.exec(argv);
  }

  override async run(positionals: Positionals): Promise<Maybe> {
    const result = await super.run(positionals);
    if (!isOk(result)) {
      return result;
    }

    // stdout carries the protocol; anything else logged goes to stderr.
    console.log = console.info = console.debug = console.warn = console.error;

    // Loaded on demand so that the other commands do not pay for the server.
    const { LedgLanguageServer } = await import("../../../lsp/server.ts");

    const { journal: configured, amountDisplayPolicy, dateFormat } = LedgCLIContext.getCurrentContext();

    // An explicit --file applies to every document; otherwise each document
    // uses the nearest .ledg2rc that sets `file`, then the configured one.
    const explicitFile = this.explicitFile && resolve(this.explicitFile);
    const resolver = new BookResolver({
      commandName: this.name,
      fallback: this.inputFile && !this.isFromStdin ? resolve(this.inputFile) : undefined,
    });

    const server = new LedgLanguageServer({
      input: process.stdin,
      output: process.stdout,
      resolveBook: (documentPath) => explicitFile ?? resolver.resolve(documentPath),
      createJournal: () => {
        const journal = Journal.create();
        Object.assign(journal.configuration.valuationConfig, configured.configuration.valuationConfig);
        return journal;
      },
      amountDisplayPolicy,
      dateFormat,
      parseBudgetOptions: BudgetQueryCommand.apply,
    });

    const exitCode = await server.listen();
    return exitCode === 0 ? Ok : new ExitCode(exitCode);
  }
}

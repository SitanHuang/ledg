import { readFile } from "node:fs/promises";
import { Readable } from "node:stream";
import { BudgetDefinition, BudgetEntry } from "../../budget/budget.ts";
import { BudgetResolutionError, locateBudgetError } from "../../budget/budgetResolver.ts";
import { isOk } from "../../types.ts";
import {
  InputStreamJournalReaderParseError,
  InputStreamSourceDescriptor,
  JournalStreamProvider,
  LINE_ENDING,
} from "../journal/inputStreamJournalReader.ts";
import { JournalReader } from "../journal/journalReader.ts";
import { BudgetSyntaxError, lexBudgetLine } from "./budgetLexer.ts";

export const BUDGET_FILE_EXTENSION = ".budgets.ledg2";

export function isBudgetFile(filePath: string): boolean {
  return filePath.toLowerCase().endsWith(BUDGET_FILE_EXTENSION);
}

/**
 * Reads a budget file and passes each budget, as written, to `onBudget`. The
 * budgets are resolved against the journal once all of it has been read.
 */
export class BudgetFileReader extends JournalReader {
  private readonly filePath: string;
  private readonly streamProvider?: JournalStreamProvider;
  private readonly sourceModifiable: boolean;
  private readonly text?: string;

  constructor({
    filePath,
    text,
    sourceModifiable = true,
    streamProvider,
  }: {
    filePath: string,
    /** Contents to read in place of the file. */
    text?: string,
    sourceModifiable?: boolean,
    streamProvider?: JournalStreamProvider,
  }) {
    super();
    this.filePath = filePath;
    this.text = text;
    this.sourceModifiable = sourceModifiable;
    this.streamProvider = streamProvider;
  }

  override begin(): void {
    this.readText().then(
      (text) => this.read(text),
      (error: Error) => this.onError(
        new InputStreamJournalReaderParseError(this.filePath, "", 0, "Stream error", error),
      ),
    );
  }

  private async readText(): Promise<string> {
    if (this.text !== undefined) {
      return this.text;
    }

    const stream = this.streamProvider?.(this.filePath);
    return stream ? await streamToString(stream) : await readFile(this.filePath, "utf8");
  }

  private read(text: string): void {
    const delimiter: LINE_ENDING = text.includes("\r\n") ? "\r\n" : text.includes("\r") ? "\r" : "\n";
    const lines = text.split(/\r\n|\r|\n/);

    let current: { name: string, source: InputStreamSourceDescriptor, entries: BudgetEntry[] } | undefined;
    const definitions: BudgetDefinition[] = [];

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const lexed = lexBudgetLine(line);

      if (lexed instanceof BudgetSyntaxError) {
        this.onError(new InputStreamJournalReaderParseError(this.filePath, line, i, lexed.message));
        return;
      }

      const source = new InputStreamSourceDescriptor(line, this.filePath, delimiter, i, i, this.sourceModifiable);

      if (lexed.kind === "section") {
        current = { name: lexed.name, source, entries: [] };
        definitions.push(current);
      } else if (lexed.kind === "entry") {
        if (!current) {
          this.onError(new InputStreamJournalReaderParseError(
            this.filePath, line, i, 'Every key must belong to a budget; start one with "[Budget name]".',
          ));
          return;
        }

        current.entries.push({ key: lexed.key, value: lexed.value, source });
      }
    }

    for (const definition of definitions) {
      const result = this.onBudget(definition);
      if (!isOk(result)) {
        const error = result as Error;
        this.onError(error instanceof BudgetResolutionError ? locateBudgetError(error) : error);
        return;
      }
    }

    this.onEnd();
  }
}

async function streamToString(stream: Readable): Promise<string> {
  const chunks: string[] = [];
  for await (const chunk of stream) {
    chunks.push(typeof chunk === "string" ? chunk : (chunk as Buffer).toString("utf8"));
  }
  return chunks.join("");
}

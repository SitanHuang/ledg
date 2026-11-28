import { isAbsolute } from "node:path";
import { InputStreamJournalReaderParseError } from "../../core/parsing/journal/inputStreamJournalReader.ts";
import { Diagnostic, DiagnosticSeverity, range } from "../protocol/types.ts";

export interface LocatedDiagnostic {
  /** Absolute path of the file the diagnostic belongs to. */
  readonly path: string;
  readonly diagnostic: Diagnostic;
}

/**
 * Locates a journal load error at the innermost file and line that caused it.
 *
 * Errors in included files are wrapped once per `include` level, and errors
 * raised while committing a transaction are wrapped with the transaction's
 * source; the innermost located error is where the problem is, and the
 * causes below it say why.
 */
export function diagnosticForError(
  error: Error,
  readLines: (path: string) => readonly string[],
): LocatedDiagnostic | undefined {
  let located: InputStreamJournalReaderParseError | undefined;
  let reasons: string[] = [];

  for (let e: unknown = error; e instanceof Error; e = e.cause) {
    if (e instanceof InputStreamJournalReaderParseError && e.line >= 0 && isAbsolute(e.filePath)) {
      located = e;
      reasons = [];
    } else {
      // Decorated messages (e.g. from SourceableError) carry the source line
      // after the first line; the diagnostic range already points there.
      reasons.push(e.message.split('\n')[0]);
    }
  }

  if (!located) return undefined;

  const message = reasons.length ? reasons.join(": ") : located.reason;
  const lineText = readLines(located.filePath)[located.line] ?? "";

  return {
    path: located.filePath,
    diagnostic: {
      range: range(located.line, lineText.length - lineText.trimStart().length, lineText.trimEnd().length),
      severity: DiagnosticSeverity.Error,
      source: "ledg",
      message: message || error.message,
    },
  };
}

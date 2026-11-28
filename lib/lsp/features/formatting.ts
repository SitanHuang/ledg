import { parsePostingLine, POSTING_INDENT } from "../../core/parsing/journal/postingLine.ts";
import { hasResult } from "../../core/types.ts";
import { range, TextEdit } from "../protocol/types.ts";

/**
 * Normalizes whitespace conservatively, changing only what is unambiguous:
 *
 *  - trailing whitespace is removed
 *  - a posting written with spaces (or a leading tab) instead of the
 *    "(2 spaces)[description](TAB)account(TAB)[amount]" layout is rewritten,
 *    but only when exactly one of its space-separated fields is a known
 *    account, so that descriptions and amount expressions are never split
 */
export function formatDocument(lines: readonly string[], knownAccounts: ReadonlySet<string>): TextEdit[] {
  const edits: TextEdit[] = [];

  lines.forEach((line, lineNumber) => {
    const trimmed = line.trimEnd();
    const formatted = normalizePosting(trimmed, knownAccounts) ?? trimmed;
    if (formatted !== line) {
      edits.push({ range: range(lineNumber, 0, line.length), newText: formatted });
    }
  });

  return edits;
}

function normalizePosting(line: string, knownAccounts: ReadonlySet<string>): string | undefined {
  if (!/^\s/.test(line) || line.trimStart().startsWith(';') || !line.trim()) {
    return undefined;
  }
  if (line.startsWith(POSTING_INDENT) && hasResult(parsePostingLine(line))) {
    return undefined; // already valid
  }

  // Fields are separated by tabs or runs of two or more spaces.
  const fields = line.trim().split(/\t+| {2,}/);
  const accountIndices = fields
    .map((field, index) => isAccount(field, knownAccounts) ? index : -1)
    .filter(index => index >= 0);

  if (accountIndices.length !== 1 || accountIndices[0] > 1) {
    return undefined;
  }

  const index = accountIndices[0];
  const description = index === 1 ? fields[0] : "";
  const amount = fields.slice(index + 1).join("  ");

  return `${POSTING_INDENT}${description}\t${fields[index]}` + (amount ? `\t${amount}` : "");
}

function isAccount(field: string, knownAccounts: ReadonlySet<string>): boolean {
  const identifier = field.startsWith('[') && field.endsWith(']') ? field.slice(1, -1).trim() : field;
  return knownAccounts.has(identifier);
}

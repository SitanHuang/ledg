import { Result } from "../../types.ts";

/**
 * Lexical structure of a posting line:
 *
 * ```
 * (2 spaces)[description](TAB)[account](TAB)[amount expression]
 * ```
 *
 * The account may be wrapped in brackets to mark a virtual posting. Offsets
 * are 0-based UTF-16 indices into the line (end-exclusive), so that editors
 * can map each part back onto the source text.
 */
export interface PostingLine {
  /** Untrimmed text between the indentation and the first tab. */
  readonly description: string;
  /** Account identifier, trimmed and without brackets. */
  readonly account: string;
  readonly accountStart: number;
  readonly accountEnd: number;
  /** True when the account is written in bracket notation. */
  readonly virtual: boolean;
  /** Trimmed amount expression; undefined when the line has no second tab. */
  readonly amount?: string;
  readonly amountStart?: number;
  readonly amountEnd?: number;
}

export class PostingLineSyntaxError extends Error {
  protected readonly __postingLineSyntaxErrorBrand = undefined;
}

export const POSTING_INDENT = "  ";

/**
 * Splits a posting line (including its two-space indentation) into its
 * fields. Does not validate the amount expression.
 */
export function parsePostingLine(line: string): Result<PostingLine, PostingLineSyntaxError> {
  const fields = line.substring(POSTING_INDENT.length).split('\t');
  if (fields.length < 2) {
    return new PostingLineSyntaxError("Malformed posting syntax.");
  }

  const description = fields[0];
  const accountFieldStart = POSTING_INDENT.length + description.length + 1;
  const accountField = fields[1];

  let [accountStart, accountEnd] = trimmedRange(accountField, accountFieldStart);
  let account = line.substring(accountStart, accountEnd);
  let virtual = false;

  const firstOpen = account.indexOf('[');
  const firstClose = account.indexOf(']');

  // Bracket notation: [Account Identifier] = virtual posting
  if (firstOpen > -1 || firstClose > -1) {
    if (!(
      firstOpen === 0 &&
      account.lastIndexOf('[') === 0 && // no second '['
      firstClose === account.length - 1 &&
      account.endsWith(']') // no second ']'
    )) {
      return new PostingLineSyntaxError("Invalid bracket syntax.");
    }

    [accountStart, accountEnd] = trimmedRange(account.substring(1, account.length - 1), accountStart + 1);
    account = line.substring(accountStart, accountEnd);
    virtual = true;
  }

  if (!account.length) {
    return new PostingLineSyntaxError("Empty account identifier.");
  }

  if (fields.length < 3) {
    return { description, account, accountStart, accountEnd, virtual };
  }

  const [amountStart, amountEnd] = trimmedRange(fields[2], accountFieldStart + accountField.length + 1);

  return {
    description, account, accountStart, accountEnd, virtual,
    amount: line.substring(amountStart, amountEnd), amountStart, amountEnd,
  };
}

/** Range of `text` without surrounding whitespace, offset by `offset`. */
function trimmedRange(text: string, offset: number): [number, number] {
  const start = text.length - text.trimStart().length;
  const end = text.trimEnd().length;
  return end > start ? [offset + start, offset + end] : [offset + start, offset + start];
}

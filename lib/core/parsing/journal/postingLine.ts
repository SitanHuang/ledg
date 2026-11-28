import { Result } from "../../types.ts";

/**
 * Lexical structure of a posting line:
 *
 * ```
 * (2 spaces)[description](TAB)[account](TAB)[amount expression][ = balance assertion]
 * ```
 *
 * The account may be wrapped in brackets to mark a virtual posting. The
 * amount field may end in a balance assertion, an expression of the account's
 * expected balance after the posting, separated by an "=" between whitespace
 * (see `splitBalanceAssertion`). Offsets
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
  /** Trimmed balance assertion expression, when the amount field has one. */
  readonly assertion?: string;
  readonly assertionStart?: number;
  readonly assertionEnd?: number;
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

  const amountFieldStart = accountFieldStart + accountField.length + 1;
  const amountField = fields[2];

  const separator = findAssertionSeparator(amountField);
  if (separator instanceof PostingLineSyntaxError) {
    return separator;
  }

  if (separator < 0) {
    const [amountStart, amountEnd] = trimmedRange(amountField, amountFieldStart);

    return {
      description, account, accountStart, accountEnd, virtual,
      amount: line.substring(amountStart, amountEnd), amountStart, amountEnd,
    };
  }

  const [amountStart, amountEnd] = trimmedRange(amountField.substring(0, separator), amountFieldStart);
  const [assertionStart, assertionEnd] = trimmedRange(amountField.substring(separator + 1), amountFieldStart + separator + 1);

  return {
    description, account, accountStart, accountEnd, virtual,
    amount: line.substring(amountStart, amountEnd), amountStart, amountEnd,
    assertion: line.substring(assertionStart, assertionEnd), assertionStart, assertionEnd,
  };
}

export interface AmountWithAssertion {
  /** Trimmed amount expression; empty when the amount is to be auto-balanced. */
  readonly amount: string;
  /** Trimmed balance assertion expression, if any. */
  readonly assertion?: string;
}

/**
 * Splits the text of an amount field into the amount expression and an
 * optional balance assertion:
 *
 * ```
 * [amount expression] = [balance assertion expression]
 * ```
 *
 * The separator is an "=" that starts the field or follows whitespace, is
 * followed by whitespace, and lies outside brackets, parentheses and string
 * literals. Currency names may contain "=", so "10 USD=5 USD" is not split.
 */
export function splitBalanceAssertion(text: string): Result<AmountWithAssertion, PostingLineSyntaxError> {
  const separator = findAssertionSeparator(text);
  if (separator instanceof PostingLineSyntaxError) {
    return separator;
  }

  if (separator < 0) {
    return { amount: text.trim() };
  }

  return { amount: text.substring(0, separator).trim(), assertion: text.substring(separator + 1).trim() };
}

/** Index of the balance assertion separator in `text`, or -1 if there is none. */
function findAssertionSeparator(text: string): number | PostingLineSyntaxError {
  const isSpace = (ch: string | undefined) => ch === ' ' || ch === '\t';

  let separator = -1;
  let depth = 0;
  let quote: string | undefined;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];

    if (quote) {
      if (ch === '\\') i++; // skip the escaped character
      else if (ch === quote) quote = undefined;
      continue;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '[' || ch === '(') {
      depth++;
    } else if (ch === ']' || ch === ')') {
      depth--;
    } else if (
      ch === '=' && depth === 0 &&
      (i === 0 || isSpace(text[i - 1])) &&
      (i + 1 === text.length || isSpace(text[i + 1]))
    ) {
      if (separator >= 0) {
        return new PostingLineSyntaxError("Multiple balance assertions.");
      }
      separator = i;
    }
  }

  if (separator >= 0 && !text.substring(separator + 1).trim()) {
    return new PostingLineSyntaxError("Empty balance assertion.");
  }

  return separator;
}

/** Range of `text` without surrounding whitespace, offset by `offset`. */
function trimmedRange(text: string, offset: number): [number, number] {
  const start = text.length - text.trimStart().length;
  const end = text.trimEnd().length;
  return end > start ? [offset + start, offset + end] : [offset + start, offset + start];
}

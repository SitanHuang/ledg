import { BalanceAssertionOperator } from "../../accounting/types.ts";
import { Result } from "../../types.ts";

export type { BalanceAssertionOperator };

/**
 * Lexical structure of a posting line:
 *
 * ```
 * (2 spaces)[description](TAB)[account](TAB)[amount expression][ =|== balance assertion]
 * ```
 *
 * The account may be wrapped in brackets to mark a virtual posting. The
 * amount field may end in a balance assertion, an expression of the account's
 * expected balance after the posting, introduced by an "=" or "==" between
 * whitespace (see `splitBalanceAssertion`). Offsets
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
  readonly assertionOperator?: BalanceAssertionOperator;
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

  const accountRange = parseAccountField(line, accountFieldStart, accountFieldStart + accountField.length);
  if (accountRange instanceof PostingLineSyntaxError) {
    return accountRange;
  }
  const { account, accountStart, accountEnd, virtual } = accountRange;

  if (fields.length < 3) {
    return { description, account, accountStart, accountEnd, virtual };
  }

  // Nothing may follow the amount in another tab-separated field, such as a currency or an assertion
  if (fields.slice(3).some(field => field.trim())) {
    return new PostingLineSyntaxError("Malformed posting syntax: nothing can follow the amount; remove the text after the tab.");
  }

  const amountFieldStart = accountFieldStart + accountField.length + 1;
  const amountField = fields[2];

  const separator = findAssertionSeparator(amountField);
  if (separator instanceof PostingLineSyntaxError) {
    return separator;
  }

  if (!separator) {
    const [amountStart, amountEnd] = trimmedRange(amountField, amountFieldStart);

    return {
      description, account, accountStart, accountEnd, virtual,
      amount: line.substring(amountStart, amountEnd), amountStart, amountEnd,
    };
  }

  const { index, operator } = separator;
  const [amountStart, amountEnd] = trimmedRange(amountField.substring(0, index), amountFieldStart);
  const [assertionStart, assertionEnd] = trimmedRange(
    amountField.substring(index + operator.length), amountFieldStart + index + operator.length);

  return {
    description, account, accountStart, accountEnd, virtual,
    amount: line.substring(amountStart, amountEnd), amountStart, amountEnd,
    assertion: line.substring(assertionStart, assertionEnd), assertionStart, assertionEnd,
    assertionOperator: operator,
  };
}

interface AccountField {
  readonly account: string;
  readonly accountStart: number;
  readonly accountEnd: number;
  readonly virtual: boolean;
}

/** The account written in `text[start, end)`, optionally in brackets. */
function parseAccountField(text: string, start: number, end: number): AccountField | PostingLineSyntaxError {
  let [accountStart, accountEnd] = trimmedRange(text.substring(start, end), start);
  let account = text.substring(accountStart, accountEnd);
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
    account = text.substring(accountStart, accountEnd);
    virtual = true;
  }

  if (!account.length) {
    return new PostingLineSyntaxError("Empty account identifier.");
  }

  return { account, accountStart, accountEnd, virtual };
}

/**
 * Lexical structure of the body of an "assert" directive, the text after
 * "assert ":
 *
 * ```
 * [account] =|== [balance assertion expression]
 * ```
 *
 * The account may be written in brackets, which makes "=" assert the balance
 * of virtual postings. Offsets are indices into `text`, plus `offset`.
 */
export interface AssertDirectiveBody extends AccountField {
  readonly operator: BalanceAssertionOperator;
  readonly assertion: string;
  readonly assertionStart: number;
  readonly assertionEnd: number;
}

export function parseAssertDirectiveBody(text: string, offset = 0): Result<AssertDirectiveBody, PostingLineSyntaxError> {
  const separator = findAssertionSeparator(text);
  if (separator instanceof PostingLineSyntaxError) {
    return separator;
  }
  if (!separator) {
    return new PostingLineSyntaxError(
      'Balance assertion directives require "=" or "==" before the expected balance, as in "assert Asset.Cash = 10 USD".');
  }

  const { index, operator } = separator;
  if (!text.substring(0, index).trim()) {
    return new PostingLineSyntaxError("Balance assertion directives require an account.");
  }

  const account = parseAccountField(text, 0, index);
  if (account instanceof PostingLineSyntaxError) {
    return account;
  }

  const [assertionStart, assertionEnd] = trimmedRange(text.substring(index + operator.length), index + operator.length);

  return {
    account: account.account,
    accountStart: account.accountStart + offset,
    accountEnd: account.accountEnd + offset,
    virtual: account.virtual,
    operator,
    assertion: text.substring(assertionStart, assertionEnd),
    assertionStart: assertionStart + offset,
    assertionEnd: assertionEnd + offset,
  };
}

export interface AmountWithAssertion {
  /** Trimmed amount expression; empty when the amount is to be auto-balanced. */
  readonly amount: string;
  /** Trimmed balance assertion expression, if any. */
  readonly assertion?: string;
  readonly operator?: BalanceAssertionOperator;
}

/**
 * Splits the text of an amount field into the amount expression and an
 * optional balance assertion:
 *
 * ```
 * [amount expression] =|== [balance assertion expression]
 * ```
 *
 * The operator is an "=" or "==" that starts the field or follows whitespace,
 * is followed by whitespace, and lies outside brackets, parentheses and string
 * literals. Currency names may contain "=", so "10 USD=5 USD" is not split.
 */
export function splitBalanceAssertion(text: string): Result<AmountWithAssertion, PostingLineSyntaxError> {
  const separator = findAssertionSeparator(text);
  if (separator instanceof PostingLineSyntaxError) {
    return separator;
  }

  if (!separator) {
    return { amount: text.trim() };
  }

  const { index, operator } = separator;
  return {
    amount: text.substring(0, index).trim(),
    assertion: text.substring(index + operator.length).trim(),
    operator,
  };
}

interface AssertionSeparator {
  readonly index: number;
  readonly operator: BalanceAssertionOperator;
}

/** The balance assertion operator in `text`, if there is one. */
function findAssertionSeparator(text: string): AssertionSeparator | undefined | PostingLineSyntaxError {
  const isSpace = (ch: string | undefined) => ch === ' ' || ch === '\t';
  const startsToken = (i: number) => i === 0 || isSpace(text[i - 1]);
  const endsToken = (i: number) => i === text.length || isSpace(text[i]);

  let separator: AssertionSeparator | undefined;
  let depth = 0;
  let quote: string | undefined;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];

    if (quote) {
      if (ch === '\\') i++; // skip the escaped character
      else if (ch === quote) quote = undefined;
      continue;
    }

    // A quote inside a word, as in "Mom's Cash", does not start a string
    if ((ch === '"' || ch === "'") && !isWordCharacter(text.charCodeAt(i - 1))) {
      quote = ch;
    } else if (ch === '[' && depth === 0 && text.startsWith("[=]", i) && startsToken(i) && endsToken(i + 3)) {
      return new PostingLineSyntaxError(
        'Unknown balance assertion operator "[=]". On a virtual posting, "=" checks the virtual balance, ' +
        'and "==" checks the total.');
    } else if (ch === '[' || ch === '(') {
      depth++;
    } else if (ch === ']' || ch === ')') {
      // The depth is kept at 0 or above, so that ")" in an account name does not hide the assertion
      if (depth > 0) depth--;
    } else if (ch === '=' && depth === 0 && startsToken(i)) {
      let end = i;
      while (text[end] === '=') end++;
      if (!endsToken(end)) {
        i = end - 1;
        continue;
      }

      const operator = text.substring(i, end);
      if (operator !== "=" && operator !== "==") {
        return new PostingLineSyntaxError(`Unknown balance assertion operator "${operator}".`);
      }
      if (separator) {
        return new PostingLineSyntaxError("Multiple balance assertions.");
      }
      separator = { index: i, operator };
      i = end - 1;
    }
  }

  if (separator && !text.substring(separator.index + separator.operator.length).trim()) {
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

function isWordCharacter(code: number): boolean {
  return (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95;
}

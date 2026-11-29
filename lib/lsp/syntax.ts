import { parseAssertDirectiveBody, parsePostingLine, POSTING_INDENT } from "../core/parsing/journal/postingLine.ts";
import { hasResult, timestamp } from "../core/types.ts";

/**
 * Where accounts appear in a journal line, relative to a cursor:
 *
 *   posting lines   (2 spaces)[description](TAB)[account](TAB)[amount]
 *   directives      YYYY-MM-DD[ HH:MM:SS][=YYYY-MM-DD[ HH:MM:SS]] open|close Account
 *                   YYYY-MM-DD[ HH:MM:SS][=YYYY-MM-DD[ HH:MM:SS]] assert Account|[Account] =|== amount
 */

const DIRECTIVE_PREFIX = /^\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2}:\d{2})?(?:=\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2}:\d{2})?)?\s+(?:open|close|assert)\s+/;
const ASSERT_PREFIX = /^\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2}:\d{2})?(?:=\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2}:\d{2})?)?\s+assert\s+/;
const UUID_SUFFIX = /\s*(?:#[A-Za-z0-9]{8})?\s*$/;
const OPEN_DIRECTIVE = /^\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2}:\d{2})?\s+open\s+(.*?)\s*(?:#[A-Za-z0-9]{8})?\s*$/;
const TRANSACTION_HEADER = /^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}:\d{2}:\d{2}))?/;

export interface AccountSpan {
  /** 0-based offsets of the account within the line (end-exclusive). */
  readonly start: number;
  readonly end: number;
  readonly text: string;
  readonly inPosting: boolean;
}

function isPostingLine(line: string): boolean {
  return line.startsWith(POSTING_INDENT) && line[POSTING_INDENT.length] !== ';';
}

/** The account of a complete line, if `character` lies on or right after it. */
export function accountAt(line: string, character: number): AccountSpan | undefined {
  let span: AccountSpan | undefined;

  if (isPostingLine(line)) {
    const posting = parsePostingLine(line);
    if (hasResult(posting)) {
      span = { start: posting.accountStart, end: posting.accountEnd, text: posting.account, inPosting: true };
    }
  } else {
    const prefix = DIRECTIVE_PREFIX.exec(line);
    if (prefix && /assert\s+$/.test(prefix[0])) {
      // The account ends at the assertion operator, and may contain spaces
      const offset = prefix[0].length;
      const body = parseAssertDirectiveBody(line.substring(offset).replace(UUID_SUFFIX, ""), offset);
      if (hasResult(body)) {
        span = { start: body.accountStart, end: body.accountEnd, text: body.account, inPosting: false };
      }
    } else if (prefix) {
      // The rest of an open or close line is the account, spaces included
      const start = prefix[0].length + (line[prefix[0].length] === '[' ? 1 : 0);
      const text = line.substring(start).replace(UUID_SUFFIX, "").trimEnd().replace(/\]$/, "");
      span = { start, end: start + text.length, text, inPosting: false };
    }
  }

  return span?.text && character >= span.start && character <= span.end ? span : undefined;
}

/**
 * The account being typed at `character`, which may be incomplete. The span
 * extends past the cursor to the end of the account, so that a completion can
 * replace it whole.
 */
export function accountBeingTyped(line: string, character: number): AccountSpan | undefined {
  const before = line.substring(0, character);
  let start: number;
  let inPosting: boolean;

  if (isPostingLine(before) && before.split('\t').length === 2) {
    start = before.indexOf('\t') + 1;
    if (line[start] === '[') start++;
    inPosting = true;
  } else {
    const prefix = DIRECTIVE_PREFIX.exec(before);
    if (!prefix) return undefined;
    start = prefix[0].length;
    if (line[start] === '[') start++;
    inPosting = false;
  }

  if (start > character || /[\s\]]/.test(before.substring(start))) {
    return undefined;
  }

  const end = character + /^[^\s\]]*/.exec(line.substring(character))![0].length;
  return { start, end, text: line.substring(start, character), inPosting };
}

export interface ValueSpan {
  /** 0-based offsets of the expression within the line (end-exclusive). */
  readonly start: number;
  readonly end: number;
  readonly text: string;
  /** A posting amount, or the expected balance of a balance assertion. */
  readonly kind: "amount" | "assertion";
  /** True for an `assert` directive, false for a posting. */
  readonly directive: boolean;
}

/** The amount or balance assertion expression under `character`, if any. */
export function valueSpanAt(line: string, character: number): ValueSpan | undefined {
  const spans: ValueSpan[] = [];

  if (isPostingLine(line)) {
    const posting = parsePostingLine(line);
    if (hasResult(posting)) {
      if (posting.amount && posting.amountStart !== undefined) {
        spans.push({ start: posting.amountStart, end: posting.amountEnd!, text: posting.amount, kind: "amount", directive: false });
      }
      if (posting.assertion && posting.assertionStart !== undefined) {
        spans.push({ start: posting.assertionStart, end: posting.assertionEnd!, text: posting.assertion, kind: "assertion", directive: false });
      }
    }
  } else {
    const prefix = ASSERT_PREFIX.exec(line);
    if (prefix) {
      const offset = prefix[0].length;
      const body = parseAssertDirectiveBody(line.substring(offset).replace(UUID_SUFFIX, ""), offset);
      if (hasResult(body)) {
        spans.push({ start: body.assertionStart, end: body.assertionEnd, text: body.assertion, kind: "assertion", directive: true });
      }
    }
  }

  return spans.find(span => character >= span.start && character <= span.end);
}

/** Date of the transaction that line `lineNumber` belongs to, if any. */
export function transactionDateAt(lines: readonly string[], lineNumber: number): timestamp | undefined {
  for (let i = lineNumber; i >= 0; i--) {
    const header = TRANSACTION_HEADER.exec(lines[i]);
    if (header) {
      const date = Date.parse(header[1] + (header[2] ? `T${header[2]}` : '') + 'Z');
      return isNaN(date) ? undefined : date;
    }
  }
  return undefined;
}

/** Accounts opened by `open` directives in the given lines. */
export function openedAccounts(lines: readonly string[]): string[] {
  const accounts: string[] = [];
  for (const line of lines) {
    const match = OPEN_DIRECTIVE.exec(line);
    if (match) accounts.push(match[1]);
  }
  return accounts;
}

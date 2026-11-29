/**
 * Lexical structure of a budget file (`*.budgets.ledg2`):
 *
 * ```
 * ; comment
 * [Budget name]
 * key = value   ; comment
 * ```
 *
 * A comment starts with ";" or "#" at the beginning of a line, or after
 * whitespace inside a value, outside quotes and brackets. Offsets are 0-based
 * UTF-16 indices into the line (end-exclusive), so that editors can map each
 * part back onto the source text.
 */
export type BudgetLine =
  | { readonly kind: "blank" }
  | { readonly kind: "comment" }
  | BudgetSectionLine
  | BudgetEntryLine;

export interface BudgetSectionLine {
  readonly kind: "section";
  readonly name: string;
  readonly nameStart: number;
  readonly nameEnd: number;
}

export interface BudgetEntryLine {
  readonly kind: "entry";
  readonly key: string;
  readonly keyStart: number;
  readonly keyEnd: number;
  readonly value: string;
  readonly valueStart: number;
  readonly valueEnd: number;
}

export class BudgetSyntaxError extends Error {
  protected readonly __budgetSyntaxErrorBrand = undefined;
}

export function lexBudgetLine(line: string): BudgetLine | BudgetSyntaxError {
  const content = line.substring(0, commentStart(line, 0));
  const trimmed = content.trim();

  if (!trimmed) {
    return { kind: line.trim() ? "comment" : "blank" };
  }

  if (trimmed.startsWith("[")) {
    if (!trimmed.endsWith("]")) {
      return new BudgetSyntaxError('A budget name must be closed with "]".');
    }

    const open = content.indexOf("[");
    const close = content.lastIndexOf("]");
    const [nameStart, nameEnd] = trimmedRange(line, open + 1, close);

    if (nameStart === nameEnd) {
      return new BudgetSyntaxError("Empty budget name.");
    }

    return { kind: "section", name: line.substring(nameStart, nameEnd), nameStart, nameEnd };
  }

  const equals = content.indexOf("=");
  if (equals < 0) {
    return new BudgetSyntaxError('Expected "key = value" or "[Budget name]".');
  }

  const [keyStart, keyEnd] = trimmedRange(line, 0, equals);
  if (keyStart === keyEnd) {
    return new BudgetSyntaxError('Missing key before "=".');
  }

  const [valueStart, valueEnd] = trimmedRange(line, equals + 1, content.length);
  if (valueStart === valueEnd) {
    return new BudgetSyntaxError(`Missing value after "${line.substring(keyStart, keyEnd)} =".`);
  }

  return {
    kind: "entry",
    key: line.substring(keyStart, keyEnd).replace(/\s+/g, " "),
    keyStart,
    keyEnd,
    value: line.substring(valueStart, valueEnd),
    valueStart,
    valueEnd,
  };
}

/** Index where the comment of `line` starts, or its length if it has none. */
function commentStart(line: string, from: number): number {
  let depth = 0;
  let quote: string | undefined;

  for (let i = from; i < line.length; i++) {
    const ch = line[i];

    if (quote) {
      if (ch === "\\") i++;
      else if (ch === quote) quote = undefined;
      continue;
    }

    if (opensQuote(line, i)) {
      quote = ch;
    } else if (ch === "(" || ch === "[" || ch === "{") {
      depth++;
    } else if ((ch === ")" || ch === "]" || ch === "}") && depth > 0) {
      depth--;
    } else if ((ch === ";" || ch === "#") && depth === 0 && (i === 0 || /\s/.test(line[i - 1]))) {
      return i;
    }
  }

  return line.length;
}

/**
 * Whether a quote character at `i` starts a quoted string: only at the start
 * of a word, so that apostrophes as in "Mom's gift" stay literal.
 */
function opensQuote(text: string, i: number): boolean {
  const ch = text[i];
  return (ch === '"' || ch === "'") && (i === 0 || /[\s:=(,]/.test(text[i - 1]));
}

/** Range of `text[start, end)` without surrounding whitespace. */
function trimmedRange(text: string, start: number, end: number): [number, number] {
  while (start < end && /\s/.test(text[start])) start++;
  while (end > start && /\s/.test(text[end - 1])) end--;
  return [start, end];
}

/**
 * Splits `text` at the first occurrence of `separator` that stands between
 * whitespace and lies outside quotes and brackets. Returns undefined when
 * there is none.
 */
export function splitOutside(text: string, separator: string, needsSpaces = true): [number, number] | undefined {
  let depth = 0;
  let quote: string | undefined;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];

    if (quote) {
      if (ch === "\\") i++;
      else if (ch === quote) quote = undefined;
      continue;
    }

    if (opensQuote(text, i)) {
      quote = ch;
    } else if (ch === "(" || ch === "[" || ch === "{") {
      depth++;
    } else if (ch === ")" || ch === "]" || ch === "}") {
      depth--;
    } else if (depth === 0 && text.startsWith(separator, i)) {
      const before = i === 0 || /\s/.test(text[i - 1]);
      const after = i + separator.length === text.length || /\s/.test(text[i + separator.length]);
      if (!needsSpaces || (before && after)) {
        return [i, i + separator.length];
      }
    }
  }

  return undefined;
}

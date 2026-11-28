/**
 * Line breaks that keep the journal's whitespace exact. VS Code normalizes
 * leading whitespace to its indentation settings, which would turn the
 * "(2 spaces)(TAB)" posting prefix into a single tab, so ledg documents
 * insert these prefixes verbatim instead.
 */

export const POSTING_PREFIX = "  \t";
const METADATA_PREFIX = "  ";

export interface NewlineEdit {
  /** Replaces the current line's text before the cursor, when defined. */
  readonly replaceBefore?: string;
  readonly insert: string;
}

/**
 * What pressing Enter inserts, given the current line's text before and
 * after the cursor:
 *
 *  - after a transaction header or a posting: a new posting at its account
 *    field ("  \t")
 *  - after metadata: the metadata indentation ("  ")
 *  - on a posting line with nothing typed yet: ends the transaction, leaving
 *    an empty line instead of a dangling "  \t"
 *  - otherwise: the line's own leading whitespace
 */
export function newlineEdit(before: string, after: string): NewlineEdit {
  if (before === POSTING_PREFIX && !after.trim()) {
    return { replaceBefore: "", insert: "\n" };
  }

  if (/^\d{4}-\d{2}-\d{2}/.test(before)) {
    return { insert: "\n" + POSTING_PREFIX };
  }

  if (before.startsWith(METADATA_PREFIX + ";")) {
    return { insert: "\n" + METADATA_PREFIX };
  }

  if (before.startsWith(METADATA_PREFIX) && before.includes("\t")) {
    return { insert: "\n" + POSTING_PREFIX };
  }

  return { insert: "\n" + /^[ \t]*/.exec(before)![0] };
}

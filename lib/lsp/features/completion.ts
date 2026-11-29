import { Account } from "../../core/accounting/account.ts";
import { AccountGlob } from "../../core/reports/query/accountGlob.ts";
import { CompletionItem, CompletionItemKind, CompletionItemTag, CompletionList, range } from "../protocol/types.ts";
import { AccountSpan, accountBeingTyped } from "../syntax.ts";
import { compareText } from "../../core/utils/compareText.ts";

export interface AccountCompletionSource {
  readonly accounts: readonly Account[];
  /** Whether an account can be posted to here; others are offered last. */
  isOpen(account: Account): boolean;
}

const MAX_GLOB_ITEMS = 50;

/**
 * Completes the account being typed at `character` of `line`:
 *
 *  1. literal: the segments that may follow the typed dots, so that
 *     "Expenses.Fo" offers "Food" under Expenses; typed segments may be
 *     prefixes ("exp.fo")
 *  2. glob: whole accounts matched by the typed text as an AccountGlob, the
 *     same patterns `ledg add` and --account accept (e.g. "*flight", "..amz")
 *
 * Each item replaces the whole typed account with the canonical identifier.
 */
export function completeAccount(
  line: string,
  lineNumber: number,
  character: number,
  source: AccountCompletionSource,
): CompletionList | null {
  const span = accountBeingTyped(line, character);
  if (!span) return null;

  return completeAccountSpan(span, lineNumber, source);
}

/** Completes the account typed in `span`; see {@link completeAccount}. */
export function completeAccountSpan(
  span: AccountSpan,
  lineNumber: number,
  source: AccountCompletionSource,
): CompletionList {
  const literal = literalItems(span, lineNumber, source);
  const literalPaths = new Set(literal.map(item => item.detail));

  const glob = globItems(span, lineNumber, source)
    .filter(item => !literalPaths.has(item.label));

  // Results depend on the whole typed text, not only on a prefix of it.
  return { isIncomplete: true, items: [...literal, ...glob] };
}

function literalItems(span: AccountSpan, lineNumber: number, source: AccountCompletionSource): CompletionItem[] {
  // Each completed segment matches as a case-insensitive prefix, so that
  // "exp.oth." reaches the children of Expense.Other.
  const typed = span.text.toLowerCase().split(Account.DELIMITER);
  const partial = typed.pop()!;
  const depth = typed.length;

  const segments = new Map<string, { segment: string, hasChildren: boolean, open: boolean }>();

  for (const account of source.accounts) {
    const parts = account.getDelimitedGroups();
    if (parts.length <= depth) continue;
    if (!typed.every((prefix, i) => parts[i].toLowerCase().startsWith(prefix))) continue;
    if (!parts[depth].toLowerCase().startsWith(partial)) continue;

    const path = Account.joinDelimitedGroups(parts.slice(0, depth + 1));
    const entry = segments.get(path) ?? { segment: parts[depth], hasChildren: false, open: false };
    entry.hasChildren ||= parts.length > depth + 1;
    entry.open ||= source.isOpen(account);
    segments.set(path, entry);
  }

  return [...segments].sort(([a], [b]) => compareText(a, b)).map(([path, { segment, hasChildren, open }]) => ({
    label: segment,
    kind: hasChildren ? CompletionItemKind.Folder : CompletionItemKind.Field,
    detail: path,
    sortText: `0${open ? 0 : 1}${path.toLowerCase()}`,
    filterText: path,
    textEdit: { range: range(lineNumber, span.start, span.end), newText: path },
    ...(open ? {} : { tags: [CompletionItemTag.Deprecated] }),
  }));
}

function globItems(span: AccountSpan, lineNumber: number, source: AccountCompletionSource): CompletionItem[] {
  if (!span.text) return [];

  let glob: AccountGlob;
  try {
    glob = new AccountGlob(span.text);
  } catch {
    return []; // e.g. an unfinished "\v" regular expression
  }

  const items: CompletionItem[] = [];
  for (const account of source.accounts) {
    if (items.length >= MAX_GLOB_ITEMS) break;
    if (!glob.execute(account)) continue;

    const open = source.isOpen(account);
    items.push({
      label: account.identifier,
      kind: CompletionItemKind.Value,
      detail: "glob",
      sortText: `1${open ? 0 : 1}${account.identifier.toLowerCase()}`,
      // Keep glob matches visible: clients filter by the typed text.
      filterText: span.text,
      textEdit: { range: range(lineNumber, span.start, span.end), newText: account.identifier },
      ...(open ? {} : { tags: [CompletionItemTag.Deprecated] }),
    });
  }
  return items;
}

import { ACCOUNT_OPEN } from "../../core/accounting/accountManager.ts";
import { Amount } from "../../core/accounting/amount.ts";
import { Journal } from "../../core/data/journal.ts";
import { InputStreamSourceDescriptor } from "../../core/parsing/journal/inputStreamJournalReader.ts";
import { DateFormat } from "../../core/reports/dateFormat.ts";
import { isSome, timestamp } from "../../core/types.ts";
import { toUTCMidnight } from "../../core/utils/dateUtils.ts";
import { AmountDisplayPolicy } from "../../render/amount.ts";
import { pathToUri } from "../documents.ts";
import { Hover, Location, range } from "../protocol/types.ts";
import { accountAt, transactionDateAt } from "../syntax.ts";

const DAY = 24 * 60 * 60 * 1000;

export interface AccountInfoContext {
  readonly journal: Journal;
  readonly amountDisplayPolicy: AmountDisplayPolicy;
  readonly dateFormat: DateFormat;
}

/**
 * Hover for the account under the cursor: its balance through the end of the
 * transaction's day (or overall, on directives), and whether it is open then.
 */
export function hoverAccount(
  lines: readonly string[],
  lineNumber: number,
  character: number,
  { journal, amountDisplayPolicy, dateFormat }: AccountInfoContext,
): Hover | null {
  const span = accountAt(lines[lineNumber] ?? "", character);
  if (!span) return null;

  const hoverRange = range(lineNumber, span.start, span.end);
  const account = journal.accountManager.getAccount(span.text);

  if (!isSome(account)) {
    return { contents: { kind: "markdown", value: `**${span.text}**\n\nNot opened.` }, range: hoverRange };
  }

  const date: timestamp | undefined = span.inPosting ? transactionDateAt(lines, lineNumber) : undefined;
  // Through the end of the transaction's day, whatever its time
  const through = date === undefined ? Infinity : toUTCMidnight(date) + DAY;

  let balance = Amount.ZERO;
  journal.transactionStore.iteratePostingsByAccount(account, (posting) => {
    if (posting.date < through) {
      balance = balance.plus(posting.amount);
    }
  });

  const formatted = balance.toString(amountDisplayPolicy) || "0";
  const status = date === undefined ? undefined : journal.accountManager.getAccountStatusByDateRange(span.text, date);

  const value = [
    `**${account.identifier}**`,
    "",
    date === undefined ?
      `Balance: \`${formatted}\`` :
      `Balance through ${dateFormat.formatDate(date)}: \`${formatted}\``,
    ...(status === undefined || status === ACCOUNT_OPEN ? [] : ["", `Account is ${status} on this date.`]),
  ].join("\n");

  return { contents: { kind: "markdown", value }, range: hoverRange };
}

/** Locations of the `open` directives of the account under the cursor. */
export function accountDefinitions(
  lines: readonly string[],
  lineNumber: number,
  character: number,
  journal: Journal,
): Location[] {
  const span = accountAt(lines[lineNumber] ?? "", character);
  if (!span) return [];

  const locations: Location[] = [];
  journal.transactionStore.iterateAll((transaction) => {
    const source = transaction.source;
    if (transaction.accountOpened === span.text && source instanceof InputStreamSourceDescriptor) {
      locations.push({ uri: pathToUri(source.filePath), range: range(source.lineStart, 0, 0) });
    }
  });
  return locations;
}

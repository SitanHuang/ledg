import { Amount } from "../../core/accounting/amount.ts";
import { Budget } from "../../core/budget/budget.ts";
import { BudgetOptionsParser, BudgetReport, BudgetRow, reportBudget } from "../../core/budget/budgetReport.ts";
import { Journal } from "../../core/data/journal.ts";
import { Rational } from "../../core/math/rational.ts";
import { resolve } from "node:path";
import { evaluateBudgetAmount } from "../../core/budget/budgetResolver.ts";
import { lexBudgetLine } from "../../core/parsing/budget/budgetLexer.ts";
import { InputStreamSourceDescriptor } from "../../core/parsing/journal/inputStreamJournalReader.ts";
import { ReportPolicy } from "../../core/reports/reportPolicy.ts";
import { timestamp } from "../../core/types.ts";
import { isUtcMidnight, toUTCDateString } from "../../core/utils/dateUtils.ts";
import { Currency } from "../../core/valuation/currency.ts";
import { AmountDisplayPolicy } from "../../render/amount.ts";
import { CompletionItem, CompletionItemKind, CompletionList, Hover, range, TextEdit } from "../protocol/types.ts";
import { AccountCompletionSource, completeAccountSpan } from "./completion.ts";

const SETTINGS = ["from", "to", "period", "currency", "options"];
const TRACKERS = ["goal", "limit", "track"];
const PERIODS = ["daily", "weekly", "monthly", "quarterly", "yearly"];
const DAY = 86_400_000;

/**
 * Completes a line of a budget file: settings, "goal", "limit" and "track", and
 * accounts as keys; periods after "period ="; accounts after "-a".
 */
export function completeBudget(
  line: string,
  lineNumber: number,
  character: number,
  source: AccountCompletionSource,
): CompletionList | null {
  const before = line.substring(0, character);
  if (/^\s*[[;#]/.test(before)) return null;

  const equals = before.indexOf("=");

  // Key: settings, tracker keywords and accounts
  if (equals < 0) {
    const start = before.length - before.trimStart().length;
    const typed = before.substring(start);
    if (/^(goal|limit|track)\s/i.test(typed)) return null;

    const end = character + /^[^\s=]*/.exec(line.substring(character))![0].length;
    const hasEquals = /^\s*=/.test(line.substring(end));
    const keywords: CompletionItem[] = [...SETTINGS, ...TRACKERS]
      .filter(word => word.startsWith(typed.toLowerCase()))
      .map(word => ({
        label: word,
        kind: CompletionItemKind.Keyword,
        sortText: `0${word}`,
        // A key that already has its "=" only gets the word
        textEdit: { range: range(lineNumber, start, end), newText: TRACKERS.includes(word) ? `${word} ` : hasEquals ? word : `${word} = ` },
      }));

    const accounts = /\s/.test(typed) ? [] :
      completeAccountSpan({ start, end, text: typed, inPosting: false }, lineNumber, source).items;

    return { isIncomplete: true, items: [...keywords, ...accounts] };
  }

  const key = before.substring(0, equals).trim().toLowerCase();

  // period = …
  if (key === "period") {
    const start = equals + 1 + (before.substring(equals + 1).length - before.substring(equals + 1).trimStart().length);
    const typed = before.substring(start).toLowerCase();
    return {
      isIncomplete: false,
      items: PERIODS.filter(word => word.startsWith(typed)).map(word => ({
        label: word,
        kind: CompletionItemKind.Value,
        textEdit: { range: range(lineNumber, start, character + /^\w*/.exec(line.substring(character))![0].length), newText: word },
      })),
    };
  }

  // … -a ACCOUNT
  const option = /(?:^|\s)(?:-a|--account)\s+["']?([^\s"']*)$/.exec(before);
  if (option) {
    const start = character - option[1].length;
    const end = character + /^[^\s"']*/.exec(line.substring(character))![0].length;
    return completeAccountSpan({ start, end, text: option[1], inPosting: false }, lineNumber, source);
  }

  return null;
}

export interface BudgetHoverContext {
  readonly journal: Journal;
  readonly amountDisplayPolicy: AmountDisplayPolicy;
  readonly parseOptions: BudgetOptionsParser;
  readonly now: timestamp;
  /** Path of the document, to find the budgets it defines. */
  readonly path: string;
}

/**
 * Hover for a budget file: a budget's name shows its current period and how
 * each line stands; a tracker or account shows its own line; an amount
 * expression shows its value.
 */
export function hoverBudget(
  lines: readonly string[],
  lineNumber: number,
  character: number,
  context: BudgetHoverContext,
): Hover | null {
  const lexed = lexBudgetLine(lines[lineNumber] ?? "");
  if (lexed instanceof Error || (lexed.kind !== "section" && lexed.kind !== "entry")) return null;

  const budget = budgetAt(lines, lineNumber, context);

  if (lexed.kind === "section") {
    if (character < lexed.nameStart || character > lexed.nameEnd || !budget) return null;
    const report = reportFor(budget, context);
    if (!report) return null;
    return {
      contents: { kind: "markdown", value: describeBudget(report, context).join("\n\n") },
      range: range(lineNumber, lexed.nameStart, lexed.nameEnd),
    };
  }

  // Amount expressions in the value resolve to their value
  if (character >= lexed.valueStart && character <= lexed.valueEnd) {
    return hoverAmount(lexed.value, lexed.valueStart, lineNumber, character, context, budget?.currency);
  }

  if (character < lexed.keyStart || character > lexed.keyEnd || !budget) return null;

  const report = reportFor(budget, context);
  if (!report) return null;

  const tracker = /^(goal|limit|track)\s+(.+)$/i.exec(lexed.key);
  const row = tracker ?
    report.trackers.find(r => r.label === tracker[2].replace(/\s+/g, " ")) :
    report.accounts.find(r => r.label === lexed.key);
  if (!row) return null;

  const name = tracker ? `${row.label}** (${row.kind})` : `${row.label}**`;
  return {
    contents: { kind: "markdown", value: [`**${name}`, ...describeRow(row, report, context)].join("\n\n") },
    range: range(lineNumber, lexed.keyStart, lexed.keyEnd),
  };
}

/**
 * The budget defined by the section that contains `lineNumber`, if the
 * journal read it from this document; a budget of the same name in another
 * file is not this one.
 */
function budgetAt(lines: readonly string[], lineNumber: number, context: BudgetHoverContext): Budget | undefined {
  for (let i = lineNumber; i >= 0; i--) {
    const lexed = lexBudgetLine(lines[i]);
    if (!(lexed instanceof Error) && lexed.kind === "section") {
      const budget = context.journal.budgetStore.get(lexed.name);
      const source = budget?.source;
      return source instanceof InputStreamSourceDescriptor && resolve(source.filePath) === resolve(context.path) ?
        budget :
        undefined;
    }
  }
  return undefined;
}

function reportFor(budget: Budget, context: BudgetHoverContext): BudgetReport | undefined {
  const report = reportBudget(context.journal, budget, {
    at: context.now,
    now: context.now,
    // A last period that "to" cuts short gets its share, as in the CLI
    prorate: true,
    commandPolicy: new ReportPolicy(),
    parseOptions: context.parseOptions,
  });
  return report instanceof Error ? undefined : report;
}

function describeBudget(report: BudgetReport, context: BudgetHoverContext): string[] {
  const { window } = report;
  const last = isUtcMidnight(window.to) ? window.to - DAY : window.to;
  const days = Math.max(1, Math.round((window.to - window.from) / DAY));
  const daysToStart = Math.ceil((window.from - context.now) / DAY);
  const when = context.now < window.from ? `starts in ${daysToStart} ${daysToStart === 1 ? "day" : "days"}` :
    context.now >= window.to ? "ended" :
      `day ${Math.floor((context.now - window.from) / DAY) + 1} of ${days}`;

  const lines = [`**${report.budget.name}**`, `${toUTCDateString(window.from)} to ${toUTCDateString(last)}, ${when}`];

  const rows = [...report.trackers, ...report.accounts.filter(row => row.depth === Math.min(...report.accounts.map(r => r.depth)))];
  if (rows.length) {
    lines.push(rows.map(row => row.kind === "track" ?
      `- ${row.label}: ${code(row.used, row.currency, context)}` :
      `- ${row.label}: ${code(row.used, row.currency, context)} of ${code(row.target, row.currency, context)} (${percent(row)})`,
    ).join("\n"));
  }
  return lines;
}

function describeRow(row: BudgetRow, report: BudgetReport, context: BudgetHoverContext): string[] {
  if (row.kind === "track") {
    const lines = [`Sum ${code(row.used, row.currency, context)}`];
    if (row.projected) {
      lines.push(`Projected ${code(row.projected.round(2), row.currency, context)} by ${toUTCDateString(report.window.to - 1)}`);
    }
    return lines;
  }

  const lines = [`Used ${code(row.used, row.currency, context)} of ${code(row.target, row.currency, context)} (${percent(row)})`];

  // A goal that is reached gets no "Left" line, as in the CLI
  if (!(row.kind === "goal" && row.ratio >= 1)) {
    const left = `Left ${code(row.remaining, row.currency, context)}`;
    lines.push(row.perUnitLeft && row.ratio < 1 ?
      `${left}, ${code(row.perUnitLeft.round(2), row.currency, context)} per ${report.paceUnit}` :
      left);
  }

  if (row.projected) {
    lines.push(`Projected ${code(row.projected.round(2), row.currency, context)} by ${toUTCDateString(report.window.to - 1)}`);
  }
  if (row.account && !row.budgeted) {
    lines.push("No budget of its own; shows the total of the accounts under it");
  }
  return lines;
}

function hoverAmount(
  value: string,
  offset: number,
  lineNumber: number,
  character: number,
  context: BudgetHoverContext,
  currency: Currency | undefined,
): Hover | null {
  // The target of a tracker ends before "|"; START..TARGET is two amounts.
  // References to other trackers have no value until the budget is reported.
  const target = value.split(/\s\|\s/)[0];
  if (character > offset + target.trimEnd().length) return null;
  if (!/[()*/[\]]/.test(target) || /[{}]/.test(target)) return null;

  const results: string[] = [];
  for (const part of target.split("..")) {
    const amount = evaluateBudgetAmount(context.journal, part.trim().replace(/^(["'])(.*)\1$/, "$2"), currency);
    if (amount instanceof Error) return null;
    results.push("`" + (amount.toString(context.amountDisplayPolicy) || "0") + "`");
  }

  return {
    contents: { kind: "markdown", value: `Resolves to ${results.join(" to ")}` },
    range: range(lineNumber, offset, offset + target.trimEnd().length),
  };
}

function code(value: Rational, currency: Currency, context: BudgetHoverContext): string {
  return "`" + (Amount.create([{ currency, value }]).toString(context.amountDisplayPolicy) || "0") + "`";
}

function percent(row: BudgetRow): string {
  return Number.isFinite(row.ratio) ? `${Math.round(row.ratio * 100)}%` : "—";
}


/** Formats a budget file: only trailing whitespace is removed. */
export function formatBudget(lines: readonly string[]): TextEdit[] {
  const edits: TextEdit[] = [];
  lines.forEach((line, lineNumber) => {
    const trimmed = line.trimEnd();
    if (trimmed !== line) {
      edits.push({ range: range(lineNumber, 0, line.length), newText: trimmed });
    }
  });
  return edits;
}

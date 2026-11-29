import { Account } from "../../core/accounting/account.ts";
import { Amount, AmountFormatOptions } from "../../core/accounting/amount.ts";
import { BalanceAssertion, View } from "../../core/accounting/balanceAssertionService.ts";
import { BalanceLayer, balanceLayerOf } from "../../core/accounting/types.ts";
import { Journal } from "../../core/data/journal.ts";
import { IteratorStop } from "../../core/data/transactionStore.ts";
import { InputStreamSourceDescriptor } from "../../core/parsing/journal/inputStreamJournalReader.ts";
import { AmountDisplayPolicy } from "../../render/amount.ts";
import { Hover, range } from "../protocol/types.ts";
import { valueSpanAt } from "../syntax.ts";

export interface ValueInfoContext {
  /** Evaluates the expressions, and holds the balances of assertions. */
  readonly journal: Journal;
  readonly amountDisplayPolicy: AmountDisplayPolicy;
  /** Path of the document, to find the compiled transaction of a line. */
  readonly path: string;
}

/**
 * Anything beyond a plain amount such as "10 USD" is worth resolving,
 * including an operator between two numbers, as in "1 + 2".
 */
const EXPRESSION = /[()*/[\]]|\d\s*[+-]\s*[-\d.]/;

/** Values are shown in full up to this many decimal places, then as fractions. */
const EXACT_PRECISION = 10;

/**
 * Hover for the amount or balance assertion under the cursor: an amount
 * expression shows its value, and an assertion shows whether it holds, with
 * the balance it is compared with.
 */
export function hoverValue(
  lines: readonly string[],
  lineNumber: number,
  character: number,
  context: ValueInfoContext,
): Hover | null {
  const span = valueSpanAt(lines[lineNumber] ?? "", character);
  if (!span || (span.kind === "amount" && !EXPRESSION.test(span.text))) {
    return null;
  }

  const { journal, amountDisplayPolicy: policy } = context;
  const value = journal.valueExpressionParser.evaluateValueExpression(span.text, journal.currencyProvider);
  if (value instanceof Error) {
    return null; // reported by diagnostics
  }

  const contents = span.kind === "amount" ?
    describeAmount(value, policy) :
    describeAssertion(value, findAssertion(journal, context.path, lineNumber, lines[lineNumber], span.directive), journal, policy);

  return {
    contents: { kind: "markdown", value: contents.join("\n\n") },
    range: range(lineNumber, span.start, span.end),
  };
}

function describeAmount(value: Amount, policy: AmountDisplayPolicy): string[] {
  const exact = exactValue(value, policy);
  return [`Resolves to ${code(value, policy)}`, ...(exact ? [`Exactly \`${exact}\``] : [])];
}

interface CompiledAssertion {
  readonly account: Account;
  readonly layer: BalanceLayer;
  readonly position: Pick<BalanceAssertion, "date" | "date2" | "order" | "index">;
}

const LAYER_NAMES: Record<BalanceLayer, string> = { real: "Real balance", virtual: "Virtual balance", total: "Total balance" };

function describeAssertion(
  expected: Amount,
  asserted: CompiledAssertion | undefined,
  journal: Journal,
  policy: AmountDisplayPolicy,
): string[] {
  if (!asserted) {
    return ["**Balance assertion**", `Expected ${code(expected, policy)}`];
  }

  const layered = journal.balanceAssertionService.balancesAt(asserted.account, asserted.position);
  const balances: Record<View, Amount> = {
    date: layered.date.of(asserted.layer),
    date2: layered.date2.of(asserted.layer),
  };
  const differences: Record<View, Amount> = {
    date: balances.date.minus(expected),
    date2: balances.date2.minus(expected),
  };
  const holds = differences.date.isStrictlyZero() && differences.date2.isStrictlyZero();
  const signed = Object.assign(policy.naiveCopy(), { showPlus: true });

  const lines = [
    `**Balance assertion ${holds ? "holds" : "fails"}**`,
    `Expected ${code(expected, policy)}`,
  ];

  const name = LAYER_NAMES[asserted.layer];
  if (balances.date.minus(balances.date2).isStrictlyZero()) {
    lines.push(`${name} ${code(balances.date, policy)}` +
      (holds ? "" : `, difference ${code(differences.date, signed)}`));
  } else {
    for (const view of ["date", "date2"] as const) {
      lines.push(`${name} by ${view} ${code(balances[view], policy)}` +
        (differences[view].isStrictlyZero() ? "" : `, difference ${code(differences[view], signed)}`));
    }
  }

  // With virtual postings in the account, show how the layers add up
  const { date } = layered;
  if (date.hasVirtual) {
    lines.push(`Real ${code(date.real, policy)}, virtual ${code(date.virtual, policy)}, ` +
      `total ${code(date.of("total"), policy)}`);
  }

  return lines;
}

/**
 * The account and position of the compiled balance assertion at a line of
 * the document, if the journal has one there.
 */
function findAssertion(journal: Journal, path: string, lineNumber: number, line: string, directive: boolean) {
  let found: CompiledAssertion | undefined;

  // The journal can be older than the document; a line that has changed since
  // is not the one it compiled
  const isAt = (source: unknown) =>
    source instanceof InputStreamSourceDescriptor && source.filePath === path && source.lineStart === lineNumber &&
    source.sourceText.split(/\r?\n/)[0] === line;

  journal.transactionStore.iterateAll((transaction) => {
    if (directive) {
      const assertion = transaction.balanceAssertion;
      const account = assertion && journal.accountManager.getAccount(assertion.account);
      if (assertion && account instanceof Account && isAt(transaction.source)) {
        found = {
          account,
          layer: balanceLayerOf(assertion.operator, assertion.virtual),
          position: { date: transaction.date, date2: transaction.date2, order: transaction.insertionOrder, index: Infinity },
        };
        return IteratorStop;
      }
      return;
    }

    const index = transaction.postings.findIndex(posting => posting.balanceAssertion && isAt(posting.source));
    if (index >= 0) {
      const posting = transaction.postings[index];
      found = {
        account: posting.account,
        layer: balanceLayerOf(posting.balanceAssertionOperator, posting.isVirtual),
        position: { date: posting.date, date2: posting.date2, order: transaction.insertionOrder, index },
      };
      return IteratorStop;
    }
  });

  return found;
}

function code(amount: Amount, options: AmountFormatOptions): string {
  return "`" + (amount.toString(options) || "0") + "`";
}

/** The exact value of an amount, when the display policy rounds it. */
function exactValue(value: Amount, policy: AmountDisplayPolicy): string | undefined {
  const entries = value.getEntries();

  // Nothing is rounded at infinite precision
  const rounded = entries.some(({ currency, value }) => {
    const precision = policy.getPolicy(currency).displayPrecision;
    return Number.isFinite(precision) && !value.eq(value.round(precision));
  });
  if (!rounded) return undefined;

  const terminates = entries.every(({ value }) => value.eq(value.round(EXACT_PRECISION)));
  return terminates ?
    value.toString({ minFractionDigits: 0, displayPrecision: EXACT_PRECISION }) :
    value.toFractionString();
}

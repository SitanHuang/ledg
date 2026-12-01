import { Account } from "../core/accounting/account.ts";
import { Amount } from "../core/accounting/amount.ts";
import { BudgetReport, BudgetRow, BudgetStatus } from "../core/budget/budgetReport.ts";
import { Rational } from "../core/math/rational.ts";
import { isUtcMidnight, toUTCDatetimeString, toUTCDateString } from "../core/utils/dateUtils.ts";
import { Currency } from "../core/valuation/currency.ts";
import { AmountDisplayPolicy } from "./amount.ts";
import { JoinedEmbeddable } from "./embeddable.ts";
import { ProgressBar } from "./progressBar.ts";
import { Embeddable, RenderFormat } from "./renderable.ts";
import { Span } from "./span.ts";
import { Color, Stylable } from "./stylable.ts";
import { Table } from "./table.ts";

const STATUS_COLORS: Record<BudgetStatus, Color> = {
  good: "green",
  warn: "yellow",
  bad: "red",
  neutral: "cyan",
};

const MIN_BAR = 8;
const ESTIMATE_PRECISION = 2;
const MAX_BAR = 60;
const DAY = 86_400_000;

export interface BudgetRenderOptions {
  readonly displayPolicy: AmountDisplayPolicy;
  readonly format: RenderFormat;
  /** Terminal width the table should fit in. */
  readonly width: number;
  readonly simple: boolean;
  readonly maxDepth: number;
}

/** Renders a budget report as a title and a table of trackers and account budgets. */
export class BudgetRenderer {
  constructor(private readonly options: BudgetRenderOptions) { }

  title(report: BudgetReport, now: number): Embeddable {
    const { budget, window } = report;
    const last = isUtcMidnight(window.to) ? window.to - DAY : window.to;

    const parts: Embeddable[] = [
      new Stylable(budget.name).bold(true),
      new Stylable(`  ${formatDate(window.from)} to ${formatDate(last)}`).dim(true),
    ];

    const days = Math.max(1, Math.round((window.to - window.from) / DAY));
    let when: string;
    if (now < window.from) {
      when = `starts in ${plural(Math.ceil((window.from - now) / DAY), "day")}`;
    } else if (now >= window.to) {
      when = "ended";
    } else {
      when = `day ${Math.min(Math.floor((now - window.from) / DAY) + 1, days)} of ${days}`;
    }
    parts.push(new Stylable(`  ${when}`).color("cyan"));

    if ([...report.trackers, ...report.accounts].some(row => row.scaled)) {
      // Three significant digits, without exponents
      parts.push(new Stylable(`  (amounts scaled by ${Number(report.scale.toPrecision(3))})`).dim(true));
    }

    return new JoinedEmbeddable(parts);
  }

  table(report: BudgetReport): Table {
    const { simple, format } = this.options;
    const unit = report.paceUnit;
    const ongoing = report.elapsed > 0 && report.elapsed < 1;

    // Paces and projections only mean something while the window is running
    const pace = !simple && ongoing;
    const header = (title: string) => {
      // A sum without a target has no budget, progress or what is left
      const target = title === "Goals" ? "Target" : title === "Tracked" ? "" : "Budget";
      const measured = title !== "Tracked";
      return simple ?
        [title, "Used", target, measured ? "%" : "", measured ? "Left" : ""] :
        [title, "Used", target, measured ? "Progress" : "", measured ? "%" : "", measured ? "Left" : "",
          ...(pace ? [measured ? `Left/${unit}` : "", "Projected"] : [])];
    };

    // Cells without the bar, to measure what is left for it
    const sections: { title: string, rows: { row: BudgetRow, name: Embeddable }[] }[] = [];

    for (const [kind, title] of [["track", "Tracked"], ["goal", "Goals"], ["limit", "Limits"]] as const) {
      const rows = report.trackers.filter(row => row.kind === kind);
      if (rows.length) {
        sections.push({
          title,
          rows: rows.flatMap(row => {
            // With --subaccounts, the accounts in the sum follow their tracker,
            // one level below it, and are left out past --max-depth
            const subaccounts = (row.subaccounts ?? []).filter(sub => sub.depth < this.options.maxDepth);
            return [
              // Yellow like the budgeted accounts
              { row, name: new Stylable(row.label).color("yellowBright") as Embeddable },
              ...subaccounts.map((sub, i) => ({
                row: sub,
                name: new JoinedEmbeddable([
                  new Stylable(i === subaccounts.length - 1 ? "└ " : "├ ").dim(true),
                  new Stylable(sub.label).dim(true),
                ]) as Embeddable,
              })),
            ];
          }),
        });
      }
    }

    const accounts = report.accounts.filter(row => row.depth < this.options.maxDepth);
    if (accounts.length) {
      const prefixes = treePrefixes(accounts.map(row => row.depth));
      sections.push({
        title: "Accounts",
        rows: accounts.map((row, i) => {
          const name = Account.splitIdentifier(row.label).at(-1)!;
          const label = new Stylable(name).color(row.budgeted ? "yellowBright" : false).dim(!row.budgeted);
          return { row, name: new JoinedEmbeddable([new Stylable(prefixes[i]).dim(true), label]) };
        }),
      });
    }

    const lines: { cells: Embeddable[], row?: BudgetRow, header?: boolean }[] = [];
    sections.forEach((section, i) => {
      if (i > 0) lines.push({ cells: [] });
      lines.push({ cells: header(section.title).map(text => new Span(text)), header: true });
      for (const { row, name } of section.rows) {
        lines.push({ cells: this.cells(row, name, pace, !!row.scaled), row });
      }
    });

    // The bar takes the width that is left
    const barColumn = simple ? -1 : 3;
    let barWidth = 0;
    if (barColumn >= 0) {
      const columnCount = header("").length;
      const widths = new Array<number>(columnCount).fill(0);
      for (const line of lines) {
        line.cells.forEach((cell, c) => { widths[c] = Math.max(widths[c], cell.displayWidth); });
      }
      const used = widths.reduce((sum, w, c) => c === barColumn ? sum : sum + w, 0) + 2 * (columnCount - 1);
      barWidth = format.target === "ascii" ?
        Math.min(MAX_BAR, Math.max(MIN_BAR, this.options.width - used - 1)) :
        20;
    }

    const justify = simple ?
      ["left", "right", "right", "right", "right"] as const :
      ["left", "right", "right", "left", "right", "right", "right", "right"] as const;
    const table = new Table({ justify: [...justify], alternateColor: false, firstRowIsHeader: false });

    for (const line of lines) {
      if (line.row && barColumn >= 0 && line.row.kind !== "track") {
        const { row } = line;
        line.cells[barColumn] = new ProgressBar(barWidth, row.ratio, STATUS_COLORS[row.status], ongoing ? report.elapsed : undefined);
      }
      table.addRow(line.cells, { header: line.header });
    }

    if (format.target === "csv" && barColumn >= 0) {
      table.drop([barColumn + 1]); // Table.drop counts columns from 1
    }

    return table;
  }

  private cells(row: BudgetRow, name: Embeddable, pace: boolean, scaled: boolean): Embeddable[] {
    const color = STATUS_COLORS[row.status];
    const amount = (value: Rational) => this.amount(value, row.currency);

    if (row.kind === "track") {
      const blank = () => new Span("");
      const used = new Span(amount(row.used));
      if (this.options.simple) return [name, used, blank(), blank(), blank()];
      const projected = pace && row.projected ? new Span(this.estimate(row.projected, row.currency)) : blank();
      return [name, used, blank(), blank(), blank(), blank(), ...(pace ? [blank(), projected] : [])];
    }
    // Scaled amounts are estimates too
    const target = (value: Rational) => scaled ? this.estimate(value, row.currency) : amount(value);

    const percent = Number.isFinite(row.ratio) ? `${Math.round(row.ratio * 100)}%` : "—";
    const used = new Stylable(amount(row.used)).color(color);
    const budget = new Span(target(row.target));
    // A reached goal has nothing left
    const left = row.kind === "goal" && row.ratio >= 1 ?
      new Span("") :
      new Stylable(target(row.remaining)).color(isOver(row) ? "red" : false);

    if (this.options.simple) {
      return [name, used, budget, new Stylable(percent).color(color), left];
    }

    if (!pace) {
      return [name, used, budget, new Span(""), new Stylable(percent).color(color), left];
    }

    const perUnit = row.perUnitLeft && !isDone(row) ? new Span(this.estimate(row.perUnitLeft, row.currency)) : new Span("");
    const projected = row.projected ? new Stylable(this.estimate(row.projected, row.currency)).color(color) : new Span("");

    return [name, used, budget, new Span(""), new Stylable(percent).color(color), left, perUnit, projected];
  }

  private amount(value: Rational, currency: Currency): string {
    return Amount.create([{ currency, value }]).toString(this.options.displayPolicy) || "0";
  }

  /** Paces and projections are estimates, so they are shown to at most two decimals. */
  private estimate(value: Rational, currency: Currency): string {
    const precision = Math.min(ESTIMATE_PRECISION, this.options.displayPolicy.getPolicy(currency).displayPrecision);
    return this.amount(value.round(precision), currency);
  }
}

/** A limit that is used up, or a goal that is reached, needs no pace. */
function isDone(row: BudgetRow): boolean {
  return row.ratio >= 1;
}

function isOver(row: BudgetRow): boolean {
  return row.kind === "limit" && row.ratio > 1;
}

/** Box-drawing prefixes for rows at the given depths, in tree order. */
function treePrefixes(depths: readonly number[]): string[] {
  const minDepth = Math.min(...depths);

  return depths.map((depth, i) => {
    const isLastAt = (d: number) => {
      for (let j = i + 1; j < depths.length; j++) {
        if (depths[j] < d) return true;
        if (depths[j] === d) return false;
      }
      return true;
    };

    let prefix = "";
    for (let d = minDepth + 1; d < depth; d++) {
      prefix += isLastAt(d) ? "   " : "│  ";
    }
    if (depth > minDepth) {
      prefix += isLastAt(depth) ? "└ " : "├ ";
    }
    return prefix;
  });
}

function formatDate(ts: number): string {
  return isUtcMidnight(ts) ? toUTCDateString(ts) : toUTCDatetimeString(ts);
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

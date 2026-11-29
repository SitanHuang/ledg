import { Journal } from "../data/journal.ts";
import { ReportPolicy } from "../reports/reportPolicy.ts";
import { Maybe, Ok } from "../types.ts";
import { BudgetDefinition } from "./budget.ts";
import { BudgetOptionsParser, resolveBudgetPolicies } from "./budgetReport.ts";
import { BudgetResolutionError, BudgetResolver } from "./budgetResolver.ts";

/**
 * Resolves budgets as written and adds them to the journal's budget store.
 * With a parser, the query options of budgets and trackers are checked too,
 * so that their errors are reported when the journal is read.
 */
export class BudgetProcessor {
  private readonly resolver: BudgetResolver;

  constructor(
    private readonly journal: Journal,
    private readonly parseOptions?: BudgetOptionsParser,
  ) {
    this.resolver = new BudgetResolver(journal);
  }

  processBudgets(definitions: readonly BudgetDefinition[]): Maybe<BudgetResolutionError> {
    for (const definition of definitions) {
      const budget = this.resolver.resolve(definition);
      if (budget instanceof BudgetResolutionError) {
        return budget;
      }

      if (this.parseOptions) {
        const policies = resolveBudgetPolicies(budget, new ReportPolicy(), this.parseOptions);
        if (policies instanceof BudgetResolutionError) {
          return policies;
        }
      }

      const added = this.journal.budgetStore.add(budget);
      if (added instanceof Error) {
        return new BudgetResolutionError(added.message, definition.source);
      }
    }

    return Ok;
  }
}

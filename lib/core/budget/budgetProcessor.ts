import { Journal } from "../data/journal.ts";
import { Maybe, Ok } from "../types.ts";
import { BudgetDefinition } from "./budget.ts";
import { BudgetResolutionError, BudgetResolver } from "./budgetResolver.ts";

/** Resolves budgets as written and adds them to the journal's budget store. */
export class BudgetProcessor {
  private readonly resolver: BudgetResolver;

  constructor(private readonly journal: Journal) {
    this.resolver = new BudgetResolver(journal);
  }

  processBudgets(definitions: readonly BudgetDefinition[]): Maybe<BudgetResolutionError> {
    for (const definition of definitions) {
      const budget = this.resolver.resolve(definition);
      if (budget instanceof BudgetResolutionError) {
        return budget;
      }

      const added = this.journal.budgetStore.add(budget);
      if (added instanceof Error) {
        return new BudgetResolutionError(added.message, definition.source);
      }
    }

    return Ok;
  }
}

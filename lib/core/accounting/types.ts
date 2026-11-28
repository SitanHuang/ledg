import { UUID } from "../data/ledgObject.ts";

export type TransactionID = UUID;

/**
 * Operator of a balance assertion: "=" asserts the real balance on a real
 * posting and the virtual balance on a virtual one; "==" asserts the total.
 */
export type BalanceAssertionOperator = "=" | "==";

/** Postings counted by a balance assertion. */
export type BalanceLayer = "real" | "virtual" | "total";

export function balanceLayerOf(operator: BalanceAssertionOperator, virtual: boolean): BalanceLayer {
  return operator === "==" ? "total" : virtual ? "virtual" : "real";
}
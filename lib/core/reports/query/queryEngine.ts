import { Account } from "../../accounting/account.ts";
import { BoundPosting, Posting } from "../../accounting/posting.ts";
import { Transaction } from "../../accounting/transaction.ts";
import { LedgObject, Metadata } from "../../data/ledgObject.ts";
import { AndQuery } from "./combinators.ts";
import { Query } from "./query.ts";
import { QueryEngineExecutor } from "./queryEngineExecutor.ts";
import { ModifierQuery, QueryPolicy } from "./queryPolicy.ts";

export class QueryEngine {
  protected constructor(
    protected readonly queryPolicy: QueryPolicy,
  ) { }

  static create(queryPolicy: QueryPolicy): QueryEngine {
    return new QueryEngine(queryPolicy);
  }

  compile(): QueryEngineExecutor {
    // Array has faster iteration
    const modifierList: [string, ModifierQuery][] = Array.from(this.queryPolicy.modifiers.entries());
    const { from, to, accountGlob: account, realOnly, clearedOnly, pendingOnly } = this.queryPolicy;
    const useLedgObjDate = this.queryPolicy.useLedgObjDate.bind(this.queryPolicy);

    const testModQuery = (modQuery: ModifierQuery, target: unknown): boolean =>
      modQuery === false
        ? target === undefined
        // A missing value is matched as empty text, so that "^(?!true)" matches it
        : modQuery.exec(target === undefined ? '' : metadataText(target)) !== null; // `g` / `y` flags cause hysteresis of `test()`, must use `exec`

    const query: Query = {
      acceptLedgObject: (ledgObject: LedgObject): boolean => {
        const date = useLedgObjDate(ledgObject);

        if (
          (Number.isFinite(from) && date < from!) ||
          (Number.isFinite(to) && date >= to!)
        ) {
          return false;
        }

        if (ledgObject instanceof Posting && account && account.execute(ledgObject.account) === false) {
          return false;
        }

        const statusFiltered = realOnly || clearedOnly || pendingOnly;
        if (ledgObject instanceof Transaction && (account || (statusFiltered && ledgObject.postings.length))) {
          // Like ledg, a transaction is returned when any of its postings
          // matches, and a posting's status overrides the transaction's
          let matched = false;

          const postings = ledgObject.postings;

          for (let i = 0; i < postings.length;i++) {
            const posting = postings[i];
            if (account && !account.execute(posting.account)) continue;
            if (statusFiltered && !matchesStatus(posting.metadata, realOnly, clearedOnly, pendingOnly)) continue;
            matched = true;
            break;
          }

          if (!matched) {
            return false;
          }
        } else if (statusFiltered && !matchesStatus(ledgObject.metadata, realOnly, clearedOnly, pendingOnly)) {
          return false;
        }

        for (let i = 0; i < modifierList.length;i++) {
          const modId = modifierList[i][0];
          const modQuery = modifierList[i][1];

          let target: unknown;

          if (modId == 'description') {
            // if it's a posting, we also need to check using OR condition on
            // the transaction's description
            if (ledgObject instanceof BoundPosting) {
              if (testModQuery(modQuery, ledgObject.transaction.description)) {
                continue;
              }
            }
            target = ledgObject.description;
          } else if (modId == 'id') {
            target = ledgObject instanceof Posting ? ledgObject.transactionID : ledgObject.id;
          } else {
            target = metadataValue(ledgObject.metadata, modId);
          }

          if (!testModQuery(modQuery, target)) {
            return false;
          }
        }

        return true;
      },
      acceptAccount: (account: Account): boolean => {
        return this.queryPolicy.accountGlob ? this.queryPolicy.accountGlob.execute(account) : true;
      }
    };
    return new QueryEngineExecutor(query);
  }

  static and(left: QueryPolicy, right: QueryPolicy): QueryEngineExecutor {
    return new QueryEngineExecutor(new AndQuery(
      QueryEngine.create(left).compile().query,
      QueryEngine.create(right).compile().query,
    ));
  }
}

export function extractUserSpecifiedModifierVal(
  ledgObject: LedgObject,
  modId: string,
): unknown {
  if (modId == 'description' || modId == 'desc') {
    return ledgObject.description;
  } else if (modId == 'id') {
    return ledgObject instanceof Posting ? ledgObject.transactionID : ledgObject.id;
  } else {
    return metadataValue(ledgObject.metadata, modId);
  }
}

/** A metadata value as text, with objects and arrays written as JSON. */
export function metadataText(value: unknown): string {
  return typeof value === "object" && value !== null ? JSON.stringify(value) : String(value);
}

/**
 * A metadata value, inherited from the transaction or not, but never a
 * property that every object inherits, such as "constructor".
 */
function metadataValue(metadata: Record<string, unknown>, key: string): unknown {
  const value = metadata[key];
  return value !== undefined && value === (Object.prototype as Record<string, unknown>)[key] ? undefined : value;
}

function matchesStatus(metadata: Metadata, realOnly: boolean, clearedOnly: boolean, pendingOnly: boolean): boolean {
  return !(realOnly && metadata.virt === true) &&
    !(clearedOnly && metadata.pending === true) &&
    !(pendingOnly && metadata.pending !== true);
}

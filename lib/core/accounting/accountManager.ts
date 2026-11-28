import { isNone, None, Ok, OkType, Optional, Result, timestamp, unwrap } from "../types.ts";
import { Account, AccountIdentifier } from "./account.ts";

export class AccountAssignmentError extends Error {
  protected readonly __accountAssignmentErrorBrand = undefined;
};

export type AccountStatus = "closed" | "open" | "unopen";
export const ACCOUNT_CLOSED: AccountStatus = "closed";
export const ACCOUNT_OPEN: AccountStatus = "open";
export const ACCOUNT_UNOPEN: AccountStatus = "unopen";

export interface AccountAssignableObject {
  date?: timestamp;
  date2?: timestamp;
  /**
   * Read order of the transaction the object belongs to; breaks ties with
   * account events at the same instant. When omitted, the object is ordered
   * after every event at its instant.
   */
  insertionOrder?: number;
}

/**
 * The AccountManager's primary purpose is to track an account's life cycle:
 *   UNOPENED -> OPENED -> CLOSED -> REOPENED -> CLOSED -> OPEN
 *
 * Account opening, closure, and re-opening are strictly controlled with the
 * PRIMARY purpose to not let users accidentally log a posting into an unopened
 * or closed account, with secondary purpose to hide the account in the
 * generated financial reports.
 *
 * Account events may be inserted in NON-MONOTONIC order.
 *
 * Co-incident events are illegal.
 *
 * Events and postings are ordered by time, then by the read order of their
 * transactions. An open takes effect at its own position, so that the opening
 * transaction may post to the account; a close takes effect right after its
 * own position, so that the closing transaction may post to the account too.
 */
export abstract class AccountManager {
  abstract getAccountsList(): readonly Account[];

  abstract getAccount(identifier: AccountIdentifier): Optional<Account>;

  /**
   * Opens an unopened account or reopens a closed account. Returns None if
   * account is already open.
   *
   * @param order read order of the opening transaction
   */
  abstract openAccount(identifier: AccountIdentifier, time: timestamp, order?: number): Optional<OkType>;

  /**
   * Closes an open account. Returns None if the account is not open at `time`,
   * or if another event of the account co-incides with `time`.
   *
   * The balance of a closed account must be strictly zero; that is asserted
   * separately by the BalanceAssertionService, once all postings are known.
   *
   * @param order read order of the closing transaction
   */
  abstract closeAccount(identifier: AccountIdentifier, time: timestamp, order?: number): Optional<OkType>;

  getOrOpenAccount(identifier: AccountIdentifier, time: timestamp): Account {
    this.openAccount(identifier, time);
    return unwrap(this.getAccount(identifier));
  }

  /**
   * Return every account that is **ever** OPEN at any instant in the
   * half‑open interval [from, to) (to defaults to from when omitted).
   *
   * Importantly, account is OPEN if `to` co-incides with a closure event; this
   * is so that reports such as incomestatements still show the closure posting
   * amounts.
   */
  abstract getAccountsEverOpenedDuringRange(from: timestamp, to?: timestamp): ReadonlySet<Account>;

  /**
   * Returns account status for a specific date/date2 range of a single
   * AccountAssignableObject. If an account is partially CLOSED during `from` to `to`, then
   * the method returns CLOSED. The method returns UNOPEN if and only if the
   * entire duration is UNOPEN.
   *
   * @param order read order of the object's transaction; when omitted, the
   *   range starts and ends after every event at `from` and `to`
   */
  abstract getAccountStatusByDateRange(
    identifier: AccountIdentifier,
    from: timestamp,
    to?: timestamp,
    order?: number
  ): AccountStatus;

  getAccountStatusByContext(
    identifier: AccountIdentifier,
    objContext: AccountAssignableObject
  ): AccountStatus {
    if (objContext.date === undefined)
      return ACCOUNT_UNOPEN;

    objContext.date2 ??= objContext.date;

    const order = objContext.insertionOrder;

    if (objContext.date < objContext.date2)
      return this.getAccountStatusByDateRange(identifier, objContext.date, objContext.date2, order);
    else
      return this.getAccountStatusByDateRange(identifier, objContext.date2, objContext.date, order);
  }

  /**
   * Requests assignment of an Account onto a AccountAssignableObject. Returns error if:
   *   - Account has yet to be opened
   *   - Account has been closed
   *
   * The above validations make maximally conservative assumptions based on date
   * and date2; that is:
   *   - Account closure must be after the latest of date/date2
   *   - Account opening must be before the earliest of date/date2
   *
   * The validations are only complete once every open and close event of the
   * journal is known; the transaction pipeline therefore registers all account
   * events before it assigns any posting.
   */
  abstract requestAccountAssignment(
    identifier: AccountIdentifier,
    objContext: AccountAssignableObject
  ): Result<Account, AccountAssignmentError>;
}


interface DefaultAccountRecord {
  time: timestamp,
  type: "open" | "close",
  order: number,
}

/**
 * Whether an event is in effect at position (`time`, `order`): an open from
 * its own position on, a close only after it.
 */
function isEventInEffect(ev: DefaultAccountRecord, time: timestamp, order: number): boolean {
  if (ev.time !== time) return ev.time < time;
  return ev.type === "open" ? ev.order <= order : ev.order < order;
}

function isLaterEvent(a: DefaultAccountRecord, b: DefaultAccountRecord): boolean {
  return a.time > b.time || (a.time === b.time && a.order > b.order);
}

export class DefaultAccountManager extends AccountManager {
  // For each account identifier, store the Account instance and a timeline of events.
  // Each event is an object: { time, type, order } where type is "open" or "close".
  protected accounts: Map<AccountIdentifier, { account: Account; events: DefaultAccountRecord[] }>;
  protected knownAccounts: Account[];

  constructor() {
    super();
    this.accounts = new Map();
    this.knownAccounts = [];
  }

  override getAccountsList(): readonly Account[] {
    return this.knownAccounts;
  }

  override getAccount(identifier: AccountIdentifier): Optional<Account> {
    const entry = this.accounts.get(identifier);
    return entry ? entry.account : None;
  }

  override openAccount(identifier: AccountIdentifier, time: timestamp, order = 0): Optional<OkType> {
    const entry = this.accounts.get(identifier);
    if (!entry) {
      // Create new account and record open event.
      const account = new Account(identifier);

      this.accounts.set(identifier, { account, events: [{ time, type: "open", order }] });

      this.knownAccounts.push(account);
      return Ok;
    }

    const events = entry.events;
    if (events.length === 1) {
      const ev = events[0];
      if (ev.time <= time) {
        if (ev.type === "open") {
          return None;
        }
      }
    } else {
      const curStatus = this.getStatusAt(events, time);
      if (curStatus === ACCOUNT_OPEN || curStatus == "coincident") {
        return None;
      }
    }

    events.push({ time, type: "open", order });
    return Ok;
  }

  override closeAccount(identifier: AccountIdentifier, time: timestamp, order = 0): Optional<OkType> {
    const entry = this.accounts.get(identifier);
    if (!entry) return None; // never opened

    const events = entry.events;

    const status = this.getStatusAt(events, time);
    if (status !== ACCOUNT_OPEN){
      return None; // closed / unopened / coincident
    }

    events.push({ time, type: "close", order });
    return Ok;
  }

  override getAccountsEverOpenedDuringRange(from: timestamp, to?: timestamp): ReadonlySet<Account> {
    // Normalise the interval
    let start = from;
    let end = to ?? from;
    if (start > end) [start, end] = [end, start];

    const openAccounts = new Set<Account>();

    for (const { account, events } of this.accounts.values()) {
      // Obviously unopened accounts
      if (events.length === 0) continue;

      // Work on a **time‑sorted** copy
      const sorted = [...events].sort((a, b) => a.time - b.time);

      let isOpen = false; // current state while scanning
      let currentOpenTime = Number.NaN; // the time of the last open

      for (const ev of sorted) {
        if (ev.type === "open") {
          isOpen = true;
          currentOpenTime = ev.time;
          continue;
        }

        if (!isOpen) continue;

        // We have an open interval: [currentOpenTime, ev.time)
        if (intervalsOverlap(currentOpenTime, ev.time, start, end)) {
          openAccounts.add(account);
          break; // no need to examine the rest of this account
        }

        isOpen = false; // we’ve consumed this open span
      }

      // Handle a final **open** with no matching “close”
      if (isOpen) {
        if (intervalsOverlap(currentOpenTime, Number.POSITIVE_INFINITY, start, end)) {
          openAccounts.add(account);
        }
      }
    }

    /**
     * Test two half‑open intervals [aStart, aEnd] and [bStart, bEnd) for
     * any overlap.
     */
    function intervalsOverlap(aStart: timestamp, aEnd: timestamp,
      bStart: timestamp, bEnd: timestamp): boolean {
      return aStart < bEnd && bStart <= aEnd;
    }

    return openAccounts;
  }

  override requestAccountAssignment(
    identifier: AccountIdentifier,
    objContext: AccountAssignableObject
  ): Result<Account, AccountAssignmentError> {

    const accountResult = this.getAccount(identifier);
    if (isNone(accountResult)) {
      return new AccountAssignmentError(`Account "${identifier}" was never opened.`);
    }

    const account: Account = accountResult;

    const status = this.getAccountStatusByContext(identifier, objContext);

    // eslint-disable-next-line @typescript-eslint/switch-exhaustiveness-check
    switch (status) {
      case ACCOUNT_UNOPEN:
        return new AccountAssignmentError(`Account "${identifier}" was never opened.`);
      case ACCOUNT_CLOSED:
        return new AccountAssignmentError(`Account "${identifier}" is closed.`);
    }

    return account;
  }

  override getAccountStatusByDateRange(
    identifier: AccountIdentifier,
    from: timestamp,
    to?: timestamp,
    order = Number.POSITIVE_INFINITY,
  ): AccountStatus {
    const entry = this.accounts.get(identifier);
    if (!entry) {
      return ACCOUNT_UNOPEN;
    }
    let start = from;
    let end = to ?? from;

    if (start > end) {
      const temp = start;
      start = end;
      end = temp;
    }

    const events = entry.events;
    let lastEvent: DefaultAccountRecord | undefined = undefined;

    // Find the latest event in effect at 'start'
    for (let i = 0; i < events.length; i++) {
      const ev = events[i];
      if (isEventInEffect(ev, start, order) && (!lastEvent || isLaterEvent(ev, lastEvent))) {
        lastEvent = ev;
      }
    }
    if (!lastEvent) return ACCOUNT_UNOPEN;

    // If the account is open at 'start', check for a close that takes effect by 'end'
    if (lastEvent.type === "open") {
      for (let i = 0; i < events.length; i++) {
        const ev = events[i];
        if (ev.type === "close" && !isEventInEffect(ev, start, order) && isEventInEffect(ev, end, order)) {
          return ACCOUNT_CLOSED;
        }
      }
      return ACCOUNT_OPEN;
    }
    // If the last event was a close, then the account is closed for the duration.
    return ACCOUNT_CLOSED;
  }


  // Determine account status at a given time from the events timeline.
  private getStatusAt(events: DefaultAccountRecord[], time: timestamp): AccountStatus | "coincident" {
    const n = events.length;
    if (n === 0) return ACCOUNT_UNOPEN;

    // Fast path for a single event.
    if (n === 1) {
      const ev = events[0];
      if (ev.time === time) {
        return "coincident";
      }

      return (ev.time < time)
        ? (ev.type === "open" ? ACCOUNT_OPEN : ACCOUNT_CLOSED)
        : ACCOUNT_UNOPEN;
    }

    let candidateTime = -Infinity;
    let candidateStatus = ACCOUNT_UNOPEN;
    for (let i = 0; i < n; i++) {
      const ev = events[i];
      if (ev.time === time) {
        return "coincident";
      }
      if (ev.time < time && ev.time > candidateTime) {
        candidateTime = ev.time;
        candidateStatus = ev.type === "open" ? ACCOUNT_OPEN : ACCOUNT_CLOSED;
      }
    }
    return candidateStatus;
  }

}
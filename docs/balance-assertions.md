# Balance assertions

A balance assertion states what an account's balance is at some point in the
journal. ledg checks every assertion each time it reads the journal, and stops
with an error when one does not hold. Use them to reconcile with bank and card
statements, and to find mistakes close to where they were made.

`⇥` stands for a tab, as in [Journal format](journal.md).

- [Writing assertions](#writing-assertions)
- [Real, virtual and total balances](#real-virtual-and-total-balances)
- [What is compared](#what-is-compared)
- [Which postings count](#which-postings-count)
- [Primary and auxiliary dates](#primary-and-auxiliary-dates)
- [Closing an account](#closing-an-account)
- [When an assertion fails](#when-an-assertion-fails)
- [Compared with hledger](#compared-with-hledger)

## Writing assertions

### On a posting

End a posting's amount with `=` and the expected balance of its account after
the posting. The `=` needs a space on each side.

```
2024-01-31 Card payment
  ⇥Liability.Card⇥154.36 USD = 0 USD
  ⇥Asset.Checking
```

The amount may be left out. ledg then balances the transaction as usual and
checks the assertion afterwards:

```
2024-01-31 Card payment
  ⇥Liability.Card⇥154.36 USD
  ⇥Asset.Checking⇥= 2495.64 USD
```

ledg does not work out an amount from the assertion as hledger does with
balance assignments. The left-out amount is always the one that balances the
transaction.

The same form is accepted by `ledg add`, as in `ledg add "Card payment"
liab.card "154.36 USD = 0 USD" assets.checking`.

### As a directive

The `assert` directive states a balance on its own line, without postings.
The account is followed by `=` and the expected balance:

```
2024-01-31 assert Asset.Checking = 2495.64 USD
2024-01-31 assert Asset.Wallet = [20 USD] + [1500 JPY]
```

In both forms, the expected balance is a
[value expression](journal.md#value-expressions). Either form may use `==`
instead of `=`; see the next section.

## Real, virtual and total balances

A posting is [virtual](journal.md#postings) when its account is in brackets,
or when it or its transaction has the metadata `virt: true`. An account has a
real balance, the sum of its real postings, and a virtual balance, the sum of
its virtual postings. The two together are its total balance. The operator
decides which of the three an assertion checks:

- `=` on a real posting checks the real balance, and on a virtual posting the
  virtual balance.
- `==` checks the total balance, on any posting.

A directive has no posting of its own. Brackets around the account make it
behave like a virtual posting:

| Directive | Checks |
|---|---|
| `assert Asset.Checking = …` | the real balance |
| `assert [Asset.Checking] = …` | the virtual balance |
| `assert Asset.Checking == …` | the total balance |
| `assert [Asset.Checking] == …` | the total balance |

A bank statement shows the real balance, so most assertions use `=` without
brackets. Here a virtual transaction sets aside 1500 USD of the checking
account:

```
2024-01-01 Minimum balance
  ; virt: true
  ⇥Asset.Checking⇥-1500 USD
  ⇥Asset.Reserved

; the statement balance
2024-01-31 assert Asset.Checking = 2495.64 USD

2024-01-31 assert [Asset.Checking] = -1500 USD
2024-01-31 assert Asset.Checking == 995.64 USD
2024-01-31 assert [Asset.Reserved] = 1500 USD
```

## What is compared

An assertion compares the balance of exactly one account with the expected
amount:

- **Single account.** Subaccounts are not included: `assert Asset = 0` says
  nothing about `Asset.Checking`.
- **All currencies.** Each currency of the expected amount must match, and
  any other currency the account holds must be zero. If the wallet also holds
  yen, `assert Asset.Wallet = 20 USD` fails.
- **Exact comparison.** There is no rounding and no tolerance. When postings
  are calculated, as in `[100 USD] / 3`, the balance can have more decimals
  than a statement shows; write the expected amount as an expression, or round
  the postings.
- **No conversion.** Prices are not used.
- **Pending postings** count like any other.
- **Report options do not apply.** `--real`, `--cleared` and `--pending`
  change reports only, and do not affect assertions.

## Which postings count

An assertion is checked at its position in the journal, which is its date and
time. A posting counts toward it if it is:

1. dated before the assertion, or
2. at the same date and time, and read before it, either earlier in the same
   file or in a file included earlier; or
3. in the same transaction, on the asserting line or above it.

Apart from these ties, postings are counted by date rather than by where they
are written. A transaction dated before the assertion counts even when it is
written after it, or in another file; one dated after it never counts. If
you add these entries to the end of the journal from
[Getting started](getting-started.md), the assertion holds:

```
2024-02-01 Paycheck
  ⇥Asset.Checking⇥2400 USD
  ⇥Income.Salary

; Counts neither the paycheck, which is dated later,
; nor the bonus, which is read later.
2024-01-31 assert Asset.Checking = 2495.64 USD

2024-01-31 Bonus
  ⇥Asset.Checking⇥50 USD
  ⇥Income.Salary
```

The second rule matters most in journals without times, where every entry of a
day is at midnight. For a statement's closing balance, either write the
assertion after the last entry of that day, or give it a time at the end of
the day:

```
2024-01-31 23:59:59 assert Asset.Checking = 2495.64 USD
```

A posting with its own [posting date](journal.md#dates) counts by that date,
and an assertion on such a posting is checked at that date.

## Primary and auxiliary dates

Every assertion is checked twice, once by primary date and once by auxiliary
date, as if reports were run without and with `--date2`. Both checks must
pass.

- An assertion on a posting is checked at the posting's primary date, and at
  its auxiliary date.
- `2024-01-31 assert …` is checked at 2024-01-31 by both dates.
- `2024-01-31=2024-02-03 assert …` is checked at 2024-01-31 by primary date,
  and at 2024-02-03 by auxiliary date.

In a journal that does not use auxiliary dates, both checks see the same
postings. When they disagree, the error shows which check failed.

## Closing an account

Closing an account asserts that its real balance and its virtual balance are
both zero, in every currency and by both dates, at the moment of closing. It
follows the rules above, and the postings of the closing transaction count:

```
2025-06-30 close Asset.Checking
  ⇥Asset.Checking⇥-12.40 USD
  ⇥Asset.Savings
```

The two balances are checked separately, and so an account with 1500 USD in
real postings and -1500 USD in virtual ones has a total of zero but cannot be
closed until both are zero.

A posting into the account after the close, including one at the same instant
read after it, is an error (`Account "Asset.Checking" is closed.`).

## When an assertion fails

ledg reports the assertion's line, the expected and actual balances, their
difference (balance minus expected), and the last postings that make up the
balance, with a running total:

```
Error: Error in "book.ledg: Error committing TransactionBuilder. (Line 31)
2024-01-31 assert Asset.Checking = 2500 USD
Caused by:
  Error: Balance assertion for "Asset.Checking" failed: expected 2500 USD, but the real balance is 2495.64 USD (difference -4.36 USD).
Last real postings by date and date2:
  2024-01-01  Opening balance    +1200 USD     1200 USD
  2024-01-05  Rent                -950 USD      250 USD
  2024-01-15  Paycheck           +2400 USD     2650 USD
  2024-01-31  Card payment     -154.36 USD  2495.64 USD
```

When only one check fails, or the two checks list different postings, they
are shown separately ("by date", "by date2"). When the account has virtual
postings, the line after the failure message gives the real and virtual sums:

```
Real postings sum to 2495.64 USD and virtual postings to -1500 USD, a total of 995.64 USD.
```

In an editor with the language server, the failing line is marked as you type,
and hovering the expected amount shows whether the assertion holds, and the
balance it is compared with. See [Editors](editors.md).

## Compared with hledger

- In hledger, `=` checks one commodity, and `==` also requires that the
  account holds no other. In ledg, both check every currency; they differ in
  which postings count.
- hledger always counts virtual postings. So ledg's `==` with one currency
  means the same as hledger's `==`, and ledg's `=` has no hledger equivalent.
- `ledg print --ledger` writes `==` assertions in one currency as hledger
  `==`, and the others as comments.
- ledg allows several currencies in one assertion.
- Assertions including subaccounts (`=*`, `==*`), assertions that ignore other
  currencies, and balance assignments are not supported.
- Postings are ordered as in hledger, by date and then in the order read. ledg
  also orders by time, and checks posting dates and auxiliary dates.

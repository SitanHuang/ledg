# Balance assertions

A balance assertion states what an account's balance is at some point in the
journal. ledg checks every assertion each time it reads the journal, and stops
with an error when one does not hold. Use them to reconcile with bank and card
statements, and to find mistakes close to where they were made.

`⇥` stands for a tab, as in [Journal format](journal.md).

- [Writing assertions](#writing-assertions)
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

ledg does not work out an amount from the assertion (what hledger calls a
balance assignment): the left-out amount is always the one that balances the
transaction.

`ledg add` accepts the same form: `ledg add "Card payment" liab.card
"154.36 USD = 0 USD" assets.checking`.

### As a directive

The `assert` directive states a balance on its own line, without postings:

```
2024-01-31 assert Asset.Checking 2495.64 USD
2024-01-31 assert Asset.Wallet [20 USD] + [1500 JPY]
```

In both forms, the expected balance is a
[value expression](journal.md#value-expressions).

## What is compared

An assertion compares the balance of exactly one account with the expected
amount:

- **Single account.** Subaccounts are not included: `assert Asset 0` says
  nothing about `Asset.Checking`.
- **All currencies.** Each currency of the expected amount must match, and
  any other currency the account holds must be zero. If the wallet also holds
  yen, `assert Asset.Wallet 20 USD` fails.
- **Exact comparison.** There is no rounding and no tolerance. When postings
  are calculated, as in `[100 USD] / 3`, the balance can have more decimals
  than a statement shows; write the expected amount as an expression, or round
  the postings.
- **No conversion.** Prices are not used.
- **Virtual and pending postings** are included.

## Which postings count

An assertion is checked at its position in the journal, which is its date and
time. A posting counts toward it if it is:

1. dated before the assertion, or
2. at the same date and time, and read before it: earlier in the same file,
   or in a file included earlier; or
3. in the same transaction, on the asserting line or above it.

Apart from these ties, postings are counted by date, not by where they are
written. A transaction dated before the assertion counts even when it is
written after it, or in another file; one dated after it never counts. If
you add these entries to the end of the journal from
[Getting started](getting-started.md), the assertion holds:

```
2024-02-01 Paycheck
  ⇥Asset.Checking⇥2400 USD
  ⇥Income.Salary

; Counts neither the paycheck, which is dated later,
; nor the bonus, which is read later.
2024-01-31 assert Asset.Checking 2495.64 USD

2024-01-31 Bonus
  ⇥Asset.Checking⇥50 USD
  ⇥Income.Salary
```

The second rule matters most in journals without times, where every entry of a
day is at midnight. For a statement's closing balance, either write the
assertion after the last entry of that day, or give it a time at the end of
the day:

```
2024-01-31 23:59:59 assert Asset.Checking 2495.64 USD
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

Closing an account asserts that its balance is zero, in every currency and by
both dates, at the moment of closing. It follows the rules above, and the
postings of the closing transaction count:

```
2025-06-30 close Asset.Checking
  ⇥Asset.Checking⇥-12.40 USD
  ⇥Asset.Savings
```

A posting into the account after the close, including one at the same instant
read after it, is an error (`Account "Asset.Checking" is closed.`).

## When an assertion fails

ledg reports the assertion's line, the expected and actual balances, their
difference (balance minus expected), and the last postings that make up the
balance, with a running total:

```
Error: Error in "book.ledg: Error committing TransactionBuilder. (Line 31)
2024-01-31 assert Asset.Checking 2500 USD
Caused by:
  Error: Balance assertion for "Asset.Checking" failed: expected 2500 USD, but the balance is 2495.64 USD (difference -4.36 USD).
Last postings by date and date2:
  2024-01-01  Opening balance    +1200 USD     1200 USD
  2024-01-05  Rent                -950 USD      250 USD
  2024-01-15  Paycheck           +2400 USD     2650 USD
  2024-01-31  Card payment     -154.36 USD  2495.64 USD
```

When only one check fails, or the two checks list different postings, they
are shown separately ("by date", "by date2").

In an editor with the language server, the failing line is marked as you type,
and hovering the expected amount shows whether the assertion holds, and the
balance it is compared with. See [Editors](editors.md).

## Compared with hledger

- ledg's assertions are like hledger's `==`: the account alone, with no other
  currencies. ledg allows several currencies in one assertion.
- Assertions including subaccounts (`=*`), single-currency assertions (`=`),
  and balance assignments are not supported.
- The order is the same as hledger's: by date, then in the order read. ledg
  also orders by time, and checks posting dates and auxiliary dates.

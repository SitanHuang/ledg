# Journal format

A journal is a text file of transactions and directives, usually with the
extension `.ledg`. It can include other files, so one journal can span any
number of files.

In the examples below, `⇥` stands for a tab. The editor plugins insert tabs
and spaces for you; see [Editors](editors.md).

- [Transactions](#transactions)
- [Postings](#postings)
- [Amounts](#amounts) and [value expressions](#value-expressions)
- [Dates](#dates)
- [Pending transactions](#pending-transactions)
- [Metadata](#metadata)
- [Accounts](#accounts)
- [Balance assertions](#balance-assertions)
- [Events](#events)
- [Prices](#prices)
- [Comments](#comments)
- [Include](#include)
- [Order of entries](#order-of-entries)

## Transactions

A transaction starts with a date in the first column, followed by a
description:

```
2024-01-03 Groceries
  ⇥Expense.Food⇥54.20 USD
  ⇥Liability.Card
```

The first line, or header, may also have a time, an auxiliary date, a `!` for
pending, and an id at the end:

```
YYYY-MM-DD[ HH:MM:SS][=YYYY-MM-DD[ HH:MM:SS]] [!] description [#id]
```

The id is eight letters or digits after a `#`, such as `#aB3dE6gH`. ledg
writes one when it adds or rewrites a transaction; you can leave it out.

The postings of a transaction must add up to zero; see
[Balancing](#balancing).

## Postings

A posting moves an amount into an account. Each posting is on its own line,
in this layout:

```
(2 spaces)[description]⇥account⇥[amount]
```

That is two spaces, an optional description of the posting, a tab, the
account, a tab, and the amount. Postings without a description start with
two spaces and a tab:

```
2024-02-10 Trip to Kyoto
  Train ticket⇥Expense.Travel⇥120 USD
  Hotel⇥Expense.Travel⇥340 USD
  ⇥Liability.Card
```

A posting without a description takes the description of its transaction.
Reports such as `register` show the posting's description.

**Leaving out an amount.** One posting per transaction may have no amount.
ledg gives it the amount that balances the transaction.

**Virtual postings.** Put the account in brackets to make a posting virtual.
Use them for budgets, allocations and other entries that do not move real
money. Virtual postings must balance among themselves. Reports include
them unless you pass `--real`. A posting is also virtual when it or its
transaction has the metadata `virt: true`.

```
2024-02-01 Set aside for taxes
  ⇥[Asset.Checking.Taxes]⇥500 USD
  ⇥[Asset.Checking.Available]⇥-500 USD
```

**Balance assertion.** A posting's amount may end with `= <expected balance>`
or `== <expected balance>`; see [Balance assertions](#balance-assertions).

## Amounts

An amount is a number and a currency in either order, such as `54.20 USD`,
`USD 54.20` or `$ 3`. A currency is any run of characters other than digits,
whitespace and `, * . / @ :`. A number without a currency is in the default
currency, `$` unless you change it with `--default-currency`.

An amount can hold several currencies, separated by commas:

```
  ⇥Asset.Wallet⇥20 USD, 1500 JPY
```

### Value expressions

Instead of a plain amount, a posting can calculate one. In an expression,
amounts are written in brackets, and plain numbers are scalars:

```
  ⇥Expense.Food⇥round([83.47 USD] * 1.2, 2)
  ⇥Expense.Rent⇥[2850 USD] / 3
  ⇥Asset.Wallet⇥[20 USD] + [1500 JPY]
```

- `+` and `-` combine two amounts or two scalars.
- `*` multiplies an amount by a scalar, or two scalars.
- `/` divides an amount by a scalar, or two scalars.
- Parentheses group as usual.
- `round(x, places)`, `floor(x, places)` and `ceil(x, places)` round an amount
  or a scalar to a number of decimal places (0 when left out).

Adding a scalar to an amount is an error, and so `1.13 + [1 USD]` must be
written as `[1.13 USD] + [1 USD]`. An expression of scalars alone, such as
`12 * 3.5`, is evaluated as usual and needs no brackets. An expression that ends
up as a scalar is an amount in the default currency.

Amounts are stored as fractions without rounding, and so three postings of
`[100 USD] / 3` add up to `100 USD` rather than `99.99 USD`. Hover over an
expression in your editor to see its value.

### Balancing

The real postings of a transaction must add up to zero, and so must its
virtual postings. When the postings are in different currencies, ledg converts
them at the transaction's primary date using your [prices](#prices). The total,
after conversion, may be off by at most 0.00001.

## Dates

Every transaction has a **primary date** and an **auxiliary date** (`date`
and `date2`). The auxiliary date follows an `=`; without one, it is the same
as the primary date:

```
2024-01-20=2024-01-22 Dinner with friends
```

The auxiliary date records a second date of the transaction, such as the
date a card charge cleared. Reports use the primary date unless you pass
`--date2`.

Dates may have a time in 24-hour form, as in `2024-01-20 19:30:00`. A date
without a time is midnight.

**Posting dates.** A posting can override its transaction's dates with a
comment line right below it:

```
2024-05-30 Car repair
  ⇥Expense.Car⇥420 USD
  ⇥Asset.Checking
  ; 2024-06-01
```

| line                      | sets                                                                                   |
|---------------------------|----------------------------------------------------------------------------------------|
| `; 2024-06-01`            | the posting's primary date, and its auxiliary date unless the transaction sets its own |
| `; 2024-06-01=2024-06-03` | both dates                                                                             |
| `; =2024-06-03`           | the auxiliary date only                                                                |
| `; !`                     | marks the posting as pending                                                           |
| `; ! 2024-06-01`          | pending, with a primary date                                                           |

## Pending transactions

A `!` after the date marks a transaction as pending, for example until it
clears. Use `--cleared` or `--pending` to filter reports by status.

```
2024-02-03 ! Refund from the store
  ⇥Asset.Checking⇥35 USD
  ⇥Expense.Shopping
```

## Metadata

Lines that start with two spaces and `;` add metadata as `key: JSON value`:

```
2024-01-20 Dinner with friends
  ; payee: "Luigi's"
  ; tags: "food,friends"
  ⇥Expense.Food⇥100.16 USD
  ; split: 4
  ⇥Liability.Card
```

Metadata below the header belongs to the transaction. Metadata below a
posting belongs to that posting, which also inherits the transaction's
metadata. A key without a value (`; reviewed`) is set to `""`.

`tags` is comma-separated; `ledg tags` counts transactions per tag. Filter
reports by metadata with `-m key:regex`, which ignores case, for example
`-m payee:luigi`.

## Accounts

An account name is made of levels separated by dots, from general to specific:
`Asset.Checking`, `Expense.Food.Dining`. The financial statements look for
accounts that start with `Asset`, `Liability`, `Equity`, `Income` and
`Expense` (configurable; see [Reports](reports.md#financial-statements)).

An account must be opened before it is used:

```
2024-01-01 open Asset.Checking
```

and can be closed when you stop using it:

```
2025-06-30 close Asset.Checking
```

- A posting dated before an account is opened, or after it is closed, is an
  error. The check uses both of the posting's dates.
- An account can only be closed when its balance is zero in every
  currency, by primary date and by auxiliary date. The closing transaction
  may have postings that bring it to zero:

  ```
  2025-06-30 close Asset.Checking
    ⇥Asset.Checking⇥-12.40 USD
    ⇥Asset.Savings
  ```

- A closed account can be opened again later.
- `open` and `close` cannot have an auxiliary date, and two of them cannot
  share an instant for the same account.

## Balance assertions

A balance assertion states what an account's balance is at some point, and
ledg checks it whenever it reads the journal. On a posting:

```
2024-01-31 Card payment
  ⇥Liability.Card⇥154.36 USD = 0 USD
  ⇥Asset.Checking
```

Or as a directive:

```
2024-01-31 assert Asset.Checking = 2495.64 USD
```

`=` checks the real balance on a real posting and the virtual balance on a
virtual one; `==` checks the total of both. In a directive, `[Account] =`
checks the virtual balance. [Balance assertions](balance-assertions.md)
explains what is compared and when.

## Events

An `event` records something that is not a transaction, such as a birthday or
a contract date, with a type:

```
2023-04-02 event bday My dog's birthday
```

`ledg events` lists events and how long ago they were.

## Prices

A `P` directive gives the exchange rate of a currency from a date on:

```
P 2024-01-01 EUR 1.1 USD
P 2024-03-01 12:00:00 JPY USD 0.0067
```

Prices are used to balance transactions across currencies, and to value
reports in one currency (`-c USD`). Prices are often kept in separate files
and included.

## Comments

A line that starts with `;` in the first column is a comment. A `;` after the
two-space indentation is [metadata](#metadata) instead, so comment out a
posting by putting `;` before its indentation. The editor plugins' comment
commands do this.

```
; Moved to the savings book
;   ⇥Expense.Food⇥5 USD
```

## Include

`include` reads other journal files, relative to the including file. Globs are
allowed, and matched files are read in alphabetical order:

```
include accounts.ledg
include years/**/*.ledg
include prices/*.ledg
```

A file ending in `.budgets.ledg2` is read as a [budget file](budgets.md).

## Order of entries

ledg reads every file first, then processes transactions in chronological
order of their primary dates. Entries with the same date and time are
processed in the order they were read, with included files read in place of
their `include` lines.

Where an entry is written therefore matters only among entries at the same
instant. A balance assertion or `close` counts the postings at its instant that
were read before it, and a posting at the instant of an `open` must be read
after it. See [Postings counted](balance-assertions.md#postings-counted).

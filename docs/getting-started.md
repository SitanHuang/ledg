# Getting started

## Why ledg

ledg keeps your financial records in plain text files, which can be read in
any editor and kept in git. ledg checks them and produces accounting
reports. If you have used [hledger](https://hledger.org) or
[Ledger](https://ledger-cli.org), most of the ideas will be familiar.

Its main features:

- **Fractional arithmetic.** Amounts are stored as fractions, and so three
  postings of `[100 USD] / 3` add up to `100 USD` rather than `99.99 USD`.
  Amounts are rounded only when displayed, or where you round them.
- **Account life cycle.** An account must be opened before it is posted to,
  and can only be closed when its balance is zero. A misspelled account name
  is reported as an error rather than opened as a new account.
- **Balance assertions.** The balance from a statement, written in the
  journal, is checked every time the journal is read. A failed assertion
  shows the postings that make up the difference.
- **Chronological processing.** Transactions are processed by date rather than
  by their position in the files, and so a journal can be split across files
  by year, account or trip.
- **Value expressions.** A posting can calculate its amount, as in
  `round([83.47 USD] * 1.2, 2)`.
- **Multiple currencies**, with prices, and reports valued in any currency.
- **Editor support.** Syntax highlighting, account completion, errors as you
  type, and balances on hover, in Vim and VS Code.
- **Performance.** About three times faster than hledger on journals of
  50,000 transactions.

## Install

Download the `ledg2` binary for Linux from the
[releases](https://github.com/SitanHuang/ledg/releases), make it executable
and put it on your `PATH` (these docs call it `ledg`):

```sh
chmod +x ledg2
mv ledg2 ~/bin/ledg
```

Or build it from source, which needs Node.js:

```sh
git clone https://github.com/SitanHuang/ledg
cd ledg
npm install
npm run esbuild     # writes bin/ledg2.cjs, which runs with node
```

Then set up your editor; see [Editors](editors.md). ledg's journal syntax uses
tabs and spaces in specific places, and the editor plugins handle that for
you.

## A first journal

Create `book.ledg`:

```
2024-01-01 open Asset.Checking
2024-01-01 open Liability.Card
2024-01-01 open Income.Salary
2024-01-01 open Expense.Food
2024-01-01 open Expense.Rent
2024-01-01 open Equity.Opening

2024-01-01 Opening balance
  	Asset.Checking	1200 USD
  	Equity.Opening

2024-01-03 Groceries
  	Expense.Food	54.20 USD
  	Liability.Card

2024-01-05 Rent
  	Expense.Rent	950 USD
  	Asset.Checking

2024-01-15 Paycheck
  	Asset.Checking	2400 USD
  	Income.Salary

2024-01-20 Dinner with friends
  	Expense.Food	round([83.47 USD] * 1.2, 2)
  	Liability.Card

2024-01-31 Card payment
  	Liability.Card	154.36 USD = 0 USD
  	Asset.Checking

2024-01-31 assert Asset.Checking = 2495.64 USD
```

Each posting line is two spaces, a tab, the account, a tab and the amount.
One posting of each transaction may leave the amount out, and ledg fills in
the amount that balances the transaction.

The last two entries are balance assertions, which state that the card's
balance after the payment is zero and that checking holds 2495.64 USD at the
end of January. If either does not hold, ledg stops with an error that shows
the expected and actual balances.

## Reports

Tell ledg which file to read with `-F`, or put `file = /path/to/book.ledg` in a
[`.ledg2rc`](configuration.md) to make it the default.

Balances of every account:

```
$ ledg -F book.ledg accounts
Accounts               Balance
 Asset.Checking   2,495.64 USD
 Equity.Opening  -1,200.00 USD
 Expense.Food       154.36 USD
 Expense.Rent       950.00 USD
 Income.Salary   -2,400.00 USD
 Liability.Card              0
```

Postings of some accounts, with a running total. `-a` takes an account glob:
`exp.` means "the accounts one level below Expense".

```
$ ledg -F book.ledg register -a exp.
Date        Desc                          Acc         Amnt           Tot
2024-01-03  Groceries            Expense.Food   +54.20 USD     54.20 USD
2024-01-05  Rent                 Expense.Rent  +950.00 USD  1,004.20 USD
2024-01-20  Dinner with friends  Expense.Food  +100.16 USD  1,104.36 USD
```

An income statement for January:

```
$ ledg -F book.ledg incomestatement --from 2024-01-01 --to 2024-02-01
Income Statement 2024-01-01 to 2024-02-01

                   2024-02-01
Income
 Income.Salary  +2,400.00 USD
                +2,400.00 USD
Expenses
 Expense.Food      154.36 USD
 Expense.Rent      950.00 USD
                 1,104.36 USD
  Net           +1,295.64 USD
```

## Adding transactions

Edit the journal directly, or let `add` write the transaction for you. It
matches account globs against your open accounts and shows the result before
appending it:

```sh
ledg add --date 2024-02-01 "Coffee" exp.food "4.50 USD" liab.card
```

## Next steps

- Learn the rest of the [journal format](journal.md), such as metadata,
  pending transactions, auxiliary dates, currencies and includes.
- Read how [balance assertions](balance-assertions.md) are evaluated before
  reconciling your first statement.
- See the [reports](reports.md) for periods, filters and valuation.

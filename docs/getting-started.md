# Getting started

## Why ledg

ledg keeps your financial records in plain text files. You can read them in
any editor, keep them in git, and still get the reports of an accounting
program. If you have used [hledger](https://hledger.org) or
[Ledger](https://ledger-cli.org), most of the ideas will be familiar.

ledg's main features:

- **Exact numbers.** Amounts are stored as exact fractions, so `[100 USD] / 3`
  three times adds up to exactly `100 USD`. Rounding happens only when you ask
  for it, or when a report is displayed.
- **Accounts have a life cycle.** An account must be opened before you post
  to it, and can only be closed when its balance is zero. A typo in an account
  name is an error, not a new account.
- **Balance assertions.** Write down the balance from a statement, and ledg
  checks it every time the journal is read. When one fails, ledg shows the
  postings that led to the difference.
- **Order does not matter.** Transactions are processed by date, so you can
  split a journal across files (by year, by account, by trip) and keep entries
  wherever they make sense to you.
- **Amounts can be calculated.** A posting can say
  `round([83.47 USD] * 1.2, 2)` instead of an amount worked out by hand.
- **Multiple currencies and prices**, with reports valued in any currency.
- **Editor support.** Vim and VS Code highlight the syntax, complete account
  names, show errors as you type, and show balances when you hover.
- **Fast.** About three times faster than hledger on journals of 50,000
  transactions.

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

2024-01-31 assert Asset.Checking 2495.64 USD
```

Each posting line is two spaces, a tab, the account, a tab and the amount.
One posting of each transaction may leave the amount out, and ledg fills in
whatever balances the transaction.

The last two entries are balance assertions: the card's balance after the
payment is zero, and checking holds 2495.64 USD at the end of January. If
either is wrong, ledg refuses to read the journal and says why.

## Reports

Tell ledg which file to read with `-F`, or put `file = book.ledg` in a
[`.ledg2rc`](configuration.md) so that you don't have to.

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

- Learn the rest of the [journal format](journal.md): metadata, pending
  transactions, auxiliary dates, currencies and includes.
- Read how [balance assertions](balance-assertions.md) are evaluated before
  reconciling your first statement.
- See the [reports](reports.md) for periods, filters and valuation.

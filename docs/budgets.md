# Budgets

A budget sets amounts for accounts, and goals or limits for any query, over a
range of dates. `ledg budget` measures the journal against it. It shows what is
used and left on each line and, while the budget runs, the pace and a
projection.

- [A first budget](#a-first-budget)
- [Budget files](#budget-files)
- [Settings](#settings)
- [Account budgets](#account-budgets)
- [Trackers](#trackers)
- [Currencies](#currencies)
- [Repeating budgets](#repeating-budgets)
- [The budget command](#the-budget-command)

## A first budget

Budgets live in files ending in `.budgets.ledg2`. Next to the journal from
[Getting started](getting-started.md), create `budgets.budgets.ledg2`:

```ini
[Monthly]
period = monthly
from = 2024-01-01
currency = USD

goal Savings = 1000 | -a {income,expense}* --invert
limit Eating out = 80 | -a exp.food -m desc:dinner

Expense.Food = 250
Expense.Rent = 950
```

and include it from `book.ledg`:

```
include budgets.budgets.ledg2
```

`ledg budget` reports every budget that includes today. January 2024 is long
past, so name the date with `--at`; the status, such as "ended", still follows
today:

```
$ ledg budget --at 2024-01-15
Monthly  2024-01-01 to 2024-01-31  ended
Goals               Used        Target  Progress                %        Left
Savings     1,295.64 USD  1,000.00 USD  ███████████████████  130%

Limits              Used        Budget  Progress                %        Left
Eating out    100.16 USD     80.00 USD  ███████████████████  125%  -20.16 USD

Accounts            Used        Budget  Progress                %        Left
Expense     1,104.36 USD  1,200.00 USD  █████████████████▌    92%   95.64 USD
├ Food        154.36 USD    250.00 USD  ███████████▊          62%   95.64 USD
└ Rent        950.00 USD    950.00 USD  ███████████████████  100%           0
```

The savings goal is reached, eating out went over its limit, and food is
within its budget. `Expense` has no budget of its own; it shows the total of
the accounts under it.

## Budget files

A budget file is included like a journal file, and one glob may match both:

```
include budgets/*.ledg2
```

Errors in a budget file are reported at the line that caused them, and editors
with the [language server](editors.md) show them as you type.

A budget file is a list of sections. Each section is one budget, named by its
header, and holds `key = value` lines:

```ini
; a comment
[Summer trip 2025]
from = 2025-06-15
to = 2025-09-01
currency = USD   ; a comment after a value
```

- A comment starts with `;` or `#`, at the start of a line or after whitespace.
  Inside quotes or brackets, `;` and `#` are text.
- Budget names must be unique across all budget files of the journal.
- Values may be quoted with `"` or `'`.
- Indentation and tabs don't matter.

Every key is a [setting](#settings), a [tracker](#trackers) (`goal …`,
`limit …` or `track …`), or an [account](#account-budgets).

## Settings

| key | value |
|---|---|
| `from` | the first day of the budget, or of its first period |
| `to` | the day after the budget ends; optional with `period` |
| `period` | makes the budget [repeat](#repeating-budgets) |
| `currency` | the currency of amounts written without one |
| `options` | [query options](#trackers) for the whole budget |

`from` and `to` take dates, or relative dates such as `1 year ago` and
`tomorrow`. A budget without `period` needs both.

`options` takes the same query options as a tracker, and applies them to every
tracker and, except for `-a`, to the account budgets. For example,
`options = --real` leaves virtual postings out of the whole budget.

## Account budgets

Any other key is an account, and its value is the amount budgeted for it:

```ini
Expense.Housing = 1500
; kitchen supplies
Expense.Food.Groceries = 50
Expense.Food.Groceries = 400
```

- **Repeated keys add up**, so each part of an amount can have its own
  comment. `Expense.Food.Groceries` above has 450.
- **The account must exist**: opened in the journal, or the parent of an
  opened account, such as `Expense.Food`.
- **Parents add up.** A budgeted account's parents are shown above it. A
  parent's budget is its own amount, if it has one, plus its children's. Its
  used amount includes every account under it, budgeted or not.
- The amount is a [value expression](journal.md#value-expressions), such as
  `2000 * 2.5` or `[1500 EUR]`.

## Trackers

A tracker measures any query against a target:

```ini
goal Emergency fund = 3000 | -a ast.savings
limit Coffee = 60 | -a exp..coffee
limit Trip = [600 EUR] | -a exp.travel -m tags:lisbon
goal Loan paid off = -5000..0 | -a liab.loan --cumulative
```

The key is `goal`, `limit` or `track`, then a name. The value is the target
(none for `track`), then `|` and query options:

| option | meaning |
|---|---|
| `-a GLOB` | the accounts to sum ([account globs](reports.md#account-globs)); required, here or in `options` |
| `-m NAME:REGEX` | only postings whose metadata matches |
| `--invert` | flip the sign, so that income or savings count up |
| `--cumulative` | sum from the start of the journal: a balance, not a change |
| `--real`, `--cleared`, `--pending` | as in [filtering](reports.md#filtering) |
| `--date2` | use auxiliary dates |
| `--vs txnDate\|eop\|DATE`, `--eop` | when to convert currencies ([valuation](reports.md#valuation)) |

A tracker sums the matched postings over the budget's dates, or the current
period of a repeating budget, and compares the sum with the target. `START..TARGET` measures progress from `START` instead of 0;
with `--cumulative`, `-5000..0` tracks paying a balance of -5000 down to 0.

A `track` line has no target; it shows the sum, and a projection while the
budget runs:

```ini
track Income = -a income.* --invert
```

A target may use `{Name}` for the sum of another tracker in the same budget:

```ini
track Income = -a income.* --invert
limit Alcohol = {Income} * 0.02 | -a exp.*alcohol
```

The sums already cover the reported dates, so these targets are not scaled
with `--from` and `--to`.

A `goal` is reached when the sum gets to the target, and a `limit` is exceeded
when the sum goes past it. Postings keep the signs they have in the journal:
expenses count up, income counts down. Use `--invert` for income, or for
income and expenses together, as in the savings goal above.

## Currencies

Each line of a budget is in one currency, taken from its amount, or from the
budget's `currency` when the amount has none. In a budget with
`currency = USD`, `[600 EUR]` makes a line in euros.
A target that refers to other trackers with `{Name}` takes their currency, and
any amounts written in it must be in the same currency.

Postings in other currencies are converted with the journal's
[prices](journal.md#prices), at each posting's date unless `--vs` says
otherwise. A missing price is an error. A child's budget in another currency is
converted into the parent's at the end of the budget.

## Repeating budgets

With `period`, the amounts are per period and the budget repeats from `from`:

```ini
[Monthly]
period = monthly
from = 2025-01-01
```

`period` is `daily`, `weekly`, `monthly`, `quarterly`, `yearly`, or a number of
days, weeks, months or years, such as `2 weeks`. `to`, if given, ends the
repetition. `ledg budget` shows the period that includes today, or the one
that includes `--at`; before the first period it shows the first, and after
the last, the last.

## The budget command

```
ledg budget [NAME...] [options]
```

Without a name, `ledg budget` reports every budget that includes today (or
`--at`), and says how many others there are; `--all` reports them too. With a
name, budgets are matched ignoring case, trying names equal to it first, then
names that start with it, then names that contain it.

| option | effect |
|---|---|
| `--at DATE` | the budgets, and periods of repeating budgets, that include DATE instead of today |
| `--from DATE`, `--to DATE` | report these dates instead of the budget's; `--to` is exclusive, like `to` |
| `--prorate=false` | keep amounts as written for `--from`/`--to` |
| `--simple` | without the progress bar, Left/day and Projected columns |
| `--all` | report every budget, including those that ended or have not started |
| `--list` | list the budgets |
| `--budgets GLOB` | also read these budget files |
| `--default NAMES` | the budgets to report when none is named, separated by commas |
| `--sub`, `--subaccounts` | also list the unbudgeted accounts under each budgeted account, and the accounts in each tracker's sum |
| `--max-depth N` | hide accounts deeper than N levels |
| `--real`, `--cleared`, `--pending`, `-m`, `--date2` | apply to every line |

With `--from` or `--to`, amounts are scaled to the length of the reported
dates; the title shows the factor. Lines with `--cumulative` are not scaled,
since their targets are balances.

`--default` is meant for the `[budget]` section of [`.ledg2rc`](configuration.md):

```ini
[budget]
default = Monthly
```

While a budget runs, the report adds:

- a marker in each bar showing how much of the budget's time has passed;
- **Left/day** (or week, or month, depending on the length of the budget):
  what is left, divided by the time left;
- **Projected**: where the line ends up if it continues at its pace so far. A
  parent projects as the sum of its children plus its own pace, and a limit
  used in full, such as rent paid on the 1st, is not projected.

Colors follow the projection. A limit is green when heading to stay within the
budget, yellow when heading up to 20% over, and red when
heading further over or already over. A goal is green when heading to reach
its target, yellow when heading for at least 80% of it, and red otherwise.
In the first 5% of the time, projections are too early to go by, and so a line
is cyan unless it is already over or reached.

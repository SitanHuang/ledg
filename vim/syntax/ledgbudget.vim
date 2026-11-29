" Budget files (*.budgets.ledg2): sections of `key = value` lines.

if exists("b:current_syntax")
  finish
endif

syn match ledgBudgetComment "\v(^|\s)@1<=[;#].*$"
syn match ledgBudgetSection "\v^\s*\[[^\]]+\]" contains=ledgBudgetName
syn match ledgBudgetName "\v[^\[\]]+" contained

" Keys (later rules win, so settings and trackers come after accounts)
syn match ledgBudgetAccount "\v^\s*[A-Za-z0-9]([^=;#]*[^=;#[:space:]])?\ze\s*\=" nextgroup=ledgBudgetEquals skipwhite
syn match ledgBudgetSetting "\v\c^\s*(from|to|period|currency|options)\ze\s*\=" nextgroup=ledgBudgetEquals skipwhite
syn match ledgBudgetTracker "\v\c^\s*(goal|limit|track)\s+" nextgroup=ledgBudgetTrackerName
syn match ledgBudgetTrackerName "\v[^=]+\ze\=" contained nextgroup=ledgBudgetEquals

" Values
syn match ledgBudgetEquals "=" contained nextgroup=ledgBudgetValue skipwhite
syn match ledgBudgetValue "\v.*" contained contains=ledgBudgetComment,ledgBudgetParen,ledgBudgetReference,ledgBudgetNumber,ledgBudgetAmount,ledgBudgetPipe,ledgBudgetRange,ledgBudgetOption,ledgBudgetString
syn match ledgBudgetNumber "\v[-+]?\d[0-9,]*(\.\d+)?" contained
syn region ledgBudgetAmount start="\[" end="\]" contained contains=ledgBudgetNumber
syn match ledgBudgetPipe "\v(\s)@1<=\|(\s|$)@=" contained
syn match ledgBudgetRange "\.\." contained
syn match ledgBudgetReference "\v\{[^{}]+\}" contained
syn match ledgBudgetOption "\v(^|\s)@1<=--?[a-zA-Z][-a-zA-Z0-9]*" contained
syn region ledgBudgetString start=/\v(^|[[:space:]:=])@1<="/ skip=/\\"/ end=/"/ contained
syn region ledgBudgetString start=/\v(^|[[:space:]:=])@1<='/ skip=/\\'/ end=/'/ contained
" ";" and "#" inside parentheses are not comments
syn region ledgBudgetParen start="(" end=")" contained transparent contains=ledgBudgetParen,ledgBudgetString,ledgBudgetNumber,ledgBudgetAmount,ledgBudgetReference

hi def link ledgBudgetComment Comment
hi def link ledgBudgetSection Delimiter
hi def link ledgBudgetName Title
hi def link ledgBudgetSetting Keyword
hi def link ledgBudgetTracker Keyword
hi def link ledgBudgetTrackerName Identifier
hi def link ledgBudgetAccount Type
hi def link ledgBudgetEquals Operator
hi def link ledgBudgetNumber Number
hi def link ledgBudgetAmount Number
hi def link ledgBudgetPipe Operator
hi def link ledgBudgetRange Operator
hi def link ledgBudgetReference Identifier
hi def link ledgBudgetOption Special
hi def link ledgBudgetString String

let b:current_syntax = "ledgbudget"

" Account-name completion for ledg journals, one segment at a time.
"
" An account appears in two places:
"   posting lines:   (2 spaces)[description](TAB)[account](TAB)[amount]
"                    the account is the field between the first and second
"                    tab, optionally wrapped in brackets for virtual postings
"   directives:      YYYY-MM-DD[ HH:MM:SS][=YYYY-MM-DD[ HH:MM:SS]] open|close Account
"                    YYYY-MM-DD[ HH:MM:SS][=YYYY-MM-DD[ HH:MM:SS]] assert Account|[Account] =|== amount
"   budget files:    Account = amount, and after -a in a tracker's options
"
" Completion offers the segments that may follow the dots typed so far, so
" "Expenses.Food." completes the children of Expenses.Food.

let s:directive_pattern = '\v^\d{4}-\d\d-\d\d([ T]\d\d:\d\d:\d\d)?(\=\d{4}-\d\d-\d\d([ T]\d\d:\d\d:\d\d)?)?\s+(open|close|assert)\s+'

" Returns the account being typed at byte column {col} (1-based, as from
" col('.')) of {line}, as {'start': 0-based byte column of the current
" segment, 'prefix': completed segments including the trailing dot}, or {}
" when {col} is outside an account.
function! ledg#complete#context(line, col) abort
  let l:before = strpart(a:line, 0, a:col - 1)

  if l:before =~# '^  [^;]' && count(l:before, "\t") == 1
    let l:start = stridx(l:before, "\t") + 1
    if l:before[l:start] ==# '['
      let l:start += 1
    endif
  elseif l:before =~# s:directive_pattern . '\S*$'
    let l:start = matchend(l:before, s:directive_pattern)
    if l:before[l:start] ==# '['
      let l:start += 1
    endif
  elseif &filetype ==# 'ledgbudget' && l:before =~# '\v^\s*[^;#[=[:space:]][^=]*$'
        \ && l:before !~# '\v^\s*(goal|limit|track)\s'
    " budget files: an account budget's key
    let l:start = match(l:before, '\S')
  elseif &filetype ==# 'ledgbudget' && l:before =~# '\v%(^|\s)%(-a|--account)\s+["'']?\S*$'
    " budget files: the account of a tracker's query
    let l:start = matchend(l:before, '\v.*%(^|\s)%(-a|--account)\s+["'']?')
  else
    return {}
  endif

  let l:account = strpart(l:before, l:start)
  if l:account =~# '[[:space:]\]]'
    return {}
  endif

  let l:dot = strridx(l:account, '.')
  return {
        \ 'start': l:start + l:dot + 1,
        \ 'prefix': l:dot < 0 ? '' : strpart(l:account, 0, l:dot + 1),
        \ }
endfunction

function! ledg#complete#in_account() abort
  return !empty(ledg#complete#context(getline('.'), col('.')))
endfunction

" 'omnifunc' for ledg buffers.
function! ledg#complete#omni(findstart, base) abort
  if a:findstart
    let b:ledg_complete_context = ledg#complete#context(getline('.'), col('.'))
    return empty(b:ledg_complete_context) ? -3 : b:ledg_complete_context.start
  endif

  let l:context = get(b:, 'ledg_complete_context', {})
  if empty(l:context)
    return []
  endif

  let l:base = tolower(a:base)
  let l:items = []
  for [l:segment, l:has_children] in items(ledg#accounts#children(bufnr('%'), l:context.prefix))
    if stridx(tolower(l:segment), l:base) == 0
      call add(l:items, {
            \ 'word': l:segment,
            \ 'menu': l:has_children ? '›' : '',
            \ 'icase': 1,
            \ })
    endif
  endfor
  return sort(l:items, {a, b -> a.word ==? b.word ? 0 : a.word >? b.word ? 1 : -1})
endfunction

" Keys that open the menu for the segments after {prefix} without inserting a
" candidate, or '' when there is nothing to offer.
function! s:menu_keys(prefix) abort
  if empty(ledg#accounts#children(bufnr('%'), a:prefix))
    return ''
  endif
  " Unless 'completeopt' has noinsert/noselect, <C-x><C-o> inserts the first
  " candidate; <C-p> goes back to the typed text and keeps the menu open.
  return "\<C-x>\<C-o>" . (&completeopt =~# 'noinsert\|noselect' ? '' : "\<C-p>")
endfunction

" Typing '.' inside an account opens the menu for the next segment.
function! ledg#complete#dot() abort
  let l:col = col('.')
  let l:line = strpart(getline('.'), 0, l:col - 1) . '.'
  let l:context = ledg#complete#context(l:line, l:col + 1)
  return '.' . (empty(l:context) ? '' : s:menu_keys(l:context.prefix))
endfunction

" <Tab> always inserts a literal tab (the journal's field separator). When it
" moves the cursor into an empty account field, the top-level menu opens.
function! ledg#complete#tab() abort
  let l:line = getline('.')
  let l:entering = get(g:, 'ledg_complete_on_tab', 1)
        \ && col('.') > len(l:line)
        \ && l:line =~# '^  [^;\t]*$'
  return "\<C-v>\<Tab>" . (l:entering ? s:menu_keys('') : '')
endfunction

" Account index for ledg buffers.
"
" Keeps, per book, the last successfully loaded list of account identifiers
" (from `ledg accounts --names`) as a tree of segments. Refreshes run
" asynchronously; if a refresh fails (e.g. the journal is mid-edit and does
" not parse), the previous list is kept and the error is reported once.
"
" Options:
"   g:ledg_executable  command used to run ledg (default: first of ledg, ledg2)
"   b:ledg_book        root journal file for this buffer (overrides g:ledg_book)
"   g:ledg_book        root journal file for all buffers
" Without a configured book, the nearest .ledg2rc above the buffer decides,
" exactly as it does for the ledg CLI run from that directory.

let s:books = {}
let s:open_pattern = '\v^\d{4}-\d\d-\d\d([ T]\d\d:\d\d:\d\d)?\s+open\s+\zs\S+'

function! ledg#accounts#executable() abort
  if exists('g:ledg_executable')
    return g:ledg_executable
  endif
  for l:exe in ['ledg', 'ledg2']
    if executable(l:exe)
      return l:exe
    endif
  endfor
  return ''
endfunction

" Describes how to list the accounts of the book that {bufnr} belongs to.
function! ledg#accounts#book(bufnr) abort
  let l:file = getbufvar(a:bufnr, 'ledg_book', get(g:, 'ledg_book', ''))
  if !empty(l:file)
    let l:file = fnamemodify(expand(l:file), ':p')
    return {'key': l:file, 'cwd': fnamemodify(l:file, ':h'), 'args': ['-F', l:file]}
  endif

  let l:path = fnamemodify(bufname(a:bufnr), ':p')
  let l:rc = findfile('.ledg2rc', fnamemodify(l:path, ':h') . ';')
  if !empty(l:rc)
    let l:dir = fnamemodify(l:rc, ':p:h')
    return {'key': l:dir, 'cwd': l:dir, 'args': []}
  endif

  return {'key': l:path, 'cwd': fnamemodify(l:path, ':h'), 'args': ['-F', l:path]}
endfunction

function! s:state(book) abort
  if !has_key(s:books, a:book.key)
    let s:books[a:book.key] = {
          \ 'book': a:book, 'tree': {}, 'error': '',
          \ 'running': 0, 'pending': 0, 'loaded': 0,
          \ }
  endif
  return s:books[a:book.key]
endfunction

" Starts a background refresh for the book of {bufnr}. A refresh requested
" while one is running is coalesced into a single follow-up run.
function! ledg#accounts#refresh(bufnr) abort
  call s:start(s:state(ledg#accounts#book(a:bufnr)))
endfunction

" Starts loading the book of {bufnr} unless it is loaded or loading already.
function! ledg#accounts#preload(bufnr) abort
  let l:state = s:state(ledg#accounts#book(a:bufnr))
  if !l:state.loaded && !l:state.running
    call s:start(l:state)
  endif
  return l:state
endfunction

function! s:start(state) abort
  if a:state.running
    let a:state.pending = 1
    return
  endif

  let l:exe = ledg#accounts#executable()
  if empty(l:exe)
    call s:report(a:state, 'no ledg executable found; set g:ledg_executable')
    return
  endif

  let a:state.running = 1
  let l:cmd = [l:exe, 'accounts', '--names'] + a:state.book.args
  call s:run(l:cmd, a:state.book.cwd, function('s:on_done', [a:state]))
endfunction

function! s:on_done(state, status, out, err) abort
  let a:state.running = 0

  if a:status == 0
    let a:state.tree = s:tree(filter(copy(a:out), 'v:val !=# ""'))
    let a:state.loaded = 1
    let a:state.error = ''
  else
    " The innermost cause is the most useful line of a ledg error chain.
    let l:errors = filter(copy(a:err), 'v:val =~# "Error"')
    call s:report(a:state, trim(empty(l:errors) ? 'exited with ' . a:status : l:errors[-1]))
  endif

  if a:state.pending
    let a:state.pending = 0
    call s:start(a:state)
  endif
endfunction

function! s:report(state, message) abort
  if a:message ==# a:state.error
    return
  endif
  let a:state.error = a:message
  echohl WarningMsg
  echomsg 'ledg: account list not refreshed: ' . a:message
  echohl None
endfunction

" Runs {cmd} in {cwd} and calls {Done}(status, stdout_lines, stderr_lines).
function! s:run(cmd, cwd, Done) abort
  let l:ctx = {'out': [], 'err': [], 'status': -1, 'closed': 0, 'Done': a:Done}

  if has('nvim')
    call jobstart(a:cmd, {
          \ 'cwd': a:cwd,
          \ 'stdout_buffered': 1,
          \ 'stderr_buffered': 1,
          \ 'on_stdout': function('s:nvim_output', [l:ctx.out]),
          \ 'on_stderr': function('s:nvim_output', [l:ctx.err]),
          \ 'on_exit': function('s:nvim_exit', [l:ctx]),
          \ })
  elseif has('job')
    call job_start(a:cmd, {
          \ 'cwd': a:cwd,
          \ 'in_io': 'null',
          \ 'out_cb': function('s:vim_output', [l:ctx.out]),
          \ 'err_cb': function('s:vim_output', [l:ctx.err]),
          \ 'close_cb': function('s:vim_close', [l:ctx]),
          \ 'exit_cb': function('s:vim_exit', [l:ctx]),
          \ })
  else
    let l:shell = 'cd ' . shellescape(a:cwd) . ' && ' . join(map(copy(a:cmd), 'shellescape(v:val)'))
    let l:out = systemlist(l:shell)
    call a:Done(v:shell_error, v:shell_error ? [] : l:out, v:shell_error ? l:out : [])
  endif
endfunction

function! s:nvim_output(lines, job, data, event) abort
  call extend(a:lines, a:data)
endfunction

function! s:nvim_exit(ctx, job, status, event) abort
  call a:ctx.Done(a:status, a:ctx.out, a:ctx.err)
endfunction

function! s:vim_output(lines, channel, line) abort
  call add(a:lines, a:line)
endfunction

" Vim may call exit_cb before all output has been read, so finish only once
" the channel is closed and the exit status is known.
function! s:vim_close(ctx, channel) abort
  let a:ctx.closed = 1
  call s:vim_finish(a:ctx)
endfunction

function! s:vim_exit(ctx, job, status) abort
  let a:ctx.status = a:status
  call s:vim_finish(a:ctx)
endfunction

function! s:vim_finish(ctx) abort
  if a:ctx.closed && a:ctx.status >= 0
    call a:ctx.Done(a:ctx.status, a:ctx.out, a:ctx.err)
  endif
endfunction

function! s:tree(accounts) abort
  let l:tree = {}
  for l:account in a:accounts
    let l:node = l:tree
    for l:segment in split(l:account, '\.')
      if !has_key(l:node, l:segment)
        let l:node[l:segment] = {}
      endif
      let l:node = l:node[l:segment]
    endfor
  endfor
  return l:tree
endfunction

" Accounts opened in the buffer itself, so that a new `open` directive is
" completable before the journal is saved and reloaded.
function! s:buffer_tree(bufnr) abort
  let l:tick = getbufvar(a:bufnr, 'changedtick')
  let l:cache = getbufvar(a:bufnr, 'ledg_open_cache', {})
  if get(l:cache, 'tick', -1) != l:tick
    let l:opened = []
    for l:line in getbufline(a:bufnr, 1, '$')
      let l:account = matchstr(l:line, s:open_pattern)
      if !empty(l:account)
        call add(l:opened, l:account)
      endif
    endfor
    let l:cache = {'tick': l:tick, 'tree': s:tree(l:opened)}
    call setbufvar(a:bufnr, 'ledg_open_cache', l:cache)
  endif
  return l:cache.tree
endfunction

" Follows {segments} down {tree}, preferring an exact match and falling back
" to a case-insensitive one.
function! s:walk(tree, segments) abort
  let l:node = a:tree
  for l:segment in a:segments
    if has_key(l:node, l:segment)
      let l:node = l:node[l:segment]
      continue
    endif
    let l:matches = filter(keys(l:node), 'v:val ==? l:segment')
    if empty(l:matches)
      return {}
    endif
    let l:node = l:node[l:matches[0]]
  endfor
  return l:node
endfunction

" Returns {segment: has_children} for the segments that may follow {prefix}
" (e.g. "Expenses.Food." or "") in the book of {bufnr}.
function! ledg#accounts#children(bufnr, prefix) abort
  let l:state = ledg#accounts#preload(a:bufnr)

  let l:segments = split(a:prefix, '\.')
  let l:children = {}
  for l:tree in [l:state.tree, s:buffer_tree(a:bufnr)]
    for [l:segment, l:node] in items(s:walk(l:tree, l:segments))
      let l:children[l:segment] = get(l:children, l:segment, 0) || !empty(l:node)
    endfor
  endfor
  return l:children
endfunction

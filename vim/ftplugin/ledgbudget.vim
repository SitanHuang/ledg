" Budget files (*.budgets.ledg2); see docs/budgets.md.

setlocal commentstring=;\ %s
setlocal expandtab
setlocal shiftwidth=2
setlocal nowrap

if !get(g:, 'ledg_no_comment_maps', 0)
  nnoremap <buffer><expr> gc ledg#comment#operator('')
  xnoremap <buffer><expr> gc ledg#comment#operator('')
  nnoremap <buffer><expr> gcc ledg#comment#operator('') . '_'
endif

" Account completion for keys and for -a, as in journals.
if get(g:, 'ledg_complete', 'omni') ==# 'omni'
  setlocal omnifunc=ledg#complete#omni
  inoremap <buffer><expr> . ledg#complete#dot()
  call ledg#accounts#preload(bufnr('%'))
endif

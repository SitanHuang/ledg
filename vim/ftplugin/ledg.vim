setlocal listchars=tab:→\ ,nbsp:␣,trail:•,extends:⟩,precedes:⟨
setlocal ts=45
setlocal sw=45
setlocal softtabstop=45
setlocal nowrap
setlocal list
setlocal autoindent
setlocal copyindent
setlocal preserveindent
setlocal nocindent
setlocal nosmartindent
setlocal noexpandtab
setlocal shiftwidth=2
setlocal indentexpr=
setlocal colorcolumn=

setlocal foldmethod=syntax

" Comments start in the first column (see autoload/ledg/comment.vim). Set
" g:ledg_no_comment_maps to keep another plugin's 'gc'.
setlocal commentstring=;\ %s
if !get(g:, 'ledg_no_comment_maps', 0)
  nnoremap <buffer><expr> gc ledg#comment#operator('')
  xnoremap <buffer><expr> gc ledg#comment#operator('')
  nnoremap <buffer><expr> gcc ledg#comment#operator('') . '_'
endif

augroup ledg_buffer
  autocmd! * <buffer>
  autocmd BufWritePre <buffer> :%s/\s\+$//e
augroup END

func! Eatchar(pat)
   let c = nr2char(getchar(0))
   return (c =~ a:pat) ? '' : c
endfunc

iabb <silent> <buffer> 20 <C-R>=strftime("%Y-%m-%d")<CR>
abb <buffer> virt <space><space>;virt:true<CR><c-r>=Eatchar('\s')<cr>
abb <buffer> tags <space><space>;tags:"<c-r>=Eatchar('\s')<cr>
abb <buffer> payee <space><space>;payee:"<c-r>=Eatchar('\s')<cr>
" iabb <silent> <buffer> i i <C-R>=strftime("%Y-%m-%d %T")<CR>
" iabb <silent> <buffer> o o <C-R>=strftime("%Y-%m-%d %T")<CR><CR><c-r>=Eatchar('\s')<cr>
" iabb <silent> <buffer> O O <C-R>=strftime("%Y-%m-%d %T")<CR><CR><c-r>=Eatchar('\s')<cr>

" Account completion (see autoload/ledg/complete.vim). Set g:ledg_complete to
" 'none' when a language server (`ledg lsp`) provides completion instead.
if get(g:, 'ledg_complete', 'omni') ==# 'omni'
  setlocal omnifunc=ledg#complete#omni

  " Opt-in: let Vim 9.1+ show the menu while typing, not only on '.' and <Tab>.
  if get(g:, 'ledg_autocomplete', 0) && exists('+autocomplete')
    setlocal complete=o autocomplete
  endif

  inoremap <buffer><expr> <tab> ledg#complete#tab()
  inoremap <buffer><expr> . ledg#complete#dot()

  augroup ledg_buffer
    autocmd BufWritePost <buffer> call ledg#accounts#refresh(str2nr(expand('<abuf>')))
  augroup END

  call ledg#accounts#preload(bufnr('%'))
else
  inoremap <buffer> <tab> <c-v><tab>
endif

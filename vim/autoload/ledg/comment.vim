" Line comments for ledg journals.
"
" A comment is a ';' in the first column; after the two-space indentation,
" ';' starts transaction or posting metadata instead. Generic comment plugins
" (and the 'gc' of Vim 9.1 and Neovim) insert the marker after the
" indentation, which would turn a posting into metadata, so ledg buffers map
" 'gc' to this operator.

" Comments lines {first} to {last}, or uncomments them when every non-blank
" line among them is commented. Blank lines are left alone.
function! ledg#comment#toggle(first, last) abort
  let l:lines = getline(a:first, a:last)
  let l:filled = filter(copy(l:lines), 'v:val =~# ''\S''')
  let l:remove = !empty(l:filled) && empty(filter(copy(l:filled), 'v:val !~# ''^;'''))

  if l:remove
    call map(l:lines, 'substitute(v:val, ''^; \='', "", "")')
  else
    call map(l:lines, 'v:val =~# ''\S'' ? "; " . v:val : v:val')
  endif

  call setline(a:first, l:lines)
endfunction

" 'operatorfunc' for 'gc'; returns the keys that start the operator when
" called with an empty {type} from an <expr> mapping.
function! ledg#comment#operator(type) abort
  if a:type ==# ''
    set operatorfunc=ledg#comment#operator
    return 'g@'
  endif

  call ledg#comment#toggle(line("'["), line("']"))
endfunction

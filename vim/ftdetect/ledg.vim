function! GetFiletypes()
  let rtps = split(&runtimepath, ",")
  let filetypes = []

  for rtp in rtps
    let syntax_dir = rtp . "/syntax"
    if (isdirectory(syntax_dir))
      for syntax_file in split(glob(syntax_dir . "/*.vim"), "\n")
        call add(filetypes, fnamemodify(syntax_file, ":t:r"))
      endfor
    endif
  endfor

  return uniq(sort(filetypes))
endfunction

augroup ledg
  au!
  au BufNewFile,BufRead *.ledg,*.ledg2 setf ledg
  " 'set filetype' rather than 'setf': these names also match the patterns above
  au BufNewFile,BufRead *.prices.ledg set filetype=ledg_price
  au BufNewFile,BufRead *.budgets.ledg set filetype=ledg_budget
  au BufNewFile,BufRead *.budgets.ledg2 set filetype=ledgbudget
  au BufNewFile,BufRead .ledg2rc setf dosini
  if index(GetFiletypes(), 'json') >= 0
    au BufNewFile,BufRead *.config.ledg setf json
  else
    au BufNewFile,BufRead *.config.ledg setf javascript
  endif
augroup END

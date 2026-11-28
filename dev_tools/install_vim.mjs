// Installs the Vim plugin in vim/ into a Vim or Neovim runtime directory.
//
//   npm run vim:install                    # ~/.vim (~/vimfiles on Windows)
//   npm run vim:install -- --nvim          # ~/.config/nvim
//   npm run vim:install -- --target <dir>  # any runtime directory

import { cpSync, existsSync, mkdirSync } from 'fs';
import { homedir } from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const RUNTIME_DIRS = ['autoload', 'ftdetect', 'ftplugin', 'syntax'];

function targetDir(argv) {
  const targetIndex = argv.indexOf('--target');
  if (targetIndex >= 0) {
    if (!argv[targetIndex + 1]) {
      throw new Error('--target requires a directory');
    }
    return path.resolve(argv[targetIndex + 1]);
  }

  if (argv.includes('--nvim')) {
    return path.join(process.env.XDG_CONFIG_HOME ?? path.join(homedir(), '.config'), 'nvim');
  }

  return path.join(homedir(), process.platform === 'win32' ? 'vimfiles' : '.vim');
}

function main() {
  const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const source = path.join(projectRoot, 'vim');
  const target = targetDir(process.argv.slice(2));

  mkdirSync(target, { recursive: true });

  for (const dir of RUNTIME_DIRS) {
    const from = path.join(source, dir);
    if (!existsSync(from)) continue;

    cpSync(from, path.join(target, dir), { recursive: true });
    console.log(`[install_vim] ${path.relative(projectRoot, from)}/ -> ${path.join(target, dir)}/`);
  }
}

try {
  main();
} catch (err) {
  console.error(`[install_vim] ${err.message}`);
  process.exitCode = 1;
}

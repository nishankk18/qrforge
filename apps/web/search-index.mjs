/**
 * Post-build step: builds the Pagefind search index for the help center
 * (equivalent to: pagefind --site dist --glob "help/<all>.html"). Skips cleanly when there are no help pages yet,
 * because Pagefind exits with an error on an empty index.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dist = path.resolve('dist');
const helpDir = path.join(dist, 'help');

function hasHtml(dir) {
  if (!fs.existsSync(dir)) return false;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory() ? hasHtml(p) : entry.name.endsWith('.html')) return true;
  }
  return false;
}

if (!hasHtml(helpDir)) {
  console.log('[search-index] no dist/help/**/*.html pages yet — skipping Pagefind.');
  process.exit(0);
}

// pagefind only exports an ESM entry — resolve it and walk up to the package root
let pkgDir = path.dirname(fileURLToPath(import.meta.resolve('pagefind')));
while (!fs.existsSync(path.join(pkgDir, 'package.json'))) pkgDir = path.dirname(pkgDir);
const pkgPath = path.join(pkgDir, 'package.json');
const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
const bin = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin.pagefind;
const result = spawnSync(
  process.execPath,
  [path.join(path.dirname(pkgPath), bin), '--site', 'dist', '--glob', 'help/**/*.html'],
  {
    stdio: 'inherit',
  },
);
process.exit(result.status ?? 1);

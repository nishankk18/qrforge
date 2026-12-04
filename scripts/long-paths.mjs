/**
 * Windows long-path helper (no-op on macOS/Linux and for short checkout paths).
 *
 * Windows' CreateProcess cannot start an executable whose absolute path is longer than 260 characters, even with
 * long paths enabled. In a deeply nested checkout, native binaries that npm installs inside nested node_modules
 * (esbuild for Vite/Astro/wrangler, workerd for Miniflare/wrangler dev, pagefind) fail with a confusing
 * `spawn … ENOENT`.
 *
 * 1. `--fix-bins` (runs as the root `postinstall`): moves such platform-binary packages into `<repo>/.nb/` and leaves
 *    a directory junction in their place. Node resolves modules through the junction's real path, so the binaries are
 *    spawned from the short path.
 * 2. `ensureShortWorkerdPath()`: fallback for Miniflare — points `MINIFLARE_WORKERD_PATH` at a short hard link/copy
 *    of workerd.exe in %TEMP% (used by apps/worker/vitest.config.ts).
 * 3. CLI `node scripts/long-paths.mjs <package-bin> [...args]`: runs a workspace bin (wrangler, astro) from the real cwd,
 *    with (2) applied and, for local wrangler state, a short --persist-to (see shortPersistArgs).
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const MAX_SAFE = 250;
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PLATFORM_PACKAGES = [/^@esbuild\/win32-/, /^@cloudflare\/workerd-windows-/, /^@pagefind\/windows-/];

function longestExe(dir) {
  let longest = '';
  const walk = (d, depth) => {
    if (depth > 3) return;
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, entry.name);
      if (entry.isDirectory()) walk(p, depth + 1);
      else if (entry.name.endsWith('.exe') && p.length > longest.length) longest = p;
    }
  };
  walk(dir, 0);
  return longest;
}

/** Every platform-binary package dir under node_modules (up to three levels of nesting). */
function findPlatformPackages(nodeModules, depth = 0, out = []) {
  if (depth > 3 || !fs.existsSync(nodeModules)) return out;
  for (const entry of fs.readdirSync(nodeModules, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    const scopeOrPkg = path.join(nodeModules, entry.name);
    const pkgDirs = entry.name.startsWith('@')
      ? fs
          .readdirSync(scopeOrPkg, { withFileTypes: true })
          .map((e) => [`${entry.name}/${e.name}`, path.join(scopeOrPkg, e.name)])
      : [[entry.name, scopeOrPkg]];
    for (const [name, dir] of pkgDirs) {
      if (PLATFORM_PACKAGES.some((re) => re.test(name))) out.push({ name, dir });
      const nested = path.join(dir, 'node_modules');
      if (fs.existsSync(nested)) findPlatformPackages(nested, depth + 1, out);
    }
  }
  return out;
}

/** Moves platform-binary packages with too-long exe paths into <repo>/.nb and junctions them back. */
export function fixLongBinaryPaths(root = REPO_ROOT) {
  if (process.platform !== 'win32') return [];
  const realRoot = fs.realpathSync.native(root);
  const nbDir = path.join(realRoot, '.nb');
  const fixed = [];
  for (const { name, dir } of findPlatformPackages(path.join(realRoot, 'node_modules'))) {
    try {
      if (fs.lstatSync(dir).isSymbolicLink()) continue; // already a junction
      const real = fs.realpathSync.native(dir);
      const exe = longestExe(real);
      if (!exe || exe.length < MAX_SAFE) continue;
      const version = JSON.parse(fs.readFileSync(path.join(real, 'package.json'), 'utf8')).version;
      const dest = path.join(nbDir, `${name.split('/')[1]}-${version}`);
      fs.mkdirSync(nbDir, { recursive: true });
      if (fs.existsSync(dest)) {
        fs.rmSync(real, { recursive: true, force: true });
      } else {
        try {
          fs.renameSync(real, dest);
        } catch {
          fs.cpSync(real, dest, { recursive: true });
          fs.rmSync(real, { recursive: true, force: true });
        }
      }
      fs.symlinkSync(dest, dir, 'junction');
      fixed.push(`${name}@${version} → ${path.relative(realRoot, dest)}`);
    } catch (err) {
      console.warn(`[long-paths] could not relocate ${name}: ${err instanceof Error ? err.message : err}`);
    }
  }
  return fixed;
}

/** Returns the workerd path Miniflare should use (or undefined when nothing needed fixing). */
export function ensureShortWorkerdPath(fromDir = process.cwd()) {
  if (process.platform !== 'win32' || process.env.MINIFLARE_WORKERD_PATH) return undefined;
  let src;
  try {
    const require = createRequire(path.join(fromDir, 'noop.js'));
    // resolve through miniflare so we pick the same workerd it would use
    const mfDir = path.dirname(require.resolve('miniflare/package.json'));
    const mfRequire = createRequire(path.join(mfDir, 'noop.js'));
    const workerdPkg = path.dirname(mfRequire.resolve('workerd/package.json'));
    const wdRequire = createRequire(path.join(workerdPkg, 'noop.js'));
    src = fs.realpathSync.native(wdRequire.resolve('@cloudflare/workerd-windows-64/bin/workerd.exe'));
  } catch {
    return undefined;
  }
  if (src.length < MAX_SAFE) return undefined;

  let version = 'unknown';
  try {
    version = JSON.parse(fs.readFileSync(path.join(path.dirname(src), '..', 'package.json'), 'utf8')).version;
  } catch {
    /* ignore */
  }
  const dir = path.join(os.tmpdir(), 'qrforge-bin');
  const dst = path.join(dir, `workerd-${version}.exe`);
  if (!fs.existsSync(dst)) {
    fs.mkdirSync(dir, { recursive: true });
    try {
      fs.linkSync(src, dst);
    } catch {
      fs.copyFileSync(src, dst);
    }
  }
  process.env.MINIFLARE_WORKERD_PATH = dst;
  return dst;
}

/**
 * workerd's SQLite cannot open files past MAX_PATH either. Local D1 lives at
 * `.wrangler/state/v3/d1/miniflare-D1DatabaseObject/<64 hex>.sqlite`; when that would be too long, wrangler commands
 * that touch local state (`dev`, `… --local`) get `--persist-to %LOCALAPPDATA%\qrforge\wrangler-state` appended.
 */
export function shortPersistArgs(args, cwd = process.cwd()) {
  if (process.platform !== 'win32' || args.includes('--persist-to')) return [];
  const local = args[0] === 'dev' || args.includes('--local');
  if (!local || args.includes('--remote')) return [];
  const probe = path.join(
    fs.realpathSync.native(cwd),
    '.wrangler',
    'state',
    'v3',
    'd1',
    'miniflare-D1DatabaseObject',
    `${'0'.repeat(64)}.sqlite`,
  );
  if (probe.length < MAX_SAFE) return [];
  const dir = path.join(process.env.LOCALAPPDATA || os.tmpdir(), 'qrforge', 'wrangler-state');
  fs.mkdirSync(dir, { recursive: true });
  return ['--persist-to', dir];
}

function resolveBin(name, fromDir) {
  const require = createRequire(path.join(fromDir, 'noop.js'));
  const pkgJsonPath = require.resolve(`${name}/package.json`);
  const pkg = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'));
  const rel = typeof pkg.bin === 'string' ? pkg.bin : (pkg.bin?.[name] ?? Object.values(pkg.bin ?? {})[0]);
  if (!rel) throw new Error(`Package ${name} has no bin`);
  return path.join(path.dirname(pkgJsonPath), rel);
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href;
if (isMain) {
  const [first, ...args] = process.argv.slice(2);
  if (first === '--fix-bins') {
    const fixed = fixLongBinaryPaths();
    if (fixed.length)
      console.log(`[long-paths] relocated ${fixed.length} native package(s):\n  ${fixed.join('\n  ')}`);
    process.exit(0);
  }
  if (!first) {
    console.error('usage: node scripts/long-paths.mjs --fix-bins | <package-bin> [...args]');
    process.exit(2);
  }
  const workerd = ensureShortWorkerdPath();
  if (workerd) console.log(`[long-paths] using short workerd path: ${workerd}`);
  const persist = first === 'wrangler' ? shortPersistArgs(args) : [];
  if (persist.length) console.log(`[long-paths] local wrangler state → ${persist[1]}`);
  // Run from the real (symlink-/virtualization-resolved) cwd so dev servers see the same paths Node resolves
  // modules to (otherwise Vite's fs.allow and CSS module graph lookups can miss files).
  const cwd = fs.realpathSync.native(process.cwd());
  const child = spawn(process.execPath, [resolveBin(first, cwd), ...args, ...persist], {
    stdio: 'inherit',
    env: process.env,
    cwd,
  });
  const forward = (sig) => () => child.kill(sig);
  process.on('SIGINT', forward('SIGINT'));
  process.on('SIGTERM', forward('SIGTERM'));
  child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
}

// Builds NOVA's React interface plus the Android TV host and copies the
// result into the Android app's assets.
//   node scripts/build-web.mjs
import { execSync } from 'node:child_process';
import { cpSync, rmSync, readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const nova = path.join(root, 'nova');
const dist = path.join(nova, 'dist');
const assets = path.join(root, 'android', 'app', 'src', 'main', 'assets', 'www');
const run = (command, cwd) => execSync(command, { cwd, stdio: 'inherit', shell: true });

if (!existsSync(path.join(nova, 'node_modules'))) run('npm ci --ignore-scripts --no-audit --no-fund', nova);
run('npx vite build', nova);

const require = createRequire(path.join(nova, 'package.json'));
const esbuild = require('esbuild');
const spelling = path.join(root, 'host', 'shims', 'plot-spelling.js');
await esbuild.build({
  entryPoints: [path.join(root, 'host', 'host.js')],
  bundle: true,
  format: 'iife',
  target: 'chrome90',
  outfile: path.join(dist, 'nova-host.js'),
  minify: true,
  legalComments: 'none',
  plugins: [{
    name: 'nova-tv-shims',
    setup(build) {
      build.onResolve({ filter: /plot-spelling\.cjs$/ }, () => ({ path: spelling }));
    },
  }],
});

// The host must define window.kadr before the React bundle runs.
const indexFile = path.join(dist, 'index.html');
let html = readFileSync(indexFile, 'utf8');
html = html.replace(/<meta name="viewport"[^>]*>/, '<meta name="viewport" content="width=1280, user-scalable=no" />');
// Module scripts are deferred, so a classic script anywhere in <head> runs first.
html = html.replace('</head>', '  <script src="./nova-host.js"></script>\n  </head>');
writeFileSync(indexFile, html);

rmSync(assets, { recursive: true, force: true });
mkdirSync(assets, { recursive: true });
cpSync(dist, assets, { recursive: true });
// Ad-block filter lists used by the native player.
const filters = path.join(root, 'android', 'app', 'src', 'main', 'assets', 'filters');
rmSync(filters, { recursive: true, force: true });
cpSync(path.join(nova, 'filters'), filters, { recursive: true });
console.log('Web assets ready:', assets);

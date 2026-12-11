/**
 * Shared esbuild options + Tailwind PostCSS plugin for the React/Three office UI.
 * Replaces Vite + @tailwindcss/vite + @vitejs/plugin-react.
 */
import fs from 'node:fs';
import path from 'node:path';
import * as esbuild from 'esbuild';
import postcss from 'postcss';
import tailwindcss from '@tailwindcss/postcss';
import { APP_ENTRY, PUBLIC_DIR, ROOT, resolveAppConfig } from './app-config.mjs';

function isSrcCss(filePath) {
  const norm = filePath.replace(/\\/g, '/');
  return norm.includes('/src/') || norm.endsWith('/src/styles/index.css');
}

/** Run Tailwind only on first-party CSS; leave fontsource / vendor CSS alone. */
function tailwindCssPlugin() {
  return {
    name: 'tailwind-postcss',
    setup(build) {
      build.onLoad({ filter: /\.css$/ }, async (args) => {
        const source = await fs.promises.readFile(args.path, 'utf8');
        if (!isSrcCss(args.path)) {
          return { contents: source, loader: 'css' };
        }
        const result = await postcss([tailwindcss()]).process(source, { from: args.path });
        return { contents: result.css, loader: 'css' };
      });
    },
  };
}

/**
 * @param {{ mode?: 'local' | 'pages'; command?: 'serve' | 'build'; outdir?: string; write?: boolean }} opts
 */
export function appBuildOptions(opts = {}) {
  const mode = opts.mode === 'pages' ? 'pages' : 'local';
  const cfg = resolveAppConfig(mode, { command: opts.command ?? 'build' });
  const outdir = opts.outdir ?? path.join(ROOT, cfg.outDir, 'assets');
  const isDev = opts.command === 'serve';

  return {
    absWorkingDir: ROOT,
    entryPoints: [APP_ENTRY],
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: ['es2022'],
    jsx: 'automatic',
    outdir,
    entryNames: 'app',
    assetNames: 'assets/[name]-[hash]',
    chunkNames: 'chunks/[name]-[hash]',
    splitting: false,
    sourcemap: isDev,
    minify: !isDev,
    logLevel: 'warning',
    write: opts.write !== false,
    define: {
      __DEPLOY_TARGET__: JSON.stringify(cfg.deployTarget),
      __APP_VERSION__: JSON.stringify(cfg.appVersion),
      'import.meta.env.DEV': isDev ? 'true' : 'false',
      'import.meta.env.PROD': isDev ? 'false' : 'true',
      'import.meta.env.MODE': JSON.stringify(isDev ? 'development' : 'production'),
    },
    loader: {
      '.png': 'file',
      '.jpg': 'file',
      '.jpeg': 'file',
      '.gif': 'file',
      '.svg': 'file',
      '.webp': 'file',
      '.woff': 'file',
      '.woff2': 'file',
      '.ttf': 'file',
      '.eot': 'file',
    },
    plugins: [tailwindCssPlugin()],
    ...('metafile' in (opts || {}) ? { metafile: opts.metafile } : {}),
  };
}

export async function writeIndexHtml({
  outDir,
  base = '/',
  cssHref = 'assets/app.css',
  jsHref = 'assets/app.js',
  hmr = false,
}) {
  const template = await fs.promises.readFile(path.join(ROOT, 'index.html'), 'utf8');
  const withAssets = template
    .replace(
      /<script type="module" src="\/src\/main\.tsx"><\/script>/,
      [
        cssHref ? `<link rel="stylesheet" href="${base}${cssHref.replace(/^\//, '')}">` : '',
        hmr ? `<script src="${base}hmr-client.js" defer></script>` : '',
        `<script type="module" src="${base}${jsHref.replace(/^\//, '')}"></script>`,
      ]
        .filter(Boolean)
        .join('\n    '),
    )
    .replace(/href="favicon\.svg"/, `href="${base}favicon.svg"`);
  await fs.promises.mkdir(outDir, { recursive: true });
  await fs.promises.writeFile(path.join(outDir, 'index.html'), withAssets, 'utf8');
}

export async function copyPublic(outDir) {
  if (!fs.existsSync(PUBLIC_DIR)) return;
  await fs.promises.mkdir(outDir, { recursive: true });
  const entries = await fs.promises.readdir(PUBLIC_DIR, { withFileTypes: true });
  for (const ent of entries) {
    const src = path.join(PUBLIC_DIR, ent.name);
    const dest = path.join(outDir, ent.name);
    if (ent.isDirectory()) {
      await fs.promises.cp(src, dest, { recursive: true });
    } else {
      await fs.promises.copyFile(src, dest);
    }
  }
}

export { esbuild, resolveAppConfig, ROOT };

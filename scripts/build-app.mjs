#!/usr/bin/env node
/** Production UI build via esbuild (replaces `vite build`). */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { appBuildOptions, copyPublic, esbuild, resolveAppConfig, writeIndexHtml, ROOT } from './lib/app-esbuild.mjs';

const modeArg = process.argv.includes('--pages') || process.argv.includes('--mode=pages') ? 'pages' : 'local';
const cfg = resolveAppConfig(modeArg, { command: 'build' });
const outRoot = path.join(ROOT, cfg.outDir);
const assetsDir = path.join(outRoot, 'assets');

async function main() {
  const started = Date.now();
  fs.rmSync(outRoot, { recursive: true, force: true });
  fs.mkdirSync(assetsDir, { recursive: true });

  const result = await esbuild.build(
    appBuildOptions({
      mode: modeArg,
      command: 'build',
      outdir: assetsDir,
      write: true,
    }),
  );
  if (result.errors?.length) {
    console.error('App build failed');
    process.exit(1);
  }

  // esbuild emits app.js + app.css into assets/
  const jsHref = 'assets/app.js';
  const cssPath = path.join(assetsDir, 'app.css');
  const cssHref = fs.existsSync(cssPath) ? 'assets/app.css' : '';

  await writeIndexHtml({
    outDir: outRoot,
    base: cfg.base === '/' ? '/' : cfg.base.endsWith('/') ? cfg.base : `${cfg.base}/`,
    cssHref,
    jsHref,
  });
  await copyPublic(outRoot);

  const rel = path.relative(ROOT, outRoot).replace(/\\/g, '/');
  console.log(`Built ${rel}/ (${cfg.deployTarget}) in ${Date.now() - started} ms`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

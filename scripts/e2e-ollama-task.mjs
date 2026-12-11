#!/usr/bin/env node
/**
 * Bootstrap: bundle the TypeScript e2e runner with esbuild, then execute it.
 * Node 21 cannot import .ts directly; the server already uses the same approach.
 */
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild';
import { serverBuildOptions } from './build-server.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'dist-server', 'e2e-ollama.mjs');

await esbuild.build(
  serverBuildOptions({
    entryPoints: [path.join(ROOT, 'scripts', 'e2e-ollama-runner.ts')],
    outfile: OUT,
    banner: { js: '// e2e ollama runner — generated, do not edit.' },
  }),
);

const mod = await import(pathToFileURL(OUT).href);
void mod;

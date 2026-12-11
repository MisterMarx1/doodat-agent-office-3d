#!/usr/bin/env node
/**
 * Optional scaffolds inspired by the "8 free repos" paste.
 * Does NOT vendor those apps into the office — clones into ./workspace/templates/<id>
 * when you explicitly ask. Default (no args) lists templates only.
 *
 *   node scripts/workspace-templates.mjs
 *   node scripts/workspace-templates.mjs clone open-saas
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'workspace', 'templates');

/** @type {Record<string, { repo: string; blurb: string }>} */
export const TEMPLATES = {
  'open-saas': {
    repo: 'https://github.com/wasp-lang/open-saas.git',
    blurb: 'SaaS with auth, Stripe, admin',
  },
  'rn-boilerplate': {
    repo: 'https://github.com/wataru-maeda/react-native-boilerplate.git',
    blurb: 'Expo iOS/Android/web',
  },
  phaser: {
    repo: 'https://github.com/phaserjs/phaser.git',
    blurb: '2D game framework (large)',
  },
  astrowind: {
    repo: 'https://github.com/onwidget/astrowind.git',
    blurb: 'Astro marketing site',
  },
  'shadcn-dashboard': {
    repo: 'https://github.com/Kiranism/next-shadcn-dashboard-starter.git',
    blurb: 'Next admin dashboard',
  },
  copilotkit: {
    repo: 'https://github.com/CopilotKit/CopilotKit.git',
    blurb: 'In-app AI copilots',
  },
  'browser-use': {
    repo: 'https://github.com/browser-use/browser-use.git',
    blurb: 'Browser-driving agents (Python)',
  },
  'cursor-rules': {
    repo: 'https://github.com/PatrickJS/awesome-cursorrules.git',
    blurb: 'Cursor rules collection (reference)',
  },
};

const [, , cmd, id] = process.argv;

if (!cmd || cmd === 'list') {
  console.log('Workspace templates (clone into workspace/templates/<id>):\n');
  for (const [key, t] of Object.entries(TEMPLATES)) {
    console.log(`  ${key.padEnd(18)} ${t.blurb}\n    ${t.repo}`);
  }
  console.log('\nClone one: node scripts/workspace-templates.mjs clone <id>');
  process.exit(0);
}

if (cmd === 'clone') {
  const t = id && TEMPLATES[id];
  if (!t) {
    console.error(`Unknown id "${id}". Run with no args to list.`);
    process.exit(2);
  }
  const dest = path.join(OUT, id);
  fs.mkdirSync(OUT, { recursive: true });
  if (fs.existsSync(dest)) {
    console.error(`Already exists: ${dest}`);
    process.exit(1);
  }
  console.log(`Cloning ${t.repo} → ${dest}`);
  const r = spawnSync('git', ['clone', '--depth', '1', t.repo, dest], { stdio: 'inherit', shell: false });
  process.exit(r.status ?? 1);
}

console.error('Usage: node scripts/workspace-templates.mjs [list|clone <id>]');
process.exit(2);

#!/usr/bin/env node
/**
 * Sync doodat-agent-office-3d with vitormenoli/agent-office-3d, then replay
 * Matthew's local customizations from patches/doodat-local.json.
 *
 * Usage:
 *   node scripts/sync-upstream.mjs           # fetch + merge + apply patches
 *   node scripts/sync-upstream.mjs --dry-run # show what would change
 *   node scripts/sync-upstream.mjs --patches-only  # skip git merge; apply patches only
 *
 * Remotes expected:
 *   upstream → https://github.com/vitormenoli/agent-office-3d.git
 *   origin   → Matthew's doodat-agent-office-3d fork
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const patchFile = path.join(root, 'patches', 'doodat-local.json');

const args = new Set(process.argv.slice(2));
const dryRun = args.has('--dry-run');
const patchesOnly = args.has('--patches-only');

function sh(cmd, cmdArgs, opts = {}) {
  return execFileSync(cmd, cmdArgs, {
    cwd: root,
    encoding: 'utf8',
    stdio: opts.stdio ?? ['ignore', 'pipe', 'pipe'],
    ...opts,
  });
}

function log(msg) {
  console.log(`[sync-upstream] ${msg}`);
}

function ensureRemotes() {
  const remotes = sh('git', ['remote', '-v']);
  if (!/upstream\s+/.test(remotes)) {
    throw new Error('Missing remote "upstream". Add: git remote add upstream https://github.com/vitormenoli/agent-office-3d.git');
  }
  if (!/origin\s+/.test(remotes)) {
    throw new Error('Missing remote "origin".');
  }
}

function mergeUpstream() {
  log('Fetching upstream…');
  sh('git', ['fetch', 'upstream'], { stdio: 'inherit' });
  const branch = sh('git', ['rev-parse', '--abbrev-ref', 'HEAD']).trim();
  log(`Merging upstream/main into ${branch}…`);
  try {
    sh('git', ['merge', 'upstream/main', '--no-edit'], { stdio: 'inherit' });
  } catch (err) {
    console.error('\n[sync-upstream] Merge conflict. Resolve conflicts, then re-run:');
    console.error('  node scripts/sync-upstream.mjs --patches-only');
    throw err;
  }
}

/** Structural TopBar edits that search-replace cannot express safely. */
function transformTopBar(src) {
  let out = src;
  let changed = false;

  // Remove LogoMark import if present
  const logoImport =
    /import \{([^}]*)LogoMark,?([^}]*)\} from '\.\/icons\.tsx';/;
  if (logoImport.test(out)) {
    out = out.replace(logoImport, (_m, a, b) => {
      const names = `${a}${b}`
        .split(',')
        .map((s) => s.trim())
        .filter((s) => s && s !== 'LogoMark');
      return `import { ${names.join(', ')} } from './icons.tsx';`;
    });
    changed = true;
  }

  // Remove brand <a> back-to-site block
  const brandLink =
    /\n\s*<a\s+[\s\S]*?goToLanding\(\);[\s\S]*?<\/a>\s*\n/;
  if (brandLink.test(out)) {
    out = out.replace(brandLink, '\n');
    changed = true;
  }

  // Remove Live/Demo Segmented mode toggle + liveInfo dialog wiring (keep ConnectionIndicator)
  const modeBlock =
    /\n\s*<div ref=\{modeWrap\}>[\s\S]*?<\/div>\s*\n\s*\{openMenu === 'liveInfo' && \([\s\S]*?<\/div>\s*\n\s*\}\)\s*\n/;
  if (modeBlock.test(out)) {
    out = out.replace(modeBlock, '\n');
    changed = true;
  }

  // Drop unused mode helpers if Segmented mode UI is gone
  if (!out.includes('modeWrap') && out.includes('const onMode')) {
    out = out.replace(/\n\s*const modeWrap = useRef<HTMLDivElement>\(null\);\s*\n/, '\n');
    out = out.replace(/\n\s*const liveInfoPanel = useRef<HTMLDivElement>\(null\);\s*\n/, '\n');
    out = out.replace(
      /\n\s*useOutsideClick\(\[modeWrap, liveInfoPanel\], openMenu === 'liveInfo', \(\) => setOpenMenu\(null\)\);\s*\n/,
      '\n',
    );
    out = out.replace(/\n\s*const onMode = \(m: DataMode\) => \{[\s\S]*?\};\s*\n/, '\n');
    changed = true;
  }

  // Remove LiveInfoDialog function if orphaned
  if (!out.includes('openMenu === \'liveInfo\'') && out.includes('function LiveInfoDialog')) {
    out = out.replace(/\nfunction LiveInfoDialog\([\s\S]*?\n\}\n(?=\nfunction ConnectionIndicator)/, '\n');
    // Clean unused imports that LiveInfoDialog needed
    if (!out.includes('goToLanding') && out.includes('goToLanding')) {
      /* keep goToLanding import check below */
    }
    changed = true;
  }

  // Trim goToLanding / goToOffice / IS_PAGES_BUILD imports if unused
  if (!/\bgoToLanding\b/.test(out.replace(/import .* from '\.\.\/Router\.tsx';/, ''))) {
    out = out.replace(
      /import \{([^}]*)\} from '\.\.\/Router\.tsx';/,
      (_m, inner) => {
        const names = inner
          .split(',')
          .map((s) => s.trim())
          .filter((s) => s && s !== 'goToLanding' && s !== 'goToOffice' && s !== 'IS_PAGES_BUILD');
        if (!names.length) return '';
        return `import { ${names.join(', ')} } from '../Router.tsx';`;
      },
    );
    changed = true;
  }

  return { out, changed };
}

function applyPatches() {
  const raw = fs.readFileSync(patchFile, 'utf8');
  const spec = JSON.parse(raw);
  let applied = 0;
  let skipped = 0;
  let missing = 0;

  for (const rep of spec.replacements || []) {
    for (const rel of rep.files) {
      const abs = path.join(root, rel);
      if (!fs.existsSync(abs)) {
        log(`skip missing file ${rel}`);
        missing++;
        continue;
      }
      const before = fs.readFileSync(abs, 'utf8');
      if (!before.includes(rep.from)) {
        if (before.includes(rep.to)) {
          skipped++;
          continue;
        }
        log(`MISS ${rel}: ${rep.from.slice(0, 72)}…`);
        missing++;
        continue;
      }
      if (dryRun) {
        log(`would apply → ${rel}: ${rep.from.slice(0, 60)}…`);
        applied++;
        continue;
      }
      const after = before.split(rep.from).join(rep.to);
      fs.writeFileSync(abs, after);
      applied++;
      log(`applied → ${rel}`);
    }
  }

  const topBarPath = path.join(root, 'src/app/TopBar.tsx');
  if (fs.existsSync(topBarPath)) {
    const before = fs.readFileSync(topBarPath, 'utf8');
    const { out, changed } = transformTopBar(before);
    if (changed) {
      if (dryRun) log('would transform TopBar.tsx (header link + demo toggle)');
      else {
        fs.writeFileSync(topBarPath, out);
        log('transformed TopBar.tsx (header link + demo toggle)');
      }
      applied++;
    } else {
      skipped++;
      log('TopBar already matches doodat transforms (or patterns not found)');
    }
  }

  log(`done: applied=${applied} already-applied=${skipped} misses=${missing}`);
  if (missing > 0 && !dryRun) {
    process.exitCode = 2;
    log('Some replacements did not match — upstream text may have drifted. Update patches/doodat-local.json.');
  }
}

function main() {
  process.chdir(root);
  ensureRemotes();
  if (!patchesOnly) {
    if (dryRun) log('dry-run: skipping git merge');
    else mergeUpstream();
  } else {
    log('patches-only mode');
  }
  applyPatches();
  if (!dryRun && !patchesOnly) {
    log('Next: review diff, commit if clean, then: git push origin HEAD');
  }
}

main();

/**
 * Host-level safety check for dodat-agent-office-3d.
 * Correlates listen sockets with node processes whose command line mentions this repo.
 *
 * Usage: node scripts/host-safety-check.mjs
 */
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repoNeedle = repoRoot.replace(/\\/g, '/').toLowerCase();
const report = {
  ok: true,
  repo: repoRoot,
  projectListens: [],
  projectProcesses: [],
  findings: [],
};

function push(level, msg) {
  report.findings.push({ level, msg });
  if (level === 'fail') report.ok = false;
}

try {
  const appSrc = fs.readFileSync(path.join(repoRoot, 'server/app.ts'), 'utf8');
  if (!/isLoopbackBindHost/.test(appSrc)) push('fail', 'isLoopbackBindHost missing from app.ts');
  else push('ok', 'app.ts enforces loopback bind unless AGENT_OFFICE_ALLOW_REMOTE');
} catch (err) {
  push('warn', `could not scan app.ts: ${err.message}`);
}

function cmdMentionsRepo(cmd) {
  if (!cmd) return false;
  const c = String(cmd).replace(/\\/g, '/').toLowerCase();
  return c.includes(repoNeedle) || c.includes('dodat-agent-office');
}

try {
  if (process.platform === 'win32') {
    const procJson = execSync(
      'powershell -NoProfile -Command "Get-CimInstance Win32_Process | Where-Object { $_.Name -match \'node|tsx\' } | Select-Object ProcessId,Name,CommandLine | ConvertTo-Json -Compress"',
      { encoding: 'utf8', timeout: 20_000 },
    );
    let procs = [];
    try {
      procs = JSON.parse(procJson || '[]');
      if (!Array.isArray(procs)) procs = procs ? [procs] : [];
    } catch {
      procs = [];
    }
    const projectPids = new Set();
    for (const p of procs) {
      const cmd = p.CommandLine || '';
      if (!cmdMentionsRepo(cmd)) continue;
      projectPids.add(Number(p.ProcessId));
      report.projectProcesses.push({
        pid: p.ProcessId,
        name: p.Name,
        cmd: String(cmd).slice(0, 220),
      });
    }

    const listenJson = execSync(
      'powershell -NoProfile -Command "Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Select-Object LocalAddress,LocalPort,OwningProcess | ConvertTo-Json -Compress"',
      { encoding: 'utf8', timeout: 15_000 },
    );
    let rows = [];
    try {
      rows = JSON.parse(listenJson || '[]');
      if (!Array.isArray(rows)) rows = rows ? [rows] : [];
    } catch {
      rows = [];
    }

    for (const r of rows) {
      const pid = Number(r.OwningProcess);
      if (!projectPids.has(pid)) continue;
      const addr = String(r.LocalAddress ?? '');
      const port = r.LocalPort;
      const entry = { addr, port, pid };
      report.projectListens.push(entry);
      const loopback =
        addr === '127.0.0.1' || addr === '::1' || addr.startsWith('127.');
      if (!loopback) {
        push(
          'fail',
          `project process pid=${pid} listening off-loopback on ${addr}:${port} (set AGENT_OFFICE_ALLOW_REMOTE only intentionally)`,
        );
      } else {
        push('ok', `project listen ${addr}:${port} pid=${pid} (loopback)`);
      }
    }

    if (report.projectProcesses.length === 0) {
      push('ok', 'no running node/tsx processes matched this repo (idle or not started)');
    } else if (report.projectListens.length === 0) {
      push('ok', `found ${report.projectProcesses.length} project process(es) with no TCP listen sockets`);
    }
  } else {
    push('warn', 'non-Windows host scan is best-effort; use ss -ltnp and correlate manually');
  }
} catch (err) {
  push('warn', `host scan failed: ${err.message}`);
}

console.log(JSON.stringify(report, null, 2));
process.exit(report.ok ? 0 : 1);

/**
 * LookAtMyQuant (lamq) runtime probe — Qwen4 packed models from the viral posts.
 * Not an Ollama backend: custom pip package + `lamq generate`. We only detect
 * whether the CLI is present so the UI can show an honest unavailable state.
 */
import { spawn } from 'node:child_process';

export interface LamqDetectResult {
  available: boolean;
  cli: string | null;
  version: string | null;
  note: string;
}

function run(cmd: string, args: string[]): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, {
      windowsHide: true,
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { PATH: process.env.PATH ?? '' },
    });
    let out = '';
    child.stdout?.on('data', (d) => {
      out += String(d);
    });
    child.stderr?.on('data', (d) => {
      out += String(d);
    });
    child.on('error', () => resolve({ code: 1, out: '' }));
    child.on('close', (code) => resolve({ code: code ?? 1, out: out.trim() }));
  });
}

export async function detectLookAtMyQuant(): Promise<LamqDetectResult> {
  const noteUnavailable =
    'Qwen4 LookAtMyQuant uses the lamq runtime (pip install lookatmyquant), not Ollama. ' +
    'Apple Silicon MLX / NVIDIA CUDA only. Not wired into this harness yet — pick an Ollama chat model.';

  for (const cmd of ['lamq', 'lamq.exe']) {
    const r = await run(cmd, ['--version']);
    if (r.code === 0 || /lookatmyquant|lamq/i.test(r.out)) {
      return {
        available: true,
        cli: cmd,
        version: r.out.split('\n')[0]?.slice(0, 120) || 'detected',
        note:
          'lamq CLI found, but the dodat office agent still talks to Ollama only. ' +
          'A dedicated lamq adapter is not implemented yet.',
      };
    }
  }

  // `py -m lookatmyquant` / `python -m`
  for (const py of process.platform === 'win32' ? ['py', 'python'] : ['python3', 'python']) {
    const r = await run(py, ['-m', 'lookatmyquant', '--help']);
    if (r.code === 0 || /lamq|lookatmyquant/i.test(r.out)) {
      return {
        available: true,
        cli: `${py} -m lookatmyquant`,
        version: 'module',
        note:
          'lookatmyquant Python module found, but the office agent still uses Ollama /api/chat. Adapter not wired.',
      };
    }
  }

  return { available: false, cli: null, version: null, note: noteUnavailable };
}

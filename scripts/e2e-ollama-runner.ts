/**
 * Live Ollama round-trip (no UI): boot API-only server, enqueue hello.txt task,
 * poll until done, verify file on disk. Exit 0 only on verified write.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from '../server/app.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WORK = path.join(ROOT, 'workspace-e2e');
const PORT = 4327;
const TOKEN = 'e2e-local-token-xx';

async function main(): Promise<number> {
  fs.rmSync(WORK, { recursive: true, force: true });
  fs.mkdirSync(WORK, { recursive: true });

  const server = await startServer({
    port: PORT,
    host: '127.0.0.1',
    token: TOKEN,
    staticDir: null,
    quiet: false,
    agentWorkspace: WORK,
  });

  const base = server.url;
  console.log(`[e2e] server ${base}`);

  try {
    const health = (await fetch(`${base}/api/health`).then((r) => r.json())) as { ok?: boolean };
    console.log('[e2e] health', JSON.stringify(health));
    if (!health.ok) {
      console.error('[e2e] FAIL: health');
      return 1;
    }

    const status0 = (await fetch(`${base}/api/local-agent/status`).then((r) => r.json())) as {
      ollama?: { ok?: boolean; model?: string | null; baseUrl?: string | null; error?: string };
    };
    console.log('[e2e] ollama', JSON.stringify(status0.ollama));
    if (!status0.ollama?.ok || !status0.ollama?.model) {
      console.error('[e2e] FAIL: no Ollama/Qwen model', status0.ollama?.error);
      return 2;
    }

  const taskText =
    'Create a file called hello.txt in the workspace root with exactly the text: hi\nThen call finish_task.';
  const preferredModel = process.env.AGENT_OFFICE_MODEL || status0.ollama.model || undefined;
  const enqRes = await fetch(`${base}/api/local-agent/task`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-agent-office-token': TOKEN,
    },
    body: JSON.stringify({ task: taskText, model: preferredModel }),
  });
    const enqBody = (await enqRes.json()) as { id?: string; model?: string; error?: string };
    console.log('[e2e] enqueue', enqRes.status, JSON.stringify(enqBody));
    if (enqRes.status !== 202 || !enqBody.id) {
      console.error('[e2e] FAIL: enqueue', enqBody.error);
      return 3;
    }

    const taskId = enqBody.id;
    const model = enqBody.model;
    const deadline = Date.now() + 240_000;
    let final: { phase?: string; result?: { ok?: boolean; error?: string }; error?: string } | null = null;
    while (Date.now() < deadline) {
      const rec = (await fetch(`${base}/api/local-agent/task/${encodeURIComponent(taskId)}`).then((r) =>
        r.json(),
      )) as { phase?: string; result?: { ok?: boolean; error?: string }; error?: string };
      process.stdout.write(`[e2e] phase=${rec.phase}\r`);
      if (rec.phase === 'done' || rec.phase === 'error') {
        final = rec;
        console.log('\n[e2e] final', JSON.stringify(rec, null, 2));
        break;
      }
      await new Promise((r) => setTimeout(r, 800));
    }

    if (!final) {
      console.error('[e2e] FAIL: timeout waiting for task');
      return 4;
    }

    const helloPath = path.join(WORK, 'hello.txt');
    let contents: string | null = null;
    try {
      contents = fs.readFileSync(helloPath, 'utf8');
    } catch {
      contents = null;
    }

    console.log('[e2e] model', model);
    console.log('[e2e] file', helloPath, '=>', JSON.stringify(contents));

    if (final.phase !== 'done' || final.result?.ok === false) {
      console.error('[e2e] FAIL: task not successful', final.error || final.result?.error);
      return 5;
    }
    if (contents === null || !String(contents).includes('hi')) {
      console.error('[e2e] FAIL: hello.txt missing or wrong contents');
      return 6;
    }

    console.log('[e2e] PASS round-trip verified');
    return 0;
  } finally {
    await server.close();
  }
}

const code = await main();
process.exit(code);

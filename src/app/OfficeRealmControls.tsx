/**
 * WoW-style office realms — resume a named continuity or spawn fresh history.
 * Also exposes stored boot preference (Mission Control vs Dodat brand).
 */
import { useCallback, useEffect, useState } from 'react';
import { useOfficeStore } from '../state/store.ts';
import { ensureLocalAgentSession, useLocalAgentStatus } from './localAgentStatus.ts';

interface RealmMeta {
  id: string;
  name: string;
  createdAt: number;
  lastOpenedAt: number;
}

type BootPreference = 'default' | 'dodat';

export function OfficeRealmControls() {
  const status = useLocalAgentStatus();
  const setWorkMode = useOfficeStore((s) => s.setWorkMode);
  const [realms, setRealms] = useState<RealmMeta[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [bootPreference, setBootPreference] = useState<BootPreference>('default');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const r = await fetch('/api/local-agent/realms');
      if (!r.ok) return;
      const body = (await r.json()) as { activeId?: string | null; realms?: RealmMeta[] };
      setActiveId(body.activeId ?? null);
      setRealms(Array.isArray(body.realms) ? body.realms : []);
    } catch {
      /* ignore */
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (status?.realm?.id) setActiveId(status.realm.id);
  }, [status?.realm?.id]);

  useEffect(() => {
    if (status?.bootPreference === 'dodat' || status?.bootPreference === 'default') {
      setBootPreference(status.bootPreference);
    }
  }, [status?.bootPreference]);

  async function setBoot(preference: BootPreference) {
    setBusy(true);
    setError(null);
    try {
      await ensureLocalAgentSession();
      const r = await fetch('/api/local-agent/boot-preference', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ preference }),
      });
      const body = (await r.json().catch(() => ({}))) as {
        ok?: boolean;
        preference?: BootPreference;
        workMode?: 'repo' | 'dodat';
        error?: string;
      };
      if (!r.ok || body.ok === false) {
        setError(body.error || `HTTP ${r.status}`);
        return;
      }
      if (body.preference) setBootPreference(body.preference);
      if (body.workMode === 'dodat' || body.workMode === 'repo') setWorkMode(body.workMode);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function post(action: 'fresh' | 'switch' | 'rename', extra: { id?: string; name?: string } = {}) {
    setBusy(true);
    setError(null);
    try {
      await ensureLocalAgentSession();
      const r = await fetch('/api/local-agent/realms', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action, ...extra }),
      });
      const body = (await r.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        activeId?: string | null;
        realms?: RealmMeta[];
      };
      if (!r.ok || body.ok === false) {
        setError(body.error || `HTTP ${r.status}`);
        return;
      }
      setActiveId(body.activeId ?? null);
      setRealms(Array.isArray(body.realms) ? body.realms : []);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  const activeName = realms.find((r) => r.id === activeId)?.name || status?.realm?.name || '—';

  return (
    <div className="py-2">
      <p className="mb-1 font-mono text-[10px] tracking-wide text-ink-400 uppercase">Boot board</p>
      <p className="mb-2 text-[11px] leading-snug text-ink-300">
        True default is Matt&apos;s Mission Control. Stored choice &quot;dodat&quot; shows the Dodat brand
        instead until you change it.
      </p>
      <select
        className="mb-3 w-full rounded-md border border-ink-700 bg-ink-950 px-2 py-1.5 text-xs text-ink-100"
        disabled={busy}
        value={bootPreference}
        onChange={(e) => void setBoot(e.target.value === 'dodat' ? 'dodat' : 'default')}
        aria-label="Boot board preference"
      >
        <option value="default">Default — Matt&apos;s Mission Control</option>
        <option value="dodat">Dodat — online → dodat</option>
      </select>

      <p className="mb-1 font-mono text-[10px] tracking-wide text-ink-400 uppercase">Office realm</p>
      <p className="mb-2 text-[11px] leading-snug text-ink-300">
        Close anytime — history stays on this realm. Resume tomorrow, or spawn a fresh office with empty
        history.
      </p>
      <p className="mb-2 truncate font-mono text-[11px] text-brand" title={activeName}>
        Active: {activeName}
      </p>
      <label className="sr-only" htmlFor="office-realm-select">
        Choose realm
      </label>
      <select
        id="office-realm-select"
        className="mb-2 w-full rounded-md border border-ink-700 bg-ink-950 px-2 py-1.5 text-xs text-ink-100"
        disabled={busy || realms.length === 0}
        value={activeId ?? ''}
        onChange={(e) => {
          const id = e.target.value;
          if (id && id !== activeId) void post('switch', { id });
        }}
      >
        {realms.map((r) => (
          <option key={r.id} value={r.id}>
            {r.name}
          </option>
        ))}
      </select>
      <div className="flex flex-col gap-1.5">
        <button
          type="button"
          disabled={busy}
          onClick={() => void post('rename')}
          className="w-full rounded-md border border-ink-700 px-2 py-1.5 text-xs text-ink-300 hover:border-ink-500 hover:text-ink-100 disabled:opacity-40"
        >
          Name from today&apos;s chat
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => void post('fresh')}
          className="w-full rounded-md border border-ink-700 px-2 py-1.5 text-xs text-ink-300 hover:border-ink-500 hover:text-ink-100 disabled:opacity-40"
        >
          Spawn fresh office
        </button>
      </div>
      {error ? <p className="mt-2 text-[11px] text-red-400">{error}</p> : null}
    </div>
  );
}

/**
 * Dev-only HMR client (esbuild). Injected into index.html by the app dev server.
 * - CSS: swap stylesheet without remounting the 3D scene
 * - JS: brief "Updating…" toast, then reload (preserves hash route + TaskIntake draft)
 * - server: toast only — WebSocket client reconnects on its own
 */
(() => {
  if (typeof window === 'undefined') return;
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const url = `${proto}://${location.host}/__hmr`;
  let toastEl = null;
  let hideTimer = null;

  function ensureToast() {
    if (toastEl) return toastEl;
    toastEl = document.createElement('div');
    toastEl.id = 'doodat-hmr-toast';
    toastEl.setAttribute('role', 'status');
    toastEl.style.cssText =
      'position:fixed;bottom:1rem;left:50%;transform:translateX(-50%);z-index:99999;' +
      'font:600 11px/1.2 ui-monospace,Consolas,monospace;letter-spacing:.06em;text-transform:uppercase;' +
      'padding:.55rem .9rem;border-radius:.5rem;border:1px solid rgba(119,221,119,.45);' +
      'background:rgba(10,11,10,.92);color:#77dd77;box-shadow:0 12px 40px rgba(0,0,0,.45);' +
      'opacity:0;pointer-events:none;transition:opacity .2s ease;';
    document.documentElement.appendChild(toastEl);
    return toastEl;
  }

  function toast(msg, ms = 1600) {
    const el = ensureToast();
    el.textContent = msg;
    el.style.opacity = '1';
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => {
      el.style.opacity = '0';
    }, ms);
  }

  function persistUiDraft() {
    try {
      const model = document.querySelector('#task-model');
      const text = document.querySelector('#task-text');
      const draft = {
        model: model && 'value' in model ? String(model.value) : '',
        task: text && 'value' in text ? String(text.value) : '',
        hash: location.hash,
      };
      sessionStorage.setItem('doodat-hmr-draft', JSON.stringify(draft));
    } catch {
      /* ignore */
    }
  }

  function restoreUiDraft() {
    try {
      const raw = sessionStorage.getItem('doodat-hmr-draft');
      if (!raw) return;
      sessionStorage.removeItem('doodat-hmr-draft');
      const draft = JSON.parse(raw);
      const apply = () => {
        const model = document.querySelector('#task-model');
        const text = document.querySelector('#task-text');
        if (model && draft.model) model.value = draft.model;
        if (text && typeof draft.task === 'string') {
          text.value = draft.task;
          text.dispatchEvent(new Event('input', { bubbles: true }));
        }
      };
      // React may mount a tick later
      apply();
      setTimeout(apply, 50);
      setTimeout(apply, 250);
    } catch {
      /* ignore */
    }
  }

  function bustCss() {
    const links = [...document.querySelectorAll('link[rel="stylesheet"]')];
    for (const link of links) {
      const href = link.getAttribute('href') || '';
      if (!href.includes('assets/app.css') && !href.includes('/assets/app.css')) continue;
      const u = new URL(href, location.origin);
      u.searchParams.set('t', String(Date.now()));
      link.setAttribute('href', u.pathname + u.search);
    }
  }

  function connect() {
    let ws;
    try {
      ws = new WebSocket(url);
    } catch {
      setTimeout(connect, 2000);
      return;
    }
    ws.addEventListener('open', () => {
      /* quiet */
    });
    ws.addEventListener('message', (ev) => {
      let msg;
      try {
        msg = JSON.parse(String(ev.data));
      } catch {
        return;
      }
      if (msg.type === 'css') {
        toast('Updating styles…', 900);
        bustCss();
        return;
      }
      if (msg.type === 'js') {
        toast('Updating…', 1200);
        persistUiDraft();
        setTimeout(() => location.reload(), 280);
        return;
      }
      if (msg.type === 'server') {
        toast(msg.message || 'Backend updating…', 2200);
      }
    });
    ws.addEventListener('close', () => setTimeout(connect, 1500));
    ws.addEventListener('error', () => {
      try {
        ws.close();
      } catch {
        /* ignore */
      }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', restoreUiDraft);
  } else {
    restoreUiDraft();
  }
  connect();
})();

import { useEffect, useState } from 'react';

export default function App() {
  const [health, setHealth] = useState({ state: 'checking', detail: null });

  useEffect(() => {
    const controller = new AbortController();

    fetch('/api/health', { signal: controller.signal })
      .then(async (res) => {
        const data = await res.json();
        setHealth({
          state: res.ok && data?.status === 'ok' ? 'healthy' : 'degraded',
          detail: data,
        });
      })
      .catch((err) => {
        if (err.name !== 'AbortError') {
          setHealth({ state: 'offline', detail: null });
        }
      });

    return () => controller.abort();
  }, []);

  const badgeStyles = {
    checking: 'bg-slate-800 text-slate-300 border-slate-700',
    healthy: 'bg-emerald-950/70 text-emerald-300 border-emerald-800',
    degraded: 'bg-amber-950/70 text-amber-300 border-amber-800',
    offline: 'bg-rose-950/70 text-rose-300 border-rose-800',
  };

  return (
    <main className="min-h-screen flex items-center justify-center p-6">
      <section className="w-full max-w-lg rounded-2xl border border-slate-800 bg-slate-900/70 p-8 shadow-xl">
        <div className="flex items-center justify-between gap-4">
          <h1 className="text-2xl font-bold tracking-tight text-white">Krikbuzz Live</h1>
          <span
            className={`rounded-full border px-3 py-1 text-xs font-medium uppercase tracking-wide ${badgeStyles[health.state]}`}
          >
            API {health.state}
          </span>
        </div>
        <p className="mt-3 text-sm text-slate-400">
          Phase 1 scaffold is ready. Waiting for problem statement requirements before implementing database schemas, authentication, core APIs, WebSockets, and AI features.
        </p>
        <div className="mt-6 rounded-xl border border-slate-800 bg-slate-950/60 p-4 text-xs text-slate-400">
          <div className="flex justify-between gap-2">
            <span>API Endpoint</span>
            <code className="text-slate-200">/api/health</code>
          </div>
          {health.detail?.status && (
            <div className="mt-2 flex justify-between gap-2">
              <span>Status</span>
              <code className="text-slate-200">{health.detail.status}</code>
            </div>
          )}
        </div>
      </section>
    </main>
  );
}

import { createLogGrid, DEFAULT_MAX_HZ, DEFAULT_MIN_HZ, DEFAULT_PPO } from './dsp/index.ts';

const dspGrid = createLogGrid(DEFAULT_MIN_HZ, DEFAULT_MAX_HZ, DEFAULT_PPO);

export default function App() {
  const minHz = Math.round(dspGrid[0] ?? DEFAULT_MIN_HZ);
  const maxHz = Math.round(dspGrid[dspGrid.length - 1] ?? DEFAULT_MAX_HZ);

  return (
    <main className="min-h-[100dvh] w-full bg-[var(--color-canvas)] text-[var(--color-text-primary)] flex flex-col items-center justify-center px-6 py-10">
      <section className="w-full max-w-sm rounded-2xl bg-[var(--color-surface-1)] border border-[var(--color-border-hairline)] p-6 space-y-5">
        <div className="space-y-1.5">
          <div className="inline-flex items-center gap-2 rounded-full bg-[var(--color-surface-2)] px-3 py-1 text-xs font-medium text-[var(--color-verified)]">
            <span className="h-1.5 w-1.5 rounded-full bg-[var(--color-verified)]" aria-hidden="true" />
            Fasa 1 · Enjin DSP Tulen Sedia
          </div>
          <h1 className="text-2xl font-semibold tracking-[-0.02em] text-[var(--color-text-primary)]">
            Bijak Laras
          </h1>
          <p className="text-sm text-[var(--color-text-muted)]">
            Asas projek Vite + React + TypeScript Strict + Tailwind CSS dan enjin DSP lokal.
          </p>
        </div>

        <dl className="grid grid-cols-2 gap-3 pt-2 border-t border-[var(--color-border-hairline)] text-sm">
          <div className="rounded-xl bg-[var(--color-surface-2)] p-3">
            <dt className="text-xs text-[var(--color-text-muted)]">Resolusi Grid</dt>
            <dd className="mt-1 font-medium tabular-nums text-[var(--color-text-primary)]">
              {DEFAULT_PPO} PPO ({dspGrid.length} titik)
            </dd>
          </div>
          <div className="rounded-xl bg-[var(--color-surface-2)] p-3">
            <dt className="text-xs text-[var(--color-text-muted)]">Julat Frekuensi</dt>
            <dd className="mt-1 font-medium tabular-nums text-[var(--color-text-primary)]">
              {minHz} Hz–{(maxHz / 1000).toFixed(0)} kHz
            </dd>
          </div>
        </dl>
      </section>
    </main>
  );
}

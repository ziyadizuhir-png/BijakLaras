import { afterEach, expect, it, vi } from 'vitest';
import { LOG_KEY, LOG_LIMIT, clearDiagnosticLog, getDiagnosticReport, recordDiagnostic } from '../log.ts';

afterEach(() => { clearDiagnosticLog(); vi.unstubAllGlobals(); });

it('bounds the buffer and survives a module reload', async () => {
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (key: string) => storage.get(key), setItem: (key: string, value: string) => storage.set(key, value) });
  clearDiagnosticLog();
  for (let i = 0; i < LOG_LIMIT + 10; i++) recordDiagnostic('focus.result', { id: i, granted: true });
  expect(getDiagnosticReport().entries).toHaveLength(LOG_LIMIT);
  expect(getDiagnosticReport().entries[0]?.data.id).toBe(10);
  vi.resetModules();
  const fresh = await import('../log.ts');
  expect(fresh.getDiagnosticReport().entries).toHaveLength(LOG_LIMIT);
  fresh.clearDiagnosticLog();
  expect(JSON.parse(storage.get(LOG_KEY)!)).toEqual([]);
});

it('omits private values and non-finite numbers from events and snapshots', () => {
  clearDiagnosticLog();
  recordDiagnostic('audio.play', { position: Infinity, route: 'secret-name', action: 'play', filename: 'private.flac' } as never);
  const report = getDiagnosticReport({ route: 'private device', playing: true });
  expect(report.entries[0]?.data).toEqual({ action: 'play' });
  expect(report.snapshot).toEqual({ playing: true });
  expect(JSON.stringify(report)).not.toContain('private');
});

it('keeps diagnostics usable even when storage is blocked', () => {
  vi.stubGlobal('localStorage', { getItem: () => { throw new Error(); }, setItem: () => { throw new Error(); } });
  clearDiagnosticLog();
  recordDiagnostic('app.start');
  expect(getDiagnosticReport().entries).toHaveLength(1);
});

it('retains bounded timing and memory metrics without music metadata', () => {
  clearDiagnosticLog();
  const data = { tracks: 3, ms: 3.25, hit: true, bytes: 1234, name: 'private.wav', path: 'secret' };
  recordDiagnostic('loop.switch', data);
  expect(getDiagnosticReport().entries[0]?.data).toEqual({
    tracks: 3,
    ms: 3.25,
    hit: true,
    bytes: 1234,
  });
});

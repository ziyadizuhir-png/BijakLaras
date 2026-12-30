import { APP_VERSION } from '../version.ts';

export const LOG_KEY = 'bijak-laras-diagnostics-v1';
export const LOG_LIMIT = 180;
const BUILD = typeof __BIJAK_BUILD__ === 'string' ? __BIJAK_BUILD__ : 'local';

const events = [
  'audio.seek', 'audio.decode', 'loop.scan', 'loop.switch', 'loop.prepare', 'loop.cache',
  'app.start', 'app.visibility', 'app.lifecycle', 'app.error', 'app.rejection',
  'app.error_state', 'audio.context', 'audio.engine', 'audio.play', 'audio.pause',
  'audio.play_error', 'audio.load_error', 'audio.media_action', 'audio.interrupted',
  'sweep.start', 'sweep.stop', 'sweep.error', 'focus.request', 'focus.result',
  'focus.reuse', 'focus.release', 'focus.callback', 'focus.loss', 'focus.ignored',
  'focus.bridge_error', 'route.initial', 'route.changed', 'route.noisy', 'route.error',
] as const;
type Event = typeof events[number];
type Fields = Partial<Record<'ms' | 'bytes' | 'tracks' | 'id' | 'status' | 'change' | 'sdk' | 'sampleRate' | 'position' | 'line' | 'column', number> &
  Record<'hit' | 'clamped' | 'granted' | 'active' | 'permanent' | 'playing' | 'sweep' | 'worklet' | 'accepted', boolean> &
  Record<'route' | 'state' | 'reason' | 'action' | 'kind', string>>;
type Entry = { at: number; build: string; event: Event; data: Fields };
const numeric = ['ms','bytes','tracks','id','status','change','sdk','sampleRate','position','line','column'] as const;
const booleans = ['hit','clamped','granted','active','permanent','playing','sweep','worklet','accepted'] as const;
const strings = {
  route: ['usb','wired','bluetooth','speaker','unknown'],
  state: ['running','suspended','closed','interrupted','visible','hidden','active','background','unknown'],
  reason: ['focus','unplug','manual','stale','disposed','no-active','request','release','subscribe','unknown'],
  action: ['play','pause','stop','seek'],
  kind: ['Error','TypeError','RangeError','DOMException','NotAllowedError','NotSupportedError','AbortError','InvalidStateError','QuotaExceededError','EncodingError','UnknownError'],
} as const;

export function errorKind(error: unknown): string {
  const name = error instanceof Error ? error.name : 'UnknownError';
  return (strings.kind as readonly string[]).includes(name) ? name : 'UnknownError';
}
function clean(data: unknown): Fields {
  const src = data && typeof data === 'object' ? data as Record<string, unknown> : {};
  const out: Fields = {};
  for (const k of numeric) {
    const v = src[k];
    if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
  }
  for (const k of booleans) if (typeof src[k] === 'boolean') out[k] = src[k] as boolean;
  for (const k of Object.keys(strings) as (keyof typeof strings)[]) {
    const v = src[k];
    if (typeof v === 'string' && (strings[k] as readonly string[]).includes(v)) out[k] = v;
  }
  return out;
}
function safeBuild(value: unknown): string {
  return typeof value === 'string' && /^(local|[0-9]{1,10}-[0-9a-f]{7,40})$/.test(value) ? value : 'local';
}
function load(): Entry[] {
  try {
    const rows: unknown = JSON.parse(globalThis.localStorage?.getItem(LOG_KEY) ?? '[]');
    if (!Array.isArray(rows)) return [];
    return rows.slice(-LOG_LIMIT).flatMap((row): Entry[] =>
      row && typeof row.at === 'number' && Number.isFinite(row.at) && events.includes(row.event)
        ? [{ at: row.at, build: safeBuild(row.build), event: row.event, data: clean(row.data) }]
        : []);
  } catch { return []; }
}
let entries: Entry[] | undefined;
function all(): Entry[] { return entries ??= load(); }
function persist(): void {
  try { globalThis.localStorage?.setItem(LOG_KEY, JSON.stringify(all())); } catch { /* in-memory fallback */ }
}
export function recordDiagnostic(event: Event, data: Fields = {}): void {
  const rows = all();
  rows.push({ at: Date.now(), build: safeBuild(BUILD), event, data: clean(data) });
  if (rows.length > LOG_LIMIT) rows.splice(0, rows.length - LOG_LIMIT);
  persist();
}
export function getDiagnosticReport(snapshot: Fields = {}) {
  return {
    schema: 1, appVersion: APP_VERSION, build: safeBuild(BUILD), exportedAt: new Date().toISOString(),
    snapshot: clean(snapshot),
    entries: all().map(row => ({ ...row, data: { ...row.data } })),
    // Deliberately no music, tracks, IEM names, profile contents, stack strings or device identifiers.
  };
}
export function clearDiagnosticLog(): void { entries = []; persist(); }

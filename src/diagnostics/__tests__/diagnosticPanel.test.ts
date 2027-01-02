import { afterEach, expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';
import { clearDiagnosticLog, recordDiagnostic } from '../log.ts';

const mocked = vi.hoisted(() => ({
  downloadTextFile: vi.fn(async () => ({ ok: true as const, kind: 'download' as const, filename: 'log.json' })),
  exportMessage: vi.fn(() => 'exported'),
  effects: [] as Array<() => void>,
}));

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return {
    ...actual,
    useState: <T,>(init: T | (() => T)) => [typeof init === 'function' ? (init as () => T)() : init, vi.fn()] as const,
    useEffect: (fn: () => void) => { mocked.effects.push(fn); },
  };
});
vi.mock('../../i18n/index.tsx', () => ({ useI18n: () => ({ locale: 'en' }) }));
vi.mock('../../store/appStore.tsx', () => ({ useAppStore: () => ({ consolidationResult: { erb: null, bandCount: 0, maxBands: 10, rmseDb: 0 } }) }));
vi.mock('../../utils/fileExport.ts', () => ({
  downloadTextFile: mocked.downloadTextFile,
  exportMessage: mocked.exportMessage,
}));

import { DiagnosticPanel } from '../DiagnosticPanel.tsx';

function findExportButton(node: unknown): ReactElement<{ onClick?: () => unknown }> | null {
  if (!node || typeof node !== 'object') return null;
  if (Array.isArray(node)) {
    for (const item of node) {
      const found = findExportButton(item);
      if (found) return found;
    }
    return null;
  }
  const el = node as ReactElement<{ children?: unknown; onClick?: () => unknown }>;
  if (el.type === 'button' && el.props?.children === 'Export log') return el;
  return findExportButton(el.props?.children);
}

afterEach(() => {
  mocked.effects.length = 0;
  mocked.downloadTextFile.mockClear();
  clearDiagnosticLog();
});

it('never auto-exports diagnostics on mount/open and only exports on explicit button click', async () => {
  recordDiagnostic('audio.play', { action: 'play' });
  const tree = DiagnosticPanel({ open: true, snapshot: { playing: true, route: 'private-name' } });
  for (const fx of mocked.effects) fx();
  expect(mocked.downloadTextFile).not.toHaveBeenCalled();

  const btn = findExportButton(tree);
  expect(btn).not.toBeNull();
  await btn!.props.onClick?.();
  expect(mocked.downloadTextFile).toHaveBeenCalledTimes(1);
  const [filename, json] = mocked.downloadTextFile.mock.calls[0] as unknown as [string, string];
  expect(filename).toMatch(/^bijak-laras-bug-log-\d+\.json$/);
  expect(json).not.toContain('private-name');
  expect(JSON.parse(json).entries).toHaveLength(1);
});

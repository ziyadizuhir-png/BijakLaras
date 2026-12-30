import { afterEach, expect, it, vi } from 'vitest';
import { downloadTextFile, exportMessage } from '../fileExport.ts';

const bridge = vi.hoisted(() => ({ save: vi.fn(), getPlatform: vi.fn(() => 'android') }));
vi.mock('@capacitor/core', () => ({
  Capacitor: { getPlatform: bridge.getPlatform },
  registerPlugin: (name: string) => name === 'ExportFiles' ? bridge : undefined,
}));

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it.each(['target.txt', 'backup.json', 'log.json', 'poweramp.json', 'wavelet.txt'])(
  'saves %s through the Android bridge with unchanged UTF-8 content', async filename => {
    const content = 'Δ · Laras\n1000\t0.00';
    bridge.save.mockResolvedValueOnce({ status: 'downloads' });
    expect(await downloadTextFile(filename, content)).toBe('downloads');
    expect(bridge.save).toHaveBeenCalledExactlyOnceWith({ filename, content });
    expect(exportMessage('downloads', 'ms')).toContain('Downloads/BijakLaras');
  },
);

it('does not announce success or retry after cancellation or storage failure', async () => {
  bridge.save.mockResolvedValueOnce({ status: 'cancelled' }).mockRejectedValueOnce(new Error());
  expect(await downloadTextFile('target.txt', 'a')).toBe('cancelled');
  expect(await downloadTextFile('target.txt', 'a')).toBe('failed');
  expect(bridge.save).toHaveBeenCalledTimes(2);
});

it('keeps browser downloads independent of the native bridge', async () => {
  bridge.getPlatform.mockReturnValueOnce('web');
  const link = { click: vi.fn(), remove: vi.fn(), style: {}, download: '' };
  vi.stubGlobal('document', { createElement: () => link, body: { appendChild: vi.fn() } });
  vi.stubGlobal('window', { setTimeout: (fn: () => void) => fn() });
  const blob = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:test');
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  expect(await downloadTextFile('backup.json', '{}')).toBe('browser');
  expect(blob.mock.calls[0]?.[0]).toMatchObject({ type: 'application/json' });
  expect(link.download).toBe('backup.json');
  expect(link.click).toHaveBeenCalledOnce();
  expect(bridge.save).not.toHaveBeenCalled();
});

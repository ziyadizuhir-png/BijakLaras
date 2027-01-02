

export function formatStorageWriteError(actionLabel: string, err: unknown): string {
  const detail = err instanceof Error && err.message ? err.message : 'Ralat storan IndexedDB.';
  return `Gagal menyimpan ${actionLabel} ke storan lokal: ${detail}`;
}

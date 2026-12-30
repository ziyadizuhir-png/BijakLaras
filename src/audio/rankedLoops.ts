import type { SmartLoopAnalysisResult, SmartLoopWindows } from './smartLoopMath.ts';

export type Category = keyof SmartLoopWindows;
export interface Candidate {
  file: File;
  analysis: SmartLoopAnalysisResult;
  windows: SmartLoopWindows;
}

export interface ListeningSet {
  tracks: Candidate[];
  current: Candidate;
  ranks: Record<Category, number>;
  category: Category;
  whole: boolean;
}

export function rankTracks<T extends Pick<Candidate, 'analysis'>>(tracks: T[], category: Category) {
  const score = ({ analysis }: T) =>
    category === 'full' ? analysis.balanced.score : analysis.segments[category].score;
  // Stable ties follow file picker order, independent of previous selections.
  return [...tracks].sort((a, b) => score(b) - score(a));
}

export async function scanTracks(
  files: File[],
  analyze: (file: File) => Promise<SmartLoopAnalysisResult>,
  current: () => boolean,
): Promise<Candidate[]> {
  if (!files.length || files.length > 3) throw new RangeError('Expected 1–3 tracks');
  const tracks: Candidate[] = [];
  for (const file of files) {
    if (!current()) return [];
    try {
      const analysis = await analyze(file);
      if (!current()) return [];
      if (!Object.values(analysis.segments).some(segment => segment.score > 0)) continue;
      const { startSec, endSec } = analysis.balanced;
      tracks.push({ file, analysis, windows: { ...analysis.windows, full: { startSec, endSec } } });
    } catch {
      // Keep other valid songs. Caller reports skipped files without logging filenames.
    }
  }
  return tracks;
}

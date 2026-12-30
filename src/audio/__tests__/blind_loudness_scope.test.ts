import { describe, expect, it, vi } from 'vitest';
import { BijakLarasAudioEngine } from '../audioEngine.ts';
import {
  createBlindABSession,
  createBlindABXSession,
  createBlindAuditionScope,
  getABXSlotRouting,
  getBlindABSlotRouting,
} from '../blindAB.ts';
import type { LoudnessMatchMode } from '../math.ts';

const modes = ['off', 'manual', 'auto'] as const;
const pick = createBlindABSession(true, () => 0.2, 5, { includeCatchTrial: true });
const abx = createBlindABXSession(true, () => 0.2, 5);
const pickSlots = pick.flatMap(trial =>
  (['A', 'B'] as const).map(slot => getBlindABSlotRouting(trial, slot)),
);
const abxSlots = abx.flatMap(trial =>
  (['A', 'B', 'X'] as const).map(slot => getABXSlotRouting(trial, slot)),
);

describe('Temporary automatic loudness matching for blind tests', () => {
  it.each(['Blind A/B', 'ABX'] as const)('forces automatic matching for every %s slot and trial', (test) => {
    const routes = test === 'Blind A/B' ? pickSlots : abxSlots;
    for (const routing of routes) expect(routing.loudnessMatchMode).toBe('auto');
  });

  it.each(modes)('forces Auto in the audio engine and restores prior %s mode, preserving manual trim', (mode) => {
    const engine = new BijakLarasAudioEngine();
    engine.updateRouting({
      tuningContext: 'compareAB',
      loudnessMatchMode: mode,
      manualMatchDb: -3.5,
      layerBBypassed: false,
      preview10Band: true,
    });
    let userMode: LoudnessMatchMode = mode;
    const apply = vi.fn((routing: Parameters<typeof engine.updateRouting>[0]) => {
      engine.updateRouting(routing);
      if (routing.loudnessMatchMode !== undefined) userMode = routing.loudnessMatchMode;
    });
    const scope = createBlindAuditionScope(engine.getStatus(), apply);
    scope.start();

    // Switching from Blind Pick to ABX (including X and catch trials) does not
    // overwrite the original user preference or temporarily disable matching.
    for (const route of [...pickSlots, ...abxSlots, ...pickSlots]) {
      scope.audition(route);
      expect(engine.getStatus().loudnessMatchMode).toBe('auto');
      expect(userMode).toBe('auto');
      expect(engine.getStatus().manualMatchDb).toBe(-3.5);
    }

    expect(scope.restore()).toBe(true); // complete, skip or sheet unmount
    expect(engine.getStatus()).toMatchObject({
      loudnessMatchMode: mode, manualMatchDb: -3.5,
      auditionMode: 'tuned', layerBBypassed: false, preview10Band: true,
    });
    expect(userMode).toBe(mode);

    const calls = apply.mock.calls.length;
    expect(scope.restore()).toBe(false); // completion followed by unmount
    scope.audition(abxSlots[0]!); // stale post-completion audition
    expect(apply).toHaveBeenCalledTimes(calls);
    expect(engine.getStatus().loudnessMatchMode).toBe(mode);
  });

  it('re-arms after StrictMode cleanup and restores the original setting on sheet close', () => {
    const engine = new BijakLarasAudioEngine();
    engine.updateRouting({ loudnessMatchMode: 'manual', manualMatchDb: 2.5 });
    const scope = createBlindAuditionScope(engine.getStatus(), routing => engine.updateRouting(routing));

    scope.start();
    scope.audition(pickSlots[0]!);
    expect(engine.getStatus().loudnessMatchMode).toBe('auto');
    scope.restore(); // StrictMode synthetic unmount
    expect(engine.getStatus().loudnessMatchMode).toBe('manual');

    scope.start(); // replay setup
    scope.audition(pickSlots[1]!);
    expect(engine.getStatus().loudnessMatchMode).toBe('auto');
    expect(scope.restore()).toBe(true); // real close
    expect(engine.getStatus()).toMatchObject({ loudnessMatchMode: 'manual', manualMatchDb: 2.5 });

    const nextScope = createBlindAuditionScope(engine.getStatus(), routing => engine.updateRouting(routing));
    nextScope.start();
    nextScope.audition(abxSlots[2]!);
    expect(engine.getStatus().loudnessMatchMode).toBe('auto');
    nextScope.restore(); // reopened sheet
    expect(engine.getStatus().loudnessMatchMode).toBe('manual');
  });
});

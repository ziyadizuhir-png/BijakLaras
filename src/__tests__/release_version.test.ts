import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import pkg from '../../package.json';

const script = fileURLToPath(new URL('../../scripts/release-version.mjs', import.meta.url));
const version = (...args: string[]) => execFileSync(process.execPath, [script, ...args], {
  encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
}).trim();

it.each([[15, '1.5'], [16, '1.6'], [19, '1.9'], [20, '2.0'], [101, '10.1']])(
  'maps Android run %s to public release version %s', (run, expected) => {
    expect(version('--android-run', String(run))).toBe(expected);
  },
);

it('keeps local/PWA SemVer display independent from Android CI numbering', () => {
  expect(version()).toBe(pkg.version.replace(/^(\d+\.\d+)\.0$/, '$1'));
});

it.each(['0', '-1', '15.5', 'foo'])('rejects invalid workflow run %s', run => {
  expect(() => version('--android-run', run)).toThrow();
});

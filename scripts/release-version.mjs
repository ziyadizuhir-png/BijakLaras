// Android CI uses a readable launch sequence: run 15 = 1.5, run 16 = 1.6.
// Local/PWA version falls back to package.json; versionCode remains independent.
import { readFileSync } from 'node:fs';
const [flag, run, ...extra] = process.argv.slice(2);
if (flag === '--android-run') {
  if (!run || !/^[1-9]\d*$/.test(run) || extra.length) {
    throw new Error('Expected a positive Android workflow run number');
  }
  const n = Number(run);
  if (!Number.isSafeInteger(n) || n > 2099900000) {
    throw new Error('Android workflow run number is outside supported range');
  }
  console.log(`${Math.floor(n / 10)}.${n % 10}`);
} else {
  if (flag !== undefined) throw new Error('Unrecognized release version option');
  const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version)) {
    throw new Error('Expected numeric MAJOR.MINOR.PATCH release version');
  }
  console.log(version.replace(/^(\d+\.\d+)\.0$/, '$1'));
}

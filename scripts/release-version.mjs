// Canonical release version in package.json. Omit patch zero only for display.
import { readFileSync } from 'node:fs';
const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version)) {
  throw new Error('Expected numeric MAJOR.MINOR.PATCH release version');
}
console.log(version.replace(/^(\d+\.\d+)\.0$/, '$1'));

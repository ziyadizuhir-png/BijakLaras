import { existsSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('lists the existing IEF Preference 2025 5128 and 711 target files in third-party notices', () => {
  const root = new URL('../../', import.meta.url);
  const notice = readFileSync(new URL('THIRD_PARTY_NOTICES.md', root), 'utf8');
  for (const rig of ['5128', '711']) {
    const path = 'src/dsp/targets/ief-preference-2025-' + rig + '.txt';
    expect(existsSync(new URL(path, root))).toBe(true);
    expect(notice).toContain('`' + path + '`');
  }
  expect(notice).not.toContain('src/data/targets/ief2025_');
});

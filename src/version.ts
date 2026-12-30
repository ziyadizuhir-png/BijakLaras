/**
 * Resolved Bijak Laras application version.
 * Android CI injects its readable release version as MAJOR.MINOR.0 via Vite;
 * local/PWA builds and Node/Vitest fall back to package.json.
 */

import pkg from '../package.json';

declare const __APP_VERSION__: string | undefined;

export const APP_VERSION: string =
  typeof __APP_VERSION__ === 'string' && __APP_VERSION__.length > 0
    ? __APP_VERSION__
    : pkg.version;

export const APP_VERSION_LABEL = `v${APP_VERSION.replace(/^(\d+\.\d+)\.0$/, '$1')}` as const;

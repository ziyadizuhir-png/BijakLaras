/**
 * Single source of truth for the Bijak Laras application version.
 * Injected directly from `package.json` via Vite `define` (`__APP_VERSION__`),
 * with direct JSON fallback for Node/Vitest execution environments.
 */

import pkg from '../package.json';

declare const __APP_VERSION__: string | undefined;

export const APP_VERSION: string =
  typeof __APP_VERSION__ === 'string' && __APP_VERSION__.length > 0
    ? __APP_VERSION__
    : pkg.version;

export const APP_VERSION_LABEL = `v${APP_VERSION.replace(/^(\d+\.\d+)\.0$/, '$1')}` as const;

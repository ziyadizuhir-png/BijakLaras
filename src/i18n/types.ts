/**
 * Recursive structural dictionary type derived from `ms.ts`.
 * Guarantees compile-time 100% key and formatter signature parity between `ms` and `en`.
 */

import type { ms } from './ms.ts';

export type Locale = 'ms' | 'en';

export type DictionaryShape<T> = {
  readonly [K in keyof T]: T[K] extends string
    ? string
    : T[K] extends (...args: infer A) => string
      ? (...args: A) => string
      : T[K] extends Record<string, unknown>
        ? DictionaryShape<T[K]>
        : T[K];
};

export type AppDictionary = DictionaryShape<typeof ms>;

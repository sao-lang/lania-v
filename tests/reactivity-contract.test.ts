import { describe, expect, it } from 'vitest';

import * as reactivity from '@lania-v/runtime/reactivity';
import { signal, isSignal, onCleanup } from '@lania-v/runtime/reactivity';
import { reactive } from '@lania-v/runtime/internal';
import { createScope } from '@lania-v/runtime/internal';

describe('reduced reactivity public surface', () => {
  it('exports only the agreed user-facing API', () => {
    expect(Object.keys(reactivity).sort()).toEqual(
      [
        'batch',
        'computed',
        'effect',
        'isSignal',
        'onCleanup',
        'readonly',
        'signal',
        'tick',
        'untrack',
        'watch',
      ].sort()
    );
  });

  it('writes through value and detects signal identity', async () => {
    const count = signal(0);
    const seen: number[] = [];
    reactivity.effect(() => {
      seen.push(count.value);
    });
    count.value = 1;
    await reactivity.tick();
    expect(seen).toEqual([0, 1]);
    expect(isSignal(count)).toBe(true);
    expect(isSignal({})).toBe(false);
  });

  it('registers cleanup through onCleanup', () => {
    const scope = createScope(() => {
      let cleaned = false;
      onCleanup(() => {
        cleaned = true;
      });
      return () => cleaned;
    });
    expect(scope.value()).toBe(false);
    scope.dispose();
    expect(scope.value()).toBe(true);
  });
});

describe('reactive() path subscription', () => {
  it('subscribes only the read path', async () => {
    const user = reactive({
      profile: { city: 'Paris', zip: 75001 },
      name: 'Ada',
    });
    const seen: string[] = [];
    reactivity.effect(() => {
      seen.push(user.profile.city);
    });
    user.profile.zip = 75002;
    await reactivity.tick();
    expect(seen).toEqual(['Paris']);
    user.profile.city = 'Lyon';
    await reactivity.tick();
    expect(seen).toEqual(['Paris', 'Lyon']);
  });
});

import { describe, expect, it } from 'vitest';

import { compileFunctionComponentTsxToModule } from '@lania-v/compiler-tsx';

describe('createReactive compiler integration', () => {
  it('keeps runtime/internal imports and lifts reactive state into instance fields', () => {
    const moduleCode = compileFunctionComponentTsxToModule(
      'Counter.lania.tsx',
      `
import { createReactive } from '@lania-v/runtime/internal';
import { createMemo } from '@lania-v/runtime/reactivity';
import { defineComponent } from '@lania-v/runtime';

export default defineComponent(function Counter() {
  const count = createReactive(0);
  const doubled = createMemo(() => count.value * 2);

  return (
    <div>
      <span data-testid="doubled">{doubled.value}</span>
      <button onClick={() => count.value = count.value + 1}>{count.value}</button>
    </div>
  );
});
`.trim()
    );

    expect(moduleCode).toContain('this.count');
    expect(moduleCode).toContain('this.doubled');
    expect(moduleCode).toContain('createReactive');
  });

  it('wires reactive path reads into updater deps via pathVersion', () => {
    const moduleCode = compileFunctionComponentTsxToModule(
      'ReactiveWiring.lania.tsx',
      `
import { createReactive } from '@lania-v/runtime/internal';
import { defineComponent } from '@lania-v/runtime';

export default defineComponent(function ReactiveWiring() {
  const form = createReactive({ user: { name: 'Ada' } });
  return (
    <div>
      <output>{form.value.user.name}</output>
      <button onClick={() => form.set('user.name', 'Grace')}>go</button>
    </div>
  );
});
`.trim()
    );

    expect(moduleCode).toContain(
      'deps.add(this.form.pathVersion(["user","name"]))'
    );
    expect(moduleCode).toContain('__laniaInternal');
  });
});

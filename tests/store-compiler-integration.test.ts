import { describe, expect, it } from 'vitest';

import { compileFunctionComponentTsxToModule } from '@lania-v/compiler-tsx';

describe('@lania-v/store compiler integration', () => {
  it('keeps @lania-v/store imports and lifts stores into instance fields', () => {
    const moduleCode = compileFunctionComponentTsxToModule(
      'Counter.lania.tsx',
      `
import { createStore } from '@lania-v/store';
import { createMemo } from '@lania-v/runtime/reactivity';
import { defineComponent } from '@lania-v/runtime';

export default defineComponent(function Counter() {
  const count = createStore(0);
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
    expect(moduleCode).toContain('@lania-v/store');
  });
});

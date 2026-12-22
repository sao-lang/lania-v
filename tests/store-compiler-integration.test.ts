import { describe, expect, it } from 'vitest';

import { compileFunctionComponentTsxToModule } from '@lania-v/compiler-tsx';

describe('reactive compiler integration', () => {
  it('keeps runtime/internal imports and lifts reactive state into instance fields', () => {
    const moduleCode = compileFunctionComponentTsxToModule(
      'Counter.lania.tsx',
      `
import { reactive } from '@lania-v/runtime/internal';
import { computed } from '@lania-v/runtime/reactivity';
import { defineComponent } from '@lania-v/runtime';

export default defineComponent(function Counter() {
  const count = reactive(0);
  const doubled = computed(() => count.value * 2);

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
    expect(moduleCode).toContain('reactive');
  });

  it('wires reactive path reads into updater deps via pathVersionSignal', () => {
    const moduleCode = compileFunctionComponentTsxToModule(
      'ReactiveWiring.lania.tsx',
      `
import { reactive } from '@lania-v/runtime/internal';
import { defineComponent } from '@lania-v/runtime';

export default defineComponent(function ReactiveWiring() {
  const form = reactive({ user: { name: 'Ada' } });
  return (
    <div>
      <output>{form.user.name}</output>
      <button onClick={() => (form.user.name = 'Grace')}>go</button>
    </div>
  );
});
`.trim()
    );

    expect(moduleCode).toContain(
      'deps.add(__laniaInternal.pathVersionSignal(this.form, ["user","name"]))'
    );
    expect(moduleCode).toContain('__laniaInternal');
  });

  it('wires former reserved field names as normal data paths', () => {
    const moduleCode = compileFunctionComponentTsxToModule(
      'ReservedFields.lania.tsx',
      `
import { reactive } from '@lania-v/runtime/internal';
import { defineComponent } from '@lania-v/runtime';

export default defineComponent(function ReservedFields() {
  const form = reactive({ peek: 1, set: 2 });
  return (
    <div>
      <output>{form.peek}</output>
      <output>{form.set}</output>
    </div>
  );
});
`.trim()
    );

    expect(moduleCode).toContain(
      'deps.add(__laniaInternal.pathVersionSignal(this.form, ["peek"]))'
    );
    expect(moduleCode).toContain(
      'deps.add(__laniaInternal.pathVersionSignal(this.form, ["set"]))'
    );
  });
});

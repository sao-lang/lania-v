// @vitest-environment jsdom

import { describe, expect, it } from 'vitest';
import ts from 'typescript';

import * as runtime from '@lania-v/runtime';
import * as reactivityNs from '@lania-v/runtime/reactivity';
import * as runtimeInternalNs from '@lania-v/runtime/internal';
import * as advanced from '@lania-v/runtime/advanced';
import { mountComponent } from '@lania-v/runtime';
import { compileFunctionComponentTsxToModule } from '@lania-v/compiler-tsx';

const flush = async (): Promise<void> => {
  for (let index = 0; index < 8; index += 1) {
    await Promise.resolve();
  }
};

const compile = (fileName: string, body: string, name = 'Demo'): string =>
  compileFunctionComponentTsxToModule(
    `/virtual/${fileName}`,
    `
import { defineComponent } from '@lania-v/runtime';
import { signal } from '@lania-v/runtime/reactivity';

export default defineComponent(function ${name}() {
  const draft = signal('a');
  return (
    <section>
${body}
      <span class="echo">{draft.value}</span>
      <button onClick={() => { draft.value = 'B'; }}>set</button>
    </section>
  );
});
`
  );

const loadComponent = (fileName: string, body: string, name: string): any => {
  const moduleCode = compile(fileName, body, name);
  const commonjs = ts.transpileModule(moduleCode, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.ReactJSX,
      jsxImportSource: '@lania-v/runtime',
      esModuleInterop: true,
      useDefineForClassFields: false,
    },
  }).outputText;
  const exportsObject: Record<string, unknown> = {};
  const moduleObject = { exports: exportsObject };
  const requireFn = (id: string): unknown => {
    if (id === '@lania-v/runtime') return runtime;
    if (id === '@lania-v/runtime/advanced') return advanced;
    if (id === '@lania-v/runtime/reactivity') return reactivityNs;
    if (id === '@lania-v/runtime/internal') return runtimeInternalNs;
    throw new Error(`Unexpected import: ${id}`);
  };

  new Function('exports', 'require', 'module', commonjs)(
    exportsObject,
    requireFn,
    moduleObject
  );

  return moduleObject.exports.default;
};

const expectTwoWayBinding = async (element: any): Promise<void> => {
  await flush();
  const input = element.shadowRoot?.querySelector('input') as HTMLInputElement;
  const echo = element.shadowRoot?.querySelector('.echo');

  // 初始值回填。
  expect(input.value).toBe('a');
  expect(echo?.textContent).toBe('a');

  // 输入事件回写到 signal。
  input.value = 'typed';
  input.dispatchEvent(new Event('input'));
  await flush();
  expect(echo?.textContent).toBe('typed');

  // signal 变化回填到 input。
  element.shadowRoot?.querySelector('button')?.click();
  await flush();
  expect(input.value).toBe('B');

  element.remove();
};

describe('tsx model binding', () => {
  it('keeps the signal handle in the target position of .lania.tsx', () => {
    const code = compile(
      'ModelTarget.lania.tsx',
      `      <input model={{ target: draft }} />`
    );

    expect(code).toContain('target: this.draft');
    expect(code).not.toContain('target: this.draft.value');
  });

  it('keeps the signal handle in the target position of plain tsx', () => {
    const code = compile(
      'ModelTarget.tsx',
      `      <input model={{ target: draft }} />`
    );

    expect(code).toContain('target: this.draft');
    expect(code).not.toContain('target: this.draft.value');
  });

  it('accepts a bare signal as the model value', () => {
    const code = compile(
      'ModelBare.lania.tsx',
      `      <input model={draft} />`
    );

    // 裸写法在编译期归一为 `target` 协议，句柄形态保持不变。
    expect(code).toContain('write({ target: this.draft })');
    expect(code).not.toContain('target: this.draft.value');
  });

  it('keeps bare signal reads inside source bindings', () => {
    const code = compile(
      'ModelSource.lania.tsx',
      `      <input model={{ source: { get: () => draft, set: (value) => { draft = value; } } }} />`
    );

    expect(code).toContain('get: () => this.draft.value');
  });

  it('keeps model as an ordinary prop on component tags', () => {
    const code = compile(
      'ModelComponent.lania.tsx',
      `      <Field model={draft} />`
    );

    // 组件标签上的 `model` 没有句柄语义，仍按普通取值写入。
    expect(code).toContain('value: this.draft.value');
    expect(code).not.toContain('value: this.draft }');
  });

  it('binds two ways through the target form in .lania.tsx', async () => {
    const Component = loadComponent(
      'ModelTargetRuntime.lania.tsx',
      `      <input model={{ target: draft }} />`,
      'ModelTargetRuntime'
    );

    await expectTwoWayBinding(mountComponent(document.body, Component, {}));
  });

  it('binds two ways through a bare signal in .lania.tsx', async () => {
    const Component = loadComponent(
      'ModelBareRuntime.lania.tsx',
      `      <input model={draft} />`,
      'ModelBareRuntime'
    );

    await expectTwoWayBinding(mountComponent(document.body, Component, {}));
  });
});

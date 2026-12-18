// @vitest-environment jsdom

import { describe, expect, it } from 'vitest';

import {
  ReactiveElement,
  SimpleUpdater,
  TextSlot,
  bindSlots,
  createUniqueId,
  defineComponent,
  emitDevtoolsEvent,
  renderToStream,
  renderToString,
} from '@lania-v/runtime';
import {
  createEffect,
  createMemo,
  createSignal,
  tick,
} from '@lania-v/runtime/reactivity';
import { createScope } from '@lania-v/runtime/internal';
import { Slot } from '@lania-v/runtime/advanced';
import { jsx } from '../packages/runtime/src/entry/jsx-runtime';
import { installDevtoolsOverlay } from '../packages/runtime/src/core/devtools';

const flush = async (): Promise<void> => {
  for (let index = 0; index < 6; index += 1) {
    await Promise.resolve();
  }
};

describe('runtime primitives', () => {
  it('discovers signal dependencies on the first updater run', async () => {
    class DynamicDepsElement extends ReactiveElement {
      static tagName = 'dynamic-deps-element';

      readonly count = (() => createSignal(0))();

      protected _renderAndMount(): void {
        const node = document.createTextNode('');
        this.renderRoot.appendChild(node);
        const slot = this.registerSlot(new TextSlot(node, 0));
        const updater = new SimpleUpdater(
          () => String(this.count.value),
          slot,
          'normal',
          this._scheduler,
          this._slotTable
        );
        // 故意不调用 deps.add：模拟 composable 返回的 signal，
        // 依赖由首轮 run 的动态追踪补齐。
        this.registerRuntimeUpdater(updater);
        updater.run();
      }
    }

    customElements.define('dynamic-deps-element', DynamicDepsElement);
    const element = document.createElement(
      'dynamic-deps-element'
    ) as DynamicDepsElement;
    document.body.appendChild(element);
    await flush();
    expect(element.shadowRoot?.textContent).toBe('0');

    element.count.value = 1;
    await flush();
    expect(element.shadowRoot?.textContent).toBe('1');
    element.remove();
  });

  it('passes scoped slot args through Slot', () => {
    const Child = defineComponent(() => Slot({ props: 'row-1' }));

    expect(jsx(Child, { children: (value: string) => `render:${value}` })).toBe(
      'render:row-1'
    );
  });

  it('passes scoped slot args through bindSlots().renderDefault()', () => {
    const Child = defineComponent(() => {
      const slots = bindSlots();
      return slots.renderDefault('fallback', 'row-2');
    });

    expect(jsx(Child, { children: (value: string) => `render:${value}` })).toBe(
      'render:row-2'
    );
  });

  it('createScope disposes effects and memos created inside it', async () => {
    const value = createSignal(0);
    let effectRuns = 0;
    const scope = createScope(() => {
      createEffect(() => {
        value.value;
        effectRuns += 1;
      });
      createMemo(() => value.value * 2);
      return value;
    });

    expect(effectRuns).toBe(1);
    scope.dispose();

    value.value = 1;
    await tick();
    await flush();

    expect(effectRuns).toBe(1);
  });

  it('devtools overlay highlights slot writes', () => {
    const dispose = installDevtoolsOverlay({ durationMs: 10 });
    const element = document.createElement('div');
    document.body.appendChild(element);

    emitDevtoolsEvent('slot-write', { node: element });
    expect(element.hasAttribute('data-lania-update')).toBe(true);

    dispose();
    element.remove();
  });

  it('createUniqueId returns stable unique ids', () => {
    const first = createUniqueId();
    const second = createUniqueId('field');

    expect(first).not.toBe(second);
    expect(second.startsWith('field-')).toBe(true);
  });

  it('renders compiled-style static SSR methods', async () => {
    class Demo {
      static render(props: Record<string, unknown> = {}): string {
        return `<h1>${String(props.title)}</h1>`;
      }

      static async *renderStream(
        props: Record<string, unknown> = {}
      ): AsyncGenerator<string, void, void> {
        yield '<h1>';
        yield String(props.title);
        yield '</h1>';
      }
    }

    expect(renderToString(Demo, { title: 'hello' })).toBe('<h1>hello</h1>');

    const chunks: string[] = [];
    for await (const chunk of renderToStream(Demo, { title: 'hello' })) {
      chunks.push(chunk);
    }

    expect(chunks.join('')).toBe('<h1>hello</h1>');
  });
});

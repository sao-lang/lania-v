// @vitest-environment jsdom

/**
 * 流式 SSR 端到端集成验收。
 *
 * 按真实应用的顺序串起整条链路：
 * 服务端 stream 产出 shell → fallback → patch → 客户端应用 patch →
 * 自定义元素升级并 hydration → 交互后细粒度更新，且不重复创建 SSR 节点。
 */
import { describe, expect, it } from 'vitest';

import {
  applySSRChunk,
  attachDeclarativeShadowRoot,
  attachSSRRenderContext,
  createSSRRenderContext,
  defineComponent,
  readDeclarativeShadowTemplate,
  renderComponentToStream,
} from '@lania-v/runtime';
import { loadCompiledComponent } from './helpers/compiled-component';

const flush = async (): Promise<void> => {
  for (let index = 0; index < 12; index += 1) {
    await Promise.resolve();
  }
  await new Promise((resolve) => setTimeout(resolve, 0));
};

const SOURCE = `
import { defineComponent } from '@lania-v/runtime';
import { createSignal } from '@lania-v/runtime/reactivity';
import { Suspense } from '@lania-v/runtime/advanced';

export default defineComponent(function StreamDashboard() {
  const count = createSignal(0);
  const load = () => Promise.resolve('dashboard ready');
  return (
    <section>
      <h1>Stream Dashboard</h1>
      <Suspense fallback={<p>loading dashboard</p>}>{load()}</Suspense>
      <button onClick={() => count.value = count.value + 1}>add</button>
      <p data-count>{count.value}</p>
    </section>
  );
});
`;

describe('streaming SSR application flow', () => {
  it('streams fallback first, patches it, then hydrates the patched DOM', async () => {
    const StreamDashboard = loadCompiledComponent(
      '/virtual/StreamDashboard.lania.tsx',
      SOURCE
    );

    const props = attachSSRRenderContext(
      {
        count: { value: 0 },
        load: () =>
          new Promise((resolve) => {
            setTimeout(() => resolve('dashboard ready'), 0);
          }),
      },
      createSSRRenderContext()
    );

    const chunks: string[] = [];
    for await (const chunk of renderComponentToStream(StreamDashboard, props, {
      tagName: 'stream-dashboard',
    })) {
      chunks.push(chunk);
    }

    expect(chunks.length).toBeGreaterThan(2);
    expect(chunks[0]).toContain('<stream-dashboard');
    expect(chunks[0]).toContain('<template shadowrootmode="open">');
    expect(chunks.join('')).toContain('loading dashboard');
    // patch 是独立 chunk，不会混进首屏 shell。
    const patchChunks = chunks.filter((chunk) =>
      chunk.includes('__LANIA_SUSPENSE_PATCH_')
    );
    expect(patchChunks).toHaveLength(1);
    expect(patchChunks[0]).toContain('dashboard ready');

    const container = document.createElement('div');
    document.body.appendChild(container);
    container.innerHTML = chunks[0]!;

    const host = container.firstElementChild as HTMLElement;
    const template = readDeclarativeShadowTemplate(host);
    expect(template).not.toBeNull();
    // 只有主树 chunk 进入 DSD 模板；patch chunk 稍后单独应用，不写进模板。
    template!.innerHTML += chunks.slice(1, chunks.length - 1).find((chunk) => {
      return !chunk.includes('__LANIA_SUSPENSE_PATCH_');
    })!;

    // 浏览器在模块加载前收到 patch：先接管 DSD，再把 patch 应用到 shadow root。
    const shadow = attachDeclarativeShadowRoot(host);
    expect(shadow).not.toBeNull();
    expect(applySSRChunk(shadow!, patchChunks[0]!)).toBe(true);
    expect(shadow!.textContent).toContain('dashboard ready');
    expect(shadow!.textContent).not.toContain('loading dashboard');

    // 客户端模块加载后自定义元素升级，hydration 直接复用 patched DOM。
    defineComponent(StreamDashboard);
    await flush();

    const upgraded = container.querySelector('stream-dashboard') as HTMLElement;
    const root = upgraded.shadowRoot;
    expect(root).not.toBeNull();
    expect(root!.querySelectorAll('p').length).toBe(1);
    expect(root!.textContent).toContain('dashboard ready');
    expect(root!.textContent).not.toContain('loading dashboard');
    expect(root!.querySelector('[data-count]')?.textContent).toBe('0');

    const button = root!.querySelector('button')!;
    button.click();
    await flush();

    expect(root!.querySelector('[data-count]')?.textContent).toBe('1');
    expect(root!.querySelectorAll('p').length).toBe(1);

    upgraded.remove();
    container.remove();
  });
});

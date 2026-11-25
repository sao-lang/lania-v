// @vitest-environment jsdom

/**
 * SSR 协议黄金样本库。
 *
 * 每个 fixture 固定记录四层产物：
 * 1. 组件 IR（slot / updater / 依赖映射）；
 * 2. 同步 SSR HTML（marker 与文案）；
 * 3. 流式 SSR HTML（含 Suspense patch）；
 * 4. 客户端 hydration 扫描结果（slot / boundary）。
 *
 * 任何一层发生非预期变化，快照 diff 都会直接暴露，用来防止 marker/payload
 * 这类“能跑但悄悄漂移”的回归。
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  attachSSRRenderContext,
  createSSRRenderContext,
  createStaticTemplate,
  mountStaticTemplate,
  readHydrationBoundaries,
  renderToStream,
  renderToString,
} from '@lania-v/runtime';
import { compileFunctionComponentTsx } from '@lania-v/compiler-tsx';
import { loadCompiledComponent } from './helpers/compiled-component';

const FIXTURE_DIR = path.join(__dirname, 'fixtures', 'ssr-golden');

type GoldenProps = Record<string, unknown>;

const fixtureProps: Record<string, () => GoldenProps> = {
  'text-and-attributes': () => ({
    title: 'Hello <Golden>',
    subtitle: 'a & b',
  }),
  'condition-and-list': () => ({
    visible: { value: true },
    items: { value: ['alpha', 'beta'] },
  }),
  'expression-jsx': () => ({}),
  'suspense-stream': () => ({
    title: 'Dashboard',
    load: () => Promise.resolve('<p>dashboard ready</p>'),
  }),
  'island-visible': () => ({}),
};

const withSSRContext = (props: GoldenProps): GoldenProps =>
  attachSSRRenderContext({ ...props }, createSSRRenderContext());

const nodeText = (node: Node): string => {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? '';
  if (node.nodeType === Node.COMMENT_NODE) return `<!--${node.nodeValue}-->`;
  if (node instanceof Element) {
    return node.outerHTML.replace(/\s+/g, ' ').trim();
  }
  return node.nodeName;
};

const hydrationGolden = (html: string, staticHtml: string) => {
  const container = document.createElement('div');
  container.innerHTML = html;
  const mounted = mountStaticTemplate(
    container,
    createStaticTemplate(staticHtml),
    { hydrate: true }
  );

  return {
    hydrated: mounted.hydrated,
    slots: [...mounted.hydrationSlots.entries()].map(([index, record]) => ({
      index,
      kind: record.kind,
      content: record.contentNodes.map(nodeText),
      metadata: record.metadata,
    })),
    boundaries: readHydrationBoundaries(mounted).map((record) => ({
      id: record.id,
      component: record.component,
      content: record.contentNodes.map(nodeText),
      payload: record.payload,
      metadata: record.metadata,
    })),
  };
};

const irGolden = (
  compiled: ReturnType<typeof compileFunctionComponentTsx>
) => ({
  name: compiled.ir.name,
  staticHtml: compiled.staticHtml,
  slotAllocation: compiled.ir.slotAllocation,
  updaterGeneration: compiled.ir.updaterGeneration,
  dependencyMaps: {
    signalToSlotMap: compiled.ir.dependencyAnalysis.signalToSlotMap,
    signalToUpdaterMap: compiled.ir.dependencyAnalysis.signalToUpdaterMap,
    storePathReads: compiled.ir.dependencyAnalysis.storePathReads,
  },
  renderPlan: {
    textBindings: compiled.ir.renderPlan.textBindings,
    listBindings: compiled.ir.renderPlan.listBindings,
    conditionBindings: compiled.ir.renderPlan.conditionBindings,
    boundaryBindings: compiled.ir.renderPlan.boundaryBindings,
    teleportBindings: compiled.ir.renderPlan.teleportBindings,
    runtimeUpdaters: compiled.ir.renderPlan.runtimeUpdaters,
  },
});

const fixtureFiles = fs
  .readdirSync(FIXTURE_DIR)
  .filter((file) => file.endsWith('.lania.tsx.txt'))
  .sort();

describe('SSR golden corpus', () => {
  it('contains the expected fixture set', () => {
    expect(fixtureFiles).toEqual([
      'condition-and-list.lania.tsx.txt',
      'expression-jsx.lania.tsx.txt',
      'island-visible.lania.tsx.txt',
      'suspense-stream.lania.tsx.txt',
      'text-and-attributes.lania.tsx.txt',
    ]);
  });

  for (const file of fixtureFiles) {
    const key = file.replace(/\.lania\.tsx\.txt$/, '');
    const fileName = file.replace(/\.txt$/, '');

    it(`locks IR, SSR markers and hydration for ${key}`, async () => {
      const source = fs.readFileSync(path.join(FIXTURE_DIR, file), 'utf8');
      const compiled = compileFunctionComponentTsx(
        `/virtual/${fileName}`,
        source
      );
      const propsFactory = fixtureProps[key];
      expect(propsFactory, `missing props factory for ${key}`).toBeTypeOf(
        'function'
      );

      const Component = loadCompiledComponent(`/virtual/${fileName}`, source);
      const syncHtml = renderToString(
        Component,
        withSSRContext(propsFactory())
      );

      let streamHtml = '';
      for await (const chunk of renderToStream(
        Component,
        withSSRContext(propsFactory())
      )) {
        streamHtml += chunk;
      }

      expect({
        ir: irGolden(compiled),
        ssr: { syncHtml, streamHtml },
        hydration: hydrationGolden(streamHtml, compiled.staticHtml),
      }).toMatchSnapshot();
    });
  }
});

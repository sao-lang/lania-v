import { describe, expect, it } from 'vitest';

import { chunkLaniaSfc, compileSfcModule } from '@lania-v/compiler-sfc';
import { compileFunctionComponentTsx } from '@lania-v/compiler-tsx';

const SCRIPT_AND_TEMPLATE = [
  '<script lang="ts">',
  "import { defineComponent, signal, computed } from '@lania-v/runtime';",
  '',
  'export default defineComponent(function SfcDemo() {',
  '  const count = signal(0);',
  '  const double = computed(() => count.value * 2);',
  '  const inc = () => {',
  '    count.value = count.value + 1;',
  '  };',
  '',
  '  return { count, double, inc };',
  '});',
  '</script>',
  '',
  '<section className="panel">',
  '  <h3>{count.value}</h3>',
  '  <button onClick={inc}>inc {double.value}</button>',
  '</section>',
  '',
  '<style>',
  '.panel { display: grid; }',
  '</style>',
].join('\n');

describe('chunkLaniaSfc', () => {
  it('extracts script, template and style blocks', () => {
    const chunk = chunkLaniaSfc('Demo.lania', SCRIPT_AND_TEMPLATE);

    expect(chunk.scripts).toHaveLength(1);
    expect(chunk.scripts[0]!.content).toContain('defineComponent');
    expect(chunk.scripts[0]!.attrs.lang).toBe('ts');
    expect(chunk.styles).toHaveLength(1);
    expect(chunk.styles[0]!.content).toContain('.panel');
    expect(chunk.template.trim()).toContain('<section className="panel">');
    expect(chunk.template).not.toContain('<script');
  });

  it('merges multiple script and style blocks in order', () => {
    const source = [
      '<script>',
      "import { defineComponent, signal } from '@lania-v/runtime';",
      '</script>',
      '<script>',
      'export default defineComponent(function SfcMulti() {',
      '  const count = signal(1);',
      '  return { count };',
      '});',
      '</script>',
      '',
      '<p>{count.value}</p>',
      '',
      '<style>',
      '.a { color: red; }',
      '</style>',
      '<style>',
      '.b { color: blue; }',
      '</style>',
    ].join('\n');

    const chunk = chunkLaniaSfc('Demo.lania', source);

    expect(chunk.scripts).toHaveLength(2);
    expect(chunk.scripts[0]!.content).toContain('import { defineComponent');
    expect(chunk.scripts[1]!.content).toContain('export default');
    expect(chunk.styles).toHaveLength(2);
    expect(chunk.styles.map((block) => block.content.trim())).toEqual([
      '.a { color: red; }',
      '.b { color: blue; }',
    ]);
  });

  it('accepts a scriptless template-only file', () => {
    const chunk = chunkLaniaSfc('Demo.lania', '\n<p>hello</p>\n');

    expect(chunk.scripts).toHaveLength(0);
    expect(chunk.styles).toHaveLength(0);
    expect(chunk.template.trim()).toBe('<p>hello</p>');
  });

  it('ignores the lang attribute on style blocks', () => {
    const source = [
      '<p>ok</p>',
      '<style lang="scss">',
      '.x { margin: 0; }',
      '</style>',
    ].join('\n');

    const chunk = chunkLaniaSfc('Demo.lania', source);

    expect(chunk.styles).toHaveLength(1);
    expect(chunk.styles[0]!.attrs.lang).toBe('scss');
    expect(chunk.styles[0]!.content).toContain('.x');
  });

  it('reports a missing template with an original line number', () => {
    const source = ['<script>', '// no template', '</script>'].join('\n');

    expect(() => chunkLaniaSfc('Demo.lania', source)).toThrowError(/template/i);
    try {
      chunkLaniaSfc('Demo.lania', source);
    } catch (error) {
      expect((error as Error).message).toMatch(/line 3|行 3|3:\d+/);
    }
  });

  it('reports an unclosed block with its start line', () => {
    const source = ['<p>ok</p>', '<style>', '.x { color: red; }'].join('\n');

    expect(() => chunkLaniaSfc('Demo.lania', source)).toThrowError(
      /line 2.*<style>/s
    );
  });

  it('rejects multi-root templates', () => {
    const source = ['<p>a</p>', '<p>b</p>'].join('\n');

    expect(() => chunkLaniaSfc('Demo.lania', source)).toThrowError(/root|根/i);
  });

  it('rejects unknown top-level block usage via multi-root diagnostics', () => {
    const source = ['<custom>', 'x', '</custom>', '<p>a</p>'].join('\n');

    expect(() => chunkLaniaSfc('Demo.lania', source)).toThrowError(/custom/i);
  });
});

describe('compileSfcModule', () => {
  it('compiles an SFC into a module with component class and styles', () => {
    const result = compileSfcModule('SfcDemo.lania', SCRIPT_AND_TEMPLATE);

    expect(result.compiled.className).toBe('SfcDemo');
    expect(result.compiled.moduleCode).toContain('class SfcDemo');
    expect(result.compiled.moduleCode).toContain('SfcDemo.styles');
    expect(result.compiled.moduleCode).toContain('display: grid');
    expect(result.compiled.program.sourceKind).toBe('sfc');
    expect(result.compiled.ir.sourceKind).toBe('sfc');
  });

  it('compiles a scriptless template-only SFC with a synthesized component', () => {
    const result = compileSfcModule('Plain.lania', '\n<p>hello</p>\n');

    expect(result.compiled.className.length).toBeGreaterThan(0);
    expect(result.compiled.moduleCode).toContain('class ');
  });

  it('rejects a script without a default-exported defineComponent', () => {
    const source = [
      '<script>',
      'const count = signal(0);',
      '</script>',
      '<p>{count.value}</p>',
    ].join('\n');

    expect(() => compileSfcModule('Bad.lania', source)).toThrowError(
      /defineComponent/i
    );
  });

  it('compiles an SFC whose script is split across multiple blocks', () => {
    const source = [
      '<script>',
      "import { defineComponent, signal } from '@lania-v/runtime';",
      '</script>',
      '<script>',
      'export default defineComponent(function SfcSplit() {',
      '  const count = signal(2);',
      '  return { count };',
      '});',
      '</script>',
      '<p>{count.value}</p>',
    ].join('\n');

    const result = compileSfcModule('SfcSplit.lania', source);

    expect(result.compiled.className).toBe('SfcSplit');
    expect(result.compiled.ir.signals.length).toBeGreaterThan(0);
  });

  it('supports bare signal read/write like .lania.tsx', () => {
    const source = [
      '<script>',
      "import { defineComponent, signal } from '@lania-v/runtime';",
      '',
      'export default defineComponent(function SfcBare() {',
      '  let count = signal(1);',
      '  const inc = () => {',
      '    count = count + 1;',
      '  };',
      '  return { count, inc };',
      '});',
      '</script>',
      '<p>{count}</p>',
    ].join('\n');

    const result = compileSfcModule('SfcBare.lania', source);

    // 裸读与裸写都被改写成 .value 访问，等价于 .lania.tsx 行为。
    expect(result.compiled.moduleCode).toContain('this.count.value');
    expect(result.compiled.moduleCode).not.toContain('count = count + 1');
  });

  it('produces IR equivalent to an equal .lania.tsx component', () => {
    const sfc = compileSfcModule('SfcDemo.lania', SCRIPT_AND_TEMPLATE);

    const tsxSource = [
      "import { defineComponent, signal, computed } from '@lania-v/runtime';",
      '',
      'export default defineComponent(function SfcDemo() {',
      '  const count = signal(0);',
      '  const double = computed(() => count.value * 2);',
      '  const inc = () => {',
      '    count.value = count.value + 1;',
      '  };',
      '',
      '  return (',
      '    <section className="panel">',
      '      <h3>{count.value}</h3>',
      '      <button onClick={inc}>inc {double.value}</button>',
      '    </section>',
      '  );',
      '});',
    ].join('\n');
    const tsx = compileFunctionComponentTsx('SfcDemo.lania.tsx', tsxSource);

    expect(sfc.compiled.ir.signals).toEqual(tsx.ir.signals);
    expect(JSON.stringify(sfc.compiled.ir.slotAllocation)).toEqual(
      JSON.stringify(tsx.ir.slotAllocation)
    );
    expect(JSON.stringify(sfc.compiled.ir.updaterGeneration)).toEqual(
      JSON.stringify(tsx.ir.updaterGeneration)
    );
    expect(JSON.stringify(sfc.compiled.ir.renderPlan)).toEqual(
      JSON.stringify(tsx.ir.renderPlan)
    );
  });
});

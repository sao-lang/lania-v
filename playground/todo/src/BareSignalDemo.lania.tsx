import { defineComponent } from '@lania-v/runtime';
import {
  createMemo,
  createSignal,
  watch,
} from '@lania-v/runtime/reactivity-lania';

import {
  decrement,
  doubled,
  increment,
  readCount,
  reset,
} from './bare-signal-store.lania.ts';

export default defineComponent(function BareSignalDemo() {
  // `.lania.*` 里可以省略 `.value` 直接读写；可写信号用 let 声明。
  let local = createSignal(0);
  let name = createSignal('Lania');
  const localDouble = createMemo(() => local * 2);
  const greeting = createMemo(() => `Hello, ${name}!`);

  watch(local, (current, previous) => {
    console.log(`[bare-signal] local: ${previous} -> ${current}`);
  });

  return (
    <section className="todo-card">
      <header>
        <h3>Bare Signal Demo</h3>
        <p className="summary">
          省略 <code>.value</code> 直接读写 signal（显式 <code>.value</code>{' '}
          写法同样兼容）。
        </p>
      </header>

      <div className="item">
        <p className="summary">组件内裸读写（.lania.tsx）</p>
        <p>
          local: <span>{local}</span> / localDouble: <span>{localDouble}</span>
        </p>
        <div className="row">
          <button className="btn" onClick={() => (local = local + 1)}>
            local +1
          </button>
          <button className="btn" onClick={() => (local += 1)}>
            local += 1
          </button>
          <button className="btn" onClick={() => (local = 0)}>
            local reset
          </button>
        </div>
      </div>

      <div className="item">
        <p className="summary">模块级裸读写（.lania.ts）</p>
        <p>
          shared: <span>{readCount()}</span> / sharedDoubled:{' '}
          <span>{doubled}</span>
        </p>
        <div className="row">
          <button className="btn" onClick={increment}>
            shared +1
          </button>
          <button className="btn" onClick={decrement}>
            shared -1
          </button>
          <button className="btn" onClick={reset}>
            shared reset
          </button>
        </div>
      </div>

      <div className="item">
        <p className="summary">输入与派生文本</p>
        <input
          className="input"
          value={name}
          onInput={(event: Event) => {
            const target = event.target as HTMLInputElement | null;
            name = target?.value ?? '';
          }}
        />
        <p>{greeting}</p>
      </div>
    </section>
  );
});

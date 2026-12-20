import { computed, signal } from '@lania-v/runtime/reactivity-lania';

/**
 * `.lania.ts` 模块级 signal 示例：
 * 可以省略 `.value` 直接读写，编译器会改写为 `count.value` 访问。
 */
let count = signal(0);

export const doubled = computed(() => count * 2);

export const readCount = () => count;

export const increment = () => {
  count = count + 1;
};

export const decrement = () => {
  count -= 1;
};

export const reset = () => {
  count = 0;
};

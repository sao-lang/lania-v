/// <reference types="vite/client" />

declare module '*.lania.tsx' {
  const component: CustomElementConstructor;
  export default component;
}

// `.lania.ts` 是普通 TS 模块，不需要像组件那样声明默认导出类型。
declare module '*.lania.ts';

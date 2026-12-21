/// <reference types="vite/client" />

declare module '*.lania.tsx' {
  const component: CustomElementConstructor;
  export default component;
}

// `.lania` SFC 单文件默认导出组件（vite-plugin 走 SFC 布局编译分支）。
declare module '*.lania' {
  const component: CustomElementConstructor;
  export default component;
}

// `.lania.ts` 是普通 TS 模块，不需要像组件那样声明默认导出类型。
declare module '*.lania.ts';

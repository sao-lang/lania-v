/**
 * 组件编译内核（协议无关）。
 *
 * 这里的编排入口 `compileComponentProgram / compileComponentModule /
 * compileComponentModuleResult` 与前端语法无关：各前端包
 * （compiler-tsx / compiler-sfc）负责把源码解析成统一输入形态后调用。
 */
export * from './compiler';
export * from './module-output';
export * from './errors';
export * from './types';

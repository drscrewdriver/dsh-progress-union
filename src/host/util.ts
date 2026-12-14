/**
 * 通用守卫与标量工具（0.23.0 从 src/index.ts 抽出）。
 *
 * 这四个函数原本是 `apply()` 外层模块级的自由函数，被 index.ts 里 60+ 处引用；
 * 抽出来是为了让新模块（tool-gloss / diag / archive-routes）不必各自抄一份，
 * 也不必为了一个类型守卫去 import 整个宿主入口。
 *
 * 语义与迁移前逐字一致（`isObject` 不接受数组，`text` 只裁字符串，`clone` 走
 * JSON 往返）。真类型：本文件起 host/ 下的模块都带显式类型，不再整文件豁免检查。
 */

/** 普通对象判定：数组、null、函数都不算（沿用 board fork 的严格口径）。 */
export function isObject(value: unknown): value is Record<string, any> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** JSON 深拷贝：板状态进出持久层时用，保证调用方拿不到同一份引用。 */
export function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

/** 只裁字符串：非字符串一律 undefined，交给调用方决定默认值。 */
export function text(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined
  return value.trim().slice(0, max)
}

/** 只认有限数字：NaN / Infinity 一律 undefined。 */
export function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/**
 * `plan-title.js` 的类型补充（0.26.0 类型收口时补）。
 *
 * `plan-title.js` 是 0.20.0 之前就存在的仓根手写 JS（设计见其文件头注释），不属于
 * `tsc -p tsconfig.json` 的编译输入（rootDir=src），所以 `src/` 里没有它的真源——
 * 运行时是仓根 `index.js` 按 `import './plan-title.js'` 解析到仓根产物。
 *
 * 本文件与它同名同目录，只承担「让 `import { planTitleOf } from './plan-title.js'`
 * 在 src/ 里通过类型检查」这一件事：`.js` 说明符会按 NodeNext 规则落到
 * `plan-title.d.ts`。它不产出任何文件、不改变运行时解析。
 *
 * 0.26.0 之后若把 `plan-title.js` 也搬进 `src/`（与 0.23.0 起的迁移同模式），
 * 直接删掉本文件即可（真源自带类型）。
 */

/** spec 头部的字节上限（与 plan-title.js 保持一致）。 */
export const PLAN_SPEC_MAX_BYTES: number
/** 计划标题的字节上限（默认值）。 */
export const PLAN_TITLE_MAX_BYTES: number

/** 从 spec 目录里取计划标题（读不到返回空串）。 */
export function planTitleFromSpec(dir: string): string

/** 按字节截断标题（不切断 UTF-8 码点）。 */
export function truncateTitleBytes(input: string, maxBytes?: number): string

/**
 * 计划标题解析：spec.md 的 H1 优先，缺失回落 slug 原文，最后按字节截断。
 * 返回对象而不是裸字符串是 plan-title.js 的既有契约（diag 要记「为什么叫这个名字」）。
 */
export function planTitleOf(
  dir: string,
  slug?: string,
  maxBytes?: number,
): { title: string; fromSpec: boolean; truncated: boolean }

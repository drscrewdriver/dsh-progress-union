/**
 * HostContext —— 宿主半边的「闭包量清单」（0.23.0 迁移期骨架）。
 *
 * 背景：0.23.0 之前宿主半边是 `index.js` 里一个大 `apply(ctx, config)` 闭包，模块级
 * 纯函数靠闭包读到 `config` / `states` / 诊断器等外部量，拆不出来。迁移期先把闭包
 * 里**确实被多个模块复用**的量收成一张接口：新模块只声明自己需要哪几项，由 `apply`
 * 构造一份传进去，不再直接引用 `apply` 的内部变量。
 *
 * 这份接口是**过渡态**，不是终态：
 *  - 字段形状按 0.23.0 现状写，未定型的先标 `any`（注释里标了「0.26.0 换真类型」）；
 *  - 0.26.0 收口类型债时逐字段补真类型（会话状态、配置、诊断器各有一份真 schema），
 *    并把 `any` 全部清掉；届时 `src/index.ts` 也会删掉文件首行的「跳过类型检查」指令。
 */

import type { DiagLogger } from './diag.js'

/** 迁移期的宽松对象形状：0.26.0 换成真类型（板状态 / 会话记录 / 诊断记录共享）。 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Loose = Record<string, any>

/**
 * 拆模块时新文件可以按需只取用其中几项：
 *   `function registerX(context: Pick<HostContext, 'webServer' | 'sendJson'>)`
 * 这样模块的依赖面在签名上就是可见的，不靠读函数体去猜。
 */
export interface HostContext {
  /** cordis 的插件上下文：`inject`/`provide`/`on`/`effect` 都在它上面。0.26.0 换真类型。 */
  ctx: any
  /** 用户配置（Config schema 校验 + volatile live ref 解包后的普通对象）。0.26.0 换真类型。 */
  cfg: any
  /** sessionId → 板状态（唯一真源，按需 ensureState 建档）。0.26.0 换真类型。 */
  states: Map<string, Loose>
  /** 诊断日志器（0.23.0 起由 src/host/diag.ts 构造；写/读 JSONL，失败静默）。 */
  diag: DiagLogger
  /** 落盘：把某个会话的板状态写回宿主存储（失败走返回值，不抛）。0.26.0 换真类型。 */
  persist: (sessionId: string) => unknown
  /** 落盘目标 / 目标检查点：goal 的 armed/续轮状态写入与会话归档共用一条通道。 */
  saveGoal: (sessionId: string) => unknown
  /** 活体 agent 查表：会话可能已卸载，拿不到就返回 undefined。0.26.0 换真类型。 */
  liveAgentOf: (sessionId: string) => any
  /** 会话工作目录三路兜底（header.cwd / session.cwd / workspace）。 */
  sessionCwd: (session: any) => string
  /** 计划目录候选缓存（cwd → { at, list }），短期 TTL；拆模块后由宿主注入同一份。 */
  planCache: Map<string, { at: number; list: Loose[] }>
  /** 按需建/取会话状态：没有就建一份空板，保证调用方总能拿到对象。 */
  ensureState: (sessionId: string) => Loose
}

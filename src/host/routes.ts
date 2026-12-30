/**
 * HTTP 路由面（0.26.0 从 src/index.ts 抽出）。
 *
 * 这一段原来整块写在 `apply()` 的 `if (webServer) { ... }` 里：锚点读接口、归档三路由
 * （转手给 archive-routes）、鲸程兼容状态面、侧边栏 ops 三路由、撤销入口、以及 board
 * 主前缀 + `/progress-board` 旧前缀别名的 snapshot / action / goal / active 四条。
 *
 * 抽出来只做「外部量 ⇒ 参数」：`createXxx` 形态（这里叫 `registerHostRoutes`）接收
 * 一个登记表，函数体逐字保留。**语义零改动**，包括：
 *   - 405 / 415 / 400 的分支顺序与文案；
 *   - `/progress-board` 别名与 union 主前缀共用同一 handler；
 *   - 面板卸载（source==='panel'）不关工具；
 *   - 归档读面走 degrade（200 + degraded），不抛 5xx。
 *
 * 本文件是真类型：路由登记器只声明用到的 `exact + handler` 形状，回执/读面用显式签名，
 * 请求与响应对象按宿主 webServer 的实际形态用 `any`（Node 的 IncomingMessage /
 * ServerResponse 在宿主侧是同一份，写死会影响可替换性）。
 */

import { ANCHOR_ROUTES } from '../anchor.js'
import { ARCHIVE_ROUTES, readArchiveVersion, readIndex, verifyChecksum } from '../archive.js'
import { registerArchiveRoutes } from './archive-routes.js'
import { finiteNumber } from './util.js'
import type { Supervisor } from '../supervisor.js'

// —— 路由与请求体标识（原 index.ts 模块级常量，只有本文件用） ——
const ROUTE_BASE = '/progress-union'
const LEGACY_BASE = '/progress-board' // 别名保留一版，与 board 原面板/脚本兼容
const WIDGET_STATUS_ROUTE = ANCHOR_ROUTES.status
/** HTTP 请求体上限（board 侧限额常量 0.24.0 起在 src/host/board.ts）。 */
const MAX_BODY_BYTES = 256 * 1024

/** 宿主 webServer 的最小形状：只用到 exact + handler，register 返回摘除函数。 */
export interface HostRouteRegistrar {
  register: (spec: {
    kind: 'exact'
    path: string
    handler: (req: any, res: any) => unknown
  }) => () => void
}

export interface HostRoutesOptions {
  /** 宿主 webServer（register 面）；缺席时整块路由不注册。 */
  webServer: HostRouteRegistrar | undefined
  /** 注册器收集器：dispose 时整批摘掉（原 apply() 里的 routeDisposers）。 */
  routeDisposers: Array<() => void>
  /** 运行期配置（pollMs / doneHoldMs 供状态面回执）。 */
  cfg: Record<string, any>
  /** 时间引擎的 live 派生态（同一引用，路由只读）。 */
  live: Record<string, any>
  /** 活跃任务计数（时间引擎）。 */
  activeCount: () => number
  /** 当前任务快照（时间引擎）。 */
  buildTask: () => unknown
  /** 活跃任务列表（时间引擎）。 */
  listActiveTasks: () => unknown
  /** 统一 JSON 回执外的公共快照（board 域）。 */
  publicSnapshot: (state: any) => Record<string, any>
  /** 取/建会话板状态（board 域）。 */
  ensureState: (sessionId: string) => any
  /** 补丁式写板（board 域；用户来源 origin='user'）。 */
  applyChanges: (args: any) => Promise<any>
  /** 撤销一批（board 域）。 */
  undoBatch: (sessionId: string, batchId: string) => Promise<any>
  /** 板式目标控制面（goal 域）。 */
  controlGoal: (sessionId: string, action: string) => Promise<unknown>
  /** 板开关（board 域）。 */
  setEnabled: (sessionId: string, enabled: boolean) => void
  /** 板开关读面（board 域）。 */
  isEnabled: (sessionId: string) => boolean
  /** 锚点构造（anchor 域，同一 builder）。 */
  buildAnchor: (sessionId: string, atMs: number) => unknown
  /** 侧边栏 ops：provider 目录。 */
  opsProviders: () => Promise<unknown>
  /** 侧边栏 ops：catalog。 */
  opsCatalog: () => Promise<unknown>
  /** 侧边栏 ops：执行入口。 */
  runOps: (body: any) => Promise<unknown>
  /** ops 回退链上限（回执里带）。 */
  opsMaxChain: number
  /** 最近一版归档（archive 域闭包）。 */
  loadLatestArchive: (sessionId: string) => any
  /** 会话归档目录（未启用返回 null）。 */
  archiveDirOf: (sessionId: string) => string | null
  /** 时钟（装配层注入 Date.now，便于测试）。 */
  now: () => number
  /** 0.26.56: optional read-only hard supervisor. */
  supervisor?: Supervisor
}

/**
 * 注册全部 HTTP 路由（webServer 缺席时什么都不做）。
 * 不返回句柄：dispose 由调用方遍历 `routeDisposers`。
 */
export function registerHostRoutes(options: HostRoutesOptions): void {
  const {
    webServer, routeDisposers, cfg, live, activeCount, buildTask, listActiveTasks,
    publicSnapshot, ensureState, applyChanges, undoBatch, controlGoal, setEnabled, isEnabled,
    buildAnchor, opsProviders, opsCatalog, runOps, opsMaxChain, loadLatestArchive,
    archiveDirOf, now, supervisor,
  } = options
  const OPS_MAX_CHAIN = opsMaxChain

  function sendJson(res: any, status: number, body: unknown): void {
    const textBody = JSON.stringify(body)
    res.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'content-length': Buffer.byteLength(textBody),
    })
    res.end(textBody)
  }

  async function readJson(req: any): Promise<any> {
    let size = 0
    const chunks: Buffer[] = []
    for await (const chunk of req) {
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        const error: Error & { statusCode?: number } = new Error('请求体过大')
        error.statusCode = 413
        throw error
      }
      chunks.push(chunk)
    }
    try {
      return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
    } catch (_error) {
      const error: Error & { statusCode?: number } = new Error('请求体不是有效 JSON')
      error.statusCode = 400
      throw error
    }
  }

  function readSessionId(req: any): string {
    const url = new URL(req.url || '/', 'http://localhost')
    const sessionId = url.searchParams.get('sessionId') || ''
    return sessionId && sessionId.length <= 240 ? sessionId : ''
  }

  if (webServer) {
    // 锚点读接口（压缩插件主用；GET 纯只读，零副作用）
    routeDisposers.push(
      webServer.register({
        kind: 'exact',
        path: `${ROUTE_BASE}/anchor`,
        handler: (req, res) => {
          if (req.method !== 'GET') {
            res.writeHead(405, { allow: 'GET' })
            res.end()
            return
          }
          const sessionId = readSessionId(req)
          if (!sessionId) {
            sendJson(res, 400, { ok: false, error: '缺少有效的 sessionId' })
            return
          }
          const url = new URL(req.url || '/', 'http://localhost')
          const atMs = finiteNumber(Number(url.searchParams.get('now'))) ?? now()
          sendJson(res, 200, { ok: true, anchor: buildAnchor(sessionId, atMs) })
        },
      }),
    )

    // v0.6.0：会话归档三路由（只读；consumer 按 capability absence 降级读）。
    // 0.23.0：注册块搬进 src/host/archive-routes.ts，路由表/回执/归档读面逐个注入。
    registerArchiveRoutes({
      webServer,
      routes: ARCHIVE_ROUTES,
      disposers: routeDisposers,
      readSessionId,
      sendJson,
      loadLatestArchive,
      archiveDirOf,
      readIndex,
      readArchiveVersion,
      verifyChecksum,
    })

    // 0.26.56: supervisor read-only fact endpoint (union prefix only).
    routeDisposers.push(
      webServer.register({
        kind: 'exact',
        path: `${ROUTE_BASE}/supervisor`,
        handler: (req, res) => {
          if (req.method !== 'GET') {
            res.writeHead(405, { allow: 'GET' })
            res.end()
            return
          }
          try {
            const enabled = supervisor !== undefined && supervisor.enabled
            const all = enabled && supervisor !== undefined ? supervisor.listSnapshots() : {}
            const sessionId = readSessionId(req)
            let sessions = all
            let phase = 'idle'
            if (sessionId) {
              const one = all[sessionId]
              sessions = one === undefined ? {} : { [sessionId]: one }
              phase = one === undefined ? 'idle' : one.phase
            } else {
              const phases = Object.values(all).map((item: any) => item.phase)
              if (phases.length === 1) phase = phases[0]
            }
            sendJson(res, 200, { ok: true, enabled, phase, ...(sessionId ? { sessionId } : {}), sessions })
          } catch (_err) {
            sendJson(res, 200, { ok: true, enabled: supervisor !== undefined && supervisor.enabled, phase: 'idle', sessions: {} })
          }
        },
      }),
    )

    // 鲸程兼容状态面（悬浮条轮询）
    routeDisposers.push(
      webServer.register({
        kind: 'exact',
        path: WIDGET_STATUS_ROUTE,
        handler: (req, res) => {
          try {
            sendJson(res, 200, {
              ok: true,
              task: buildTask(),
              tasks: listActiveTasks(),
              live,
              activeCount: activeCount(),
              config: { pollMs: cfg.pollMs, doneHoldMs: cfg.doneHoldMs },
            })
          } catch (_err) {
            sendJson(res, 200, { ok: false, task: null, live, activeCount: 0 })
          }
        },
      }),
    )

    // v0.7.0 R3：侧边栏 LLM 任务操作（只挂 union 主前缀，不进 /progress-board 别名）
    routeDisposers.push(
      webServer.register({
        kind: 'exact',
        path: `${ROUTE_BASE}/ops/providers`,
        handler: async (req, res) => {
          if (req.method !== 'GET') {
            res.writeHead(405, { allow: 'GET' })
            res.end()
            return
          }
          try {
            sendJson(res, 200, await opsProviders())
          } catch (error) {
            sendJson(res, 200, { ok: false, providers: [], default: { provider: '', model: '' }, error: error instanceof Error ? error.message : String(error) })
          }
        },
      }),
    )
    routeDisposers.push(
      webServer.register({
        kind: 'exact',
        path: `${ROUTE_BASE}/ops/catalog`,
        handler: async (req, res) => {
          if (req.method !== 'GET') {
            res.writeHead(405, { allow: 'GET' })
            res.end()
            return
          }
          try {
            sendJson(res, 200, await opsCatalog())
          } catch (error) {
            // 目录读失败不能把设置卡抛成白屏：回空目录 + error，客户端退化为手输。
            sendJson(res, 200, { ok: false, providers: [], maxChain: OPS_MAX_CHAIN, chain: { routeProvider: '', routeModel: '', fallbacks: [], preferLocal: true }, routes: [], error: error instanceof Error ? error.message : String(error) })
          }
        },
      }),
    )
    routeDisposers.push(
      webServer.register({
        kind: 'exact',
        path: `${ROUTE_BASE}/ops`,
        handler: async (req, res) => {
          if (req.method !== 'POST') {
            res.writeHead(405, { allow: 'POST' })
            res.end()
            return
          }
          if (!String(req.headers['content-type'] || '').toLowerCase().startsWith('application/json')) {
            sendJson(res, 415, { ok: false, error: 'content-type 必须是 application/json' })
            return
          }
          try {
            const body = await readJson(req)
            sendJson(res, 200, await runOps(body))
          } catch (error: any) {
            const status = error && error.statusCode ? error.statusCode : 400
            sendJson(res, status, { ok: false, error: error instanceof Error ? error.message : String(error) })
          }
        },
      }),
    )

    // 0.18.0 R4：撤销入口。tidy 与 ops 共用一条撤销环（state.undoLog），两条路由只是入口不同。
    // batchId 来自 /ops 回执：op:tidy 的 undoBatchId，或误删批次的 undoBatchId。
    const handleUndo = async (req: any, res: any) => {
      if (req.method !== 'POST') {
        res.writeHead(405, { allow: 'POST' })
        res.end()
        return
      }
      if (!String(req.headers['content-type'] || '').toLowerCase().startsWith('application/json')) {
        sendJson(res, 415, { ok: false, error: 'content-type 必须是 application/json' })
        return
      }
      try {
        const body = await readJson(req)
        const result = await undoBatch(body.sessionId, body.batchId)
        sendJson(res, 200, {
          ok: true,
          undone: result.undone,
          partial: result.partial,
          batchId: result.batchId,
          ...result.snapshot,
        })
      } catch (error: any) {
        const status = error && error.statusCode ? error.statusCode : 400
        sendJson(res, status, { ok: false, error: error instanceof Error ? error.message : String(error), code: (error && error.code) || '' })
      }
    }
    for (const undoPath of ['/tidy/undo', '/ops/undo']) {
      routeDisposers.push(webServer.register({ kind: 'exact', path: `${ROUTE_BASE}${undoPath}`, handler: handleUndo }))
    }
    // 板路由：union 主前缀 + /progress-board 旧前缀别名（同 handler，保留一版）
    for (const base of [ROUTE_BASE, LEGACY_BASE]) {
      routeDisposers.push(
        webServer.register({
          kind: 'exact',
          path: `${base}/snapshot`,
          handler: (req, res) => {
            if (req.method !== 'GET') {
              res.writeHead(405, { allow: 'GET' })
              res.end()
              return
            }
            const sessionId = readSessionId(req)
            if (!sessionId) {
              sendJson(res, 400, { ok: false, error: '缺少有效的 sessionId' })
              return
            }
            sendJson(res, 200, publicSnapshot(ensureState(sessionId)))
          },
        }),
      )
      routeDisposers.push(
        webServer.register({
          kind: 'exact',
          path: `${base}/action`,
          handler: async (req, res) => {
            if (req.method !== 'POST') {
              res.writeHead(405, { allow: 'POST' })
              res.end()
              return
            }
            if (!String(req.headers['content-type'] || '').toLowerCase().startsWith('application/json')) {
              sendJson(res, 415, { ok: false, error: 'content-type 必须是 application/json' })
              return
            }
            try {
              const body = await readJson(req)
              const result = await applyChanges({
                sessionId: body.sessionId,
                changes: body.changes,
                origin: 'user',
                expectedRevision: body.expectedRevision,
                ackUserRevision: undefined,
              })
              sendJson(res, 200, {
                ok: true,
                ...result.snapshot,
                changed: result.changed,
                // 0.18.0 R2：写板收据（侧栏/HTTP 调用方同样能自证这次写没写进东西）。
                effectState: result.effectState,
                verified: result.verified,
                notified: result.notified === true,
                noticeMerged: result.noticeMerged === true,
              })
            } catch (error: any) {
              const status = error && error.statusCode ? error.statusCode : 400
              sendJson(res, status, {
                ok: false,
                error: error instanceof Error ? error.message : String(error),
                ...(error && error.snapshot ? { snapshot: error.snapshot } : {}),
              })
            }
          },
        }),
      )
      // 目标控制面（浮窗暂停/继续按钮）：{sessionId, action:'pause'|'resume'|'status'}
      routeDisposers.push(
        webServer.register({
          kind: 'exact',
          path: `${base}/goal`,
          handler: async (req, res) => {
            if (req.method !== 'POST') {
              res.writeHead(405, { allow: 'POST' })
              res.end()
              return
            }
            if (!String(req.headers['content-type'] || '').toLowerCase().startsWith('application/json')) {
              sendJson(res, 415, { ok: false, error: 'content-type 必须是 application/json' })
              return
            }
            try {
              const body = await readJson(req)
              const sessionId = body.sessionId
              if (typeof sessionId !== 'string' || !sessionId || sessionId.length > 240) {
                sendJson(res, 400, { ok: false, error: '缺少有效的 sessionId' })
                return
              }
              const action = String(body.action || '').toLowerCase()
              if (!['pause', 'resume', 'status'].includes(action)) {
                sendJson(res, 400, { ok: false, error: 'action 必须是 pause/resume/status' })
                return
              }
              const goal = await controlGoal(sessionId, action)
              sendJson(res, 200, { ok: true, goal })
            } catch (error) {
              sendJson(res, 400, { ok: false, error: error instanceof Error ? error.message : String(error) })
            }
          },
        }),
      )
      routeDisposers.push(
        webServer.register({
          kind: 'exact',
          path: `${base}/active`,
          handler: async (req, res) => {
            if (req.method !== 'POST') {
              res.writeHead(405, { allow: 'POST' })
              res.end()
              return
            }
            if (!String(req.headers['content-type'] || '').toLowerCase().startsWith('application/json')) {
              sendJson(res, 415, { ok: false, error: 'content-type 必须是 application/json' })
              return
            }
            try {
              const body = await readJson(req)
              const sessionId = body.sessionId
              if (typeof sessionId !== 'string' || !sessionId || sessionId.length > 240) {
                sendJson(res, 400, { ok: false, error: '缺少有效的 sessionId' })
                return
              }
              if (typeof body.active !== 'boolean') {
                sendJson(res, 400, { ok: false, error: 'active 必须是布尔值' })
                return
              }
              const source = body.source === 'command' || body.source === 'user' ? body.source : 'panel'
              if (body.active) {
                setEnabled(sessionId, true)
              } else if (source !== 'panel') {
                // 面板卸载不是用户决定：收起侧栏/切换视图不得静默关掉 agent 工具。
                setEnabled(sessionId, false)
              }
              sendJson(res, 200, { ok: true, enabled: isEnabled(sessionId), source })
            } catch (error: any) {
              const status = error && error.statusCode ? error.statusCode : 400
              sendJson(res, status, { ok: false, error: error instanceof Error ? error.message : String(error) })
            }
          },
        }),
      )
    }
  }
}

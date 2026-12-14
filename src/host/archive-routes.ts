/**
 * 会话归档的 HTTP 读面（0.23.0 从 src/index.ts 抽出）。
 *
 * 三条只读路由（latest / versions / version）原来直接写在 `apply()` 的 `if (webServer)`
 * 块里，靠闭包读 `routeDisposers` / `sendJson` / `readSessionId` / `archiveDirOf` /
 * 归档模块的读函数。现在改成 `registerArchiveRoutes({ ... })`：**外部量逐个作为参数
 * 传入**，模块本身不 import 任何宿主内部状态，也不碰 archive 的写面。
 *
 * 行为契约（与迁移前逐字一致）：只接受 GET；缺/非法 sessionId → 400；归档缺失按
 * `{ ok:false, degraded, reason }` 降级返回（读失败一律 200 + degraded，而不是 5xx，
 * consumer 按 capability absence 继续跑）；校验和不符只标 degraded，不拦。
 */

/** webServer.register 的最小形状：只用到 exact + handler。 */
export interface ArchiveRouteRegistrar {
  register: (spec: { kind: 'exact'; path: string; handler: (req: any, res: any) => unknown }) => unknown
}

/** 三条归档路由的路径（来自 archive 模块的 ARCHIVE_ROUTES）。 */
export interface ArchiveRoutePaths {
  latest: string
  versions: string
  version: string
}

export interface ArchiveRoutesOptions {
  /** 宿主 webServer（register 面）。 */
  webServer: ArchiveRouteRegistrar
  /** 三条路由路径，由调用方从 ARCHIVE_ROUTES 传入。 */
  routes: ArchiveRoutePaths
  /** 注册器的收集器：dispose 时整批摘掉。 */
  disposers: unknown[]
  /** 从请求里取合法 sessionId（非法/超长返回空串）。 */
  readSessionId: (req: any) => string
  /** 统一 JSON 回执（already sets content-type/cache-control/content-length）。 */
  sendJson: (res: any, status: number, body: unknown) => void
  /** 读最近一版归档（宿主闭包里的 loadLatestArchive）。 */
  loadLatestArchive: (sessionId: string) => any
  /** 会话归档目录（未启用/测试进程返回 null）。 */
  archiveDirOf: (sessionId: string) => string | null
  /** 读归档索引（缺失返回 null）。 */
  readIndex: (dir: string) => any
  /** 读指定版本归档（缺失返回 null）。 */
  readArchiveVersion: (dir: string, seq: number) => any
  /** 校验和比对（不符只降级，不拦）。 */
  verifyChecksum: (archive: any) => boolean
}

/** 注册三条只读归档路由；不返回句柄，dispose 走 `disposers`。 */
export function registerArchiveRoutes(options: ArchiveRoutesOptions): void {
  const { webServer, routes, disposers, readSessionId, sendJson, loadLatestArchive,
    archiveDirOf, readIndex, readArchiveVersion, verifyChecksum } = options

  // v0.6.0：会话归档三路由（只读；consumer 按 capability absence 降级读）。
  disposers.push(
    webServer.register({
      kind: 'exact',
      path: routes.latest,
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
        try {
          const loaded = loadLatestArchive(sessionId)
          if (!loaded.archive) {
            sendJson(res, 200, { ok: false, degraded: loaded.degraded === true, reason: loaded.reason })
            return
          }
          sendJson(res, 200, { ok: true, degraded: loaded.degraded === true, archive: loaded.archive })
        } catch (error) {
          sendJson(res, 200, { ok: false, degraded: true, error: error instanceof Error ? error.message : String(error) })
        }
      },
    }),
  )

  disposers.push(
    webServer.register({
      kind: 'exact',
      path: routes.versions,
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
        try {
          const dir = archiveDirOf(sessionId)
          const index = dir ? readIndex(dir) : null
          if (!index) {
            sendJson(res, 200, { ok: false, degraded: false, reason: 'missing', versions: [] })
            return
          }
          const url = new URL(req.url || '/', 'http://localhost')
          const limitRaw = Math.trunc(Number(url.searchParams.get('limit')))
          const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, 100) : 20
          const versions = index.versions.slice().sort((a: any, b: any) => b.seq - a.seq).slice(0, limit)
          sendJson(res, 200, { ok: true, headSeq: index.headSeq, versions })
        } catch (error) {
          sendJson(res, 200, { ok: false, degraded: true, error: error instanceof Error ? error.message : String(error) })
        }
      },
    }),
  )

  disposers.push(
    webServer.register({
      kind: 'exact',
      path: routes.version,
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
        const seqValue = Math.trunc(Number(url.searchParams.get('seq')))
        if (!Number.isFinite(seqValue) || seqValue < 1) {
          sendJson(res, 400, { ok: false, error: 'seq 必须是正整数' })
          return
        }
        try {
          const dir = archiveDirOf(sessionId)
          const archive = dir ? readArchiveVersion(dir, seqValue) : null
          if (!archive) {
            sendJson(res, 200, { ok: false, degraded: false, reason: 'missing' })
            return
          }
          sendJson(res, 200, { ok: true, degraded: !verifyChecksum(archive), archive })
        } catch (error) {
          sendJson(res, 200, { ok: false, degraded: true, error: error instanceof Error ? error.message : String(error) })
        }
      },
    }),
  )
}

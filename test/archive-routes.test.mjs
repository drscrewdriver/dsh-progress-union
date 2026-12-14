/**
 * 真源：src/host/archive-routes.ts —— 会话归档的三条只读 HTTP 路由
 * （latest / versions / version）。钉住方法门、参数校验、降级语义与 limit 上限。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

const { registerArchiveRoutes } = await import('../host/archive-routes.js')

function setup(overrides = {}) {
  const routes = new Map()
  const disposers = []
  const webServer = {
    register(route) {
      routes.set(route.path, route)
      return () => routes.delete(route.path)
    },
  }
  const deps = {
    webServer,
    routes: { latest: '/archive/latest', versions: '/archive/versions', version: '/archive/version' },
    disposers,
    readSessionId: (req) => req.session || '',
    sendJson: (res, status, payload) => {
      res.status = status
      res.body = payload
    },
    loadLatestArchive: () => ({ archive: null, degraded: false }),
    archiveDirOf: () => '/tmp/arch',
    readIndex: () => null,
    readArchiveVersion: () => null,
    verifyChecksum: () => true,
    ...overrides,
  }
  registerArchiveRoutes(deps)
  return { routes, disposers, deps }
}

function invoke(route, req) {
  const res = {
    status: 200,
    body: undefined,
    headers: undefined,
    writeHead(code, headers) { this.status = code; this.headers = headers },
    end() {},
  }
  route.handler(req, res)
  return res
}

test('注册三条 exact 路由并压入 disposers；路径来自注入的 routes', () => {
  const { routes, disposers } = setup()
  assert.deepEqual([...routes.keys()].sort(), ['/archive/latest', '/archive/version', '/archive/versions'])
  assert.equal(routes.get('/archive/latest').kind, 'exact')
  assert.equal(disposers.length, 3)
  for (const dispose of disposers) assert.equal(typeof dispose, 'function')
})

test('方法门：非 GET 一律 405 + allow 头', () => {
  const { routes } = setup()
  for (const route of routes.values()) {
    const res = invoke(route, { method: 'POST', session: 's1', url: '/x' })
    assert.equal(res.status, 405)
    assert.deepEqual(res.headers, { allow: 'GET' })
  }
})

test('缺少有效 sessionId：三条路由都 400 且带 error', () => {
  const { routes } = setup()
  for (const route of routes.values()) {
    const res = invoke(route, { method: 'GET', session: '', url: '/x?seq=1' })
    assert.equal(res.status, 400)
    assert.equal(res.body.ok, false)
    assert.ok(res.body.error.includes('sessionId'))
  }
})

test('latest：有归档给 ok，无归档给 degraded/reason，异常降级不 500', () => {
  const okSetup = setup({ loadLatestArchive: () => ({ archive: { seq: 3 }, degraded: false }) })
  const ok = invoke(okSetup.routes.get('/archive/latest'), { method: 'GET', session: 's1', url: '/archive/latest' })
  assert.equal(ok.status, 200)
  assert.deepEqual(ok.body, { ok: true, degraded: false, archive: { seq: 3 } })

  const none = setup({ loadLatestArchive: () => ({ archive: null, degraded: true, reason: 'head 坏了' }) })
  const res = invoke(none.routes.get('/archive/latest'), { method: 'GET', session: 's1', url: '/archive/latest' })
  assert.deepEqual(res.body, { ok: false, degraded: true, reason: 'head 坏了' })

  const boom = setup({ loadLatestArchive: () => { throw new Error('磁盘炸了') } })
  const failed = invoke(boom.routes.get('/archive/latest'), { method: 'GET', session: 's1', url: '/archive/latest' })
  assert.equal(failed.status, 200, '读归档失败按降级回 200，不升 5xx')
  assert.equal(failed.body.degraded, true)
  assert.equal(failed.body.error, '磁盘炸了')
})

test('versions：目录缺失给 missing；有索引时 seq 降序并夹住 limit 上限 100', () => {
  const none = setup()
  const missing = invoke(none.routes.get('/archive/versions'), { method: 'GET', session: 's1', url: '/archive/versions' })
  assert.deepEqual(missing.body, { ok: false, degraded: false, reason: 'missing', versions: [] })

  const versions = Array.from({ length: 150 }, (_, i) => ({ seq: i + 1 }))
  const withIndex = setup({ readIndex: () => ({ headSeq: 150, versions }) })
  const route = withIndex.routes.get('/archive/versions')
  const def = invoke(route, { method: 'GET', session: 's1', url: '/archive/versions' })
  assert.equal(def.body.ok, true)
  assert.equal(def.body.headSeq, 150)
  assert.equal(def.body.versions.length, 20, '默认 limit=20')
  assert.equal(def.body.versions[0].seq, 150, 'seq 降序')
  const clamped = invoke(route, { method: 'GET', session: 's1', url: '/archive/versions?limit=9999' })
  assert.equal(clamped.body.versions.length, 100, 'limit 封顶 100')
  assert.equal(clamped.body.versions[0].seq, 150)
})

test('version：seq 必须是正整数；命中则回归档，校验和不符只降级', () => {
  const { routes } = setup({ readArchiveVersion: () => ({ seq: 2 }) })
  const route = routes.get('/archive/version')
  for (const url of ['/archive/version', '/archive/version?seq=0', '/archive/version?seq=abc']) {
    const res = invoke(route, { method: 'GET', session: 's1', url })
    assert.equal(res.status, 400, url + ' 应被拒')
    assert.ok(res.body.error.includes('seq'))
  }
  const good = invoke(route, { method: 'GET', session: 's1', url: '/archive/version?seq=2' })
  assert.equal(good.body.ok, true)
  assert.equal(good.body.degraded, false)
  const badContent = setup({ readArchiveVersion: () => ({ seq: 2 }), verifyChecksum: () => false })
  const degraded = invoke(badContent.routes.get('/archive/version'), { method: 'GET', session: 's1', url: '/archive/version?seq=2' })
  assert.equal(degraded.body.ok, true)
  assert.equal(degraded.body.degraded, true, '校验和不符只降级，不拦读')
  const missing = setup()
  const res = invoke(missing.routes.get('/archive/version'), { method: 'GET', session: 's1', url: '/archive/version?seq=2' })
  assert.deepEqual(res.body, { ok: false, degraded: false, reason: 'missing' })
})

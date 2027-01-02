/**
 * 共享 mock 基座：纯内存 services 驱动 apply()，不起真宿主。
 * 形状对齐 l3j3y3/dsh-progress-board test/host.test.mjs 的 createHarness。
 */
import './setup-env.mjs'
import { apply } from '../index.js'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const SESSION = 'session-union-test'

// 0.11.0 起 observer.detail 默认 lean；断言旧完整观察块文本的用例显式 opt-in full。
export function fullDetail(config = {}) {
  return { ...config, observer: { detail: 'full', ...(config.observer || {}) } }
}

function boardPath() {
  const home = process.env.DSH_HOME || join(homedir(), '.dsh')
  const dir = join(home, 'dsh-progress')
  return { dir, file: join(dir, 'board.json') }
}

function seedStates(seed) {
  const states = {}
  for (const stored of Object.values(seed || {})) {
    const record = stored && typeof stored === 'object' && stored.record && typeof stored.record === 'object' ? stored.record : stored
    if (!record || typeof record !== 'object' || typeof record.sessionId !== 'string' || !Array.isArray(record.items)) continue
    states[record.sessionId] = record
  }
  return states
}

/** Live view of board.json keyed like the old host-KV records (base64url session id). */
function recordsView(file) {
  const byKey = () => {
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8'))
      const states = parsed && typeof parsed === 'object' && parsed.states && typeof parsed.states === 'object' ? parsed.states : {}
      return Object.fromEntries(Object.entries(states).map(([sid, rec]) => [Buffer.from(sid, 'utf8').toString('base64url'), rec]))
    } catch { return {} }
  }
  return new Proxy({}, {
    get(_t, prop) { return typeof prop === 'string' ? byKey()[prop] : undefined },
    has(_t, prop) { return typeof prop === 'string' && prop in byKey() },
    ownKeys() { return Object.keys(byKey()) },
    getOwnPropertyDescriptor(_t, prop) {
      const value = typeof prop === 'string' ? byKey()[prop] : undefined
      return value === undefined ? undefined : { value, enumerable: true, configurable: true, writable: false }
    },
  })
}

export function createHarness({ seed = {}, config = {}, withProjection = true, withProvide = true, storageless = false, llm = undefined, settings = undefined, cwd = '', services = {}, sessionTitle = undefined, delegationDepth = 0, sessionId = SESSION } = {}) {
  const { dir: boardDir, file: boardFile } = boardPath()
  const seededStates = seedStates(seed)
  mkdirSync(boardDir, { recursive: true })
  try { rmSync(boardFile, { force: true }) } catch {}
  writeFileSync(boardFile, JSON.stringify({ version: 1, updatedAt: Date.now(), states: seededStates }), 'utf8')
  const records = recordsView(boardFile)
  const routes = new Map()
  const toolMap = new Map()
  const commandMap = new Map()
  const sections = new Map()
  const contexts = new Map()
  const listeners = []
  const agentHooks = []
  const provided = new Map()
  const projections = new Map()

  const unit = {
    async loadAll() {
      return { tables: { sessions: { ...records } } }
    },
    async putRecord(_table, key, record) {
      records[key] = record
    },
    async close() {},
  }

  const storage = storageless
    ? { backend: { names: () => [], get: () => ({}) } }
    : {
        backend: {
          names: () => ['json'],
          get: () => ({ kv: { open: async () => unit } }),
        },
      }

  const webServer = {
    register(route) {
      routes.set(route.path, route)
      return () => routes.delete(route.path)
    },
  }

  const tools = {
    register(definition, options) {
      toolMap.set(definition.name, { definition, options })
      return () => toolMap.delete(definition.name)
    },
  }

  const commands = {
    register(definition) {
      commandMap.set(definition.name, definition)
      return () => commandMap.delete(definition.name)
    },
  }

  const systemPrompt = {}

  const appends = []
  const followups = []
  // 宿主 inbox 形状（durable projection）：followup 排进 nextTurn，被取走才算消费。
  // 驱动器靠它判断「已有一轮还没跑」，避免补点火与 idle 边沿撞车连排两轮。
  const nextTurn = []
  const nextStep = []
  const agent = {
    id: sessionId,
    status: 'idle',
    inbox: {
      nextTurn,
      nextStep,
      // 宿主 Inbox 契约：撤回一条排队消息（驱动器用它在重启清理孤儿轮次）。
      remove(id) {
        for (const list of [nextTurn, nextStep]) {
          const i = list.findIndex((m) => m && m.id === id)
          if (i >= 0) { list.splice(i, 1); return true }
        }
        return false
      },
    },
    // /progress-goal 续轮驱动器经 agent.followup 排队；这里记录被派发的轮次消息。
    followups,
    followup(message) { followups.push(message); nextTurn.push(message) },
    // v0.3.0：todo 镜像写通道。默认记录调用；测试可覆写 append 注入失败。
    // v0.5.0：cwd 放在 session **顶层**（实测 shape，不是 header.cwd）——plan 扫描靠它。
    session: {
      id: sessionId,
      ...(cwd ? { cwd } : {}),
      ...(delegationDepth ? { delegationDepth } : {}),
      append(type, data) { appends.push({ type, data }); return Promise.resolve() },
    },
    ctx: {
      effect(fn) {
        return fn()
      },
      systemPrompt: {
        section({ name, text }) {
          sections.set(name, text)
          return () => sections.delete(name)
        },
        context({ name, text }) {
          contexts.set(name, text)
          return () => contexts.delete(name)
        },
      },
      on(type, handler) {
        agentHooks.push({ type, handler })
        return () => {
          const index = agentHooks.findIndex((h) => h.type === type && h.handler === handler)
          if (index >= 0) agentHooks.splice(index, 1)
        }
      },
    },
  }

  const agents = { list: () => [agent] }

  const ctx = {
    get(name) {
      if (name in services) return services[name]
      return { storage, webServer, systemPrompt, tools, agents, commands, llm, settings, sessionTitle }[name]
    },
    on(type, handler) {
      listeners.push({ type, handler })
      return () => {
        const index = listeners.findIndex((h) => h.type === type && h.handler === handler)
        if (index >= 0) listeners.splice(index, 1)
      }
    },
    effect(fn) {
      const dispose = fn()
      return () => {
        if (typeof dispose === 'function') dispose()
      }
    },
    inject(deps, callback) {
      if (withProjection && deps.includes('sessionProjections')) {
        callback({
          sessionProjections: {
            register(definition) {
              projections.set(definition.key, definition)
              return () => projections.delete(definition.key)
            },
          },
        })
      } else {
        callback({})
      }
    },
  }
  if (withProvide) {
    // Align with the real host: cordis `provide(name, value)` stores the value
    // verbatim (lib/index.js:799) and `get` only wraps objects that carry a
    // tracker — a factory is handed back as a function, never invoked. A mock
    // that calls the factory hides exactly that class of bug.
    ctx.provide = (name, value) => {
      provided.set(name, value)
      return () => provided.delete(name)
    }
  }

  return {
    ctx,
    config,
    sessionId,
    agent,
    appends,
    followups,
    inbox: agent.inbox,
    records,
    routes,
    toolMap,
    commandMap,
    sections,
    contexts,
    listeners,
    agentHooks,
    provided,
    projections,
    run: () => apply(ctx, config),
    /** 模拟宿主 claim：把一条排队消息从 nextTurn 取走（consume=true 才算消费）。 */
    claim(message) {
      const i = nextTurn.indexOf(message)
      if (i >= 0) nextTurn.splice(i, 1)
      return message
    },
    /** 按 (session, {type, data}) 派发一条 session/event */
    emit(type, data, session) {
      // 默认 session 带顶层 cwd（实测 shape）：plan 扫描靠事件流里的 session。
      const target = session ?? (cwd ? { id: sessionId, cwd } : { id: sessionId })
      for (const h of listeners.filter((l) => l.type === 'session/event')) h.handler(target, { type, data })
    },
  }
}

export function jsonReq(method, url, body) {
  const payload = Buffer.from(JSON.stringify(body))
  return {
    method,
    url,
    headers: { 'content-type': 'application/json' },
    async *[Symbol.asyncIterator]() {
      yield payload
    },
  }
}

export function getReq(url) {
  return { method: 'GET', url, headers: {} }
}

export function fakeRes() {
  return {
    status: 0,
    body: '',
    writeHead(status) {
      this.status = status
    },
    end(text) {
      this.body = text
    },
    json() {
      return JSON.parse(this.body || '{}')
    },
  }
}

export async function callRoute(harness, path, req) {
  const route = harness.routes.get(path)
  if (!route) throw new Error(`route not registered: ${path}`)
  const res = fakeRes()
  await route.handler(req, res)
  return res
}

export function withClock(_fn) {
  const real = Date.now
  let offset = 0
  Date.now = () => real() + offset
  const advance = (ms) => {
    offset += ms
  }
  const restore = () => {
    Date.now = real
  }
  return { advance, restore, real }
}

export async function flush() {
  // 让 persist 写链落完
  await new Promise((resolve) => setImmediate(resolve))
  await new Promise((resolve) => setImmediate(resolve))
}

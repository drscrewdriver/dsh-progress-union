/**
 * better-sidebar 服务重载后的重新绑定（client-surface-rebind）。
 *
 * 现场：better-sidebar 每次 client 激活都会重新 provide('betterSidebar', service)。
 * 旧实现把 surface 锁成 'bar'、只注册一次并把 tab 的 disposer 挂在插件根 ctx：
 * service 被替换后旧 tab 不释放，新 service 收不到 dsh-progress-union:board。
 *
 * 契约：
 *   1) 服务撤回（inject scope 清理）→ 旧 registerTab 的 disposer 被调用、native 面恢复；
 *   2) 服务再次到达 → 新 service 收到同名 descriptor，无重复注册；
 *   3) 入口 openPanel 读当前绑定（新 service），旧 service 不再被调用；
 *   4) 旧 scope 的清理（重复/迟到）不得误清新绑定；
 *   5) 同一 service 重复回调不重复注册。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'

const clientFile = fileURLToPath(new URL('../client.js', import.meta.url))
const BS_ID = 'dsh-progress-union:board'

function noop() {}

function requireStub(specifier) {
  if (specifier === 'react') {
    return {
      createElement: (...args) => ({ __el: args }),
      Fragment: 'fragment',
      useState: (value) => [value, noop],
      useEffect: noop,
      useMemo: (factory) => factory(),
      useCallback: (factory) => factory,
      useRef: (value) => ({ current: value }),
      Component: class {},
      memo: (component) => component,
      forwardRef: (component) => component,
      createContext: () => ({ Provider: 'provider' }),
    }
  }
  if (specifier === 'react-dom') return { render: noop, createRoot: () => ({ render: noop, unmount: noop }) }
  return { jsx: () => ({}), jsxs: () => ({}), Fragment: 'fragment' }
}

function materialize() {
  const definitions = []
  const storage = { getItem: () => null, setItem: noop, removeItem: noop }
  const window = {
    __ModuleLoader__: { load: (definition) => definitions.push(definition) },
    localStorage: storage,
    sessionStorage: storage,
    addEventListener: noop,
    removeEventListener: noop,
    matchMedia: () => ({ matches: false, addEventListener: noop, removeEventListener: noop }),
    location: { href: 'http://127.0.0.1/' },
    navigator: { language: 'zh-CN' },
  }
  const document = {
    createElement: () => ({ style: {}, setAttribute: noop, appendChild: noop, classList: { add: noop, remove: noop } }),
    createTextNode: () => ({}),
    head: { appendChild: noop, removeChild: noop },
    body: { appendChild: noop, removeChild: noop },
    documentElement: { dataset: {}, style: {} },
    addEventListener: noop,
    removeEventListener: noop,
    querySelector: () => null,
    querySelectorAll: () => [],
    getElementById: () => null,
  }
  const sandbox = {
    window,
    document,
    localStorage: storage,
    sessionStorage: storage,
    navigator: { language: 'zh-CN' },
    fetch: () => Promise.resolve({ ok: true, json: () => Promise.resolve({}) }),
    console: { ...console, info: noop, warn: noop, log: noop },
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    queueMicrotask,
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init && init.detail } },
    Event: class { constructor(type) { this.type = type } },
    crypto: { randomUUID: () => 'stub-uuid' },
  }
  sandbox.globalThis = sandbox
  sandbox.self = sandbox
  const context = vm.createContext(sandbox)
  vm.runInContext(fs.readFileSync(clientFile, 'utf8'), context, { filename: 'client.js' })
  return definitions
}

function boot() {
  const calls = {
    openTab: [],
    bsOpenTab: [],
    nativeRegister: [],
    nativeDispose: 0,
    nativeSlotDispose: 0,
    headerEntries: [],
    injects: [],
  }
  const ctx = {
    effect: (fn) => {
      const disposer = fn()
      return typeof disposer === 'function' ? disposer : noop
    },
    get: () => undefined,
    locale: { register: () => noop, bind: () => (key) => key },
    slots: {
      inject: (name, cb) => cb(),
      register: (opts) => {
        if (opts.name === 'conversation.session.header.utilities') calls.headerEntries.push(opts)
        if (opts.name === 'sidebar.right.pane.tab') return () => { calls.nativeSlotDispose += 1 }
        return noop
      },
    },
    sidebarRight: {
      openTab: (kind) => calls.openTab.push(kind),
      focus: noop,
      active: () => undefined,
      isExpanded: () => false,
      toggleExpanded: noop,
      close: noop,
    },
    sidebarRightTabs: {
      register: (definition) => {
        calls.nativeRegister.push(definition)
        return () => { calls.nativeDispose += 1 }
      },
    },
    sessions: { binding: () => undefined },
    inject: (deps, cb) => {
      if (Array.isArray(deps) && deps.includes('betterSidebar')) calls.injects.push(cb)
      return noop
    },
  }
  const exported = materialize()[0].factory(requireStub)
  exported.apply(ctx)
  const header = calls.headerEntries[0]
  assert.ok(header, '头部入口必须注册')
  assert.equal(calls.injects.length, 1, '必须通过 ctx.inject(["betterSidebar"]) 观测服务')

  /** 唤醒/重绑回调，返回本次 scope 的清理函数（Cordis 在依赖撤回时调用）。 */
  const arrive = (svc) => {
    const scope = {
      betterSidebar: svc,
      get: (name) => (name === 'betterSidebar' ? svc : undefined),
      effect: (fn) => {
        const disposer = fn()
        return typeof disposer === 'function' ? disposer : noop
      },
    }
    return calls.injects[0](scope)
  }
  return { calls, header, arrive }
}

function makeService() {
  const state = { registrations: [], disposed: [], openTab: [] }
  const svc = {
    registerTab(descriptor) {
      state.registrations.push(descriptor)
      return () => state.disposed.push(descriptor.id)
    },
    openTab(seed) { state.openTab.push(seed && seed.type) },
    closeTab: noop,
    getSnapshot: () => ({ state: { bottomOpen: false } }),
  }
  return { svc, state }
}

test('重绑：服务撤回释放旧注册并恢复 native；新服务到达重新注册且入口走新绑定', () => {
  const { calls, header, arrive } = boot()
  // 裸宿主：只落 native（type + body 两个座位）。
  assert.equal(calls.nativeRegister.length, 1, '裸宿主必须注册一条原生右栏类型')
  assert.equal(calls.nativeDispose, 0)

  const a = makeService()
  const cleanupA = arrive(a.svc)
  assert.equal(typeof cleanupA, 'function', 'inject 回调必须返回 cleanup，供服务撤回时调用')
  assert.equal(a.state.registrations.length, 1, 'svc1 必须收到一次 registerTab')
  assert.equal(a.state.registrations[0].id, BS_ID, '注册的页签 id 必须是 dsh-progress-union:board')
  assert.equal(calls.nativeDispose, 1, '交接给 bar 时必须释放 native 座位')
  assert.equal(calls.nativeSlotDispose, 1, 'native body 座位也必须释放')
  header.inject().togglePanel()
  assert.deepEqual(a.state.openTab, [BS_ID], 'bar 面上入口必须走当前 service.openTab')
  assert.deepEqual(calls.openTab, [], 'bar 面上不得再开宿主未注册的 native kind')

  // 服务撤回：旧 tab 被释放，native 面恢复。
  cleanupA()
  assert.deepEqual(a.state.disposed, [BS_ID], '服务撤回必须调用 svc1 的 registerTab disposer')
  assert.equal(calls.nativeRegister.length, 2, 'bar scope 清理后必须重新 seat native 类型')
  header.inject().togglePanel()
  assert.deepEqual(calls.openTab, ['progress-union'], '恢复 native 后入口必须回落宿主右栏')

  // 新服务到达：重新交接，svc2 收到同名 descriptor。
  const b = makeService()
  const cleanupB = arrive(b.svc)
  assert.equal(b.state.registrations.length, 1, 'svc2 必须收到 registerTab')
  assert.equal(b.state.registrations[0].id, BS_ID, 'svc2 的页签 id 必须一致')
  assert.equal(a.state.registrations.length, 1, '旧 service 不得被重复注册')
  assert.equal(calls.nativeDispose, 2, '第二次交接必须再次释放 native')
  header.inject().togglePanel()
  assert.deepEqual(b.state.openTab, [BS_ID], '入口必须路由到新绑定的 svc2')
  assert.deepEqual(a.state.openTab, [BS_ID], '旧 service 不得再收到 openTab')

  // 旧 scope 的迟到/重复清理不得误伤新绑定。
  cleanupA()
  assert.deepEqual(b.state.disposed, [], '旧 cleanup 不得释放 svc2 的注册')
  assert.equal(calls.nativeRegister.length, 2, '旧 cleanup 不得把 native 顶回来')
  cleanupB()
  assert.deepEqual(b.state.disposed, [BS_ID], 'svc2 撤回必须释放自己的注册')
})

test('同一 service 重复回调不重复注册；不同 service 直接替换时释放旧注册', () => {
  const { calls, header, arrive } = boot()
  const a = makeService()
  const first = arrive(a.svc)
  arrive(a.svc)
  assert.equal(a.state.registrations.length, 1, '同一 service 重复回调必须幂等，不能注册两次')

  // Cordis 正常会先清理旧 scope 再到新服务；这里模拟直接替换的边界。
  const b = makeService()
  arrive(b.svc)
  assert.deepEqual(a.state.disposed, [BS_ID], '替换 service 前必须释放旧 service 的注册')
  assert.equal(b.state.registrations.length, 1, '新 service 必须收到注册')
  // 旧 scope 的清理此时才迟到：不得清掉新绑定。
  first()
  assert.deepEqual(b.state.disposed, [], '迟到的旧 cleanup 不得释放新 service 注册')
  header.inject().togglePanel()
  assert.deepEqual(b.state.openTab, [BS_ID], '入口仍必须指向当前绑定')
  assert.equal(calls.nativeRegister.length, 1, '全程只 seat 过一次 native（直接替换未恢复 native）')
})

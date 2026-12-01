/**
 * 入口开关守卫（0.5.12）：快捷入口在板已经展开时必须能把它连同右栏一起收起来。
 *
 * 现场两轮：0.5.10 点头部图标「没反应」（只 openTab）；0.5.11 改成只折叠整栏，
 * 于是用户再展开右栏发现板还在——「收起」并没有真的关掉板。契约：
 *   - 右栏正停在本板页签 → close(KIND) 模拟点页签上的 ×，再 toggleExpanded()
 *     收起整栏；已自动折叠就不再翻回展开；不再 openTab；
 *   - 右栏展开但停在别的页签 → openTab()（把本板切到前台），不动展开态，不关别人；
 *   - better-sidebar 工作台停在本板 → closeTab(BS_TAB_ID)（软面，独立）；
 *   - 板没在眼前             → openTab()。
 * 判据全部是「问不出来就当没展开」，软面抛错不拖累宿主右栏那一路。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'

const clientFile = fileURLToPath(new URL('../client.js', import.meta.url))
const KIND = 'progress-union'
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
    console,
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

function boot(options = {}) {
  const calls = { openTab: [], toggleExpanded: 0, closeTab: [], close: [], headerEntries: [] }
  const betterSidebar = options.betterSidebar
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
        return noop
      },
    },
    sidebarRight: {
      openTab: (kind) => calls.openTab.push(kind),
      focus: noop,
      active: () => options.active,
      isExpanded: () => options.expanded === true,
      toggleExpanded: () => { calls.toggleExpanded += 1 },
      close: (kind) => calls.close.push(kind),
    },
    sidebarRightTabs: { register: () => noop },
    sessions: { binding: () => undefined },
    inject: (deps, cb) => {
      if (Array.isArray(deps) && deps.includes('betterSidebar') && betterSidebar) {
        cb({ betterSidebar, effect: (fn) => fn() })
      }
      return noop
    },
  }
  const exported = materialize()[0].factory(requireStub)
  exported.apply(ctx)
  const header = calls.headerEntries[0]
  assert.ok(header, '头部入口必须注册')
  return { calls, header }
}

test('头部入口注入开关本身，而不是只会打开的 openTab', () => {
  const { header } = boot({})
  const injected = header.inject()
  assert.equal(typeof injected.togglePanel, 'function', '头部入口必须拿到 togglePanel')
  assert.equal(typeof injected.openPanel, 'function', '保留 openPanel 作为兜底')
})

test('板已在右栏展开：先模拟点掉页签上的 ×，再收起整栏，不再重复 openTab', () => {
  const { calls, header } = boot({ expanded: true, active: { id: 'tab3', kind: KIND } })
  header.inject().togglePanel()
  assert.deepEqual(calls.close, ['tab3'], '必须像点 × 一样按真实 tabId 把本板页签关掉（否则下次展开又看见它）')
  assert.equal(calls.toggleExpanded, 1, '收起整栏')
  assert.deepEqual(calls.openTab, [], '可见时不得再开一次')
})

test('板是活动页签但右栏已折叠：入口只关页签，不反手展开整栏', () => {
  const { calls, header } = boot({ expanded: false, active: { id: 'tab4', kind: KIND } })
  header.inject().togglePanel()
  assert.deepEqual(calls.close, ['tab4'], '板还在页签里就要关掉')
  assert.equal(calls.toggleExpanded, 0, '已折叠时不得再 toggle（会翻回展开）')
  assert.deepEqual(calls.openTab, [], '不得再开一次')
})

test('回归锁：close 永远拿不到注册 kind —— 宿主只认 mint 出来的 tabId', () => {
  for (const active of [{ id: 'tab3', kind: KIND }, { id: 'tab9', kind: KIND }]) {
    const { calls, header } = boot({ expanded: true, active })
    header.inject().togglePanel()
    assert.equal(calls.close.includes(KIND), false, '0.5.11/0.5.12 的 no-op：传 kind 等于没关')
    assert.deepEqual(calls.close, [active.id], '必须原样传 active().id')
  }
})

test('拿不到真实 tabId：宁可不关页签，也不拿 kind/undefined 顶上去', () => {
  for (const active of [{ kind: KIND }, { id: '', kind: KIND }, { id: 3, kind: KIND }]) {
    const { calls, header } = boot({ expanded: true, active })
    header.inject().togglePanel()
    assert.deepEqual(calls.close, [], '没有可用 tabId 时不得调用 close')
    assert.equal(calls.toggleExpanded, 1, '折叠这一步照做')
  }
})

test('右栏停在别的页签：入口把本板切到前台，不动展开态', () => {
  const { calls, header } = boot({ expanded: true, active: { id: 'files', kind: 'files' } })
  header.inject().togglePanel()
  assert.deepEqual(calls.openTab, [KIND])
  assert.deepEqual(calls.close, [], '别的页签展开时不得关掉本板页签')
  assert.equal(calls.toggleExpanded, 0, '别的页签展开时不得整栏收起')
})

test('右栏收起时：入口打开本板', () => {
  const { calls, header } = boot({ expanded: false, active: undefined })
  header.inject().togglePanel()
  assert.deepEqual(calls.openTab, [KIND])
})

test('better-sidebar 工作台停在本板：入口收起那一面（软依赖，不误伤右栏）', () => {
  const betterSidebar = {
    registerTab: () => noop,
    getSnapshot: () => ({
      state: { bottomOpen: true, bottomSplits: { kind: 'leaf', tabs: [{ id: BS_ID }], active: BS_ID } },
    }),
    closeTab: (id) => { closeCalls.push(id) },
  }
  const closeCalls = []
  const { calls, header } = boot({ expanded: true, active: { id: 'files', kind: 'files' }, betterSidebar })
  header.inject().togglePanel()
  assert.deepEqual(closeCalls, [BS_ID], '工作台上的本板必须被关掉')
  assert.deepEqual(calls.close, [], '不得顺手关掉宿主右栏的页签')
  assert.equal(calls.toggleExpanded, 0, '不得顺手收起宿主右栏')
  assert.deepEqual(calls.openTab, [], '收起后不得再开一次')
})

test('better-sidebar 工作台收起/停在别的页签：入口回到宿主右栏那一路', () => {
  for (const state of [
    { bottomOpen: false, bottomSplits: { kind: 'leaf', tabs: [{ id: BS_ID }], active: BS_ID } },
    { bottomOpen: true, bottomSplits: { kind: 'leaf', tabs: [{ id: 'editor:a.js' }], active: 'editor:a.js' } },
  ]) {
    const closeCalls = []
    const betterSidebar = { registerTab: () => noop, getSnapshot: () => ({ state }), closeTab: (id) => closeCalls.push(id) }
    const { calls, header } = boot({ expanded: false, betterSidebar })
    header.inject().togglePanel()
    assert.deepEqual(closeCalls, [], '不该关别的东西')
    assert.deepEqual(calls.openTab, [KIND], '仍要能打开宿主右栏的本板')
  }
})

test('better-sidebar 半面抛错：入口不哑，回落到宿主右栏', () => {
  const betterSidebar = {
    registerTab: () => noop,
    getSnapshot: () => { throw new Error('boom') },
    closeTab: () => { throw new Error('boom') },
  }
  const { calls, header } = boot({ expanded: false, betterSidebar })
  header.inject().togglePanel()
  assert.deepEqual(calls.openTab, [KIND])
})

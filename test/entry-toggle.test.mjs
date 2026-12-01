/**
 * 入口开关守卫（0.5.11）：快捷入口在板已经展开时必须能把它收起来。
 *
 * 现场：0.5.10 把板收敛到右侧边栏后，头部图标仍然只调 openTab——板明明在
 * 眼前，点它只是重新聚焦，看上去「点了没反应」。契约：
 *   - 右栏展开且正停在本板页签 → toggleExpanded()（收起），不再 openTab；
 *   - 右栏展开但停在别的页签   → openTab()（把本板切到前台），不动展开态；
 *   - better-sidebar 工作台停在本板 → closeTab(BS_TAB_ID)（软面，独立）；
 *   - 板没在眼前               → openTab()。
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
  const calls = { openTab: [], toggleExpanded: 0, closeTab: [], headerEntries: [] }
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

test('板已在右栏展开：入口收起，不再重复 openTab', () => {
  const { calls, header } = boot({ expanded: true, active: { id: 'dsh-progress-union', kind: KIND } })
  header.inject().togglePanel()
  assert.equal(calls.toggleExpanded, 1, '可见时必须收起')
  assert.deepEqual(calls.openTab, [], '可见时不得再开一次')
})

test('右栏停在别的页签：入口把本板切到前台，不动展开态', () => {
  const { calls, header } = boot({ expanded: true, active: { id: 'files', kind: 'files' } })
  header.inject().togglePanel()
  assert.deepEqual(calls.openTab, [KIND])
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

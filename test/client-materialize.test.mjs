/**
 * 物化守卫：client.js 必须「加载即可执行」。
 *
 * 宿主浏览器半是 factory-form CJS：materialization（factory(require)）阶段任何顶层
 * 抛错都会让整块客户区消失——头部图标、输入框迷你条、右栏页签、better-sidebar 页签
 * 全部不出现，而宿主半（index.js）照常工作，现场只剩「入口没了」。
 *
 * 真实事故（0.5.8）：第 16 行 `const PROGRESS_EVENT = 'progress-union:changed'` 漏分号，
 * 紧随其后的 star IIFE 以 `(function () {` 开头，被 ASI 拼成对字符串的调用：
 *   TypeError: "progress-union:changed" is not a function
 * 本测试用同一套最小 stub 在 vm 里真的物化一次，锁死这条路径。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'

const clientFile = fileURLToPath(new URL('../client.js', import.meta.url))

function noop() {}

function materialize() {
  const definitions = []
  const storage = { getItem: () => null, setItem: noop, removeItem: noop }
  const React = {
    createElement: (...args) => ({ __el: args }),
    Fragment: 'fragment',
    useState: (value) => [value, noop],
    useEffect: noop,
    useMemo: (factory) => factory(),
    useCallback: (factory) => factory,
    useRef: (value) => ({ current: value }),
    Component: class { constructor(props) { this.props = props; this.state = {} } setState() {} },
    memo: (component) => component,
    forwardRef: (component) => component,
    createContext: () => ({ Provider: 'provider', Consumer: 'consumer' }),
  }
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

test('物化守卫：client.js 脚本执行后注册了唯一 factory', () => {
  const definitions = materialize()
  assert.equal(definitions.length, 1)
  assert.equal(definitions[0].id, 'dsh-progress-union')
  assert.equal(typeof definitions[0].factory, 'function')
})

test('物化守卫：factory(require) 不抛错，导出 apply 与 inject', () => {
  const definitions = materialize()
  const exported = definitions[0].factory(requireStub)
  assert.equal(typeof exported, 'object')
  assert.equal(typeof exported.apply, 'function')
  assert.ok(Array.isArray(exported.inject))
  assert.ok(exported.inject.includes('slots'))
  assert.ok(exported.inject.includes('locale'))
})

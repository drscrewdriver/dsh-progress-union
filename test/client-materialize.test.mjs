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
import { readClientSource } from './lib/client-source.mjs'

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

/**
 * v0.12.0（R6）：provider/model 两级选择器必须是**一份**实现，三处共用。
 * 回退成监控卡两个 textInput（或让三处各留一份 option 构造 / 换家逻辑）时必红。
 * 行为断言在 test/settings.test.mjs（真挂载设置卡点下拉）。
 */
test('R6 契约：ProviderModelPicker 存在，且 option/换家口径三处共用', () => {
  // 形态断言读真源投影（产物会改名/换引号，锁产物等于锁死打包格式）。
  const src = readClientSource()
  assert.match(src, /function ProviderModelPicker\(props\)/, '抽出的公共选择器必须在（client.js 内 h(...) 写法）')
  assert.match(src, /'data-dsu-picker': 'provider'/, 'provider 级要有可断言的标记')
  assert.match(src, /'data-dsu-picker': 'model'/, 'model 级要有可断言的标记')
  assert.ok((src.match(/pickerOptions\(/g) || []).length >= 4, 'option 构造必须三处共用（定义 + 3 个消费者）')
  assert.ok((src.match(/pickerModelFor\(/g) || []).length >= 3, '换 provider 带 model 必须三处共用')
  assert.ok((src.match(/pickerModelsOf\(/g) || []).length >= 4, '模型清单可用性判断必须共用')
  assert.ok(!/const optionSet = \(list, current, unlistedLabel\)/.test(src), '旧的局部 option 构造必须删掉，不能留第二份实现')
  assert.match(src, /h\(ProviderModelPicker, \{/, '监控卡的 registered 模式必须用公共 picker')
  assert.match(src, /textInput\('assistant', 'model', '', 'qwen2\.5-3b'\)/, 'direct 模式保持手输（目录与它无关）')
  assert.match(src, /t\('setAssistantCatalogDown'\)/, '目录不可用要在行内明说降级，不静默')
  // 监控卡与路由链同一个目录源；不得为此新开端点。
  assert.equal((src.match(/fetch\(`\$\{API\}\/ops\/catalog`/g) || []).length >= 2, true, '监控卡也要从 /ops/catalog 拉目录（与链编辑器同源）')
})

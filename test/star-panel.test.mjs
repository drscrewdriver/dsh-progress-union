// star 面板内联实现的行为契约测试（v1→v2→v3 阶梯，_tools/star-row 计划）。
// 无 jsdom：手写最小 DOM，从 client.js 抽出 __STAR_INLINE 块直接执行，按当前 STAR_GEN 断言。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readClientSource } from './lib/client-source.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
// 0.22.0 起真源在 src/client/star.ts（client.js 是 esbuild 产物，会重排/改名）。
// 本套测试抽 __STAR_INLINE 块直接执行，故读真源投影，与 client.js 语义一致。
const src = readClientSource()
const begin = src.indexOf('/* __STAR_INLINE_BEGIN__')
const endMark = src.indexOf('/* __STAR_INLINE_END__')
assert.ok(begin >= 0 && endMark > begin, 'client.js 应含内联 star 面板块')
const end = src.indexOf('*/', endMark) + 2 // 含收尾注释，避免残留未闭合 /*
const block = src.slice(begin, end)
const GEN = (block.match(/var STAR_GEN = "([^"]*)";/) || [])[1]
const NS = (block.match(/var STAR_NS = "([^"]*)";/) || [])[1]
assert.ok(['v1', 'v2', 'v3', 'v4'].includes(GEN), 'STAR_GEN 合法: ' + GEN)
assert.equal(NS, 'progress-union', 'STAR_NS 固定为 im-union')

// ── 最小 DOM ──
class El {
  constructor(tag) {
    this.tagName = tag; this.children = []; this.parentNode = null
    this.className = ''; this.textContent = ''; this.attrs = {}; this.dataset = {}
    this._listeners = {}; this.style = {}; this.type = ''; this.title = ''
  }
  get firstChild() { return this.children[0] || null }
  appendChild(c) { c.parentNode = this; this.children.push(c); return c }
  removeChild(c) { this.children = this.children.filter((x) => x !== c); c.parentNode = null; return c }
  replaceChild(nu, old) {
    const i = this.children.indexOf(old); if (i < 0) throw new Error('replaceChild: 非子节点')
    old.parentNode = null; nu.parentNode = this; this.children[i] = nu; return old
  }
  setAttribute(k, v) { this.attrs[k] = v }
  getAttribute(k) { return this.attrs[k] }
  addEventListener(ev, fn) { (this._listeners[ev] = this._listeners[ev] || []).push(fn) }
  dispatch(ev) { for (const fn of this._listeners[ev] || []) fn({ preventDefault() {}, stopPropagation() {} }) }
  set href(v) { this.attrs.href = v } get href() { return this.attrs.href }
  set target(v) { this.attrs.target = v } get target() { return this.attrs.target }
  set rel(v) { this.attrs.rel = v } get rel() { return this.attrs.rel }
  // 锚点点击 = 打开仓库页（测试里只记一笔，真正跳转由浏览器负责）
  click() { this.dispatch('click'); this._clicked = true }
}
function makeEnv(lang) {
  const store = {}
  const head = new El('head'); const documentElement = { lang: lang || 'zh' }
  const ids = {}
  const document = {
    documentElement,
    head: { appendChild(c) { if (c.attrs && c.attrs.id) ids[c.attrs.id] = c; head.children.push(c) } },
    createElement(t) { return new El(t) },
    createElementNS(_ns, t) { return new El(t) },
    getElementById(id) { return ids[id] || null },
  }
  const localStorage = {
    getItem(k) { return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null },
    setItem(k, v) { store[k] = String(v) },
    removeItem(k) { delete store[k] },
    _store: store,
  }
  return { window: {}, document, localStorage }
}
function runPanel(lang, seedStore) {
  const env = makeEnv(lang)
  if (seedStore) Object.assign(env.localStorage._store, seedStore)
  const fn = new Function('window', 'document', 'localStorage', block + '\nreturn window.__StarPanel;')
  const panel = fn(env.window, env.document, env.localStorage)
  return { panel, env, mount: panel.mount(env.document) }
}
function find(el, pred, out = []) {
  for (const c of el.children || []) { if (pred(c)) out.push(c); find(c, pred, out) }
  return out
}
const K1 = 'dsh.star.progress-union.dismissed'
const K2 = 'dsh.star.progress-union.v2.dismissed'
const K3 = 'dsh.star.progress-union.v3.supported'
const K4 = 'dsh.star.progress-union.v4.supported'

test('star 面板：渲染出 GitHub 仓库链接（各代通用）', () => {
  const { mount } = runPanel('zh')
  const links = find(mount, (e) => e.tagName === 'a' && /github\.com/.test(e.href || ''))
  assert.ok(links.length >= 1, '至少一个仓库链接')
})

test('star 面板：10 语文案随 documentElement.lang 自选', () => {
  const zh = find(runPanel('zh').mount, (e) => e.textContent && e.textContent.length > 1)
  const en = find(runPanel('en').mount, (e) => e.textContent && e.textContent.length > 1)
  const t = (arr) => arr.map((e) => e.textContent).join('|')
  assert.notEqual(t(zh), t(en), 'zh 与 en 文案不同')
})

if (GEN === 'v1') {
  test('v1：★ CTA 只跳转不写键；× 才写 dismissed 并收起话术', () => {
    const { mount, env } = runPanel('zh')
    assert.equal(mount.className, 'dsh-star-row-s', 'v1 S 档行')
    const cta = find(mount, (e) => e.className === 'dsh-star-cta')[0]
    const hide = find(mount, (e) => e.className === 'dsh-star-hide')[0]
    assert.ok(cta && hide, 'v1 应有 ★ 与 × 两个按钮')
    cta.click()
    assert.equal(env.localStorage.getItem(K1), null, '点 ★ 不写 dismissed')
    hide.dispatch('click')
    assert.equal(env.localStorage.getItem(K1), '1', '点 × 写 dismissed')
    assert.ok(mount.parentNode === null || mount.className !== 'dsh-star-row-s', '× 后行被替换')
  })
  test('v1：已 dismissed → 只留中性链接行，无按钮', () => {
    const { mount } = runPanel('zh', { [K1]: '1' })
    assert.equal(find(mount, (e) => e.className === 'dsh-star-cta').length, 0, 'dismissed 后无 ★')
    assert.equal(find(mount, (e) => e.className === 'dsh-star-hide').length, 0, 'dismissed 后无 ×')
  })
}

if (GEN === 'v2') {
  test('v2：纯链接一行页脚，无按钮；点 ⭐ 或 💬 即写 v2.dismissed 收敛', () => {
    const { mount, env } = runPanel('zh')
    assert.equal(mount.className, 'dsh-star-foot', 'v2 页脚行')
    assert.equal(find(mount, (e) => e.tagName === 'button').length, 0, 'v2 无按钮')
    const stars = find(mount, (e) => e.tagName === 'a' && (e.textContent || '').includes('⭐'))
    assert.ok(stars.length === 1, 'v2 一个 ⭐ 链接')
    stars[0].click()
    assert.equal(env.localStorage.getItem(K2), '1', '点 ⭐ 写 v2.dismissed')
  })
  test('v2：加载即清 v1 键、不迁值', () => {
    const { env } = runPanel('zh', { [K1]: '1' })
    assert.equal(env.localStorage.getItem(K1), null, 'v1 键被清掉')
  })
}

if (GEN === 'v3') {
  test('v3：两行页脚；⭐/💬 只跳转不收敛，只有「我已支持」写 v3.supported', () => {
    const { mount, env } = runPanel('zh')
    assert.equal(mount.className, 'dsh-star-foot', 'v3 页脚')
    const btns = find(mount, (e) => e.className === 'dsh-star-support')
    assert.equal(btns.length, 1, 'v3 一个「我已支持」按钮')
    const star = find(mount, (e) => e.tagName === 'a' && (e.textContent || '').includes('⭐'))[0]
    star.click()
    assert.equal(env.localStorage.getItem(K3), null, '点 ⭐ 不写 supported')
    btns[0].dispatch('click')
    assert.equal(env.localStorage.getItem(K3), '1', '按「我已支持」写 supported')
  })
  test('v3：加载即清 v1/v2 旧键、不迁值', () => {
    const { env } = runPanel('zh', { [K1]: '1', [K2]: '1' })
    assert.equal(env.localStorage.getItem(K1), null, 'v1 键清')
    assert.equal(env.localStorage.getItem(K2), null, 'v2 键清')
  })
  test('v3：已 supported → 收敛态（仓库地址 + 💬 issue），无「我已支持」按钮', () => {
    const { mount } = runPanel('zh', { [K3]: '1' })
    assert.equal(mount.className, 'dsh-star-foot-collapsed', 'v3 收敛态')
    assert.equal(find(mount, (e) => e.className === 'dsh-star-support').length, 0, '收敛后无按钮')
  })
}

if (GEN === 'v4') {
  test('v4：三动作统一描边胶囊 dsh-star-btn；⭐/💬 只跳转不收敛，只有「我已支持」写 v4.supported', () => {
    const { mount, env } = runPanel('zh')
    assert.equal(mount.className, 'dsh-star-foot', 'v4 页脚')
    const isBtn = (e) => (e.className || '').split(' ').includes('dsh-star-btn')
    const caps = find(mount, isBtn)
    assert.equal(caps.length, 3, 'v4 三个动作都是胶囊：⭐ / 我已支持 / 💬')
    const sup = find(mount, (e) => e.className === 'dsh-star-btn dsh-star-support')
    assert.equal(sup.length, 1, 'v4 一个「我已支持」胶囊按钮')
    const star = find(mount, (e) => e.tagName === 'a' && (e.textContent || '').includes('⭐'))[0]
    assert.ok(isBtn(star), '⭐ 是胶囊链接')
    star.click()
    assert.equal(env.localStorage.getItem(K4), null, '点 ⭐ 不写 supported')
    sup[0].dispatch('click')
    assert.equal(env.localStorage.getItem(K4), '1', '按「我已支持」写 v4.supported')
  })
  test('v4：加载即清 v3/v2/v1 三旧键、不迁值', () => {
    const { env } = runPanel('zh', { [K1]: '1', [K2]: '1', [K3]: '1' })
    assert.equal(env.localStorage.getItem(K1), null, 'v1 键清')
    assert.equal(env.localStorage.getItem(K2), null, 'v2 键清')
    assert.equal(env.localStorage.getItem(K3), null, 'v3 键清')
  })
  test('v4：已 supported → 收敛态（仓库地址 + 💬），无「我已支持」按钮', () => {
    const { mount } = runPanel('zh', { [K4]: '1' })
    assert.equal(mount.className, 'dsh-star-foot-collapsed', 'v4 收敛态')
    assert.equal(find(mount, (e) => e.className === 'dsh-star-btn dsh-star-support').length, 0, '收敛后无按钮')
  })
  // task_4：收敛键共用（progress-union-settings-star-and-ladder）。设置页与右侧面板挂的是
  // 同一份 __StarPanel，所以这里钉住「同一 localStorage 键 → 收敛态只留仓库链接 + 💬」。
  // 红绿：把块内 K_V4 的键名改成 ...v4.supportedX，下列用例即红。
  test('v4：收敛态只留仓库链接 + 💬 胶囊，无 ⭐、无问句（设置页与右侧面板共用同一收敛键）', () => {
    const { mount } = runPanel('zh', { [K4]: '1' })
    const text = (function walk(el) {
      let out = el.textContent || ''
      for (const c of el.children || []) out += '|' + walk(c)
      return out
    })(mount)
    assert.equal(mount.className, 'dsh-star-foot-collapsed', 'v4 收敛态')
    assert.ok(find(mount, (e) => e.tagName === 'a' && /github\.com/.test(e.href || '')).length >= 1, '收敛态仍有仓库链接')
    assert.equal(find(mount, (e) => (e.textContent || '').includes('💬')).length, 1, '收敛态保留唯一 💬 胶囊')
    assert.ok(!text.includes('⭐'), '收敛态不得再有 ⭐：' + text)
    assert.doesNotMatch(text, /[?？]/, '收敛态不得再有问句：' + text)
    assert.equal(find(mount, (e) => e.className === 'dsh-star-ask').length, 0, '收敛态不得再有问题话术')
  })
}

// task_4：单一实现守卫 —— 设置卡（两座位）与右侧面板必须挂同一份 inline star 块，
// 不允许另写一套 star 实现 / 另起一个收敛键。
test('收敛键单一实现：client.js 只有一份 inline star 块，设置卡与右侧面板都挂 window.__StarPanel', () => {
  assert.equal((src.match(/__STAR_INLINE_BEGIN__/g) || []).length, 1, '只允许一份内联 star 实现')
  assert.equal((src.match(/function lsGet\(k\)/g) || []).length, 1, '键读取只允许一份 lsGet 实现')
  assert.equal((src.match(/function lsSet\(k\)/g) || []).length, 1, '键写入只允许一份 lsSet 实现')
  assert.equal((src.match(/key: 'dsh-star-settings'[\s\S]{0,240}?window\.__StarPanel\.mount\(\)/g) || []).length, 1, '设置卡挂载点复用 window.__StarPanel.mount()')
  assert.equal((src.match(/key: 'dsh-star-panel'[\s\S]{0,240}?window\.__StarPanel\.mount\(\)/g) || []).length, 1, '右侧面板挂载点同样复用 __StarPanel.mount()')
})


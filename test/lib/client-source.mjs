/**
 * client 源码投影：给「源码形态」类断言用的**单串视图**。
 *
 * 0.22.0 起 client.js 是 `src/client/**` 的 esbuild 产物：真源拆成 11 个模块，
 * bundle 会把短标识符改名、`class` 变 `var`、并注入一堆 helper。形态类断言
 * （「这个按钮有没有接线」「这个类名有没有样式」）不能对着产物写，否则锁死的是
 * 打包器的输出格式。
 *
 * 这里把真源按原 client.js 的面顺序**原样**拼回一个字符串（不经编译器，故引号、
 * 缩进、注释、字面量与迁移前逐字一致），只抹掉两处 ESM 痕迹：
 *  · 去掉 import 行（原文件是单闭包，本来就没有）；
 *  · 去掉声明前的 export（否则测试里 `new Function(切片)` 会撞 Unexpected token 'export'）。
 * 外壳取自 scripts/bundle-client.mjs 的 banner/footer（宿主契约的唯一出处），
 * 再补回 factory 内的 4 空格缩进 —— 迁移前那些行内缩进断言照旧成立。
 *
 * 行为断言（物化、真挂载）仍读 client.js 产物，不经此文件。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const CLIENT_DIR = path.join(ROOT, 'src', 'client')

/** 与迁移前 client.js 同一顺序（面 → 模块），拼接结果读起来仍像一份文件。 */
const ORDER = ['core.ts', 'star.ts', 'locales.ts', 'styles.ts', 'items.ts', 'ops.ts', 'dock.ts', 'panel.ts', 'settings.ts', 'settings-panel.ts', 'index.ts']

function bannerAndFooter() {
  const text = fs.readFileSync(path.join(ROOT, 'scripts', 'bundle-client.mjs'), 'utf8')
  const grab = (name) => {
    const m = text.match(new RegExp(`const ${name} = \`([\\s\\S]*?)\``))
    if (!m) throw new Error(`bundle-client.mjs: 找不到 ${name}`)
    return m[1]
  }
  return { banner: grab('BANNER'), footer: grab('FOOTER') }
}

export function readClientSource() {
  const { banner, footer } = bannerAndFooter()
  const parts = [banner]
  for (const file of ORDER) {
    const body = fs
      .readFileSync(path.join(CLIENT_DIR, file), 'utf8')
      .split('\n')
      .filter((l) => !/^\s*import\s/.test(l))
      .join('\n')
      .replace(/^(\s*)export\s+(?=(?:async\s+)?(?:function|const|let|var|class)\s)/gm, '$1')
      .replace(/^\s*export\s+default\s+registration\s*$/m, '')
    const indented = body
      .split('\n')
      .map((l) => (l.trim() === '' ? '' : `    ${l}`))
      .join('\n')
    parts.push(indented)
  }
  parts.push(footer)
  return parts.join('\n')
}

export const CLIENT_DIR_PATH = CLIENT_DIR
export const REPO_ROOT = ROOT

/**
 * 测试用客户端模块加载器。
 *
 * client.js 是整包产物，只导出 default registration；src/client/** 里各模块的纯函数
 * 与组件面无法从产物侧直接断言，而对源码做正则断言锁的是文本、不是行为。这里用
 * repo 自己的 esbuild（scripts/bundle-client.mjs 同引擎）把单个真源模块打成自包含
 * ESM（React 以 test/fixtures/react-stub.mjs 桩掉），经 data: URL import 后可直接调用。
 */
import esbuild from 'esbuild'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const REACT_STUB = path.join(ROOT, 'test', 'fixtures', 'react-stub.mjs')

export function bundleClientModule(entry) {
  const result = esbuild.buildSync({
    entryPoints: [path.join(ROOT, entry)],
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    write: false,
    jsx: 'automatic',
    alias: { react: REACT_STUB, 'react/jsx-runtime': REACT_STUB },
  })
  return result.outputFiles[0].text
}

export function loadClientModule(entry) {
  const code = bundleClientModule(entry)
  return import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'))
}

/**
 * 从一段临时入口源码打包：给「两个模块必须同处一个 bundle 实例」的用例用
 * （例如 settings-panel 组件与 settings.ts 里的 configForms 句柄）。
 */
export function loadClientSource(source) {
  const result = esbuild.buildSync({
    stdin: { contents: source, resolveDir: ROOT, sourcefile: 'entry.ts', loader: 'ts' },
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    write: false,
    jsx: 'automatic',
    alias: { react: REACT_STUB, 'react/jsx-runtime': REACT_STUB },
  })
  return import('data:text/javascript;base64,' + Buffer.from(result.outputFiles[0].text).toString('base64'))
}

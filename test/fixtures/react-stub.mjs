/**
 * 测试用 React 桩：给 src/client/** 的纯函数/渲染用例提供最小 hooks 面。
 * 不参与产物打包（只由 test/lib/client-module.mjs 以 esbuild alias 注入）。
 *
 * useState 会调用函数式初值，让「没有 config scope」这条分支真的被渲染到。
 */
export const useState = (initial) => [typeof initial === 'function' ? initial() : initial, () => {}]
export const useEffect = () => {}
export const useLayoutEffect = () => {}
export const useMemo = (factory) => factory()
export const useCallback = (factory) => factory
export const useRef = (value) => ({ current: value })
export const useContext = () => ({})
export const createElement = (type, props, ...children) => ({ type, props, children })
export const Fragment = 'fragment'
export const memo = (component) => component
export const forwardRef = (component) => component
export const createContext = () => ({ Provider: 'provider', Consumer: 'consumer', isContext: true })
export class Component {
  constructor(props) { this.props = props; this.state = {} }
  setState() {}
}
export default { createElement, useState, useEffect, useLayoutEffect, useMemo, useCallback, useRef, useContext, Fragment, memo, forwardRef, createContext, Component }

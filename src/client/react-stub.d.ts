/*
 * 迁移期 React 类型桩（只影响 `tsconfig.client.json` 的类型检查，不影响产物）。
 *
 * 为什么需要：客户端半边是 0.22.0 从 4640 行手写 JS 拆过来的，各处 props 直接吃宿主
 * 下发的快照对象（snapshot.goal / ops / todo …），迁移版纪律是**零逻辑改动**，不给
 * 每个属性补类型。若让 tsc 用真 @types/react 推 h(...) 的 props，会立刻在
 * 「宿主数据形状没声明」上炸出几十条 TS2339/TS2353 —— 那是类型债，不是本次的改动。
 *
 * 故迁移期把 'react' 映射到这里：React 一律 any。0.26.0 收口时把宿主数据形状
 * 声明进 src/client/types.ts，再删掉这份桩与 tsconfig 的 paths 映射（task_14.5）。
 */
declare const React: any
export default React
export const useState: any
export const useEffect: any
export const useMemo: any
export const useCallback: any
export const useRef: any
export const useLayoutEffect: any
export const Fragment: any
export const Component: any
export const createElement: any

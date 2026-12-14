/*
 * 迁移期全局声明（只服务 `tsconfig.client.json` 的类型检查，不产出代码）。
 *
 * 宿主在自己的 window 上挂扩展点（星标面板的 `__StarPanel`）。0.22.0 的纪律是
 * **零逻辑改动**，故这里只做声明，不改调用点；0.26.0 收口时随 shapes 一起收敛。
 */
declare global {
  interface Window {
    __StarPanel?: any
    __ModuleLoader__?: any
  }
}

export {}

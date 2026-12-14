# @bdd-source: src/host/runtime-pure.ts
# @bdd-anchor: ANCHOR_ROUTE
# @bdd-anchor: SNAPSHOT_ROUTE
# @bdd-anchor: UNIT_NAME
# @bdd-anchor: STALE_MS
# @bdd-anchor: ASSISTANT_TIMEOUT_LOCAL_MS
# @bdd-anchor: ASSISTANT_TIMEOUT_REMOTE_MS
# @bdd-hash: aab6d1d99755

Feature: host/runtime-pure
  作为本仓维护者
  我需要 src/host/runtime-pure.ts 的对外行为被规格化描述
  以便版本切片发布时复核该文件的外部契约是否被无意破坏

  Scenario: 【现状】host/runtime-pure 的导出面与锚点一致
    Given 源码文件 "src/host/runtime-pure.ts" 存在于当前工作树
    And 其导出面包含 `ANCHOR_ROUTE`、`SNAPSHOT_ROUTE`、`UNIT_NAME`、`STALE_MS`、`ASSISTANT_TIMEOUT_LOCAL_MS`、`ASSISTANT_TIMEOUT_REMOTE_MS`
    When 运行本仓门禁测试（含 bdd-anchors 核对）
    Then 镜像 bdd/host/runtime-pure.feature 的锚点与源码导出一一对应

  Scenario: 【现状】host/runtime-pure 的外部契约未被无意破坏
    Given 镜像指纹对应源码内容（STAR_VERSION 字面量归一化后计算）
    When 该文件所属版本切片发布
    Then 镜像随同一 commit 进入发布物，且 bdd-anchors 门禁保持全绿

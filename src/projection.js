/**
 * `tokenSpeed` 投影单元的定义：把折叠逻辑、校验与客户端视图装成注册表要的形状。
 *
 * 只做装配，不含业务规则——规则在 `fold.js`，形状在 `schema.js`。
 *
 * @module dsh-tokenspeed-a/projection
 */

import { buildView, fold, initialState, resolveOptions } from './fold.js'
import { stateSchema, viewSchema } from './schema.js'

/** 投影键：客户端用 `useProjection('tokenSpeed')` 读它。 */
export const PROJECTION_KEY = 'tokenSpeed'

/**
 * 持久缓存版本。字段或折叠语义变化时必须 +1，否则旧检查点会被当作有效前缀。
 *
 * v2：换轮不再清空历史，改为流水式 `entries`（步骤记录 + 轮合计行）。
 * v3：历史保留上限 120 → 200，窗口发布逻辑变化；强制整段重放以补齐旧检查点里
 *     已被裁剪掉的历史（一次性成本，日志量级下就是几毫秒）。
 * v4：步骤与轮合计拆成两条独立流水（`steps` / `turns`），各自有上限；旧检查点的
 *     `entries` 流水作废并整段重放，重放后能保留的步骤与轮数都比旧版多。
 * v5：步骤/轮记录加入模型用时 `modelMs` 与工具调用用时 `toolMs`（与内置
 *     `sessionStats` 同口径）；旧检查点整段重放补齐这两个字段。
 */
export const STATE_VERSION = 5

/**
 * 造一个投影定义。
 * @param {{maxSteps?: unknown, maxTurns?: unknown, maxEntries?: unknown, maxTurnSteps?: unknown, recentLimit?: unknown, turnHistoryLimit?: unknown}} [config] 插件行配置。
 * @returns {object} 供 `ctx.sessionProjections.register()` 使用的定义。
 */
export function createTokenSpeedProjection(config = {}) {
  const options = resolveOptions(config)
  return {
    key: PROJECTION_KEY,
    stateVersion: STATE_VERSION,
    stateSchema,
    // 空日志的初值；`init` 的 header / inheritedEventCount 参数对本单元无意义。
    init: () => initialState(),
    apply: (state, event) => fold(state, event, options),
    wire: {
      viewSchema,
      view: state => buildView(state, options),
      // 不把本单元的整值塞进会话列表的 summary 块：只有正在跟随的会话需要它。
      summary: false,
    },
  }
}

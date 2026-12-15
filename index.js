/**
 * dsh-tokenspeed-a — 宿主半侧。
 *
 * 只做一件事：把 `tokenSpeed` 投影单元注册进会话投影注册表。
 *
 * 为什么是投影而不是流拦截
 * ------------------------
 * 输出速度的分子（token 数）只有厂商在请求结束时上报的 usage 才有，而这份 usage
 * 随 `assistant/message` 一起落盘；分母（解码耗时）来自同一条事件里带时间戳的
 * 流。于是"每路会话（含 sub agent）在后台同时统计单步与单轮"这件事，可以由注册表
 * 对**已提交事件**做 O(1) 折叠完成：
 *
 *   - 不需要 `llm/stream` 钩子（热路径零开销，不碰每个 chunk）；
 *   - 不需要定时器或轮询（没有后台 timer，空闲即零成本）；
 *   - sub agent 是独立会话，各自一份单元，天然"每路单路统计"；
 *   - 状态是体积有上限的普通 JSON，随 projection cache 增量检查点，冷启动只重放尾部。
 *
 * 代价是"延迟一拍"：数字在该步消息落盘后才出现。这是精确性要求的必然结果，
 * 也是本插件刻意不做字符估算的原因。
 *
 * @module dsh-tokenspeed-a
 */

import { createTokenSpeedProjection, STATE_VERSION } from './src/projection.js'

/** Cordis 插件名（同一 profile 内唯一即可，与包名解耦）。 */
export const name = 'tokenspeed-a'

/**
 * 注册表是插件的全部意义所在：没有它就没有单元可注册，fiber 保持 pending 而不是抛错。
 */
export const inject = ['sessionProjections']

/**
 * 注册投影单元。
 *
 * 注册是挂在本插件 fiber 上的 effect：卸载插件即移除该键。
 * @param {object} ctx 宿主插件上下文。
 * @param {{maxSteps?: unknown, maxTurns?: unknown, maxEntries?: unknown, maxTurnSteps?: unknown, recentLimit?: unknown, turnHistoryLimit?: unknown}} [config] 行配置（见 README）。
 * @returns {Promise<void>} 注册完成时 resolve。
 */
export async function apply(ctx, config = {}) {
  const definition = createTokenSpeedProjection(config)
  await ctx.sessionProjections.register(definition)
  try {
    ctx?.logger?.info?.(`[tokenspeed-a] projection '${definition.key}' registered (state v${STATE_VERSION})`)
  } catch {
    // 日志不是能力：logger 缺失或抛错都不该影响注册结果。
  }
}

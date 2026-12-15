/**
 * `tokenSpeed` 折叠的单元测试（零依赖，`node --test` 直接跑）。
 *
 * 覆盖的是"数字从哪来、什么时候算、缺反馈怎么办、历史怎么跨轮保留"这几件容易出错的事：
 *   1. 分子只认厂商 usage（事件直属或内嵌流里的 usage 块）；
 *   2. 分母只认持久流里的首 token 到消息落盘之间的墙钟；
 *   3. 拿不到任一半边就记 `miss` 并排除出聚合，绝不估算；
 *   4. 换轮时上一轮的步骤留在历史里，并在两轮之间补一行合计。
 *
 * @module dsh-tokenspeed-a/test/fold
 */

import test from 'node:test'
import assert from 'node:assert/strict'

import {
  buildView, fold, initialState, messageOutputTokens, outputTokensOf, resolveOptions,
} from '../src/fold.js'
import { stateSchema, viewSchema } from '../src/schema.js'

const options = resolveOptions()

/** 一条 text-delta 原始记录。 */
function delta(time, text) {
  return { type: 'chunk', time, chunk: { type: 'text-delta', index: 0, text } }
}

/** 一条 usage 原始记录。 */
function usageChunk(time, outputTokens) {
  return { type: 'chunk', time, chunk: { type: 'usage', usage: { outputTokens, inputTokens: 100 } } }
}

/** 一个消息事件。 */
function message(turn, step, time, { stream = [], usage, interrupted } = {}) {
  return {
    type: 'assistant/message',
    time,
    data: {
      turn,
      step,
      message: { source: { provider: 'p', model: 'm' } },
      stream,
      ...usage === undefined ? {} : { usage },
      ...interrupted === true ? { interrupted: true } : {},
    },
  }
}

/** 一个工具调用事件。 */
function toolCall(turn, step, time, callId, name = 'read') {
  return { type: 'tool/call', time, data: { turn, step, callId, name, arguments: '{}' } }
}

/** 一个工具结果事件（按 callId 与 tool/call 配对）。 */
function toolResult(turn, step, time, callId) {
  return {
    type: 'tool/result',
    time,
    data: { turn, step, message: { role: 'tool', source: { kind: 'tool', callId }, content: [] } },
  }
}

/** 依次折叠一串事件。 */
function applyAll(events, opts = options) {
  let state = initialState()
  for (const event of events) state = fold(state, event, opts)
  return state
}

/** 只取历史里的步骤记录。 */
function stepEntries(view) {
  return view.recent.filter(entry => entry.kind === 'step')
}

/** 只取历史里的轮合计行。 */
function turnEntries(view) {
  return view.recent.filter(entry => entry.kind === 'turn')
}

test('空日志：视图是空闲态且没有任何历史', () => {
  const state = initialState()
  const view = buildView(state, options)
  assert.equal(view.phase, 'idle')
  assert.equal(view.stepStats, null)
  assert.deepEqual(view.recent, [])
  assert.deepEqual(view.turnStats, {
    tokens: 0, decodeMs: 0, ttftMs: 0, modelMs: null, toolMs: null,
    ttftSteps: 0, measured: 0, missed: 0, steps: 0,
  })
  assert.equal(stateSchema.parse(state) !== null, true)
  assert.equal(viewSchema.parse(view) !== null, true)
})

test('两步一轮：单步速度与整轮加权速度都只用厂商上报的 token', () => {
  const state = applyAll([
    { type: 'turn/start', time: 1_000, data: { turn: 1 } },
    { type: 'step/start', time: 1_100, data: { turn: 1, step: 1 } },
    // 首 token 在 1_400（TTFT 300ms），消息在 2_400 落盘 → 解码 1000ms，200 token → 200 tok/s
    message(1, 1, 2_400, { stream: [delta(1_400, 'a'), delta(1_500, 'b'), usageChunk(2_390, 200)] }),
    { type: 'step/end', time: 2_450, data: { turn: 1, step: 1 } },
    { type: 'step/start', time: 2_500, data: { turn: 1, step: 2 } },
    // 首 token 2_700，消息 3_700 → 1000ms，50 token → 50 tok/s
    message(1, 2, 3_700, { stream: [delta(2_700, 'c')], usage: { outputTokens: 50 } }),
    { type: 'step/end', time: 3_750, data: { turn: 1, step: 2 } },
  ])

  assert.equal(state.turnMeasured, 2)
  assert.equal(state.turnMissed, 0)
  assert.equal(state.turnTokens, 250)
  assert.equal(state.turnDecodeMs, 2_000)
  assert.equal(state.turnTtftSteps, 2)
  assert.equal(state.turnTtftMs, 300 + 200)

  const view = buildView(state, options)
  assert.equal(view.step, 2)
  assert.equal(view.stepStats.kind, 'step')
  assert.equal(view.stepStats.step, 2)
  assert.equal(view.stepStats.turn, 1)
  assert.equal(view.stepStats.tokens, 50)
  assert.equal(view.stepStats.decodeMs, 1_000)
  assert.equal(view.stepStats.miss, null)
  assert.equal(view.turnStats.tokens / (view.turnStats.decodeMs / 1_000), 125)
  assert.deepEqual(stepEntries(view).map(step => step.step), [1, 2])
})

test('没有 usage：这一步记为 no-usage、不计入任何聚合，也不回落字符估算', () => {
  const state = applyAll([
    { type: 'turn/start', time: 1_000, data: { turn: 1 } },
    { type: 'step/start', time: 1_100, data: { turn: 1, step: 1 } },
    message(1, 1, 2_400, { stream: [delta(1_400, 'hello world')] }),
    { type: 'step/end', time: 2_500, data: { turn: 1, step: 1 } },
  ])

  assert.equal(state.turnMeasured, 0)
  assert.equal(state.turnMissed, 1)
  assert.equal(state.turnTokens, 0)
  assert.equal(state.turnDecodeMs, 0)
  const view = buildView(state, options)
  assert.equal(view.stepStats.miss, 'no-usage')
  assert.equal(view.stepStats.tokens, null)
  assert.equal(view.stepStats.decodeMs, null)
  // TTFT 仍然是真的（首 token 确实出现在 1_400），但不参与速度。
  assert.equal(view.stepStats.ttftMs, 300)
})

test('有 usage 但没有首 token 时间：记为 no-timing', () => {
  const state = applyAll([
    { type: 'turn/start', time: 1_000, data: { turn: 1 } },
    { type: 'step/start', time: 1_100, data: { turn: 1, step: 1 } },
    message(1, 1, 2_400, { stream: [usageChunk(2_390, 42)] }),
    { type: 'step/end', time: 2_500, data: { turn: 1, step: 1 } },
  ])
  const view = buildView(state, options)
  assert.equal(view.stepStats.miss, 'no-timing')
  assert.equal(view.stepStats.tokens, null)
  assert.equal(state.turnMissed, 1)
})

test('重试：TTFT 含失败尝试的等待，解码窗口只算成功的那次尝试', () => {
  const state = applyAll([
    { type: 'turn/start', time: 1_000, data: { turn: 1 } },
    { type: 'step/start', time: 1_000, data: { turn: 1, step: 1 } },
    // 失败尝试：1_200 出过首 token，1_600 放弃
    { type: 'assistant/attempt', time: 1_600, data: { turn: 1, step: 1, stream: [delta(1_200, 'x')] } },
    { type: 'llm/retry', time: 1_700, data: { turn: 1, step: 1 } },
    { type: 'llm/retry-started', time: 1_800, data: { turn: 1, step: 1 } },
    // 重试成功：2_000 首 token，3_000 消息落盘 → 解码 1000ms，不把 1_200→1_800 的空转算进去
    message(1, 1, 3_000, { stream: [delta(2_000, 'ok')], usage: { outputTokens: 100 } }),
    { type: 'step/end', time: 3_100, data: { turn: 1, step: 1 } },
  ])

  const view = buildView(state, options)
  assert.equal(view.stepStats.miss, null)
  assert.equal(view.stepStats.decodeMs, 1_000)
  assert.equal(view.stepStats.tokens, 100)
  // TTFT 从步骤起点 1_000 算到最早的首 token 1_200。
  assert.equal(view.stepStats.ttftMs, 200)
})

test('重试开始会把生成中重新点亮，消息落盘后熄灭', () => {
  let state = applyAll([
    { type: 'turn/start', time: 1_000, data: { turn: 1 } },
    { type: 'step/start', time: 1_000, data: { turn: 1, step: 1 } },
  ])
  assert.equal(buildView(state, options).phase, 'generating')

  state = fold(state, { type: 'llm/retry-started', time: 1_500, data: { turn: 1, step: 1 } }, options)
  state = fold(state, message(1, 1, 2_000, { stream: [delta(1_600, 'a')], usage: { outputTokens: 10 } }), options)
  assert.equal(buildView(state, options).phase, 'idle')
  assert.equal(buildView(state, options).openStartedAt, null)
})

test('一步内多条消息（重试后仍落盘）：token 累加，"有反馈"只计一次', () => {
  const state = applyAll([
    { type: 'turn/start', time: 1_000, data: { turn: 1 } },
    { type: 'step/start', time: 1_000, data: { turn: 1, step: 1 } },
    message(1, 1, 2_000, { stream: [delta(1_500, 'a')], usage: { outputTokens: 60 } }),
    { type: 'llm/retry', time: 2_100, data: { turn: 1, step: 1 } },
    { type: 'llm/retry-started', time: 2_200, data: { turn: 1, step: 1 } },
    message(1, 1, 3_200, { stream: [delta(2_700, 'b')], usage: { outputTokens: 40 } }),
    { type: 'step/end', time: 3_300, data: { turn: 1, step: 1 } },
  ])
  assert.equal(state.turnMeasured, 1)
  assert.equal(state.turnTokens, 100)
  assert.equal(state.turnDecodeMs, 1_000)
  assert.equal(state.steps.length, 1)
  assert.equal(state.steps[0].tokens, 100)
  // 模型用时只算到首条落盘消息（2_000 - 1_000），第二次落盘不重复计
  assert.equal(state.steps[0].modelMs, 1_000)
  assert.equal(state.turnModelMs, 1_000)
})

test('打包增量段（text-chunks）用 time0 + dt 前缀和还原首 token 时间', () => {
  const state = applyAll([
    { type: 'turn/start', time: 1_000, data: { turn: 1 } },
    { type: 'step/start', time: 1_000, data: { turn: 1, step: 1 } },
    message(1, 1, 3_000, {
      stream: [
        // 第一段是空串，第二段从 1_000 + 250 开始
        { type: 'text-chunks', index: 0, time0: 1_000, dt: [250], texts: ['', 'hi'] },
        usageChunk(2_990, 80),
      ],
    }),
    { type: 'step/end', time: 3_100, data: { turn: 1, step: 1 } },
  ])
  const view = buildView(state, options)
  assert.equal(view.stepStats.decodeMs, 3_000 - 1_250)
  assert.equal(view.stepStats.tokens, 80)
})

test('无关事件返回同一引用（注册表据此跳过下游工作）', () => {
  const state = applyAll([{ type: 'turn/start', time: 1_000, data: { turn: 1 } }])
  for (const event of [
    { type: 'tool/call', time: 1_100, data: { turn: 1, step: 1, callId: 'c1', name: 'x', arguments: '{}' } },
    { type: 'tool/result', time: 1_200, data: { turn: 1, step: 1, message: { source: { callId: 'c1' } } } },
    { type: 'request/header', time: 1_300, data: { header: {} } },
    { type: 'compaction/start', time: 1_400, data: {} },
    { type: 'assistant/message', time: 1_500, data: { turn: 9, step: 9, stream: [] } },
  ]) {
    assert.equal(fold(state, event, options), state)
  }
})

test('步骤流水有上限，超出丢最旧的；聚合不受影响', () => {
  const narrow = resolveOptions({ maxSteps: 3, recentLimit: 2 })
  const events = [{ type: 'turn/start', time: 0, data: { turn: 1 } }]
  for (let step = 1; step <= 5; step += 1) {
    events.push({ type: 'step/start', time: step * 10_000, data: { turn: 1, step } })
    events.push(message(1, step, step * 10_000 + 1_000, {
      stream: [delta(step * 10_000 + 500, 'a')],
      usage: { outputTokens: step },
    }))
    events.push({ type: 'step/end', time: step * 10_000 + 1_100, data: { turn: 1, step } })
  }
  const state = applyAll(events, narrow)
  assert.equal(state.steps.length, 3)
  assert.deepEqual(state.steps.map(step => step.step), [3, 4, 5])
  assert.equal(state.turnMeasured, 5)
  assert.equal(state.turnTokens, 15)
  const view = buildView(state, narrow)
  assert.deepEqual(stepEntries(view).map(step => step.step), [4, 5])
})

test('进行中的步骤：消息落盘后立即按 pending 发布，排在历史最后', () => {
  const state = applyAll([
    { type: 'turn/start', time: 1_000, data: { turn: 1 } },
    { type: 'step/start', time: 1_000, data: { turn: 1, step: 1 } },
    message(1, 1, 2_000, { stream: [delta(1_500, 'a')], usage: { outputTokens: 30 } }),
    { type: 'step/end', time: 2_100, data: { turn: 1, step: 1 } },
    // 第 2 步已经落盘消息但还没 step/end（工具执行中）：数字立即可用
    { type: 'step/start', time: 2_200, data: { turn: 1, step: 2 } },
    message(1, 2, 3_000, { stream: [delta(2_600, 'b')], usage: { outputTokens: 20 } }),
  ])
  const view = buildView(state, options)
  assert.equal(view.stepStats.step, 2)
  assert.equal(view.stepStats.tokens, 20)
  assert.equal(view.stepStats.pending, true)
  assert.deepEqual(stepEntries(view).map(step => step.step), [1, 2])
  assert.equal(stepEntries(view)[0].pending, false)
  assert.equal(stepEntries(view)[1].pending, true)
  // 工具执行阶段不该继续显示"生成中"
  assert.equal(view.phase, 'idle')
})

test('缺少 step/end 时，下一条 step/start 会把上一步收进历史', () => {
  const state = applyAll([
    { type: 'turn/start', time: 1_000, data: { turn: 1 } },
    { type: 'step/start', time: 1_000, data: { turn: 1, step: 1 } },
    message(1, 1, 2_000, { stream: [delta(1_500, 'a')], usage: { outputTokens: 30 } }),
    { type: 'step/start', time: 2_200, data: { turn: 1, step: 2 } },
  ])
  assert.deepEqual(state.steps.map(step => step.step), [1])
  assert.equal(state.steps[0].pending, false)
  assert.equal(state.turnMeasured, 1)
  assert.equal(buildView(state, options).stepStats.step, 1)
  assert.equal(buildView(state, options).phase, 'generating')
})

test('换轮：上一轮的步骤留在历史里，两轮之间补一行上轮合计', () => {
  const state = applyAll([
    { type: 'turn/start', time: 1_000, data: { turn: 1 } },
    { type: 'step/start', time: 1_000, data: { turn: 1, step: 1 } },
    message(1, 1, 2_000, { stream: [delta(1_500, 'a')], usage: { outputTokens: 120 } }),
    { type: 'step/end', time: 2_100, data: { turn: 1, step: 1 } },
    { type: 'step/start', time: 2_200, data: { turn: 1, step: 2 } },
    { type: 'step/end', time: 2_300, data: { turn: 1, step: 2 } },
    { type: 'turn/end', time: 2_400, data: { turn: 1 } },
    { type: 'turn/start', time: 5_000, data: { turn: 2 } },
    { type: 'step/start', time: 5_100, data: { turn: 2, step: 1 } },
    message(2, 1, 6_100, { stream: [delta(5_600, 'b')], usage: { outputTokens: 60 } }),
    { type: 'step/end', time: 6_200, data: { turn: 2, step: 1 } },
  ])

  // 新一轮的累计从零开始，旧轮只以合计行的形式留在历史里
  assert.equal(state.turn, 2)
  assert.equal(state.turnTokens, 60)
  // 步骤流水 3 条（第 1 轮两步 + 第 2 轮一步），轮合计流水 1 条
  assert.equal(state.steps.length, 3)
  assert.deepEqual(state.steps.map(step => `${step.turn}:${step.step}`), ['1:1', '1:2', '2:1'])
  assert.equal(state.turns.length, 1)

  const summary = state.turns[0]
  assert.equal(summary.turn, 1)
  assert.equal(summary.tokens, 120)
  assert.equal(summary.decodeMs, 500)
  assert.equal(summary.ttftMs, 500)
  assert.equal(summary.ttftSteps, 1)
  assert.equal(summary.measured, 1)
  assert.equal(summary.missed, 1)
  assert.equal(summary.steps, 2)
  assert.equal(summary.startedAt, 1_000)
  assert.equal(summary.endedAt, 2_400)

  const view = buildView(state, options)
  assert.equal(view.turn, 2)
  assert.deepEqual(turnEntries(view).map(entry => entry.turn), [1])
  // 「本步」组合表里，合计行仍然插在两轮之间
  assert.deepEqual(view.recent.map(entry => entry.kind), ['step', 'step', 'turn', 'step'])
  // 「本轮口径」的每轮列表：已结束的合计行 + 当前轮的实时快照
  assert.deepEqual(view.turnHistory.map(entry => entry.turn), [1, 2])
  assert.equal(view.turnHistory[0].tokens, 120)
  assert.equal(view.turnHistory[1].tokens, 60)
  assert.equal(view.turnHistory[1].endedAt, null)
  assert.equal(view.turnHistory[1].steps, 1)
  // "本步"永远指向最近一条步骤记录，不会被合计行顶掉
  assert.equal(view.stepStats.kind, 'step')
  assert.equal(view.stepStats.turn, 2)
})

test('turnHistory 只给轮，不含步骤；有上限并从最旧裁掉', () => {
  const events = []
  for (let turn = 1; turn <= 3; turn += 1) {
    const base = turn * 10_000
    events.push({ type: 'turn/start', time: base, data: { turn } })
    events.push({ type: 'step/start', time: base, data: { turn, step: 1 } })
    events.push(message(turn, 1, base + 500, { stream: [delta(base + 100, 'a')], usage: { outputTokens: turn } }))
    events.push({ type: 'step/end', time: base + 600, data: { turn, step: 1 } })
    events.push({ type: 'turn/end', time: base + 700, data: { turn } })
  }
  const state = applyAll(events)
  const view = buildView(state, resolveOptions({ turnHistoryLimit: 2 }))
  // 三个轮都已结束（最后一个轮 end 后没有开下一轮）：state.turn=3 的「当前轮快照」与 turns 里的
  // turn 3 合计重复？——不会：合计行只在下一轮 turn/start 时写入。这里 3 的累计桶就是它本身。
  assert.deepEqual(view.turnHistory.map(entry => entry.turn), [2, 3])
  assert.equal(view.turnHistory.every(entry => !Object.hasOwn(entry, 'step')), true)
  assert.equal(view.recent.some(entry => entry.kind === 'step'), true)
})

test('空轮不写合计行（避免历史里出现"0 步"的噪音）', () => {
  const state = applyAll([
    { type: 'turn/start', time: 1_000, data: { turn: 1 } },
    { type: 'turn/end', time: 1_100, data: { turn: 1 } },
    { type: 'turn/start', time: 2_000, data: { turn: 2 } },
  ])
  assert.deepEqual(state.steps, [])
  assert.deepEqual(state.turns, [])
  assert.equal(state.turn, 2)
})

test('缺 turn/start 时由 step/start 接管轮次，同样补上一轮合计行', () => {
  const state = applyAll([
    { type: 'turn/start', time: 1_000, data: { turn: 1 } },
    { type: 'step/start', time: 1_000, data: { turn: 1, step: 1 } },
    message(1, 1, 2_000, { stream: [delta(1_500, 'a')], usage: { outputTokens: 10 } }),
    { type: 'step/end', time: 2_100, data: { turn: 1, step: 1 } },
    // 注意：这里没有 turn/start
    { type: 'step/start', time: 5_000, data: { turn: 2, step: 1 } },
  ])
  assert.equal(state.turn, 2)
  assert.equal(state.turnTokens, 0)
  assert.equal(state.turnStartedAt, 5_000)
  assert.equal(state.steps.length, 1)
  assert.equal(state.turns.length, 1)
  assert.equal(state.turns[0].turn, 1)
})

test('界外步骤（step/end 对不上）只收边界，不污染累计与历史', () => {
  const state = applyAll([
    { type: 'turn/start', time: 1_000, data: { turn: 1 } },
    { type: 'step/start', time: 1_000, data: { turn: 1, step: 1 } },
    { type: 'step/end', time: 1_100, data: { turn: 1, step: 7 } },
  ])
  assert.equal(state.open, null)
  assert.equal(state.turnMissed, 0)
  assert.deepEqual(state.steps, [])
  assert.deepEqual(state.turns, [])
})

test('从内嵌流兜底取 usage；事件直属 usage 优先', () => {
  assert.equal(messageOutputTokens({ stream: [usageChunk(1, 12)] }), 12)
  assert.equal(messageOutputTokens({ usage: { outputTokens: 7 }, stream: [usageChunk(1, 12)] }), 7)
  assert.equal(messageOutputTokens({ stream: [delta(1, 'x')] }), null)
  assert.equal(messageOutputTokens({}), null)
  assert.equal(outputTokensOf({ outputTokens: Number.NaN }), null)
  assert.equal(outputTokensOf({ outputTokens: -1 }), null)
})

test('长轮次也会把上一轮合计留在发布窗口里', () => {
  const narrow = resolveOptions({ maxSteps: 200, maxTurns: 200, recentLimit: 5 })
  const events = [
    { type: 'turn/start', time: 0, data: { turn: 1 } },
    { type: 'step/start', time: 100, data: { turn: 1, step: 1 } },
    message(1, 1, 1_100, { stream: [delta(600, 'a')], usage: { outputTokens: 10 } }),
    { type: 'step/end', time: 1_200, data: { turn: 1, step: 1 } },
    { type: 'turn/end', time: 1_300, data: { turn: 1 } },
    { type: 'turn/start', time: 2_000, data: { turn: 2 } },
  ]
  for (let step = 1; step <= 20; step += 1) {
    const base = 3_000 + step * 1_000
    events.push({ type: 'step/start', time: base, data: { turn: 2, step } })
    events.push(message(2, step, base + 500, { stream: [delta(base + 100, 'a')], usage: { outputTokens: 20 } }))
    events.push({ type: 'step/end', time: base + 600, data: { turn: 2, step } })
  }

  const view = buildView(applyAll(events, narrow), narrow)
  assert.equal(view.recent.length, 5)
  // 窗口首位必须是上一轮合计，否则界面上看不到轮次边界
  assert.equal(view.recent[0].kind, 'turn')
  assert.equal(view.recent[0].turn, 1)
  assert.deepEqual(view.recent.slice(1).map(entry => entry.step), [17, 18, 19, 20])
})

test('换轮后上一轮已结算的步骤全部保留在状态里（只在窗口处裁剪）', () => {
  const events = [
    { type: 'turn/start', time: 0, data: { turn: 1 } },
  ]
  for (let step = 1; step <= 8; step += 1) {
    const base = step * 1_000
    events.push({ type: 'step/start', time: base, data: { turn: 1, step } })
    events.push(message(1, step, base + 500, { stream: [delta(base + 100, 'a')], usage: { outputTokens: step } }))
    events.push({ type: 'step/end', time: base + 600, data: { turn: 1, step } })
  }
  events.push({ type: 'turn/end', time: 9_000, data: { turn: 1 } })
  events.push({ type: 'turn/start', time: 10_000, data: { turn: 2 } })

  const state = applyAll(events)
  const narrow = resolveOptions({ recentLimit: 4 })
  // 状态里 8 步 + 1 行合计都在；发布窗口只截取 4 条
  assert.equal(state.steps.length, 8)
  assert.equal(state.turns.length, 1)
  const view = buildView(state, narrow)
  assert.equal(view.recent.length, 4)
  // 新一轮还没有步骤时，合计行就是窗口的最后一条（也就是"当前轮的起点"）
  assert.equal(view.recent[view.recent.length - 1].kind, 'turn')
  assert.equal(view.recent[view.recent.length - 1].turn, 1)
})

test('步骤与轮合计分开存储：长轮次不会把轮合计挤出历史', () => {
  // 每轮 20 步、共 6 轮。旧实现里步骤与合计共用 200 条上限，60 步就能把早先的轮
  // 合计挤光；现在两条流水各自裁剪，步骤只丢最旧的步骤，轮合计自己能留 200 轮。
  const narrow = resolveOptions({ maxSteps: 12, maxTurns: 4, recentLimit: 30, turnHistoryLimit: 20 })
  const events = []
  for (let turn = 1; turn <= 6; turn += 1) {
    const base = turn * 100_000
    events.push({ type: 'turn/start', time: base, data: { turn } })
    for (let step = 1; step <= 20; step += 1) {
      const at = base + step * 1_000
      events.push({ type: 'step/start', time: at, data: { turn, step } })
      events.push(message(turn, step, at + 500, { stream: [delta(at + 100, 'a')], usage: { outputTokens: 10 } }))
      events.push({ type: 'step/end', time: at + 600, data: { turn, step } })
    }
    events.push({ type: 'turn/end', time: base + 21_000, data: { turn } })
  }

  const state = applyAll(events, narrow)
  // 步骤流水只留最后 12 步
  assert.equal(state.steps.length, 12)
  assert.deepEqual(state.steps.map(step => `${step.turn}:${step.step}`), [
    '6:9', '6:10', '6:11', '6:12', '6:13', '6:14',
    '6:15', '6:16', '6:17', '6:18', '6:19', '6:20',
  ])
  // 轮合计流水独立保留最后 4 条已结束轮（第 6 轮还没结束，它的实时快照只在视图里）
  assert.deepEqual(state.turns.map(entry => entry.turn), [2, 3, 4, 5])
  const view = buildView(state, narrow)
  // 发布上限同样被保留条数夹住（turnHistoryLimit 配了 20，但只有 4 条已结束轮可发）
  assert.deepEqual(view.turnHistory.map(entry => entry.turn), [3, 4, 5, 6])
  // 「本步」组合表同样受 recentLimit 约束（这里被 maxSteps 夹到 12）：
  // 窗口只列 11 步 + 补进来的最近一条轮合计
  assert.deepEqual(
    view.recent.filter(entry => entry.kind === 'turn').map(entry => entry.turn),
    [5],
  )
  assert.equal(view.recent.length, 12)
  assert.equal(view.recent.filter(entry => entry.kind === 'step').length, 11)
  assert.equal(viewSchema.parse(view) !== null, true)
  assert.equal(stateSchema.parse(state) !== null, true)
})

test('配置：步与轮各自有上限；旧 maxEntries / maxTurnSteps 仍可作别名', () => {
  const defaults = resolveOptions()
  assert.equal(defaults.maxSteps, 1000)
  assert.equal(defaults.maxTurns, 200)
  assert.equal(defaults.recentLimit, 30)
  assert.equal(defaults.turnHistoryLimit, 20)

  const split = resolveOptions({ maxSteps: 5, maxTurns: 2, recentLimit: 30, turnHistoryLimit: 20 })
  assert.equal(split.maxSteps, 5)
  assert.equal(split.maxTurns, 2)
  // 发布条数不会超过各自流水的保留上限
  assert.equal(split.recentLimit, 5)
  assert.equal(split.turnHistoryLimit, 2)

  // 旧配置只写了一个共享总数：两条流水各自按它收紧
  assert.deepEqual(resolveOptions({ maxEntries: 7 }), {
    maxSteps: 7, maxTurns: 7, recentLimit: 7, turnHistoryLimit: 7,
  })
  assert.deepEqual(resolveOptions({ maxTurnSteps: 4 }), {
    maxSteps: 4, maxTurns: 4, recentLimit: 4, turnHistoryLimit: 4,
  })

  // 超出夹取上限时按上限处理
  assert.equal(resolveOptions({ maxSteps: 999_999 }).maxSteps, 5_000)
  assert.equal(resolveOptions({ maxTurns: 999_999 }).maxTurns, 1_000)
})

test('模型用时与工具用时：模型=步开始→消息落盘，工具按 callId 配对并每步每轮汇总', () => {
  const state = applyAll([
    { type: 'turn/start', time: 1_000, data: { turn: 1 } },
    { type: 'step/start', time: 1_000, data: { turn: 1, step: 1 } },
    message(1, 1, 2_400, { stream: [delta(1_400, 'a')], usage: { outputTokens: 200 } }),
    toolCall(1, 1, 2_500, 'c1'),
    toolResult(1, 1, 2_800, 'c1'),
    toolCall(1, 1, 2_900, 'c2'),
    toolCall(1, 1, 2_950, 'c3'),
    toolResult(1, 1, 3_100, 'c2'),
    toolResult(1, 1, 3_200, 'c3'),
    { type: 'step/end', time: 3_300, data: { turn: 1, step: 1 } },
    { type: 'step/start', time: 3_400, data: { turn: 1, step: 2 } },
    message(1, 2, 4_400, { stream: [delta(3_900, 'b')], usage: { outputTokens: 50 } }),
    toolCall(1, 2, 4_500, 'c4'),
    toolResult(1, 2, 4_700, 'c4'),
    { type: 'step/end', time: 4_800, data: { turn: 1, step: 2 } },
    { type: 'turn/end', time: 4_900, data: { turn: 1 } },
  ])

  const [first, second] = state.steps
  // 步 1：模型 1_000→2_400；工具 300+200+250（并行调用逐条累加）；解码仍是首 token→消息
  assert.equal(first.modelMs, 1_400)
  assert.equal(first.toolMs, 750)
  assert.equal(first.decodeMs, 1_000)
  assert.equal(first.ttftMs, 400)
  assert.equal(second.modelMs, 1_000)
  assert.equal(second.toolMs, 200)
  assert.equal(state.turnModelMs, 2_400)
  assert.equal(state.turnToolMs, 950)

  const view = buildView(state, options)
  assert.equal(view.turnStats.modelMs, 2_400)
  assert.equal(view.turnStats.toolMs, 950)
  assert.equal(view.stepStats.modelMs, 1_000)
  assert.equal(view.stepStats.toolMs, 200)
  assert.equal(view.turnHistory[0].modelMs, 2_400)
  assert.equal(view.turnHistory[0].toolMs, 950)
  assert.equal(viewSchema.parse(view).turnStats.modelMs, 2_400)

  // 下一轮开始：上一轮合计行带上模型/工具用时，新一轮的累计从 null 起
  const next = fold(state, { type: 'turn/start', time: 5_000, data: { turn: 2 } }, options)
  assert.equal(next.turns[0].modelMs, 2_400)
  assert.equal(next.turns[0].toolMs, 950)
  assert.equal(next.turnModelMs, null)
  assert.equal(next.turnToolMs, null)
})

test('工具用时：未拿到结果的调用不计入；没有 usage 的步骤照样有模型用时', () => {
  const state = applyAll([
    { type: 'turn/start', time: 1_000, data: { turn: 1 } },
    { type: 'step/start', time: 1_000, data: { turn: 1, step: 1 } },
    // 没有 usage：miss = no-usage，但模型用时/工具用时仍然可测
    message(1, 1, 2_000, { stream: [delta(1_500, 'x')] }),
    toolCall(1, 1, 2_100, 'c1'),
    toolResult(1, 1, 2_400, 'c1'),
    { type: 'step/end', time: 2_500, data: { turn: 1, step: 1 } },
    { type: 'step/start', time: 2_600, data: { turn: 1, step: 2 } },
    message(1, 2, 3_600, { stream: [delta(3_100, 'y')], usage: { outputTokens: 30 } }),
    toolCall(1, 2, 3_700, 'c2'),
    toolCall(1, 2, 3_750, 'c3'),
    toolResult(1, 2, 3_900, 'c2'),
    // c3 没有结果：不计入，步骤照常结束
    { type: 'step/end', time: 4_000, data: { turn: 1, step: 2 } },
    { type: 'step/start', time: 4_100, data: { turn: 1, step: 3 } },
    message(1, 3, 5_100, { stream: [delta(4_600, 'z')], usage: { outputTokens: 40 } }),
    { type: 'step/end', time: 5_200, data: { turn: 1, step: 3 } },
  ])

  const [first, second, third] = state.steps
  assert.equal(first.miss, 'no-usage')
  assert.equal(first.modelMs, 1_000)
  assert.equal(first.toolMs, 300)
  assert.equal(second.toolMs, 200)
  assert.equal(third.modelMs, 1_000)
  // 没有工具调用 → null（显示"—"），而不是一个假的 0
  assert.equal(third.toolMs, null)
  assert.equal(state.turnModelMs, 3_000)
  assert.equal(state.turnToolMs, 500)
})

test('进行中的步骤也会实时给出模型/工具用时；未结束的工具调用留在 open 里', () => {
  let state = applyAll([
    { type: 'turn/start', time: 1_000, data: { turn: 1 } },
    { type: 'step/start', time: 1_000, data: { turn: 1, step: 1 } },
    message(1, 1, 2_000, { stream: [delta(1_500, 'a')], usage: { outputTokens: 20 } }),
    toolCall(1, 1, 2_100, 'c1'),
    toolResult(1, 1, 2_300, 'c1'),
    toolCall(1, 1, 2_400, 'c2'),
  ])

  const pendingView = buildView(state, options)
  assert.equal(pendingView.stepStats.pending, true)
  assert.equal(pendingView.stepStats.modelMs, 1_000)
  assert.equal(pendingView.stepStats.toolMs, 200)
  assert.deepEqual(state.open.pendingCalls, { c2: 2_400 })

  // 待积的状态能通过持久化 schema（含动态 callId 字典）
  assert.equal(stateSchema.parse(state).open.toolMs, 200)
  assert.equal(viewSchema.parse(pendingView).stepStats.toolMs, 200)

  state = fold(state, toolResult(1, 1, 2_500, 'c2'), options)
  const settledView = buildView(state, options)
  assert.equal(settledView.stepStats.toolMs, 300)
  assert.equal(state.turnToolMs, 300)
})

test('校验拦住坏数据，并接受两种历史记录', () => {
  const view = buildView(applyAll([]), options)
  assert.throws(() => viewSchema.parse({ ...view, phase: 'busy' }))
  assert.throws(() => viewSchema.parse({ ...view, turn: 1.5 }))
  assert.throws(() => viewSchema.parse({ ...view, recent: [{ kind: 'step' }] }))
  assert.throws(() => viewSchema.parse({ ...view, recent: [{ kind: 'nope' }] }))
  assert.throws(() => stateSchema.parse({ ...initialState(), turnTokens: -5 }))

  const step = {
    kind: 'step', turn: 1, step: 2, tokens: 10, decodeMs: 100, ttftMs: 50,
    miss: null, interrupted: false, pending: false,
  }
  const turn = {
    kind: 'turn', turn: 1, tokens: 10, decodeMs: 100, ttftMs: 50, ttftSteps: 1,
    measured: 1, missed: 0, steps: 1, startedAt: 1, endedAt: 2,
  }
  const parsed = viewSchema.parse({ ...view, recent: [step, turn] })
  assert.deepEqual(parsed.recent.map(entry => entry.kind), ['step', 'turn'])

  // 未知键被丢弃而不是报错（前后版本并存时的兼容路径）。
  const withExtra = viewSchema.parse({ ...view, futureKey: 1 })
  assert.equal(Object.hasOwn(withExtra, 'futureKey'), false)

  // 状态里 steps / turns 也按各自形状校验
  assert.throws(() => stateSchema.parse({ ...initialState(), steps: [{ kind: 'turn' }] }))
  assert.throws(() => stateSchema.parse({ ...initialState(), turns: [{ kind: 'step' }] }))
})

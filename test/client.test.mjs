/**
 * 客户端半侧的离线测试（零依赖，`node --test` 直接跑）。
 *
 * 浏览器 bundle 不能在这里真跑 React，所以这里做两件事：
 *   1. 用最小 React 垫片执行 client.js 的工厂与 `apply()`，验证插槽注册、文案命名空间、
 *      样式注入都按约定发生；
 *   2. 直接用真实的 fold 视图数据渲染胶囊与面板，断言读数、口径切换、历史表格
 *      （每行 token / 耗时 / TTFT，轮之间一行合计）与"无反馈"分支。
 *
 * 这不能替代浏览器里的观感检查，但能把"组件一渲染就崩"这类问题挡在提交之前。
 *
 * @module dsh-tokenspeed-a/test/client
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { buildView, fold, initialState, resolveOptions } from '../src/fold.js'

const CLIENT_SOURCE = readFileSync(fileURLToPath(new URL('../client.js', import.meta.url)), 'utf8')
const options = resolveOptions()

/**
 * 够用的 React 垫片：createElement + 组件里用到的几个 hook。
 * 每个组件只渲染一次，hook 槽位用最简单的下标计数即可。
 */
function createReactShim() {
  const slots = []
  let cursor = 0
  const React = {
    Fragment: Symbol('Fragment'),
    createElement(type, props, ...children) {
      return { type, props: { ...(props ?? {}), children: children.length <= 1 ? children[0] : children } }
    },
    useState(initial) {
      const index = cursor++
      if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial
      return [slots[index], next => { slots[index] = typeof next === 'function' ? next(slots[index]) : next }]
    },
    useRef(initial) {
      const index = cursor++
      if (!(index in slots)) slots[index] = { current: initial }
      return slots[index]
    },
    useEffect() { cursor += 1 },
    useLayoutEffect() { cursor += 1 },
    useCallback(fn) { cursor += 1; return fn },
    useMemo(fn) { cursor += 1; return fn() },
    /** 每次渲染前把 hook 游标归零。 */
    __reset() { cursor = 0 },
  }
  return React
}

/** 极简文案实现：按字典插值，缺 key 时回显 key（与宿主行为一致）。 */
function createTranslate(dicts, locale = 'zh') {
  const table = dicts[locale]
  return (key, params) => {
    const template = table[key] ?? key
    if (params === undefined) return template
    return template.replace(/\{(\w+)\}/g, (match, name) => (name in params ? String(params[name]) : match))
  }
}

/**
 * 加载浏览器 bundle 并执行它导出的 apply。
 * @param {{mode?: 'turn' | 'step'}} [config] 预置的 localStorage 口径。
 * @returns 加载结果与测试用的桩。
 */
function loadClient(config = {}) {
  const React = createReactShim()
  const captured = { id: null, factory: null }
  const seen = { slots: [], locale: [], effects: [], injected: [], registration: null }
  const store = new Map()
  if (config.mode !== undefined) store.set('dsh-tokenspeed-a.mode.v1', config.mode)

  const windowStub = {
    localStorage: {
      getItem: key => (store.has(key) ? store.get(key) : null),
      setItem: (key, value) => { store.set(key, String(value)) },
    },
    __ModuleLoader__: {
      load({ id, factory }) {
        captured.id = id
        captured.factory = factory
      },
    },
    setInterval: () => 0,
    clearInterval: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    innerWidth: 1200,
    innerHeight: 800,
  }
  const documentStub = {
    createElement: () => ({ remove() {} }),
    head: { appendChild() {} },
    addEventListener: () => {},
    removeEventListener: () => {},
    body: {},
  }

  // eslint-disable-next-line no-new-func -- 浏览器 bundle 是普通脚本，这里按脚本执行
  new Function('window', 'document', 'console', CLIENT_SOURCE)(windowStub, documentStub, { warn() {}, log() {} })

  const module = captured.factory(request => {
    if (request === 'react') return React
    if (request === 'react-dom') return { createPortal: node => ({ type: 'portal', props: { children: node } }) }
    throw new Error(`unexpected require: ${request}`)
  })

  const ctx = {
    effect(fn, label) {
      seen.effects.push(label)
      fn()
    },
    slots: {
      inject(slot, callback) {
        seen.injected.push(slot)
        seen.slots.push(callback())
      },
      register(entryOptions, component) {
        seen.registration = { options: entryOptions, component }
        return () => {}
      },
    },
    locale: {
      register(ns, dicts) {
        seen.locale.push({ ns, dicts })
        return () => {}
      },
    },
  }

  return { module, React, ctx, seen, captured, store }
}

/**
 * 把 createElement 树摊平成节点列表：函数组件就地展开（本文件的垫片不跑 hook），
 * Fragment 只展开子节点。
 */
function flatten(node, into = [], depth = 0) {
  if (node === null || node === undefined || node === false || node === true) return into
  if (Array.isArray(node)) {
    for (const child of node) flatten(child, into, depth)
    return into
  }
  if (typeof node !== 'object') {
    into.push({ type: 'text', text: String(node) })
    return into
  }
  if (depth > 16) throw new Error('component tree too deep')
  if (typeof node.type === 'function') {
    return flatten(node.type(node.props), into, depth + 1)
  }
  if (typeof node.type === 'symbol') {
    return flatten(node.props ? node.props.children : undefined, into, depth)
  }
  into.push({ type: node.type, props: node.props })
  if (node.props && node.props.children !== undefined) flatten(node.props.children, into, depth)
  return into
}

/** 树里所有文本拼起来，用于断言读数。 */
function textOf(tree) {
  return flatten(tree).filter(node => node.type === 'text').map(node => node.text).join(' ')
}

/** 从事件序列折出视图。 */
function viewFromEvents(events) {
  const state = events.reduce((current, event) => fold(current, event, options), initialState())
  return buildView(state, options)
}

/** 一条模型消息事件。 */
function message(turn, step, time, firstTokenTime, outputTokens) {
  return {
    type: 'assistant/message',
    time,
    data: {
      turn,
      step,
      message: { source: { provider: 'p', model: 'm' } },
      stream: [{ type: 'chunk', time: firstTokenTime, chunk: { type: 'text-delta', index: 0, text: 'a' } }],
      usage: { outputTokens },
    },
  }
}

/** 一条工具调用事件。 */
function toolCall(turn, step, time, callId, name = 'read') {
  return { type: 'tool/call', time, data: { turn, step, callId, name, arguments: '{}' } }
}

/** 一条工具结果事件。 */
function toolResult(turn, step, time, callId) {
  return {
    type: 'tool/result',
    time,
    data: { turn, step, message: { role: 'tool', source: { kind: 'tool', callId }, content: [] } },
  }
}

/**
 * 两轮：第 3 轮第 1 步有反馈并带 150ms 工具调用、第 2 步无反馈；第 4 轮第 1 步有反馈。
 * 换轮时补出的合计行正是历史里的分隔行。
 */
function sampleView() {
  return viewFromEvents([
    { type: 'turn/start', time: 1_000, data: { turn: 3 } },
    { type: 'step/start', time: 1_100, data: { turn: 3, step: 1 } },
    // 首 token 1_600（TTFT 500ms），消息 3_100 落盘 → 解码 1500ms，1250 token
    message(3, 1, 3_100, 1_600, 1_250),
    // 一次工具调用 150ms → 这一步的工具用时
    toolCall(3, 1, 3_150, 'c1'),
    toolResult(3, 1, 3_300, 'c1'),
    { type: 'step/end', time: 3_400, data: { turn: 3, step: 1 } },
    { type: 'step/start', time: 3_500, data: { turn: 3, step: 2 } },
    { type: 'step/end', time: 3_600, data: { turn: 3, step: 2 } },
    { type: 'turn/end', time: 3_700, data: { turn: 3 } },
    { type: 'turn/start', time: 9_000, data: { turn: 4 } },
    { type: 'step/start', time: 9_100, data: { turn: 4, step: 1 } },
    message(4, 1, 11_100, 9_600, 600),
    { type: 'step/end', time: 11_200, data: { turn: 4, step: 1 } },
  ])
}

/** 两轮，但本轮最后一步没有任何消息（用于验证"本步"不给数字）。 */
function missEndingView() {
  return viewFromEvents([
    { type: 'turn/start', time: 1_000, data: { turn: 1 } },
    { type: 'step/start', time: 1_100, data: { turn: 1, step: 1 } },
    message(1, 1, 3_100, 1_600, 1_250),
    { type: 'step/end', time: 3_200, data: { turn: 1, step: 1 } },
    { type: 'turn/end', time: 3_500, data: { turn: 1 } },
    { type: 'turn/start', time: 9_000, data: { turn: 2 } },
    { type: 'step/start', time: 9_100, data: { turn: 2, step: 1 } },
    { type: 'step/end', time: 9_400, data: { turn: 2, step: 1 } },
  ])
}

/** 正在生成、还没有任何反馈：第 1 轮第 1 步刚开始。 */
function generatingView() {
  return viewFromEvents([
    { type: 'turn/start', time: 1_000, data: { turn: 1 } },
    { type: 'step/start', time: 2_000, data: { turn: 1, step: 1 } },
  ])
}

test('模块加载：模块 id 与包名一致，并声明所需客户端服务', () => {
  const { captured, module } = loadClient()
  assert.equal(captured.id, 'dsh-tokenspeed-a')
  assert.equal(module.name, 'dsh-tokenspeed-a')
  assert.deepEqual(module.inject, ['slots', 'locale'])
})

test('apply()：注册文案、样式与停靠区条目', () => {
  const { module, ctx, seen } = loadClient()
  module.apply(ctx)

  assert.deepEqual(seen.locale.map(entry => entry.ns), ['tokenspeed-a'])
  const dictionaries = seen.locale[0].dicts
  for (const locale of ['zh', 'en']) {
    assert.ok(Object.keys(dictionaries[locale]).length > 10, `${locale} 字典应有实际文案`)
  }
  // 两个基线语言的 key 必须完全一致，否则切换语言会掉回 key 本身
  assert.deepEqual(Object.keys(dictionaries.zh).sort(), Object.keys(dictionaries.en).sort())

  assert.deepEqual(seen.injected, ['conversation.composer.dock'])
  assert.equal(seen.registration.options.name, 'conversation.composer.dock')
  assert.equal(seen.registration.options.id, 'tokenspeed-a')
  assert.equal(seen.registration.options.locale, 'tokenspeed-a')
  assert.equal(typeof seen.registration.component, 'function')
  assert.deepEqual(seen.effects, ['tokenspeed-a:locale', 'tokenspeed-a:style'])
})

test('胶囊：本轮口径显示整轮加权速度与口径标签', () => {
  const { module, React } = loadClient()
  const view = sampleView()
  const t = createTranslate(module.DICTIONARIES)

  React.__reset()
  const tree = module.TokenSpeedPill({ useProjection: () => view, t })
  const text = textOf(tree)
  // 600 token / 1.5s = 400 tok/s（合成数据，只验证取数与格式化链路）
  assert.match(text, /400 tok\/s/)
  assert.match(text, /本轮/)
  const button = flatten(tree).find(node => node.type === 'button')
  assert.equal(button.props['aria-haspopup'], 'dialog')
  assert.equal(button.props['aria-expanded'], 'false')
})

test('胶囊：本步口径只取最近结算那一步，无反馈时不显示数字', () => {
  const { module, React } = loadClient({ mode: 'step' })
  const t = createTranslate(module.DICTIONARIES)

  React.__reset()
  const text = textOf(module.TokenSpeedPill({ useProjection: () => missEndingView(), t }))
  assert.match(text, /本步/)
  // 最后一步没有 usage：本步口径下应为占位符而不是一个猜出来的数
  assert.match(text, /— tok\/s/)

  React.__reset()
  const measured = textOf(module.TokenSpeedPill({ useProjection: () => sampleView(), t }))
  assert.match(measured, /400 tok\/s/)
})

test('胶囊：投影缺失或没有任何轮次时整枚隐藏', () => {
  const { module, React } = loadClient()
  const t = createTranslate(module.DICTIONARIES)

  React.__reset()
  assert.equal(module.TokenSpeedPill({ useProjection: () => undefined, t }), null)

  const empty = buildView(initialState(), options)
  React.__reset()
  assert.equal(module.TokenSpeedPill({ useProjection: () => empty, t }), null)
})

test('面板：本轮口径给出轮次、反馈比例、整轮速度与说明', () => {
  const { module, React } = loadClient()
  const view = sampleView()
  const t = createTranslate(module.DICTIONARIES)

  React.__reset()
  const text = textOf(module.TokenSpeedPanel({
    view, mode: 'turn', onMode: () => {}, t, now: 12_000, panelRef: { current: null },
  }))
  assert.match(text, /输出速度/)
  assert.match(text, /第 4 轮/)
  assert.match(text, /1\/1 步有反馈/)
  assert.match(text, /600/)
  assert.match(text, /400 tok\/s/)
  assert.match(text, /本轮用时/)
  // 时间明细：模型用时与工具调用用时（不再只给"生成耗时"）
  assert.match(text, /模型用时/)
  assert.match(text, /工具调用用时/)
  // 说明文案必须出现：面板要讲清"没有反馈就不显示"
  assert.match(text, /不做字符估算/)
})

test('面板：本步口径标出位置与结算状态', () => {
  const { module, React } = loadClient()
  const t = createTranslate(module.DICTIONARIES)

  React.__reset()
  const text = textOf(module.TokenSpeedPanel({
    view: sampleView(), mode: 'step', onMode: () => {}, t, now: 12_000, panelRef: { current: null },
  }))
  assert.match(text, /第 4 轮 · 第 1 步/)
  assert.match(text, /已结算/)

  React.__reset()
  const missing = textOf(module.TokenSpeedPanel({
    view: missEndingView(), mode: 'step', onMode: () => {}, t, now: 12_000, panelRef: { current: null },
  }))
  assert.match(missing, /第 2 轮 · 第 1 步/)
  assert.match(missing, /未上报 token/)
})

test('面板历史（本步口径）：每轮 + 每步组合表，每行带 token / 模型用时 / 工具用时 / TTFT / 速度', () => {
  const { module, React } = loadClient()
  const view = sampleView()
  const t = createTranslate(module.DICTIONARIES)

  React.__reset()
  const tree = module.TokenSpeedPanel({
    view, mode: 'step', onMode: () => {}, t, now: 12_000, panelRef: { current: null },
  })
  const nodes = flatten(tree)
  const text = textOf(tree)

  // 表头
  assert.match(text, /步骤历史/)
  assert.match(text, /输出 token/)
  assert.match(text, /模型用时/)
  assert.match(text, /工具用时/)
  assert.match(text, /TTFT/)
  assert.match(text, /速度/)
  // 唯一表头：轮行和步骤行共用这六列
  const head = nodes.find(node => typeof node.props?.className === 'string'
    && node.props.className.includes('ds-ts-lineHead'))
  assert.deepEqual(flatten(head).filter(node => node.type === 'text').map(node => node.text),
    ['步', '输出 token', '模型用时', '工具用时', 'TTFT', '速度'])
  // 第 3 轮第 1 步：1.3K token / 模型 2秒 / 工具 0.2秒 / TTFT 0.5秒 / 833 tok/s
  const rows = nodes.filter(node => typeof node.props?.className === 'string'
    && node.props.className.includes('ds-ts-line')
    && !node.props.className.includes('ds-ts-lineHead')
    && !node.props.className.includes('ds-ts-turnLine'))
  assert.equal(rows.length, 3)
  const firstRowText = flatten(rows[0]).filter(node => node.type === 'text').map(node => node.text)
  assert.deepEqual(firstRowText, ['#1', '1.3K', '2秒', '0.2秒', '0.5秒', '833 tok/s'])
  // 第 3 轮第 2 步没有任何反馈：格子都是占位符
  const secondRowText = flatten(rows[1]).filter(node => node.type === 'text').map(node => node.text)
  assert.deepEqual(secondRowText, ['#2', '—', '—', '—', '—', '—'])
  // 第 4 轮第 1 步
  const thirdRowText = flatten(rows[2]).filter(node => node.type === 'text').map(node => node.text)
  assert.deepEqual(thirdRowText, ['#1', '600', '2秒', '—', '0.5秒', '400 tok/s'])
  // 轮合计行与步骤行同列对齐，首列合并轮次与步数
  const turnRows = nodes.filter(node => typeof node.props?.className === 'string'
    && node.props.className.includes('ds-ts-turnLine'))
  assert.equal(turnRows.length, 1)
  // 后面只跟着第 4 轮第 1 步（而且它就是最后一行）：不画分割线，避免贴着底部分隔线
  assert.equal(turnRows[0].props.className.includes('ds-ts-turnBreak'), false)
  const turnCells = flatten(turnRows[0]).filter(node => node.type === 'td')
  assert.equal(turnCells.length, 6)
  assert.deepEqual(turnCells.map(cell => textOf(cell)),
    ['3 轮(2步)', '1.3K', '2秒', '0.2秒', '0.5秒', '833 tok/s'])
})

test('面板历史（本步口径）：轮合计行与步骤行共用表头，无反馈步数改为悬停提示', () => {
  const { module, React } = loadClient()
  const view = sampleView()
  const t = createTranslate(module.DICTIONARIES)

  React.__reset()
  const tree = module.TokenSpeedPanel({
    view, mode: 'step', onMode: () => {}, t, now: 12_000, panelRef: { current: null },
  })
  const nodes = flatten(tree)
  const text = textOf(tree)
  // 与上方表头共用列，不再拼成一整行"标题 + 描述"
  assert.match(text, /步 输出 token 模型用时 工具用时 TTFT 速度/)
  const turnRows = nodes.filter(node => typeof node.props?.className === 'string'
    && node.props.className.includes('ds-ts-turnLine'))
  assert.equal(turnRows.length, 1)
  const turnRowText = textOf(turnRows[0])
  assert.doesNotMatch(turnRowText, /第 3 轮/)
  assert.doesNotMatch(turnRowText, /·/)
  // 第 3 轮：1250 token / 1500ms = 833 tok/s，2 步里 1 步有反馈
  assert.equal(turnRows[0].props.title, '1 步无反馈')

  // 换轮后上一轮的步骤记录没有被销毁：两轮各 1 步 + 1 行合计 = 4 条历史
  assert.equal(view.recent.length, 4)
  assert.deepEqual(view.recent.map(entry => entry.kind), ['step', 'step', 'turn', 'step'])
})

test('面板历史（本步口径）：轮合计在历史末尾时不画分割线，避免叠出两条线', () => {
  const { module, React } = loadClient()
  const t = createTranslate(module.DICTIONARIES)
  // 第 1 轮结束、第 2 轮刚开始还没有步骤：窗口是 [step, turn]，轮合计就是最后一行
  const view = viewFromEvents([
    { type: 'turn/start', time: 1_000, data: { turn: 1 } },
    { type: 'step/start', time: 1_100, data: { turn: 1, step: 1 } },
    message(1, 1, 2_000, 1_500, 30),
    { type: 'step/end', time: 2_100, data: { turn: 1, step: 1 } },
    { type: 'turn/end', time: 2_200, data: { turn: 1 } },
    { type: 'turn/start', time: 5_000, data: { turn: 2 } },
  ])
  assert.deepEqual(view.recent.map(entry => entry.kind), ['step', 'turn'])

  React.__reset()
  const nodes = flatten(module.TokenSpeedPanel({
    view, mode: 'step', onMode: () => {}, t, now: 6_000, panelRef: { current: null },
  }))
  const turnRows = nodes.filter(node => typeof node.props?.className === 'string'
    && node.props.className.includes('ds-ts-turnLine'))
  assert.equal(turnRows.length, 1)
  assert.equal(turnRows[0].props.className.includes('ds-ts-turnBreak'), false)
  assert.equal(nodes.some(node => typeof node.props?.className === 'string'
    && node.props.className.includes('ds-ts-turnBreak')), false)
})

test('面板历史（本步口径）：轮合计之后是多于一行步骤时，分割线画在轮合计下方', () => {
  const { module, React } = loadClient()
  const t = createTranslate(module.DICTIONARIES)
  const view = viewFromEvents([
    { type: 'turn/start', time: 1_000, data: { turn: 1 } },
    { type: 'step/start', time: 1_100, data: { turn: 1, step: 1 } },
    message(1, 1, 2_000, 1_500, 100),
    { type: 'step/end', time: 2_100, data: { turn: 1, step: 1 } },
    { type: 'step/start', time: 2_200, data: { turn: 1, step: 2 } },
    message(1, 2, 3_000, 2_600, 50),
    { type: 'step/end', time: 3_100, data: { turn: 1, step: 2 } },
    { type: 'turn/end', time: 3_200, data: { turn: 1 } },
    { type: 'turn/start', time: 5_000, data: { turn: 2 } },
    { type: 'step/start', time: 5_100, data: { turn: 2, step: 1 } },
    message(2, 1, 6_000, 5_500, 20),
    { type: 'step/end', time: 6_100, data: { turn: 2, step: 1 } },
    { type: 'step/start', time: 6_200, data: { turn: 2, step: 2 } },
    message(2, 2, 7_000, 6_500, 10),
    { type: 'step/end', time: 7_100, data: { turn: 2, step: 2 } },
  ])
  assert.deepEqual(view.recent.map(entry => entry.kind), ['step', 'step', 'turn', 'step', 'step'])

  React.__reset()
  const nodes = flatten(module.TokenSpeedPanel({
    view, mode: 'step', onMode: () => {}, t, now: 8_000, panelRef: { current: null },
  }))
  const rows = nodes.filter(node => typeof node.props?.className === 'string'
    && node.props.className.includes('ds-ts-line')
    && !node.props.className.includes('ds-ts-lineHead'))
  // 表格顺序：轮 1 的步骤 → 轮 1 合计（带分割线） → 轮 2 的步骤
  assert.deepEqual(rows.map(row => row.props.className.includes('ds-ts-turnLine') ? 'turn' : 'step'),
    ['step', 'step', 'turn', 'step', 'step'])
  assert.equal(rows[2].props.className.includes('ds-ts-turnBreak'), true)
  assert.equal(rows[0].props.className.includes('ds-ts-turnBreak'), false)
  assert.equal(rows[3].props.className.includes('ds-ts-turnBreak'), false)
})

test('面板历史（本步口径）：单步轮与轮合计合成一行；无反馈的轮 token 显示占位符', () => {
  const { module, React } = loadClient()
  const t = createTranslate(module.DICTIONARIES)
  // 第 1 轮只有一步且被中断（没有 usage）；第 2 轮正常两步
  const view = viewFromEvents([
    { type: 'turn/start', time: 1_000, data: { turn: 1 } },
    { type: 'step/start', time: 1_000, data: { turn: 1, step: 1 } },
    {
      type: 'assistant/message',
      time: 2_000,
      data: {
        turn: 1,
        step: 1,
        message: { source: { provider: 'p', model: 'm' } },
        stream: [{ type: 'chunk', time: 1_500, chunk: { type: 'text-delta', index: 0, text: 'a' } }],
        interrupted: true,
      },
    },
    { type: 'step/end', time: 2_100, data: { turn: 1, step: 1 } },
    { type: 'turn/end', time: 2_200, data: { turn: 1 } },
    { type: 'turn/start', time: 3_000, data: { turn: 2 } },
    { type: 'step/start', time: 3_100, data: { turn: 2, step: 1 } },
    message(2, 1, 4_000, 3_500, 10),
    { type: 'step/end', time: 4_100, data: { turn: 2, step: 1 } },
    { type: 'step/start', time: 4_200, data: { turn: 2, step: 2 } },
    message(2, 2, 5_000, 4_500, 20),
    { type: 'step/end', time: 5_100, data: { turn: 2, step: 2 } },
  ])
  // 数据里两条都在：被中断的单步 + 它的轮合计
  assert.deepEqual(view.recent.map(entry => entry.kind), ['step', 'turn', 'step', 'step'])
  assert.equal(view.recent[0].miss, 'no-usage')

  React.__reset()
  const nodes = flatten(module.TokenSpeedPanel({
    view, mode: 'step', onMode: () => {}, t, now: 6_000, panelRef: { current: null },
  }))
  const rows = nodes.filter(node => typeof node.props?.className === 'string'
    && node.props.className.includes('ds-ts-line')
    && !node.props.className.includes('ds-ts-lineHead'))
  // 单步轮的步骤行被合并进轮合计行，只剩 1 条轮行 + 第 2 轮的两步
  assert.deepEqual(rows.map(row => row.props.className.includes('ds-ts-turnLine') ? 'turn' : 'step'),
    ['turn', 'step', 'step'])
  const turnCells = flatten(rows[0]).filter(node => node.type === 'td').map(cell => textOf(cell))
  // 1 轮(1步) / token —（没有 usage，不是 0）/ 模型 1秒 / 工具 — / TTFT 0.5秒 / 速度 —
  assert.deepEqual(turnCells, ['1 轮(1步)', '—', '1秒', '—', '0.5秒', '—'])
  assert.equal(rows[0].props.title, '1 步无反馈')
  // 第 2 轮的步骤照常保留
  assert.deepEqual(
    rows.slice(1).map(row => flatten(row).filter(node => node.type === 'td').map(cell => textOf(cell))),
    [
      ['#1', '10', '0.9秒', '—', '0.4秒', '20 tok/s'],
      ['#2', '20', '0.8秒', '—', '0.3秒', '40 tok/s'],
    ],
  )

  // 「本轮」表里，没有任何有反馈步骤的轮也不再显示假的 0 token
  React.__reset()
  const turnNodes = flatten(module.TokenSpeedPanel({
    view, mode: 'turn', onMode: () => {}, t, now: 6_000, panelRef: { current: null },
  }))
  const turnRows = turnNodes.filter(node => typeof node.props?.className === 'string'
    && node.props.className.includes('ds-ts-turnRow')
    && !node.props.className.includes('ds-ts-lineHead'))
  assert.equal(turnRows.length, 2)
  assert.deepEqual(
    flatten(turnRows[0]).filter(node => node.type === 'td').map(cell => textOf(cell)),
    ['第 1 轮', '1 步', '—', '1秒', '—', '0.5秒', '—'],
  )
})

test('面板历史（本轮口径）：只显示每轮汇总表，不列步骤', () => {
  const { module, React } = loadClient()
  const view = sampleView()
  const t = createTranslate(module.DICTIONARIES)

  React.__reset()
  const tree = module.TokenSpeedPanel({
    view, mode: 'turn', onMode: () => {}, t, now: 12_000, panelRef: { current: null },
  })
  const nodes = flatten(tree)
  const text = textOf(tree)

  // 本轮口径的历史区只有「每轮」表：没有「步骤历史」、没有 #步号行
  assert.match(text, /每轮/)
  assert.doesNotMatch(text, /步骤历史/)
  const lineRows = nodes.filter(node => typeof node.props?.className === 'string'
    && node.props.className.includes('ds-ts-line')
    && !node.props.className.includes('ds-ts-lineHead'))
  assert.equal(lineRows.length, 0)
  const turnRows = nodes.filter(node => typeof node.props?.className === 'string'
    && node.props.className.includes('ds-ts-turnRow')
    && !node.props.className.includes('ds-ts-lineHead'))
  assert.equal(turnRows.length, 2)
  // 第 3 轮合计：2 步 / 1.3K token / 模型 2秒 / 工具 0.2秒 / 0.5秒 TTFT / 833 tok/s
  const firstTurnText = flatten(turnRows[0]).filter(node => node.type === 'text').map(node => node.text)
  assert.deepEqual(firstTurnText, ['第 3 轮', '2 步', '1.3K', '2秒', '0.2秒', '0.5秒', '833 tok/s'])
  // 第 4 轮（当前轮）：1 步 / 600 token ...
  const secondTurnText = flatten(turnRows[1]).filter(node => node.type === 'text').map(node => node.text)
  assert.deepEqual(secondTurnText, ['第 4 轮', '1 步', '600', '2秒', '—', '0.5秒', '400 tok/s'])
  assert.equal(turnRows[1].props['data-current'], '1')
  assert.equal(turnRows[0].props['data-current'], '0')
  // 表头七列
  const head = nodes.find(node => typeof node.props?.className === 'string'
    && node.props.className.includes('ds-ts-turnRow') && node.props.className.includes('ds-ts-lineHead'))
  const headText = flatten(head).filter(node => node.type === 'text').map(node => node.text)
  assert.deepEqual(headText, ['轮次', '步数', '输出 token', '模型用时', '工具用时', 'TTFT', '平均速度'])
})

test('面板历史（本轮口径）：旧宿主没有 turnHistory 时从 recent 的轮合计行兜底', () => {
  const { module, React } = loadClient()
  const t = createTranslate(module.DICTIONARIES)
  const view = { ...sampleView() }
  delete view.turnHistory          // 模拟还没 reload 的旧宿主（没有新字段）
  assert.equal(Array.isArray(view.recent), true)

  React.__reset()
  const nodes = flatten(module.TokenSpeedPanel({
    view, mode: 'turn', onMode: () => {}, t, now: 12_000, panelRef: { current: null },
  }))
  const turnRows = nodes.filter(node => typeof node.props?.className === 'string'
    && node.props.className.includes('ds-ts-turnRow')
    && !node.props.className.includes('ds-ts-lineHead'))
  // 兜底：recent 里的一条旧轮合计 + 用 turnStats 现拼的当前轮
  assert.equal(turnRows.length, 2)
  const texts = turnRows.map(row => flatten(row).filter(node => node.type === 'text').map(node => node.text))
  assert.deepEqual(texts[0], ['第 3 轮', '2 步', '1.3K', '2秒', '0.2秒', '0.5秒', '833 tok/s'])
  assert.deepEqual(texts[1], ['第 4 轮', '1 步', '600', '2秒', '—', '0.5秒', '400 tok/s'])
})

test('面板历史：本轮口径下无反馈的轮在行上给出提示', () => {
  const { module, React } = loadClient()
  const t = createTranslate(module.DICTIONARIES)

  React.__reset()
  const nodes = flatten(module.TokenSpeedPanel({
    view: sampleView(), mode: 'turn', onMode: () => {}, t, now: 12_000, panelRef: { current: null },
  }))
  const turnRows = nodes.filter(node => typeof node.props?.className === 'string'
    && node.props.className.includes('ds-ts-turnRow') && !node.props.className.includes('ds-ts-lineHead'))
  assert.equal(turnRows[0].props.title, '1 步无反馈')
  assert.equal(turnRows[1].props.title, undefined)
})

test('面板历史：不再渲染进度条', () => {
  const { module, React } = loadClient()
  const t = createTranslate(module.DICTIONARIES)

  React.__reset()
  const nodes = flatten(module.TokenSpeedPanel({
    view: sampleView(), mode: 'step', onMode: () => {}, t, now: 12_000, panelRef: { current: null },
  }))
  const barNodes = nodes.filter(node => typeof node.props?.className === 'string'
    && (node.props.className.includes('ds-ts-bar') || node.props.style?.width !== undefined))
  assert.deepEqual(barNodes, [])
})

test('面板：生成中提示哪一步在跑、已经跑了多久', () => {
  const { module, React } = loadClient()
  const view = generatingView()
  const t = createTranslate(module.DICTIONARIES)
  assert.equal(view.phase, 'generating')

  React.__reset()
  const text = textOf(module.TokenSpeedPanel({
    view, mode: 'turn', onMode: () => {}, t, now: view.openStartedAt + 12_300, panelRef: { current: null },
  }))
  assert.match(text, /第 1 步生成中/)
  assert.match(text, /已进行 12\.3秒/)
  // 还没有任何可用反馈时，速度就是占位符
  assert.match(text, /—/)
})

test('面板：步骤历史在最上方（口径按钮之前），两个板块之间有横线分隔', () => {
  const { module, React } = loadClient()
  const t = createTranslate(module.DICTIONARIES)

  for (const mode of ['step', 'turn']) {
    React.__reset()
    const nodes = flatten(module.TokenSpeedPanel({
      view: sampleView(), mode, onMode: () => {}, t, now: 12_000, panelRef: { current: null },
    }))
    const headIndex = nodes.findIndex(node => node.props?.className === 'ds-ts-head')
    const historyIndex = nodes.findIndex(node => node.props?.className === 'ds-ts-history')
    const modesIndex = nodes.findIndex(node => node.props?.className === 'ds-ts-modes')
    const rowsIndex = nodes.findIndex(node => node.props?.className === 'ds-ts-rows')
    // 顺序：标题 → 步骤历史 → 分隔线 → 口径按钮 → 明细块
    assert.ok(headIndex >= 0 && headIndex < historyIndex)
    assert.ok(historyIndex < modesIndex, `${mode}: history 应在口径按钮之前`)
    assert.ok(modesIndex < rowsIndex, `${mode}: 口径按钮应在明细块之前`)
    const ruleIndex = nodes.findIndex(node => node.props?.className?.includes('ds-ts-rule-mid'))
    assert.ok(ruleIndex > historyIndex && ruleIndex < modesIndex, `${mode}: 两个板块之间要有横线`)
  }
})

test('面板：口径按钮回调到上层，用于切换并落盘', () => {
  const { module, React } = loadClient()
  const t = createTranslate(module.DICTIONARIES)
  const chosen = []

  React.__reset()
  const tree = module.TokenSpeedPanel({
    view: sampleView(), mode: 'turn', onMode: mode => chosen.push(mode), t, now: 12_000, panelRef: { current: null },
  })
  const buttons = flatten(tree).filter(node => node.type === 'button')
  assert.equal(buttons.length, 2)
  assert.equal(buttons[0].props['aria-pressed'], 'false')
  assert.equal(buttons[1].props['aria-pressed'], 'true')
  buttons[0].props.onClick()
  assert.deepEqual(chosen, ['step'])
})

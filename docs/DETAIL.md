# 输出速度

在输入框下方的停靠区显示**输出速度（tok/s）**：胶囊给一个数，点开是明细面板，
可在「本步」与「本轮」之间切换，并查看随口径变化的历史。历史区位于面板最上方
（口径按钮之前，之后有横线分隔）。

## 它显示什么

- **本步**：最近一次结算的步骤（一次模型请求，含它的工具阶段）的生成速度。
- **本轮**：当前（或上一）轮里所有**有反馈**步骤的解码耗时加权平均速度。
- 面板明细：输出 token、模型用时（步开始 → 消息落盘）、工具调用用时（本步调用到结果之和）、
  首字延迟、有反馈的步骤比例、本轮已用时间。
- **步骤历史（「本步」口径）**：每轮 + 每步的组合表，每行五个事实——输出 token、模型用时、
  工具用时、TTFT、速度；换轮时上一轮的步骤记录不会消失，两轮之间会多出一行**上轮合计**
  （首列合并成 `N 轮(步数)`，其余数值按列对齐；无反馈步数放在悬停提示里；
  只有一步的轮合并成那一行，没有反馈的轮 token 显示「—」）。
- **每轮汇总（「本轮」口径）**：只显示每轮，一行一轮（轮次 / 步数 / 输出 token /
  模型用时 / 工具用时 / TTFT / 平均速度），含已结束轮与当前轮的实时快照；不列步骤。

## 数字从哪来

只有两个来源，都是 DSH 已经落盘的既成事实：

1. **厂商上报的 token**：请求结束时 API 返回的 `usage.outputTokens`，随 `assistant/message`
   一起进会话日志。
2. **持久化时间戳**：`step/start`、同一条消息内嵌流里首个 token 的时间、消息落盘时间，以及
   `tool/call` → `tool/result` 的派发与返回时间。

`速度 = 输出 token ÷ 解码耗时`（首 token → 消息落盘）。模型用时与工具调用用时和 DSH 内置的
`sessionStats`（`llmMs` / `toolMs`）同一口径，两处读数可以互相对照。

## 为什么数字会"跳一下"才出来

token 数只能等 API 在请求结束时回送，所以：

- 正在生成时，胶囊显示的是上一次结算的真实值（带呼吸点），不会跳动在一个猜出来的数上；
- 消息落盘后，该步数字立刻更新，不用等工具阶段结束。

## 没有反馈时

不估算。厂商没上报 token、或流里没有可用首 token 时间时，该步在历史里留下"—"标记
（鼠标悬停给出原因：未上报 token / 缺少首字时间），不参与任何速度聚合，面板会写明
本轮有几步被排除。

用字符数折算 token（例如 4 字节 = 1 token）会把不可知的量伪装成精确读数，本插件不做这件事。

## 开销

- 每个会话事件一次常数时间的纯折叠，不拦截模型流、不为每个增量挂钩子；
- 没有定时器与轮询，浏览器只在面板打开时有一个 1 秒刷新；
- 步骤与轮合计分开存（默认保留 1000 步与 200 轮），各裁各的、互不挤占；状态随投影检查点缓存，刷新页面后不需要重算整段历史；
- 每个会话（含每个 sub agent）各自独立统计，互不干扰。

## 限制

- 提供方不上报 usage 时没有速度（设计选择）。
- 面板里的「本轮用时」按 1 秒粒度刷新。
- 工具用时逐调用累加，并行调用会把重叠时长算两次（内置统计同样如此）；未返回的调用不计。
- 被取消/失败的步骤没有落盘消息，模型用时显示「—」。
- 历史窗口有上限；更久远的记录不在面板里翻页。
- 只覆盖**输出侧**速度；输入侧与缓存命中请看自带的使用量胶囊。

## English summary

A composer-dock pill showing exact output speed (tok/s) for the current step or the current
turn, computed only from provider-reported `usage` and persisted stream timestamps. History
follows the selected scope: in Step mode it is a combined turn + step table (tokens, model
time, tool time, TTFT and speed per step, with a per-turn summary row between turns); in Turn
mode it shows one summary row per turn. Model and tool-call times match DSH's built-in
`sessionStats`. Nothing is estimated: a step without usage feedback shows dashes and stays out
of the aggregate. A per-session projection folds committed events in constant time, so every
session and subagent is measured in the background without touching the streaming hot path.

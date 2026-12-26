# 设计文档

本目录保存 ci-kit 的设计文档。每份文档描述一个能力的**为什么**和**怎么做**，实现代码以文档为准；文档与代码不一致时，先确认哪一方是过期的。

## 目录

| 文档 | 主题 | 状态 |
| --- | --- | --- |
| [2026-12-26-lessons-from-practice/](2026-12-26-lessons-from-practice/README.md) | 从项目实践中改进 ci-kit，覆盖[流水线](2026-12-26-lessons-from-practice/01-pipeline.md)、[模型与 Agent](2026-12-26-lessons-from-practice/02-ai-and-agent.md)、[Vercel AI SDK 实测](2026-12-26-lessons-from-practice/02-ai-sdk-experiment.md)和 [Codex CLI 实测](2026-12-26-lessons-from-practice/02-agent-experiment.md) | 流水线、AI SDK、[Agent](../../packages/agent/README.md) 和 [Release 核对](2026-12-26-lessons-from-practice/04-verified-releases.md) 已实现 |
| [Review](2026-12-26-lessons-from-practice/05-review.md) | 增量范围、[AI 与 Pipeline 联动](2026-12-26-lessons-from-practice/05-review-runtime.md)、[`reviewLoop()` 和 `aiReviser()`](2026-12-26-lessons-from-practice/05-review-loop.md) | [已实现并验证](2026-12-26-lessons-from-practice/05-review-runtime.md#接入验证记录) |
| [roundtable/](roundtable/README.md) | 圆桌基础设计与[讨论策略改造](2026-12-26-lessons-from-practice/03-roundtable.md)、[AI 和 Pipeline 联动](2026-12-26-lessons-from-practice/03-roundtable-runtime.md) | [已实现并完成三种场景验证](../../packages/roundtable/README.md) |

## 约定

- 一个能力一个目录，目录内 `README.md` 是索引，其余文件按主题拆分。
- 文档中的参数表是**契约**：代码里的字段名、默认值、报错行为必须与文档一致。
- 未定的问题集中放在各文档的「待定问题」一节，并标明默认取向；决定后同步删除该条目。

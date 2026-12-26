# 成本、重试与续跑

[运行模型](04-runtime.md)介绍讨论流程和裁决。这里说明一次讨论如何控制请求、处理失败和恢复进度。

## 成本控制

| 控制项 | 作用 |
| --- | --- |
| `durationMs` | 到期后停止开启新一轮发言 |
| `maxPoolTokens` | 限制发言池大小，优先保留近期发言 |
| `seat.maxTokens` | 限制单次模型输出 |
| `ai.budget` | 可选的共享请求预算。每次模型请求都计数，包括重试和工具调用后的后续请求 |

预算耗尽时记录 `budget-exhausted`。内存中的预算不会自动跨进程恢复。项目需要把已发生的用量计入下一次执行的额度。

### 思考型模型

部分模型的推理和正文共用 `max_tokens`。发言池越长，推理可能占用越多额度，导致正文为空。可在 `table.md` 中设置 `reasoningEffort`，省略时使用厂商默认值。按模型实际支持的档位选择，并检查输出是否完整。

## 失败与退路

| `fallback` | 行为 |
| --- | --- |
| `skip`（默认） | 记录失败并停止该席位的发言。其余席位继续讨论，缺席不计作同意 |
| `retry` | 普通发言遇到允许重试的错误时，等待后最多追加一次调用。仍失败则退出该席位 |
| `abort` | 终止会议，记录触发失败的席位和原因 |

默认关闭 SDK 重试。席位只重试标记为 `retryable` 的 `quota`、`server` 和 `output` 错误。网络中断时可能已经计费，席位不会自动重放。配置、凭据和请求参数错误需要先修正。开场发言另按 `opening.fallback` 处理。

在 `runRoundtable()` 中指定 `ai.retries`，或在 `discuss()` 中指定 `transportRetries`，就由 SDK 独自管理重试。显式传入 `0` 会同时关闭两层重试。

`discuss({ signal })` 收到取消信号后停止新调用。开场还受独立超时控制。已经发送的请求可能计费，注入的调用函数要响应 `signal`。

### 只剩一个存活席位

如果没有同伴发言，席位按照等待规则结束。仍有未完成内容时可以再发言一次，时间到期后停止。

## 幂等与续跑

使用 `--resume <run-dir>` 恢复已有目录。新建会议会独立执行。已结束的会议只恢复记录。配置指纹变化时需要新建会议。

恢复前通过 `inspectRoundtable` 核对仍在等待结果的调用。只有项目确认可以再次计费时，才把对应的 `turnId` 加到 `resumeRoundtable` 的 `retryTurns` 中。

### 续跑怎么做

- 已产生的发言保留在池里，作为前序发言
- 剩余时间 = `durationMs - (now - startedAt)`
- 剩余时间不足则直接进入裁决

### 状态机

| 状态 | 含义 | 是否终态 |
| --- | --- | --- |
| `running` | 正在讨论 | 否 |
| `passed` | 裁决通过 | 是 |
| `rejected` | 轮次用尽仍未通过 | 是 |
| `aborted` | 触发 `abort` | 是 |
| `failed` | 配置或环境错误 | 是 |

`finishedAt` 只有终态才写。

## 上下文（context）

圆桌不采集，`context` 由调用方传入，原样分发给所有席位。

| 形态 | 说明 |
| --- | --- |
| 字符串 | 直接作为文本上下文 |
| 数组 | 逐条编号后分发 |

`context` 与发言池是两回事：前者是外部材料，后者是讨论过程。

## CLI 形态

```bash
ci-kit-roundtable init .ci-kit/roundtable
ci-kit-roundtable check --config .ci-kit/roundtable
ci-kit-roundtable run --config .ci-kit/roundtable --topic "检查本次变更" --out roundtable-out
ci-kit-roundtable run --config .ci-kit/roundtable --context-file changes.md
```

`--topic` 可省略，由席位按会议规则开场。`--context` 接收文本，`--context-file` 从文件读取，两者都可重复。长文本建议使用文件，避免 PowerShell 改写引号和换行。

`check` 不产生付费调用，适合放进 CI 前置检查。

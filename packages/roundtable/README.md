# @ci-kit/roundtable

在 Node.js 22+ 中运行多席位讨论。项目通过 `table.md` 声明讨论目标和行为，在 `seats/*.md` 定义角色。省略新增字段时沿用原来的并发讨论和裁决规则。

## 初始化配置

`npx @ci-kit/roundtable init .ci-kit/roundtable` 生成软件变更讨论示例。四个席位分别关注行为、兼容性、故障恢复和测试。执行 `npx @ci-kit/roundtable check --config .ci-kit/roundtable` 可以离线检查配置。

运行时只读取项目指定的配置。旧版示例中的 `seat.sees` 已移除。自定义配置请删除这个字段并保留自己的角色。只有确定要覆盖示例时才使用 `init --force`。

## ci-kit 自身的发版圆桌

```yaml
mode: conversation
durationMs: 180000
discussion:
  opening:
    seat: gintoki
    timeoutMs: 30000
    fallback: continue
  speaking:
    minStatements: 4
    maxStatements: 5
```

开场引用席位文件里的 `id`。开场白写入共享发言池后，其他席位才构建首次请求。`minStatements` 决定何时提供结束工具，`maxStatements` 限制有效台词数。时间截止或服务失败可能提前结束。各席位可以在 `seat` 下分别覆盖这两个值。

```ts
import { createRequestBudget } from '@ci-kit/ai'
import { runRoundtable } from '@ci-kit/roundtable'

const budget = createRequestBudget(100)
const result = await runRoundtable({
  configDir: '.ci-kit/roundtable/release-review',
  topic: '最近一次发版',
  context: releaseNotes,
  ai: {
    provider: 'minimax-cn',
    model: 'MiniMax-M4',
    retries: 0,
    budget: budget.child(20)
  },
  onEvent(event) {
    if (event.type === 'statement.completed')
      console.log(event.seatId, event.statementCount)
  }
})

console.log(result.summary.conversation, result.summary.metrics)
```

`result.used` 保留历史含义，统计历次讨论记录条数。有效台词、模型 HTTP 请求和业务工具调用分别见 `summary.metrics.statements`、`requests` 和 `toolCalls`。请求数未知时返回 `null`，Token 统计缺失时 `usageComplete` 为假。`onUsage` 上报本次新增用量，可传给 Pipeline 的 `ctx.usage`。自定义 `callText(request, turn)` 应将 `request` 转交给 AI 客户端，避免丢失预算和请求记录回调。原单参数调用仍可使用。

## 方案和评审

`mode: review` 要求有有效投票，再按权重和否决规则裁决。`mode: proposal` 要求交付完整方案，字符串字段写在 `output.fields` 下。设置 `output.strategy: single` 时采用最后一份有效的完整提交，`merge` 允许合并同一次讨论中的字段。查看 `summary.output` 和 `summary.submittedBy` 核对来源。

需要数字、数组或嵌套对象时，在 `table.md` 只声明 `mode: proposal`，由 Zod 4 对象提供字段和本地校验。此入口始终选取单次提交，使用带有 `toJSONSchema` 的同步 schema。

```ts
import { runTypedRoundtable } from '@ci-kit/roundtable/zod'
import { z } from 'zod'

const result = await runTypedRoundtable({
  configDir: '.ci-kit/change-review',
  schema: z.strictObject({
    changeId: z.string().min(1),
    title: z.string().min(1),
    affectedLines: z.array(z.int()).min(1)
  })
})

if (result.status === 'passed')
  console.log(result.output?.affectedLines)
```

`inspectTypedRoundtable` 和 `resumeTypedRoundtable` 使用原 schema 重新验证。工具实现、输入材料版本或无法体现在 JSON Schema 中的校验逻辑改变时，同步更新 `inputVersion`。

## 接入 Pipeline

下面的业务阶段管理一场会。`runId` 用于稳定定位会议目录，首次执行会独占创建该目录。恢复时使用 `runDir`。同一个逻辑任务应通过 CI 互斥，跨 Runner 时分别保存流水线和会议状态。

```ts
import { join } from 'node:path'
import { defineStage } from '@ci-kit/pipeline'
import { inspectRoundtable, resumeRoundtable, runRoundtable } from '@ci-kit/roundtable'

const options = {
  configDir: '.ci-kit/change-review',
  topic: '检查本次接口变更对已有调用的影响',
  context: JSON.stringify(materials),
  inputVersion: 'change-review-v1'
}
const runId = `issue-${issueNumber}-review`
const outDir = 'meetings'
const restore = {
  ...options,
  runDir: join(outDir, runId)
}

const meeting = defineStage({
  name: 'change-review',
  effect: 'paid',
  input: { ...options, runId },
  async run(ctx) {
    return (await runRoundtable({
      ...options,
      outDir,
      runId,
      onUsage: ctx.usage
    })).summary
  },
  async recover() {
    const check = await inspectRoundtable(restore)
    if (check.status === 'completed')
      return { status: 'completed', value: check.summary }
    if (check.status === 'resumable') {
      return {
        status: 'resume',
        resume: async ctx => (await resumeRoundtable({ ...restore, onUsage: ctx.usage })).summary
      }
    }
    return { status: 'unknown' }
  }
})
```

直接使用 `discuss({ signal })` 时，取消信号也会传给开场与后续发言。自定义 `callText` 应响应请求里的 `signal`。取消会停止后续调用，已经发出的请求仍可能计费。

`discuss()` 和 `runRoundtable()` 默认关闭 SDK 重试。设置 `fallback: retry` 的席位在普通发言遇到可重试且非网络的错误时最多再试一次。显式指定 `transportRetries` 或 `ai.retries` 时由 SDK 独自处理，设为 `0` 可禁用两层重试。单独调用 `callSeat()` 默认只发起一轮调用。

`inspectRoundtable` 只读检查，发现中断的请求时返回 `blocked` 和 `pending`。用 `turnId`、`seatId` 和 `requestIds` 核对已发出的请求。只有接受可能再次计费时才将对应的 `turnId` 作为 `retryTurns` 传给 `resumeRoundtable`。不要自动批准整份列表。若已完成的业务操作无法安全重放，先由项目处理。内存请求预算不会自动跨进程恢复。

完整会议记录和状态文件包含讨论材料及工具结果，应存放在受限目录。公开展示建议只取 `summary.conversation` 和脱敏的 `summary.failures`。历史记录可用 `extractConversation`、`extractFailures`、`extractOutput` 读取。

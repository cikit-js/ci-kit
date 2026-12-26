# @ci-kit/review

用于 CI 的增量检查和修订循环，支持 Node.js 22+。核心无运行时依赖。项目提供检查逻辑、模型输入、权限、判断标准和数据写入。ci-kit 只调度这些回调，核对返回范围和实际差异，记录结果与消耗。

| 入口 | 额外依赖 | 用途 |
| --- | --- | --- |
| `@ci-kit/review` | 无 | 快照、差异、覆盖记录、单轮检查与可选循环 |
| `@ci-kit/review/ai` | `@ci-kit/ai`、`zod` 4 | 给检查与候选修改生成严格的工具参数 |
| `@ci-kit/review/pipeline` | `@ci-kit/pipeline` | 付费步骤、批次恢复和新增用量 |

## 从单轮开始

下面用项目自己的 CI 配置检查示例说明调用方式。检查器只对分配的目标和规则提交结果。策略可以读取本轮新结果及以前仍有效的结果。

```ts
import { createSnapshot, defineReview, verifyReview } from '@ci-kit/review'

const snapshot = createSnapshot({
  blocks: [
    { id: 'timeout', kind: 'duration', value: 0 },
    { id: 'attempts', kind: 'count', value: 2 }
  ]
})

const review = defineReview({
  reviewers: [
    {
      id: 'config',
      version: '1',
      rules: [
        { id: 'positive', scope: 'block', version: '1' }
      ],
      run: batch => batch.tasks.map(({ target, rule }) => {
        const value = batch.snapshot.blocks.find(block => block.id === target)!.value
        return {
          rule,
          target,
          result: typeof value === 'number' && value > 0,
          evidence: value
        }
      })
    }
  ],
  policy: {
    version: '1',
    decide({ checked, reused }) {
      const accepted = [
        ...checked,
        ...reused
      ].every(entry => entry.check.result === true)
      return {
        status: accepted ? 'passed' : 'revise'
      }
    }
  }
})

const first = await review.run({ snapshot })
const updated = createSnapshot({
  blocks: [
    { ...snapshot.blocks[0]!, value: 30 },
    snapshot.blocks[1]!
  ]
})
const second = await review.run({ snapshot: updated, previous: first })
if (second.receipt)
  verifyReview(second.receipt, second, updated, review)
```

- 快照使用可无损序列化的 JSON。为块和来源分配稳定 ID。二进制文件使用内容摘要。`dependencies` 引用块，`sources` 引用独立来源。`compareSnapshots` 和 `planReview` 也能单独使用。
- `block` 关注自身与直接来源，`related` 沿依赖图传播，`document` 检查整份有序输入。需要按顺序失效时设 `ordered`，无法精确匹配来源时设 `allSources`。`kinds` 限制适用类型。改变提示词、模型、工具或检查代码时更新检查器版本。
- `batchSize` 限制单批任务数，`concurrency` 限制并行批次。每个任务必须有 `result` 和 `evidence`。项目可登记额外依赖。只读目标不能提交新结论。
- 新问题放在 `issues` 中。用稳定的 `key` 在同一目标和规则内去重。用 `updates` 引用旧问题 ID，附上状态与原因。漏报不会关闭问题。`policy.recheck` 可指定未解决问题是否复核，默认全部复核。删除目标保留历史，交给项目处理。
- `policy.decide` 必须显式返回 `passed`、`rejected`、`research` 或 `revise`。缺少策略、遗漏检查或执行失败都不会产生凭据。交付前从受信存储读取完整报告，再用 `verifyReview` 核对版本与结果。凭据本身不授予任何写权限。

## 可选修订循环

下面沿用上面的 `snapshot` 和 `review`。项目决定只改 `timeout`。传入的 `version` 标识动作选择、修改授权、提示词和修改回调的版本。

```ts
import { reviewLoop } from '@ci-kit/review'

const result = await reviewLoop({
  version: '1',
  snapshot,
  review,
  limits: { maxReviews: 2, maxRevisions: 1, maxResearch: 0 },
  plan: () => ({
    action: 'patch',
    targets: ['timeout'],
    issues: [],
    reason: '使用项目允许的超时值'
  }),
  revise: () => 30,
  apply: ({ snapshot, candidate }) => createSnapshot({
    blocks: snapshot.blocks.map(block => block.id === 'timeout'
      ? { ...block, value: candidate }
      : block),
    sources: snapshot.sources
  })
})
```

`result.history` 逐轮保存范围、计划和实际差异，`counts` 分开记录审核、修订与补查，`usage` 记录已知用量。只有 `verified` 为真时，当前版本才有项目通过记录。修改之后即使用量耗尽，也不能复用旧凭据。

| 项目动作 | 约束 |
| --- | --- |
| `patch` | 只能替换列出的已有块的值，不可移动、增删或改来源。`apply` 只构造副本 |
| `rewrite` | 目标必须为 `[DOCUMENT]`。允许重新分块，下一轮全部重审 |
| `research` | 使用 `research` 回调更新指定来源的值，不能改块。缺少新来源时先由项目在快照中声明来源 ID |
| `manual`、`stop` | 返回执行历史。人工修改后以新版本、最新快照和受信 `previous` 启动新循环 |

`verifyRevision({ before, after, plan, base })` 可独立核对实际差异，`base` 为授权时的快照指纹。越界、过期计划或回调异常会抛错。持久写入前项目还要校验目标版本并处理并发。

## 模型调用

```ts
import { createRequestBudget } from '@ci-kit/ai'
import { aiReviewer, aiReviser } from '@ci-kit/review/ai'
import { z } from 'zod/v4'

const ai = {
  budget: createRequestBudget(6),
  retries: 0
}
const reviewer = aiReviewer({
  id: 'project',
  version: '1',
  rules: projectRules,
  ai,
  system: projectCheckInstructions,
  input: (batch, keys) => buildCheckPrompt(batch, keys),
  schema: () => z.strictObject({
    result: z.boolean(),
    evidence: z.string()
  })
})
const revise = aiReviser({
  ai,
  system: projectRevisionInstructions,
  input: (context, keys) => buildRevisionPrompt(context, keys),
  schemaFor: () => z.number().int().positive()
})
```

把 `reviewer` 放进 `defineReview`，把 `revise` 传给 `reviewLoop`。模型输入由项目按需筛选并脱敏。`keys` 将 `k0` 等局部键绑定到检查任务或可写目标。前者通过 `checks` 返回逐项对象，后者通过 `changes` 返回候选。`apply` 接收按真实目标 ID 索引的候选对象。格式修复须显式设置 `repair: true`，仍会消耗请求预算。

并发请求必须共享同一个 `ai.budget`。`limits.maxTokens` 根据已知的输入与输出 Token 在动作之间检查，进行中的调用可能超出余额。`usage.unknown` 表示统计不完整。

## 接入 Pipeline

```ts
import { defineStage } from '@ci-kit/pipeline'
import { pipelineExecution } from '@ci-kit/review/pipeline'

const stage = defineStage({
  name: 'config',
  effect: 'paid',
  stepsOnly: true,
  cache: false,
  run: ctx => reviewLoop({
    ...projectLoopOptions,
    execution: pipelineExecution(ctx, { store, namespace: 'project' })
  })
})
```

- 每轮检查、计划和修改分别创建同级步骤。不要在另一个 `ctx.step` 内调用。单轮 `review.run` 也接受 `execution`。只有单轮使用时可以传入固定 `name`。
- `plan` 和 `policy` 应为无副作用的项目判断。付费调用放在检查、修订或补查回调。自定义实现通过第二个参数上报新增用量。AI 适配器自动记录。
- 为同一个运行提供独占执行和持久 `store`，不同流水线使用不同 `namespace`。记录含快照和项目结果，按敏感产物管理。恢复时由项目还原剩余预算。缓存历史不会再次计入 Pipeline 本次用量。
- 单独运行 `reviewLoop` 时，预算耗尽会返回 `budget-exhausted`。接入 Pipeline 后，步骤会抛出带有相应错误码的 `PipelineError`，防止父阶段缓存未完成的任务。
- 发送前预算耗尽或配置不合格分别报告 `budget-exhausted`、`invalid-config`。恢复预算或修复配置后，同一输入只执行剩余批次。已收到响应但无法使用时报告 `paid-invalid`，不会自动重新付费。存在任何结果不明的并发请求时，优先报告 `paid-unknown`。
- 批次发送前写入待核对记录，返回后逐批保存。请求状态未知、记录损坏或覆盖不全时，Pipeline 会阻止自动重发。`confirmRetry` 接收批次 ID、请求 ID、尝试编号和用量。只在项目有明确依据允许重新执行整个批次时返回 `true`。已成功的批次与步骤直接复用。

参见[设计和接入验证](../../ai-docs/design-docs/2026-12-26-lessons-from-practice/05-review-runtime.md)。

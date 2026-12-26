# 复核循环与修订适配器

[整体规划](README.md) · [快照、范围与覆盖](05-review.md) · [单轮调用与恢复](05-review-runtime.md)

**首版已实现。** 参见[使用说明](../../../packages/review/README.md)和[接入验证记录](05-review-runtime.md#接入验证记录)。

## 哪些逻辑放在 ci-kit

一次 CI 运行中，项目可能多次调用模型。ci-kit 可以记录每次调用基于哪个版本、允许返回哪些字段、结果是否完整，以及中断后能否安全继续。项目决定如何写作、怎样审核、哪些意见成立、是否改动以及最终如何处置。

| 接入方式 | ci-kit 提供 | 项目提供 |
| --- | --- | --- |
| 独立函数 | `createSnapshot()`、`planReview()`、`verifyRevision()` | 数据结构、稳定 ID、依赖、规则与可写范围 |
| 单轮 `review.run()` | 执行已注册的检查回调，核对覆盖，记录策略结果 | 检查实现、模型输入、结果含义和 `policy` |
| 可选 `reviewLoop()` | 顺序调度、版本校验、执行限制、历史与恢复 | `plan` 选择动作，`revise` 生成候选，`apply` 构造新快照，`research` 更新依据 |

三种方式可独立接入。`aiReviewer()` 和 `aiReviser()` 是可选的模型调用适配器。只接入其中一个时，另一个环节可以用项目代码、已有服务或人工流程。核心不依赖 AI、Zod 或 Pipeline。

## 一轮结束后谁决定下一步

`policy` 解释本轮结果，`plan` 结合项目权限和运行条件选择下一步。两者都由项目实现。`planReview()` 只计算下一轮的检查范围，不授予修改权限。

```ts
interface RevisionPlan {
  action: 'patch' | 'rewrite'
  targets: string[]
  issues: string[]
  reason: string
}

type NextAction
  = | RevisionPlan
    | { action: 'research', sources: string[], reason: string }
    | { action: 'manual' | 'stop', reason: string }
```

1. 冻结初始快照。调用 `review.run()`，等全部必审项提交有效结果，再读取项目策略结论。
2. 项目明确返回 `passed` 或 `rejected` 时结束。`incomplete` 和 `failed` 进入恢复流程，不调用修订模型。缺少项目结论时停止，禁止推断通过。
3. 对 `revise` 或 `research` 调用 `plan({ review, snapshot, history, remaining })`。记录动作、理由、授权范围、基准版本和项目配置版本。先校验动作与剩余额度，再执行相应回调。
4. 只将验证后的新快照交给下一轮。项目可以手动接管或停止。任何执行限制都不能把最后一轮改判为通过。

| 动作 | 项目提供的操作 | 调度器约束 |
| --- | --- | --- |
| `patch` | 为本次修改指定已有目标，生成候选并应用到副本 | 核对实际差异，按变化与依赖增量复核 |
| `rewrite` | 显式授权替换整份输入，项目定义新结构 | 要求完整替换授权，建立新基线并全量检查，旧记录只供追溯 |
| `research` | 指定来源并查询或更新证据 | 仅允许授权的来源变化，先复核再决定是否修改内容 |
| `manual` | 交给项目处理授权或人工修改 | 返回 `manual-required` 及恢复位置，不在 Runner 内等待 |
| `stop` | 项目主动结束并说明原因 | 返回 `stopped` 和最后一份报告，不生成通过凭据 |

项目策略返回 `research` 时，`plan` 只能选择 `research`、`manual` 或 `stop`。局部修改失败、额度不足或连续多轮未通过，都不能自动升级为重写。没有对应回调、存在未知 ID 或计划与授权冲突时，调用模型前就要报错。

## 如何校验一次修改

```text
项目授权 → 生成候选 → 项目校验并应用到副本 → 核对实际差异 → 保存新版本 → 重新计算检查范围
```

- 计划绑定执行时的快照和来源指纹。`targets` 是可写集合，`issues` 只关联本轮有效问题。能读到的上下文、被要求复核的目标和模型建议均不能扩大可写集合。
- `verifyRevision({ before, after, plan })` 比较真实快照。局部修改仅允许替换指定块的值。新增、删除、移动、改类型、改依赖、改来源或替换未授权附件都算越界。项目需把外部产物的内容摘要纳入快照。
- 重写需由项目授权完整文档目标，允许重新分块。仍校验结构、引用和来源权限。补查只更新授权来源，单独记录来源差异。
- 越界或基准过期时丢弃候选，保留原版本和错误记录，不截取部分结果写回。项目保存新版本时再次核对基准，防止覆盖并发人工修改。
- 技术校验成功只说明改动符合范围。问题是否解决由下一轮项目检查确认。修订回调不能写入通过结论或关闭问题。

## aiReviser() 如何限制返回值

```ts
import { reviewLoop } from '@ci-kit/review'
import { aiReviser } from '@ci-kit/review/ai'

const revise = aiReviser({
  ai: modelOptions,
  system: projectInstructions,
  input: buildRevisionInput,
  schemaFor: schemaForTarget
})

const result = await reviewLoop({
  version: revisionVersion,
  snapshot,
  review,
  plan: chooseAction,
  revise,
  apply: buildCandidateSnapshot,
  research: refreshSources,
  limits: { maxReviews: 3, maxRevisions: 2, maxResearch: 1 }
})
```

这里的 `review` 是项目用 `defineReview()` 注册的检查与策略。示例次数由调用方选择。`buildRevisionInput` 负责挑选必要的原值、意见、来源和只读上下文。`schemaForTarget` 按目标提供候选值的 Zod 类型，整份替换时提供完整对象类型。项目负责提示词、模型、凭据和数据脱敏。

适配器为本次授权目标生成局部键并保存映射。例如，项目只允许修改一个配置项时，提交给 [`typedText`](../../../packages/ai/src/zod.ts) 的约束等价于下例。

```ts
const schema = z.strictObject({
  changes: z.strictObject({
    k0: schemaForTarget(allowedTarget, context)
  })
})
```

键由程序生成，目标 ID 由映射还原。输入只包含项目允许模型查看的资料，返回约束只包含可写目标。缺项、多项、类型错误都不能进入 `apply`。结构约束通过工具参数与本地解析执行。模型没有选择目标、宣布通过、修改来源或写入仓库的权限。适配器返回候选值和实际用量，`apply` 由项目验证业务约束并构造副本。即使项目使用自定义 `revise`，仍需执行同一套差异校验。

## 执行限制与停止条件

| 记录 | 计数方式 |
| --- | --- |
| `reviews` | 已完整提交的审核轮次，包括补查后的复核 |
| `revisions` | 已接受的新内容版本数，等于 `patches + rewrites` |
| `researches` | 已完成的补查动作数，即使来源没有变化也要记录 |
| `requests`、输入与输出 Token | 记录每次真实模型调用，包括重试和格式修复，未知用量单独标明 |

- 自动执行必须有有限的 `maxReviews`、`maxRevisions`、`maxResearch`。每个动作前核对次数，修改或补查前至少要留一次复核机会。达到相应上限时返回 `review-limit`、`revision-limit` 或 `research-limit`。
- `limits.maxTokens` 按已知的输入与输出总数在动作之间检查，单个动作可能超过余额。模型调用共享项目配置的请求与用量预算。耗尽时单独运行返回 `budget-exhausted`，接入 Pipeline 时以同名错误码停止，避免把未完成的父阶段缓存为成功。不能确认费用或结果时暂停恢复，不盲目重试。重复读取已提交结果不再计数。
- 候选没有实际改动或补查没有更新依据时返回 `no-progress`。比较当前快照、来源、未解决问题 ID 集合及相关配置指纹。连续状态相同视为无进展，回到更早状态返回 `cycle-detected`。轮次、时间和请求 ID 不参与比较。
- 返回停止原因、最后一次有效报告、对应快照、动作历史、各项计数和待核对记录。当前版本尚未复核时明确标记，禁止沿用旧版本凭据。只有项目对当前版本明确判为 `passed` 且完整性检查成功，才能记录匹配凭据。

## Pipeline 与恢复

单独运行时可以只保存内存历史。需要跨 Runner 恢复时，项目提供持久存储与互斥，并在 `effect: 'paid'`、`stepsOnly: true` 的阶段内把 `pipelineExecution(ctx, { store })` 传给 `reviewLoop` 的 `execution` 选项。

```text
stage
  review-1     项目返回需要补查
  plan-1       缓存项目选择的动作和权限
  research-1   项目更新来源
  review-2     项目要求修改
  plan-2       指定局部修改范围
  patch-1      保存已验证的新版本
  review-3     项目确认结果
```

`plan-N` 是无副作用步骤。每个付费动作使用独立的同级 `ctx.step`。循环自己分配稳定步骤名，不把整个循环包进另一个步骤。单轮内部的并发与失败处理沿用[批次恢复协议](05-review-runtime.md#pipeline-怎样恢复并发审核)。

1. 动作前保存计划、输入指纹、授权与剩余额度。动作后原子保存结果、实际差异、历史及计数。重启时复用已确认的动作，不重复选择计划或申请费用。
2. 已完成且输入匹配时返回 `completed`。确定可以继续时返回 `resume`。请求结果未知时返回 `unknown` 并停止。技术失败和缺失覆盖不能作为普通完成值缓存。`ctx.usage` 只上报本次新增消耗。
3. 人工接管后由项目提供新的输入和授权版本，先核对基准与变动，再重新规划检查。父阶段输入必须覆盖这些版本和配置。不要让历史暂停结果命中新的执行缓存。

## 接入验收

| 项目提供的场景 | 需要观察的结果 |
| --- | --- |
| 个人号只授权标题，模型同时改了正文 | 拒绝整个候选，保留旧稿。只改标题时，依赖它的摘要可送审但不可写 |
| 企业号需补查来源，新依据已满足项目规则 | 只补查和复核，修订次数为零。阈值与通过条件都来自企业号 |
| CI 配置检查只允许改一个超时参数 | 使用项目的数字类型校验，其他字段不能变化，无需文章字段或写作提示词 |
| 项目返回重写授权 | 保留原历史，新快照全量检查，不继承旧结论 |
| 剩余审核次数为零或状态从 A 回到 B 再回到 A | 分别报告次数耗尽或循环，不再调用模型 |
| 修改成功后进程退出，恢复时动作结果已确认 | 从新版本复核，模型请求、修订次数与用量都只记录一次 |
| 没有项目策略，或只有格式正确的候选 | 不产生通过凭据，不触发写入或投递 |

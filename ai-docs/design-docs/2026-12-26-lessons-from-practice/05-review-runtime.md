# 审核器、AI 与 Pipeline

[审核范围与裁决](05-review.md) · [AI 调用](02-ai-and-agent.md) · [流水线恢复](01-pipeline.md) · [圆桌运行](03-roundtable-runtime.md)

**首版已实现。** 参见[使用说明](../../../packages/review/README.md)。多轮调用见[复核循环与修订适配器](05-review-loop.md)。示例里的规则、提示词、输入构造、结果类型和裁决函数都来自调用项目。

## 审核器组合

```ts
import { defineReview } from '@ci-kit/review'
import { aiReviewer } from '@ci-kit/review/ai'

const factsReviewer = aiReviewer({
  id: 'fact-checker',
  version: '2',
  rules: [factsRule, citationRule],
  system: factsPrompt,
  input: buildFactsInput,
  schema: schemaForFactCheck,
  ai: {
    env: modelEnvironment,
    retries: 0,
    budget: budget.child(10)
  }
})

const review = defineReview({
  reviewers: [programReviewer, factsReviewer, qualityReviewer],
  policy: articlePolicy
})
```

审核器接收同一轮不可变快照中的指定目标、适用规则、必要上下文、旧值和相关未解决问题。返回逐项结论、依据、实际依赖、问题处理记录和可选业务指标。一个审核器可以合并多条规则。每个必审项只能由一个批次提交最终结论，多位评审可通过一个组合审核器形成该结论。

| 实现 | 适合的任务 | 约束 |
| --- | --- | --- |
| 程序 | 字数、禁用词、引文逐字匹配、格式 | 可低成本全量重算，AI 不得撤销程序检查 |
| AI | 事实含义、表达、品牌和结构 | 只能对本批授权的目标和规则提交结论 |
| 圆桌 | 多角色评审同一方案 | 使用现有 `review` 模式，记录投票与否决依据，项目解释结论 |
| Agent | 根据待查问题研究代码或提交 | 项目验证引用后更新来源，再计算复核范围 |

首版提供 AI 和 Pipeline 的可选子路径。需要圆桌或 Agent 的项目通过自定义审核器或独立阶段组合，核心包不引入引擎依赖。

## AI 的输入与输出

适配器使用 [`typedText`](../../../packages/ai/src/zod.ts) 和 Zod。来源、原稿和旧意见都作为资料。通过工具参数与本地校验约束返回结果。禁止从自由文本或 Markdown 推测审核通过。

假设本批只审核正文的事实与架构图的一致性。由程序分配局部键，绑定允许的目标和规则，避免两个独立枚举组合出不存在的任务。

```ts
const items = {
  k0: { target: 'impl', rule: 'facts' },
  k1: { target: 'figure', rule: 'consistency' }
}

const schema = z.strictObject({
  checks: z.strictObject({
    k0: factCheckSchema,
    k1: diagramCheckSchema
  })
})
```

每个键对应一个项目定义的对象，含 `result` 和 `evidence`，可附 `issues`、`updates` 与 `dependencies`。目标和规则由适配器按映射还原。项目通过 `input(batch, items)` 选择发送给模型的资料。

- 键由实际批次生成。每项必须提交明确结论和引用，即使没有发现问题。没有待审项时跳过调用。
- 依赖仅允许引用有效块或来源。允许关闭的 ID 来自本批待核对的旧问题。缺项、越界、重复或矛盾的返回不得计入成功覆盖。
- 发现只读内容的额外风险时单独记录线索，由项目确认是否开启专项审核。模型不能自行扩大当前批次或修稿权限。
- 输出格式修复、内容修订、补查依据和网络重试分别计量。格式修复仅对已收到的不合格响应显式启用，沿用 AI 包的工具重放限制。超时或费用未知时禁止自动重发。
- 批次共享父预算，按实际请求扣减。成功与失败均上报已知用量。只通过本次执行的 `ctx.usage` 汇总增量，不能再加历史报告总数。

## Pipeline 怎样恢复并发审核

[现有 Pipeline](../../../packages/pipeline/src/pipeline.ts) 的同级步骤按顺序执行。Review 管理轮内调度与并发上限，Pipeline 负责整轮付费操作、上游依赖和恢复。

```text
compose                          项目阶段，声明 stepsOnly
  write                          Pipeline 付费步骤
  review-1                       Pipeline 付费步骤
    program                      Review 的程序检查记录
    facts-1 / facts-2 / wording  Review 的并发批次记录
    decision                     完整覆盖后记录项目返回的结论
  patch-1                        项目按需执行的独立付费步骤
  review-2                       Pipeline 付费步骤，按实际差异复核
```

### 单轮调用

```ts
import { pipelineExecution } from '@ci-kit/review/pipeline'

const editorial = defineStage({
  name: 'editorial',
  requires: [write],
  effect: 'paid',
  stepsOnly: true,
  input: {
    rulesVersion,
    reviewerVersion,
    policyVersion,
    sourceVersions
  },
  async run(ctx) {
    return review.run({
      snapshot: snapshotOf(ctx.get(write)),
      round: 1,
      execution: pipelineExecution(ctx, { name: 'review-1', store })
    })
  }
})
```

复审另传 `previous` 和新快照。适配器在阶段内创建一个带 `input` 和 `recover` 的 `ctx.step`，不得从另一个步骤内嵌套调用。父阶段输入包含影响审核的配置、历史和素材版本，无法完整表达时关闭父阶段缓存。纯程序审核无需付费步骤。

1. 以逻辑运行、阶段路径、业务修订标识、审核轮次和输入版本定位记录。冻结快照、计划与上一份完整报告。每批持久化目标集合、审核器版本、输入指纹和状态。
2. 请求前保存待核对记录。并发批次按确定的批次 ID 分别落盘。模型完成后先验证返回再保存成功结果。失败时停止派发新的付费任务，结算已发出的请求。
3. 只合并同一快照的有效结果。按规则和目标稳定排序，避免并发返回顺序影响问题编号。原子提交整轮覆盖、问题状态及裁决。未完成的批次不能提前关闭旧问题。
4. 重启时适配器先只读检查，再按下表处理。跨机器需共享持久存储与同一逻辑运行的互斥。调用方恢复剩余额度，避免重发预算。

| 只读检查结果 | 交给 Pipeline 的处理 |
| --- | --- |
| 审核已提交，外层结果未保存 | `completed`，复用校验后的整轮结果，本次新增调用为零 |
| 部分批次完成，其余确定未发送或已确认可继续 | `resume`，重新登记待处理状态后只执行缺失工作 |
| 存在未知请求，记录损坏或输入不匹配 | 阻止自动续跑，保留请求 ID 供核对。缺记录不能证明没扣费 |
| 审核器正常给出修订、补查或拒绝结论 | 作为有效业务结果保存，由调用项目决定下一步 |

外层 `paid` 回调如果直接返回 `failed` 或 `incomplete`，Pipeline 可能将其缓存为完成值。适配器应先保存内部报告，再按现有错误与恢复协议停止。只有明确确认请求没有生效时才适用 `ConfirmedFailure`。详见[付费恢复协议](../../../packages/pipeline/README.md#副作用与重试)。

## 两个公众号如何使用

以下是调用方的迁移示例。两个项目各自维护规则和修订逻辑。替换项目时，只替换回调和配置，ci-kit 无需识别项目名称或文章字段。

### 个人号

draft-flow 的 `blocks.ts`、`scope.ts`、`review.ts` 和 `revise.ts` 已分别实现分块、限制送审范围、跟踪问题和局部修稿。现有分批最多 22 块、最多 4 批并发，这两个数字仅作为迁移对照。

- 保留 Markdown 分块、引文定位、技术图、彩蛋、文章语气和手工指定修改范围。由 Review 记录内容版本、来源版本、依赖与审核覆盖，并按项目指定的键追踪问题。
- 沿用全面审核、修订复核和最终核对三轮。前两轮存在必改项时修订。最后一轮允许保留部分修订意见，未解决的阻断项、未完成覆盖或核心资料缺口不能放行。
- 程序每轮检查字数、措辞等硬规则。局部修订后重新读取实际稿件，检查未授权内容是否被改动，再复核有变化的项目。
- 人工只要求修改标题时，先限制写入目标为标题。若摘要依赖标题，可重审摘要。若摘要确需改动，单独交由项目判断权限。

### 企业号

企业号的 `auditDraft` 执行程序规则，`reviewArticle` 使用事实判断和全文负面评分，`EditorialStage` 管理退回修改与审核凭据。当前退稿阈值为 30 分，最多修订两次。这些配置留在项目内。

- 先平移整稿审核规则，保留独立审稿、事实核实、品牌约束和评分含义。只有完成事实项与来源的映射后，才按块复用事实结论。历史的整稿通过标记不能直接拆成多个局部通过标记。
- 原规则要求程序硬检查通过、`factsVerified` 为真且 `negativeScore < rejectAt`。全文评分不能由局部分数相加得出。正文实质变化后重跑全文规则，与未变的事实项复用并存。
- 修订意见落实情况单独作为规则输入。按方向重写时以新稿和当前要求为准，不能继承旧稿的通过结论。原稿归档、人工改动核对和远端草稿更新留给业务流程。

## 联调验收

| 场景 | 核对点 |
| --- | --- |
| 首轮通过 | 无修稿、无第二轮付费记录 |
| 四批中一批缺字段 | 已验证的三批可恢复，整轮不通过，旧问题保持原状态 |
| 两批并发争用最后一次预算 | 实际只发出一个请求，另一批明确报告预算不足 |
| 第二轮审核前退出 | 初稿、首审和修订只执行一次，复核依据实际版本 |
| 模型超时且无法确认用量 | 保留已知消耗，禁止重发，也不触发内容重写 |
| 个人号问题只影响标题 | 不改正文，未变且无依赖的段落不重新送审 |
| 企业号低分但事实未核实 | 不能通过。高分且事实通过时仍按阈值退稿 |
| 操作者要求按方向重写 | 建立新的审核基线，保存旧稿和历史，交付前验证新凭据 |

## 从单轮接入循环

已有自定义流程可沿用单轮接口。需要由 CI 连续执行多个动作时，见[`reviewLoop()` 与 `aiReviser()`](05-review-loop.md)。两种方式共用覆盖记录、项目策略、付费恢复和用量统计。

## 接入验证记录

在 Node.js 22.24.0 下使用两个业务项目的临时副本加载本地构建产物。没有修改正式依赖、写入微信或发布 npm 包。业务回归使用项目测试数据和可控的模型返回。另用独立合成输入验证真实模型。

| 环境 | 执行方式 | 结果 |
| --- | --- | --- |
| 个人号 `28b6ed6` | 使用项目的 `parts`、`reviewScope`、`patchBody` 与测试稿，在 Pipeline 调用 `reviewLoop` | 首轮 9 块，改标题后复核 1 块、复用 8 块。继续修改第一段后只检查该段与关联图。重跑同一流水线没有增加调用 |
| 企业号 `788cabc` | 使用 `smokeArticle`、`articleDraft` 及原 `reviewArticle`，由业务代码执行硬规则与评分 | 29 分通过，30 分退回。事实未核实或标题重复时即使 0 分也退回。99 分退回后修订，第二轮 12 分通过。五组重跑均复用结果 |
| MiniMax-M4 | 用合成的手机日志工具标题和正文，经 `aiReviewer`、`aiReviser` 和 `pipelineExecution` 实际调用 | 两次独立运行都只修改和复核标题。每次 3 个请求，分别耗时 8.661 秒和 7.993 秒，输入均为 1666 Token，输出分别为 361 和 383 Token。同一运行重放均为 0 个新请求 |

[包内测试](../../../packages/review/tests)保留可离线运行的机制验证。业务项目中的分块、提示词、分数和审批逻辑不随包发布。真实模型数据仅记录本次样例，不能据此估算整篇文章的成本。

# @ci-kit/pipeline

Node.js 22+ 的独立 TypeScript 包，无运行时依赖。CI 负责触发和并发控制，项目定义任务和业务校验，执行器按声明顺序运行阶段，记录每一步的结果和消耗。

## 运行和恢复

下面用本地函数模拟配图。`preview` 只展开计划。第一次运行 `production` 时生成两张图，第二次使用同一个 `runId` 和目录时复用已完成的阶段。

```ts
import { definePipeline, defineStage, fileStore, formatReport } from '@ci-kit/pipeline'

const source = defineStage({
  name: 'source',
  input: { edition: 18 },
  run: () => ['cover', 'diagram']
})

const images = defineStage({
  name: 'images',
  requires: [source],
  effect: 'paid',
  stepsOnly: true,
  simulated: true,
  version: 'v1',
  async run(ctx) {
    const files = []
    for (const id of ctx.get(source)) {
      const file = await ctx.step(id, {
        effect: 'paid',
        input: { id }
      }, (step) => {
        step.usage({ requests: 1 })
        return `${id}.png`
      })
      files.push(file)
    }
    return files
  },
  placeholder: ctx => ctx.get(source).map(() => 'preview.png')
})

const pipeline = definePipeline({
  name: 'weekly',
  stages: [source, images],
  profiles: {
    production: {},
    test: { images: 'placeholder' }
  }
})

console.log(pipeline.preview('test'))
const store = fileStore('.pipeline')
const result = await pipeline.run({ runId: 'issue-18', store })
console.log(result.get(images), formatReport(result.report))
```

- `requires` 只允许引用排在前面的阶段。`ctx.get` 返回直接依赖的产物副本。`skip` 不产生输出。模拟和占位标记向下游传递，写入预览环境须用 `previewTarget` 声明与 `operation.target` 相同的独立目标。
- 阶段按流水线、运行编号、档位、路径、版本、输入和依赖产物判断是否复用。阶段命中后不会进入回调。模板、规则、模型等外部变量应放入阶段 `input`，或通过 `version` 使旧结果失效。
- 需要逐个检查文件时给父阶段设 `cache: false`，给每个步骤设 `validate` 检查产物。步骤用稳定名称、版本和自身 `input` 独立判断复用，版本默认继承父阶段。缺少 `input` 的步骤每次进入都会执行。
- 输入和产物使用普通 JSON 数据，图片保存引用和摘要。名称、运行编号和操作标识使用字母、数字、点、下划线或短横线。避免将密钥或业务原文放入标识和目标名称。

## 副作用与重试

`none` 用于纯计算。`read` 可通过 `retries` 限制额外尝试次数。`paid` 和 `write` 默认不自动重发。一个阶段有多个付费或写入操作时用 `stepsOnly: true`，让每个 `ctx.step` 单独管理请求。恢复会重新执行步骤之间的普通代码。

付费请求只有在服务商明确拒绝时才抛出 `ConfirmedFailure`，下次启动可以重新执行。超时会产生 `paid-unknown`，先在服务商核对用量。确实需要重新付费时，使用原运行参数并传入 `retry: [error.recovery]`。不要自动将上一次错误中的授权传给下一次启动。

付费阶段和步骤可提供只读的 `recover` 回调。已经拿到完整产物时返回 `{ status: 'completed', value }`。可以安全继续时返回 `{ status: 'resume', resume }`，执行器先保存待处理状态再调用 `resume`。仍需核实时返回 `{ status: 'unknown' }`。参见[圆桌恢复示例](../roundtable/README.md#接入-pipeline)。

实现了 `recover` 的适配器可以根据持久化记录抛出 `PaidInterruption`。仅在确认没有未决请求时使用 `budget-exhausted` 或 `invalid-config`。已收到不合格结果时使用 `paid-invalid`，重发前仍需由适配器核实。普通异常继续按 `paid-unknown` 处理。配置了 `recover` 时仅由该回调决定是否续跑，`retry` 不会绕过核对。

### 外部写入

下面假设项目已提供 `article`、`client` 和 `signature`。将 `draft` 排在 `article` 之后，给每个业务操作分配跨运行稳定的唯一 ID。

```ts
const draft = defineStage({
  name: 'draft',
  requires: [article],
  effect: 'write',
  input: { signature },
  operation: {
    id: 'weekly-18-create',
    target: 'wechat-drafts',
    async reconcile(candidate) {
      const remote = await client.find(candidate?.id, signature)
      if (!remote)
        return { status: 'unknown' }
      if (remote.signature !== signature)
        return { status: 'conflict' }
      return {
        status: 'confirmed',
        receipt: { id: remote.id }
      }
    }
  },
  run: ctx => client.create(ctx.get(article))
})
```

执行器先原子创建意图，再调用客户端。若提供 `reconcile`，在发送后或恢复未完成操作时进行只读核对。缺少本地回执时 `candidate` 可能为空。没有核对函数时，`run` 必须返回已确认的非空回执。已保存的回执直接复用，目标或输入改变会报冲突。

- `unknown` 和 `conflict` 会停止执行。只有确切证明之前的请求没有生效且不会再完成，才能返回 `absent`，再由操作者用本次 `recovery` 明确授权重试。
- 对已独立核实成功的未知请求，可调用 `confirmOperation(operations, { id, recovery, actor, receipt })`，然后重新运行。确认记录关联原操作和输入。请限制操作存储的写入权限。
- 每个写入步骤必须有独立的 `operation` 和 `input`。上传素材和创建草稿应分别保存回执。

## 持久化和报告

`memoryStore()` 适合单进程测试。`fileStore(directory)` 需要支持硬链接和原子重命名的持久目录。默认保存检查点、报告和操作记录，`run({ store, operations, runId })` 可以单独指定操作存储。检查点和回执可能含正文，目录应受限并排除在 Git 之外。

跨 Runner 时需提供共享持久存储，`Store.create` 必须原子地仅在键不存在时写入。对同一逻辑运行设置 CI 互斥，特别是付费计算。任务结束才上传的产物无法保护请求发出后立即退出的情况。

`PipelineError` 提供 `code`、`path` 及可选的 `recovery` 和 `report`。用 `readReport(store, name, runId, attempt)` 读取某次尝试，编号从 1 开始。报告只汇总通过 `ctx.usage` 上报的消耗。进程被强制终止时最后一个事件可能仍显示运行中，恢复以检查点与写入记录为准。

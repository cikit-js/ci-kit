# 流水线接入示例

[返回流水线设计](01-pipeline.md) · [整体规划](README.md)

以下示例省略业务函数、存储和依赖的具体实现。完整调用方式见[包说明](../../../packages/pipeline/README.md)。

## 企业号示例 · 声明运行档位，逐张生成图片

把写作和审核合在 `compose` 阶段，只有通过审核的文章才能作为其产物。另有采集、投递和归档阶段，示例中省略它们的定义。企业号试运行仍然调用真实文本模型，配图用占位图，跳过微信写入和正式归档。

```ts
const illustrate = defineStage({
  name: 'illustrate',
  requires: [compose],
  effect: 'paid',
  stepsOnly: true,
  input: { templateVersion, model },

  async run(ctx) {
    const article = ctx.get(compose)
    const images = []

    for (const figure of article.images) {
      const input = { figure, templateVersion, model }
      const image = await ctx.step(
        `image-${figure.id}`,
        { effect: 'paid', input },
        () => generateImage(input)
      )
      images.push(image)
    }

    return images
  },

  placeholder: ctx => previewImages(ctx.get(compose))
})

const pipeline = definePipeline({
  name: 'daily-content',
  stages: [
    collect,
    compose,
    illustrate,
    deliver,
    archive
  ],
  profiles: {
    production: {},
    test: {
      illustrate: 'placeholder',
      deliver: 'skip',
      archive: 'skip'
    }
  }
})

await pipeline.run({ runId, profile: 'test', store })
```

正式执行时，配图数量由文章决定。若第三张明确生成失败，恢复时重新进入 `illustrate.run`，前两次 `ctx.step()` 校验通过就返回原产物，只为第三张发出新请求。若要保留测试版 Release，可单独配置归档目标，依赖预览稿而非微信回执。

## 个人号示例 · 在创作阶段按需修稿

draft-flow 先选题，再研究、写稿和审核。把创作过程放进一个 `compose` 阶段，外部只依赖审核通过的稿件。下面省略研究过程，展示最多三轮审核。每轮是否通过、修改哪些内容以及下一轮的复核范围都由项目判断。

```ts
const compose = defineStage({
  name: 'compose',
  requires: [select],
  effect: 'paid',
  stepsOnly: true,
  input: { sources, rulesVersion, model },

  async run(ctx) {
    const topic = ctx.get(select)
    const input = { topic, sources, rulesVersion, model }
    let article = await ctx.step('write', { effect: 'paid', input }, () => write(input))
    let previousReview: Review | null = null

    for (let round = 1; round <= 3; round++) {
      const audit = {
        article,
        previousReview,
        sources,
        rulesVersion,
        model
      }
      const result = await ctx.step(
        `review-${round}`,
        { effect: 'paid', input: audit },
        () => review(audit)
      )

      if (result.approved)
        return article
      if (result.coreGap || round === 3)
        break

      const patch = {
        article,
        issues: result.issues,
        sources,
        rulesVersion,
        model
      }
      article = await ctx.step(
        `revise-${round}`,
        { effect: 'paid', input: patch },
        () => revise(patch)
      )
      previousReview = result
    }

    throw new Error('审核未通过')
  }
})
```

若第一轮已通过，报告里只有 `write` 和 `review-1`。若第二轮审核中断，已完成的首次审核和局部修订可以分别恢复。业务审核不通过属于一次有效的判断，执行器不应当作网络失败重试。

例如，第二轮复核前进程退出，下一次执行的阶段报告应能区分复用和新增调用。

```text
compose         重新进入创作阶段
  ├─ write      复用原稿
  ├─ review-1   复用初审意见
  ├─ revise-1   复用修订稿
  └─ review-2   执行复核，通过后返回修订稿
```

如果修改了审核规则，初审输入随之变化，不能继续复用旧审核结论。若中断发生在复核请求发出之后，需按[付费操作的恢复规则](01-pipeline.md)处理，不能据此示例直接重发请求。

## 本地联验

在临时目录中用六次独立的 Node.js 进程加载构建产物，共用本地文件存储。读取两个项目的实际代码，模型、微信和归档服务均由本地函数模拟。不使用线上凭据。

| 项目 | 接入的业务逻辑 | 观察结果 |
| --- | --- | --- |
| 企业号 | `STAGES`、`TEST.stages`、`NORMAL.stages` | 试运行返回占位图，跳过草稿和发布。正式档第三张图明确失败，重启仅新增一次生图，写稿和审核各调用一次 |
| 个人号 | `reviewScope`、`patchBody` | 一轮修订后退出，重启后仅复核 `paragraph1`。写稿、初审和修订各调用一次 |
| 个人号 | `newsSignature`、`reconcile` | 模拟远端创建后立即退出，未写本地回执。重启回读签名匹配，创建和归档累计各一次 |

仓库内的[企业号测试](../../../packages/pipeline/tests/enterprise.test.ts)、[个人号测试](../../../packages/pipeline/tests/personal.test.ts)和[写入测试](../../../packages/pipeline/tests/writes.test.ts)使用独立样例，可通过 `pnpm exec vitest run packages/pipeline` 回归。外部项目代码仅在本次联验中使用。

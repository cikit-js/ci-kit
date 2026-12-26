# 圆桌讨论与会议产物

[整体规划](README.md) · [AI 计量与 Pipeline 恢复](03-roundtable-runtime.md) · [原圆桌设计](../roundtable/README.md)

**已实现。** 参见[配置和接入示例](../../../packages/roundtable/README.md)及 [RoundtableOptions](../../../packages/roundtable/src/api-types.ts)。

一场会仍由多个席位并发讨论，随时读取共享发言池。项目可以指定第一位发言人，或约束每席何时能结束。开场之后自由接话，不安排固定发言顺序。`maxAttempts` 控制裁决未通过后能否重新开会，与每席发言次数分开。

## 公共包与项目配置

圆桌只组织发言、收集结构化结果并按配置统计投票。项目决定哪些问题需要讨论、如何评价结果，以及是否继续下一步。发版角色和业务提示词由各项目维护。

[初始化模板](../../../packages/roundtable/src/example.ts)使用软件变更讨论示例，展示发言次数和投票配置。[工具字段说明](../../../packages/roundtable/src/prompt-schema.ts)不预设作者、稿件或发布平台。已有项目仍可提供自己的席位和返回字段，运行时不加载示例角色。

## 三个项目的接入目标

| 场景 | 交给圆桌 | 项目保留的判断 |
| --- | --- | --- |
| draft-flow 素材和初稿吐槽 | 三人讨论，银时开场，每人先说四次，最多五次，返回按发言顺序排列的台词 | 候选不超过 12 个时先聊再选，更多时只聊选中素材。初稿讨论独立保存。允许跳过圆桌，文末彩蛋可选连续两三句 |
| 企业号编前会 | 五席并发，每席至少两次有效发言后才能主动结束。按席位授权查重、搜索和阅读工具，交付完整提纲 | 校验候选 ID、模板和业务字段，定稿前再次查重。缺少提纲、候选无效或重复时走后备选题，写完独立审核 |
| ci-kit 发版 | 提取有效对话、结束标记和失败信息 | [发版脚本](../../../scripts/release-review.ts)负责人物图片、Release 排版和失败提示，讨论失败可以继续发版 |

两个公众号项目目前都用系统提示词识别席位。个人号按调用次数计数并给其他席位手动附加开场白，企业号按非空回复计数。迁移后删除个人号的 `createDeskCaller` 和企业号的 `openingStatements`，也无需在业务代码中隐藏结束工具或伪造结束响应。

## 会议用途和成功条件

在 `table.md` 增加可选的 `mode`。旧配置省略时保留[现有裁决逻辑](../../../packages/roundtable/src/runner-loop.ts)，有产物声明时优先检查字段，再根据实际投票和发言裁决。显式模式采用下表的独立规则。

| mode | 本次讨论怎样算通过 | 对应的结束工具参数 |
| --- | --- | --- |
| `conversation` | 至少有一条有效台词。未达到期望发言次数的席位列入摘要，是否展示由项目决定 | 可选的最后一句话 |
| `proposal` | 本次讨论产生符合声明的完整产物。预检要求提供产物定义 | 可提交 `output`，也可以仅结束本人发言 |
| `review` | 有有效投票，并按 `weight`、`canVeto`、`threshold` 及现有否决规则通过 | 判断、理由、评分及问题 |

首版沿用 `finish_speaking`。引擎分别记录本人结束、产物提交和投票。一次结束调用可以不含台词，结束某席不会立即关闭整场会议。收到合法的终止工具调用后直接处理，避免增加一次模型请求。程序裁决和项目是否采用产物分别记录。

### 个人号的开场与收尾

```yaml
mode: conversation
durationMs: 300000
maxPoolTokens: 24000
reasoningEffort: low
discussion:
  opening:
    seat: gintoki
    timeoutMs: 15000
    fallback: continue
  speaking:
    minStatements: 4
    maxStatements: 5
```

1. 预检开场席位存在且已启用。未指定开场时全部席位同时启动。
2. 指定开场时先调用该席位。首句进入发言池并保存后，其他席位再构建首次请求。开场计入本人发言次数，随后遵循普通接话规则。
3. 开场等待受会议剩余时间限制。空回复、失败或等待超时时，`continue` 放行其他席位，`abort` 中止本次讨论。超时后取消请求，忽略迟到的台词。无法确认的用量按未知处理。
4. 银时在已有四次有效发言后，下次请求可以调用结束工具，也可再说一句。第五条台词保留，引擎以达到上限为由结束该席。其他席位独立计数。

`discussion.speaking` 提供全桌默认值。`seats/*.md` 的 `seat.minStatements` 和 `seat.maxStatements` 可分别覆盖。默认最少 0 次，不设发言上限。最小值为非负整数，上限为正整数。最小值不得超过上限。相等时最后一条台词会触发强制结束，不再追加一次提交机会。

**有效发言**指状态为 `completed` 且去掉首尾空白后仍有台词的记录。最后一句也算一次。空回复、仅调用工具、失败、无效否决及无台词的结束均不增加次数。各席位按本次讨论的完整记录计数，裁剪模型能看到的上下文不影响计数。

最低次数控制何时开放主动结束。时间到、预算不足和席位失败仍可提前停止。达到上限只结束席位，不代填投票或产物。恢复同一次讨论保留计数，重新开会才清零。

### 企业号的提纲与工具

```yaml
mode: proposal
discussion:
  speaking:
    minStatements: 2
    first: 先提出一个值得讨论的判断或问题
    subsequent: 回应另一席的具体意见，再说明你的补充或异议
    closing: 确认当前提纲是否还有未处理的异议
output:
  strategy: single
  fields:
    candidateId: 从本次候选中选一个完整 ID
    title: 文章标题
    digest: 内容摘要
    content: 按本次模板组织正文骨架
    pillar: 文章实际涉及的卖点编号
```

`first` 用于尚未有效发言时，之后使用 `subsequent`，允许收尾时附加 `closing`。这些文字由项目提供。工具可用性和次数由程序控制。回应质量仍由项目判断。

- `single` 从当前讨论中取最后一次通过校验的完整提交，保留提交席位和发言 ID。缺字段、空字段或类型错误的提交不能覆盖有效提纲。避免把两份候选的标题和正文拼到一起。
- `merge` 沿用[现有按字段提取方式](../../../packages/roundtable/src/engine/discussion-statements.ts)，每个字段取本次讨论中最近的有效值。旧配置默认沿用此策略，新建编前会显式选用 `single`。
- 模型调用使用工具参数约束，程序在本地再次校验。支持 `output.fields`，TypeScript 调用方还可通过 `@ci-kit/roundtable/zod` 声明类型。
- 项目注册 `topic_history_check`、`industry_news_search`、`industry_news_read` 等工具，席位通过 `seat.tools` 取得授权。工具返回内容只作为资料。需要自主探索仓库时可由[独立研究任务](02-ai-and-agent.md)先准备材料。

## 调用接口与结果提取

保留 `runRoundtable`、`resumeRoundtable`、现有 CLI、`onProgress`、`onFailedReply` 和单参数 `callText`。新增的 `callText(request, context)` 上下文供需要定制客户端的项目使用。

| 上下文字段 | 含义 |
| --- | --- |
| `seatId`、`seatName`、`role` | 使用配置中的稳定 ID，显示名称和角色只作展示 |
| `attempt`、`statementCount`、`requestCount` | 当前讨论编号、该席已完成的有效发言数、已发出的模型请求数。请求数缺失时标为未知 |
| `canFinish`、`isOpening`、`remainingMs` | 本次是否允许主动结束、是否为指定开场、距离截止还有多久 |

新增 `result.summary`，历史记录可调用同一套 `extractConversation(record)`、`extractFailures(record)` 和 `extractOutput(record)`。读取旧记录时兼容 `speech`、`content` 和旧的结束标记，缺失的统计不得填作零。

| 摘要字段 | 用途 |
| --- | --- |
| `status`、`reason` | 会议结论和停止原因分别记录，详见[运行设计](03-roundtable-runtime.md) |
| `conversation` | 最后一次讨论的有效台词，保留顺序、稳定发言 ID、席位 ID、姓名、角色和结束标记。排除失败正文、工具参数和空白 |
| `seats`、`failures` | 各席发言数、结束原因、未达最低次数的情况和脱敏故障。无台词的正常结束不算失败 |
| `output` | 最终裁决所用的结构化产物。缺少合格产物时留空，不从上一次被否决的讨论中找字段 |
| `metrics` | 全场累计请求、有效发言、业务工具调用、输入输出 Token、用量完整性和耗时 |

文末彩蛋按同一份 `conversation` 的连续序号选择，保存对应发言 ID，恢复后可核实原句。图片、Markdown、公众号 HTML 及 Release 格式继续由项目决定。

## 待定问题

- 是否单独开放 `submit_output` 和 `cast_vote`？先用同一个结束工具验证三类会议，记录误用和漏交情况后再决定。
- 是否提供 `@ci-kit/roundtable/pipeline` 入口？先由业务代码组合两个独立包，完成两次迁移后评估重复代码量。

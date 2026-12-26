# @ci-kit/agent

使用 Node.js 22+ 执行一次独立的只读研究。包没有运行时依赖。只有使用 `@ci-kit/agent/codex` 时才需要本机有支持本页参数的 Codex CLI。开发时验证了 `0.180.0-alpha.5.1`。不会自动安装引擎或切换到其他模型。

```ts
import { createAgent } from '@ci-kit/agent'
import { codex } from '@ci-kit/agent/codex'
import { defineStage } from '@ci-kit/pipeline'

const agent = createAgent({
  adapter: codex({ maxRequests: 12 })
})
const research = defineStage({
  name: 'research',
  effect: 'paid',
  input: {
    commit,
    model: 'MiniMax-M4',
    instruction,
    version: 'research-v1'
  },
  async run(ctx) {
    const result = await agent.run({
      cwd: snapshot,
      sandbox: 'read-only',
      instruction,
      timeoutMs: 120000,
      onUsage: ctx.usage,
      accept: (message, report) => report.toolCalls > report.failedTools && checkReferences(message)
    })
    return result.value
  }
})
```

`commit`、`snapshot`、`instruction` 和 `checkReferences` 由调用项目提供。为任务准备已筛选的固定提交快照，核对报告中引用的文件、行号和事实。模型、指令和工具版本参与缓存判断。只把可序列化且已验证的结果交给 Pipeline。未完成的任务不会自动重新付费启动，临时会话不可续聊。

## 模型和权限

- 内置组合使用 `AI_TEXT_PROVIDER=minimax-cn`、`AI_TEXT_MODEL=MiniMax-M4` 和 `AI_API_KEY`。`AI_AGENT_PROVIDER`、`AI_AGENT_MODEL`、`AI_AGENT_API_KEY` 优先。若环境指定了 `AI_AGENT_ENGINE`，应为 `codex`。跨服务商不会自动沿用原密钥。
- 自定义 `provider` 需显式提供 `protocol: 'responses'`、`baseUrl`（HTTPS，包含版本路径）、`model` 和 `apiKey`。本机转发器只接受本次任务的随机路径和所选模型，默认最多发出 32 次请求，使用固定目标，拒绝上游重定向。密钥留在父进程。
- 使用独立临时目录、最小环境和只读沙箱，关闭网页搜索和子代理。只读模式仍可能读取工作区之外的文件。对不可信代码使用隔离的 Runner，限制可见文件和出站网络。不要在含密钥的仓库中运行。
- 可用 `readOnlyMcp: { command, args }` 挂载经过审查的本地 stdio 服务，命名为 `snapshot`。使用绝对可执行文件路径，参数中不要包含密钥。文件允许列表由此服务落实，服务进程具有自身的系统权限。

## 验收与计量

`onEvent` 只报告任务状态、工具类别和成败。`report` 包含版本、所选模型、退出码、耗时、工具计数、实际转发次数和已知 Token。缓存与推理 Token 已包括在总数内。计量不完整时 `usage.unknown` 为真。CLI 返回 0 仍需完成事件、最终消息和业务验收。调用者可通过 `signal` 中断任务。

经验证支持严格输出的自定义端点可显式开启 `verifiedSchema`，再传 `output: { schema, parse }`。`parse` 必须在字段不符合约定时抛错。MiniMax-M4 预设拒绝严格输出请求。普通文本中的 Markdown 不会被自动提取成 JSON。失败时捕获 `AgentError.kind` 和可用的 `report`，不要把原始模型内容或命令输出写入公开日志。

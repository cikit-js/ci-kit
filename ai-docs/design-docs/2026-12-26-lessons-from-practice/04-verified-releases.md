# 外部写入与 Release 核对

[整体设计](README.md) · [流水线恢复](01-pipeline.md) · [发版流程](../../../scripts/release-flow.ts)

## 请求策略

一次阶段回调可能在传输层发送多次请求。现在 [HTTP 客户端](../../../packages/http/src/index.ts) 根据请求方法选择默认值。

| 场景 | 默认重试 | 结果未知时的处理 |
| --- | ---: | --- |
| GET、HEAD、OPTIONS | 最多 2 次 | 调用方可中断，显式设置 `retries: 0` 可关闭重试 |
| POST、PATCH、PUT、DELETE 及其他写入 | 0 次 | 连接失败或成功响应无法解析时抛出 `WriteUnknownError`。对于非成功 HTTP 状态仍保留 `HttpError`，由业务核对 |
| 生图、`typedText` | 0 次 | 保留失败状态，不能推断服务商未计费 |
| 旧 `text` | 最多 2 次 | 由 SDK 重试。付费任务显式传 `retries: 0` |
| 圆桌 | 按席位策略 | 默认关闭底层重试。配置 `fallback: retry` 时由席位控制一次额外尝试，网络结果未知时停止。显式设置 `ai.retries` 时只由 SDK 控制 |

旧版模拟 GitHub 创建和更新接口连续超时，POST、PATCH 各发送了 3 次。修改后各只发送 1 次。需要额外尝试时，调用者必须先确认重放安全。重定向默认对写入关闭。多步模型调用可通过 `toolResultModels` 限定已验证的模型，旧预设省略时维持原能力判断。

## 更新一个区段

```ts
const change = {
  tagName: 'v1.2.0',
  commit: expectedCommit,
  section: {
    prefix: '<!-- release-notes:',
    start: '<!-- release-notes:v1.2.0 -->',
    end: '<!-- /release-notes -->',
    content: generatedNotes,
    append: true
  }
}

const result = await client.syncRelease(change)
if (result.status === 'confirmed')
  console.log(result.action)
```

GitHub 和 GitLab 都要求标签已存在，并指向调用方提供的完整提交 ID。GitHub 跟随附注标签，GitLab 核对标签的提交。查不到标签或查询失败时不会创建 Release。仅在 Release 查询返回 404 且标签核对通过后尝试创建。

- `append` 允许第一次向既有说明追加区段。缺少一侧标记、重复标记、归属冲突和生成内容中出现标记都会阻止覆盖。区段外空白原样保留。
- 需要管理整份说明时，将 `section` 换成 `body` 和 `owns(body)`。项目校验新旧说明的归属。已有标题和其他元数据保持不变。
- 相同内容返回 `confirmed / unchanged`。发生写入后重新核对目标及正文，确认后返回 `confirmed / written`。即使写入响应丢失，也只发起只读检查。无法确认时返回 `unknown`，发现矛盾时返回 `conflict`。两种情况都应暂停。
- `syncRelease(change, { readOnly: true })` 不写入。Pipeline 恢复未完成的写入时使用这个入口。单次 API 调用不保存跨进程回执，持久化由 Pipeline 提供。

## 独立修复资源

GitHub 用 `syncAsset(target, { filePath, name })` 上传缺失文件，再核对上传状态和 SHA-256 摘要。摘要缺失时返回未知，同名不同内容返回冲突，保留现有文件。[GitHub Release assets](https://docs.github.com/en/rest/releases/assets)

GitLab 用 `syncLink(target, { name, url })` 核对资源链接。更新同名链接需要额外传入 `{ previousUrl }` 证明旧地址符合预期。重名、地址被占用或目标提交变化都会停止写入。[GitLab Release links](https://docs.gitlab.com/api/releases/links/)

`target` 包含 `tagName` 和 `commit`。资源接口同样支持 `readOnly`，每个资源应分配独立操作标识。核对前后仍可能遇到其他写入者并发修改，需按项目和标签设置互斥，避免同时手工编辑。

## ci-kit 自身发版

[工作流](../../../.github/workflows/release-review.yml)按标签互斥。预检阶段核对远端提交，会议阶段按规则、材料和模型复用结果，写入阶段只更新万事屋区段。相同 GitHub Run 的重试恢复前一次尝试的文件。新建手动运行属于新任务。

本地用模拟模型和 GitHub 客户端测试了写入结果未知后的恢复。首轮 15 条台词，重启后回读确认，再次启动直接复用回执。标签变化时在模型调用前停止。验证没有创建真实标签、Release 或 npm 版本。

Artifact 只能恢复已上传的快照。Runner 被强制终止、产物丢失或过期时不能据此判定请求未发生。工作流找不到上一轮产物会停下，需先核对付费与写入记录。

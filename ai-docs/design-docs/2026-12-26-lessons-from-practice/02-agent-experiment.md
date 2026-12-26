# Codex CLI 与 MiniMax-M4 的 flash-debug 研究实测

[模型调用与 Agent 任务](02-ai-and-agent.md) · [Vercel AI SDK 定向核查](02-ai-sdk-experiment.md) · [返回整体规划](README.md)

**2026-12-26 · 单次研究记录**　这个组合能在只读工作区检索代码、跟踪跨包调用和引用提交历史。适合产出研究材料。将结论用于文章前，尤其要复核数字、范围和默认值。单次样本无法说明稳定性、其他模型表现或相对原流程的节省比例。

## 研究条件

- 目标为 [flash-debug 公开提交 717a8b6](https://github.com/flash-debug-js/flash-debug/tree/717a8b6e2d80f47335ae159fbc0e4233ea24e93a)。用本地干净副本保留 Git 历史，移除远端。包版本为 0.5.2，未验证 npm 发布状态。
- Windows 上使用 `codex-cli 0.180.0-alpha.5.1`，独立 `CODEX_HOME`、只读沙箱、临时会话、关闭网页搜索和子代理。配置推理档位为 low。CLI 提示缺少 M4 模型元数据，使用回退配置，未单独验证服务端实际推理档位。
- 使用 MiniMax 国内站 `/v1/responses`。本机临时计量代理只向固定端点转发，记录响应中的模型名、用量与耗时，不转换协议。真实 API Key 只由代理进程读取。Codex 事件与服务商逐请求加总的研究用量一致。
- 研究任务要求自行查阅文档、源码、测试和历史，解释最小用法、完整数据流、实现限制和写作角度。未指定应先读哪些文件。研究进程没有安装依赖或运行项目。报告完成后另用内存样本核实一处边界。
- 本次验证的是 CLI 与第三方模型的组合。没有安装 Vercel AI SDK，也没有验证其迁移兼容性。

## 运行结果

| 运行 | 进程耗时 | 请求数 | 输入 | 其中缓存命中 | 输出 | 输入加输出 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 首次尝试，中途停止 | 25.752 秒 | 9 | 62,026 | 54,272 | 1,217 | ≥ 63,243 |
| 使用只读 MCP 完成研究 | 139.819 秒 | 24 | 988,034 | 918,016 | 9,135 | 997,169 |
| 单独验证输出约束 | 3.066 秒 | 1 | 7,345 | 6,656 | 40 | 7,385 |
| 合计已收到的用量 | 168.637 秒 | 34 | 1,057,405 | 978,944 | 10,392 | ≥ 1,067,797 |

每行按进程启动到退出计时，不含准备工作与事后核查。首次第 9 次请求中断，缺少最终用量，表中只计入其余 33 次已返回的用量。缓存输入包含在输入中，推理输出包含在输出中。没有将缓存命中视为免费，也没有依据 Token 数估算实际账单。

### 为什么有两次尝试

首次运行中只读环境连续拒绝了 8 次终端工具调用，未能读到项目。为避免继续消耗，主动停止。随后保留只读限制，提供一个仅能列出快照文本、分段读文件、按字面量搜索、查看本地提交的 MCP 服务。第二次启动时明确要求只用这些工具。测得的成功率和开销只适用于该配置，不能据此推断默认终端在其他 Runner 上的表现。

### 研究的时间和上下文消耗

- 23 次工具调用包括目录 1 次、批量读文件 16 次、搜索 3 次、Git 历史 3 次。请求读取 47 个不同文件，按工具输出上限还原，实际送达至少一行的有 46 个。3 次批量读取发生裁剪。
- 第 1 次请求输入 7,577 Token，最后一次输入 66,057。整轮反复传递历史，累计输入 988,034，其中 92.91% 命中缓存，未命中 70,018。输出 9,135，其中推理 2,836。
- 最后一次模型请求耗时 67.445 秒，约占总耗时的 48%。任务文本里建议约 15 次查询，实际用了 23 次。硬上限应由程序执行，不能靠自然语言保证。

## 质量核查

报告有 57 处文件行号引用，覆盖 25 个文件。逐条检查后，文件和行号范围都有效，也都落在工具实际返回的行内。报告提到的 7 个提交短号均可解析，提交主题与所述变更相符。以下是语义抽查，不能把路径通过率当成事实准确率。

| 结论 | 核查结果 |
| --- | --- |
| 可用 `npx flash-debug --no-tunnel` 本地启动 | [README](https://github.com/flash-debug-js/flash-debug/blob/717a8b6e2d80f47335ae159fbc0e4233ea24e93a/README_CN.md#L42-L66) 与 CLI 选项一致，未实机启动 |
| 设备端默认 20 条或 250 毫秒批量发送 | [HttpLogSink](https://github.com/flash-debug-js/flash-debug/blob/717a8b6e2d80f47335ae159fbc0e4233ea24e93a/packages/client/src/index.ts#L70-L92) 与报告相符 |
| 旧设计限定来源枚举，实际来源使用字符串 | [旧设计](https://github.com/flash-debug-js/flash-debug/blob/717a8b6e2d80f47335ae159fbc0e4233ea24e93a/ai-docs/design-docs/04-log-protocol.md#L5-L18) 与 [当前类型](https://github.com/flash-debug-js/flash-debug/blob/717a8b6e2d80f47335ae159fbc0e4233ea24e93a/packages/types/src/index.ts#L1-L12) 存在差异，模型正确识别 |
| `type` 在类型中必填，接收接口没有同样的校验 | [类型](https://github.com/flash-debug-js/flash-debug/blob/717a8b6e2d80f47335ae159fbc0e4233ea24e93a/packages/types/src/index.ts#L55-L65) 与 [路由校验](https://github.com/flash-debug-js/flash-debug/blob/717a8b6e2d80f47335ae159fbc0e4233ea24e93a/packages/server/server/routes/api/v1/logs/batch.post.ts#L56-L76) 支持该判断 |
| Inspector 每批最多 100 条、延时约 16 毫秒 | 数值正确。原文所引区间未含常量定义，应另引 [第 7–8 行](https://github.com/flash-debug-js/flash-debug/blob/717a8b6e2d80f47335ae159fbc0e4233ea24e93a/packages/inspector/src/worker/log-worker-client.ts#L7-L8) |
| 断线后按游标补齐缺失事件 | 必须说明回放上限。报告把游标称作幂等依据也不够准确。[服务端](https://github.com/flash-debug-js/flash-debug/blob/717a8b6e2d80f47335ae159fbc0e4233ea24e93a/packages/server/server/store.ts#L18-L92) 用日志 ID 在保留窗口内去重，用游标定位事件 |

### 单独复测回放边界

用 Node.js 直接导入固定提交的 `logStore`，不启动对外服务。在新进程中追加 3,001 条不同 ID 的合成日志，重复写入 ID 3 时新增为零。显式请求 5,000 条历史可以读到全部 3,001 条。从游标 1 订阅，首次只回放 2,000 条，最后一个游标为 2,001。再追加一条，收到的下一个实时游标为 3,002。

[订阅实现](https://github.com/flash-debug-js/flash-debug/blob/717a8b6e2d80f47335ae159fbc0e4233ea24e93a/packages/server/server/store.ts#L56-L89) 调用 `list(afterCursor)` 时沿用了默认的 2,000 条限制。可靠的表述是「服务端保留最近 5,000 条，单次订阅默认回放至多 2,000 条」。这项验证只覆盖存储与订阅函数，未跑浏览器端完整重连流程。

## 单独验证结构化输出

最小任务要求从 `npx flash-debug` 和本地 Inspector 地址中提取包名与端口。通过 `--output-schema` 传入禁止额外字段的对象约束，要求 `packageName` 为字符串、`port` 为整数。代理确认请求含 `text.format.type = json_schema`，HTTP 状态为 200，CLI 退出码为 0。最终返回两条 Markdown 列表，字段值正确，JSON 解析失败。

**接入建议**　保留研究报告原文与来源定位，进入创作前核对关键事实。自动消费结构化结果时必须独立解析并校验。未通过的结果不写入成功检查点。严格模式优先使用经过验证的工具参数通道。预算分别统计任务、模型请求、工具调用和 Token，响应中断保留未知用量。

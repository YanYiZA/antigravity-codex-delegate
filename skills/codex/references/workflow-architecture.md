# 架构设计、上下文隔离与并发说明

## 为什么采用「主控 + flash_lite 传话子助手 + Codex」三层结构

1. **主控上下文保持干净**：检索日志、中间命令输出与报错堆栈留在 Codex 与子助手上下文中；主控仅传递 `prompt_file` 路径，完成后仅接收约两百多字节的 `RELAY_JSON`。
2. **原生 Codex CLI 无包装干扰**：服务端 `codex-runner.mjs` 直接将 `prompt_file` 原文经标准输入传给 `codex exec --json -o <result_file> ... -`，不插入多余代理上下文；日志降噪和 `READABLE_KINDS` 过滤只发生在展示层（`wait-job.mjs` 与面板 `dashboard.html`）。
3. **非阻塞异步体验**：子助手通过 `codex_start_file` 毫秒级拉起 Codex 进程，再挂载单条后台 `stream_cmd` 并立即结束回合，用户随时可在子助手旁路界面查询日志、人工中止或续聊，不触发排队等待。

## 并发与模型选型参考

- 单模型同时运行建议控制在 **3 路以内**，超过 3 路更容易触发上游 `HTTP 503` 频控或连接超时重试。
- 多任务并行时可通过「插件面板 → `⚙ 设置`」配置多档模型及用途说明，主控在调用 `codex_get_config` 后按任务难度跨模型分流或分批执行。

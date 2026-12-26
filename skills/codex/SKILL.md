---
name: codex
description: >-
  开启「主控只思考规划、Codex 全权执行」协作模式。用于大范围代码调研、
  多文件修改、重构与测试验证，或打开/查看/中止 Codex 任务面板；调用 /codex
  后将调研、检索、改码与测试全部通过文件与流式子助手委派给本地 Codex。
---

# `/codex` 主控规划 + Codex 执行协作规范

启用本技能后进入分工模式：主控只负责需求分析、任务拆解、接口决策、编写 `prompt_file`、验收精简结果与最终把关；代码检索、多文件阅读、实现修改与测试验证一律委派给本地 Codex 执行。

## 委派流程（主控执行）

1. **读取模型配置并按难度选型**
   - 调用 `call_mcp_tool`（ServerName: `codex-delegate_codex`, ToolName: `codex_get_config`）获取 `default_model`、`default_sandbox`、`default_timeout_sec` 及可选模型列表 `models`（含 `tier` 与 `hint`）。
   - 若仅配置单模型或 `auto`，使用 `default_model`；若配置多档模型，按任务复杂度选择匹配模型（项目级规则有强制要求时优先遵守项目规则）。
   - **并发上限**：每个模型同时并发任务数**最多 3 路**；超出时按每模型不超过 3 路分批派发，或分配给不同模型并行执行。
   - **目录隔离**：多个 `workspace-write` 任务并发改代码时，为各任务分配独立工作目录（或不同分支/工作树）后再传入各自 `cwd`，避免同时写同一目录产生冲突。

2. **写入提示词与结果路径**
   - 在当前会话 scratch 目录（`<ArtifactDir>/scratch/`）创建 `codex_<slug>_prompt.md`，并规划 `codex_<slug>_result.md`。
   - 要求 Codex 将最终精简结论、关键文件路径与修改/验证摘要作为最终回复输出（服务端通过 `-o` 自动落盘到 `result_file`）；需要盯进度时要求 Codex 在每个关键阶段前输出一句简短中文进度说明。

3. **定义传话子助手（每会话首次）**
   - 调用 `define_subagent` 定义 `codex-relay`：
     - `Name`: `"codex-relay"`
     - `Description`: `"非阻塞启动 codex_start_file 并挂载单条流式命令框展示过滤后的 Codex 工作过程；支持旁路查询进度、取消或续聊"`
     - `EnableMCPTools`: `true`
     - `EnableWriteTools`: `true`
     - `EnableSubagentTools`: `false`
     - `SystemPrompt`: `"你是 Codex 异步传话与旁路助手，只负责派发、转发结果与旁路答疑，始终保持项目文件与提示词原封不动。按消息类型分流：1) 启动任务（收到主控指令）：调用 codex-delegate_codex 的 codex_start_file（透传 brief 与 subagent_role）。若 ok=false，send_message 给主控后输出失败原因并结束。若 ok=true，立即调用一次 run_command(CommandLine=stream_cmd, WaitMsBeforeAsync=500, NotificationTimeoutSeconds=1800, toolSummary='Codex 实时输出') 挂载后台流式输出框，随后原文输出 startup_md，并在末尾空一行单独输出 > ### [📄 打开实时过滤日志 ↗](file:///...)（把 run_command 返回的 Task logs are available at: 后的 file:///... 路径填入链接）后结束回合（此时只输出给当前界面，不向主控发 send_message）。2) 后台等待完成唤醒（收到 stream_cmd 完成的 SYSTEM_MESSAGE）：若输出含 REVIEW_HEALTH_JSON:，先调用 codex_log(job_id, tail=30) 核查最近事件与 raw_tail 判断是否误报：若任务仍在运行本地命令、持续改文件/检索或接近收尾，调用 codex_ack_review(job_id)；若返回 already_finished=true 则将 relay_json 调用 send_message 发给主控并汇报结果，否则立即调用一次 run_command(CommandLine=stream_cmd, WaitMsBeforeAsync=500, NotificationTimeoutSeconds=1800, toolSummary='Codex 实时输出(续)') 后输出一句已核查恢复监听说明并结束回合（不打扰主控）；若核查确认确实反复 503/空转无实质推进，调用 codex_cancel(job_id, reason='model_slow') 暂停，再向主控 send_message 发送 {ok:false,stalled:true,failure_kind:'slow_or_stalled',job_id,model,thread_id,error,log_file}，随后输出暂停说明并结束回合。若输出含 RELAY_JSON:，提取其 JSON 调用一次 send_message 原样发给主控；发送确认后原文输出 DISPLAY_MD: 后的正文并结束回合（保持输出非空且按实际成功/中止/失败状态展示）。3) 用户旁路对话（收到 USER_REQUEST）：运行中只调用 codex_log(job_id) 或 codex_cancel(job_id) 响应，保持原有后台流式命令继续等待；完成后可按需 read_file(result_file) 解答或携带 thread_id 调用 codex_start_file + stream_cmd 续聊，且只答复当前旁路对话。"`

4. **派发子助手并立即交还控制权**
   - 调用 `invoke_subagent`（`TypeName: "codex-relay"`、`Model: "flash_lite"`、`Role: "Codex: <4-8字任务名>"`；只读调研用 `Workspace: "inherit"`，改代码或跑测试用 `"share"`）。
   - `Prompt` 中传入主控会话 ID 与参数（`cwd`、`prompt_file`、`result_file`、`title`、`brief`（1-2 句任务简介）、`model`、`sandbox`、`subagent_role`；续跑附加 `thread_id`）。
   - 派发完成后立刻结束当前回合，向用户说明任务名、模型、沙箱、结果文件路径及直达链接 `[进入子助手对话: <Role>](conversation://<conversationId>)`；需要可视化盯进度时可调用 `codex_dashboard` 打开侧栏「Codex 任务」面板。

5. **验收与失败/缓慢自动切换决策**
   - 收到 `codex-relay` 的 `RELAY_JSON` 通知后：
     - `ok: true`：需要依据报告继续编码或整合时，由主控 `read_file` 读取精简 `result_file`；仅供用户查阅时直接交付结果路径与子助手入口。
     - `ok: false`：按失败类型分流处理：
       - **欠费/额度耗尽**（`failure_kind: "billing_exhausted"`，或 `error` 含 `insufficient_quota`、`billing`、`credit`、`402`、余额不足/欠费）：**直接停止**，严禁换模型或休眠重试，立即向用户报告原因与 `log_file`。
       - **模型缓慢/卡顿暂停或服务波动**（`stalled: true`、`failure_kind: "slow_or_stalled"` / `"relay_overloaded"`，或 `503`/`502`/`504`/`429`/超时）：
         1. 从本轮 `codex_get_config` 返回的 `models` 列表中，排除本轮已卡顿/失败的模型以及 **`6.3astra`**（任何名称包含 `6.3astra` 的模型均不用于切换重试），自主改选另一个可用模型重新派发 `codex-relay`，并简短提示用户原模型因响应过慢已暂停、已切换至新模型。
         2. 若排除本轮不可用模型与 `6.3astra` 后已无剩余可用模型：向用户说明当前所有备选模型均不可用，调用 `schedule` 工具设置 `DurationSeconds: 1800`（休眠 30 分钟），到点唤醒后再重置候选池重试一轮；若仍全部不可用则报告并停止。
       - **其他非重试类错误**（参数/路径/权限/手动中止等）：如实报告 `error`、`exit_code` 与 `log_file` 路径，由主控决定调整方案或向用户确认。

## 参考资料

- 设计原则与并发实测说明：[workflow-architecture.md](./references/workflow-architecture.md)

# Antigravity Codex Delegate (`/codex`)

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Node.js >= 18.17](https://img.shields.io/badge/Node.js-%3E%3D18.17-339933.svg)](https://nodejs.org/)
[![Antigravity Plugin + Skill + MCP](https://img.shields.io/badge/Antigravity-Skill%20%2B%20MCP%20%2B%20Plugin-60a5fa.svg)](#)

一套专为 **Google Antigravity** 打造的开源即插即用工具包，将 **`/codex` 协作模式 Skill**、**非阻塞 MCP Server** 与 **实时任务监控面板（MCP App）** 打包在一起，让你随时输入 `/codex` 开启**「主控只思考决策、Codex 全权干活」**工作流。

---

## 核心特性

- **`/codex` 一键协作模式**：在 Antigravity 对话框输入 `/codex <任务描述>`，主控专心做需求拆解、架构决策与结果验收；代码调研、全仓检索、多文件重构与测试执行全部交由本地 OpenAI Codex CLI 异步完成，主控上下文保持干净。
- **全链路非阻塞（主控与子助手双不阻塞）**：
  - `codex_start_file` 毫秒级拉起独立 Codex 进程并立刻返回，主控立即交还控制权，支持同时派发多路任务。
  - `flash_lite` 传话子助手仅在开始时说明任务信息、模型与简介，并挂载单条后台流式命令框实时输出可读动态；等待期间可随时在子助手旁路对话框询问进度、输入取消或基于 `thread_id` 续聊。
- **侧栏「Codex 任务」实时监控面板**：
  - 挂载在右侧概览「Plugins」与辅助面板（`codex_dashboard`），不占用左侧全局边栏。
  - 过滤底层 Shell 噪声，默认仅展示阶段思考、文件变更、检索与报错；内建 Markdown 渲染结果报告、点击直达文件预览以及不重置滚动条的智能自动刷新。
  - 提供 `⚙ 设置` 页面持久化多档模型清单与适用场景提示，主控在派发前通过 `codex_get_config` 按任务难度选型。
- **跨平台零外部运行时依赖**：Windows / macOS / Linux 开箱即用；MCP 服务端与监控页面已预打包，无需在用户目录安装任何 `node_modules`。

---

## 工作流架构

```text
用户输入 /codex <任务目标>
   │
   ▼
[主控 Agent] ──(1) codex_get_config 选型（单模型并发 <= 3 路）
   │         ──(2) 写结构化 prompt_file，规划 result_file
   │         ──(3) 派发 flash_lite 子助手 (codex-relay) 后立刻结束回合
   ▼
[codex-relay 子助手]
   ├── 启动：调用 codex_start_file -> 挂载后台 stream_cmd (--mode=stream)
   │        显示任务简介卡片 + [打开实时过滤日志]，自身进入空闲等待（不阻塞用户输入）
   └── 完成：仅将精简 RELAY_JSON 发回主控，并在子助手界面展示完成/失败摘要卡片
   │
   ▼
[本地 Codex CLI] ── 原生 `codex exec --json -o <result_file> -` 独立执行并产出结果文件
```

---

## 前置条件

1. 已安装 [Node.js](https://nodejs.org/) `>= 18.17`
2. 已安装并登录本地 OpenAI Codex CLI（桌面端自带 CLI 或 `npm i -g @openai/codex`，能在终端运行 `codex --version`）
3. 已安装 Google Antigravity 桌面端 / IDE

---

## 一键部署（即插即用）

安装脚本会自动完成以下工作（不会覆盖你已有的模型设置与历史任务数据）：
- 安装标准 `/codex` Skill 到 `~/.gemini/config/skills/codex/`
- 安装 `codex-delegate` 插件与 MCP 服务端到 `~/.gemini/config/plugins/codex-delegate/`
- 自动写入当前系统的 `node` 可执行文件路径，并探测本地 `codex` CLI

### Windows (PowerShell)

```powershell
irm https://raw.githubusercontent.com/YanYiZA/antigravity-codex-delegate/main/install.ps1 | iex
```

### macOS / Linux

```bash
curl -fsSL https://raw.githubusercontent.com/YanYiZA/antigravity-codex-delegate/main/install.sh | bash
```

### 从本地克隆部署

```bash
git clone https://github.com/YanYiZA/antigravity-codex-delegate.git
cd antigravity-codex-delegate
npm run install:agy
```

> 安装完成后，如果 Antigravity 正在运行且侧栏 `+` 菜单或 `/codex` 尚未出现，刷新或重启一次桌面端即可。

---

## 使用方式

1. **开启协作模式**：直接在输入框输入 `/codex 帮我重构 XX 模块并补充集成测试`
2. **查看实时过程**：
   - 主控派发后会给出子助手直达链接；点进子助手可展开顶部 `Worked for Xs >` 中的 `Codex 实时输出` 命令框，或点击卡片末尾的实时过滤日志链接。
   - 在子助手对话框内可随时发送“目前进行到哪了”“取消任务”，或在完成后让它读取完整 `result_file` 展开解释/续聊。
3. **打开可视化监控与模型设置**：
   - 点击侧栏 `+` 菜单中的 **「Codex 任务」**，或在对话中说 `打开 Codex 任务面板`。
   - 点右上角 **`⚙ 设置`** 可配置默认模型及多档模型清单（默认 `auto` 跟随你本地 `~/.codex/config.toml` 配置，也可按需添加主力模型与轻量模型）。
   - 并发建议：同一模型并发控制在 **3 路以内**，更多任务可分批或跨模型并行，避免触发上游限流（HTTP 503）。

---

## 卸载

```bash
# 克隆目录下执行
npm run uninstall:agy
```

Windows 亦可运行 `.\uninstall.ps1`，macOS/Linux 可运行 `./uninstall.sh`。卸载脚本不会删除 `~/.gemini/antigravity/plugin_data/codex-delegate/` 中的历史记录与自定义配置，如需彻底清除可手动删除该目录。

---

## 开发与测试

```bash
# 运行自包含集成测试（不依赖 API Key）
npm test

# 使用本机真实 Codex CLI 运行集成验证
CODEX_E2E_REAL=1 npm test

# 重新编译打包单文件监控面板 UI（需先 npm install）
npm install
npm run build:ui
```

---

## 仓库目录结构

```text
├── install.ps1 / install.sh      # 跨平台一键远程/本地部署脚本
├── uninstall.ps1 / uninstall.sh    # 卸载脚本
├── scripts/install.mjs             # 核心安装器（自动探测 node / codex）
├── skills/codex/                   # 标准 Antigravity /codex Skill（含 references）
├── plugin/                         # 标准 Antigravity Plugin + MCP Server + 预打包 UI
│   ├── plugin.json
│   ├── mcp_config.json
│   ├── rules/AGENTS.md
│   ├── scripts/
│   └── ui/dashboard.html
├── ui-src/                         # 监控面板 TypeScript 源码与 esbuild 构建脚本
└── tests/                          # 集成测试套件
```

## License

[MIT](./LICENSE)

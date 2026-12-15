import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveCodexBin } from '../plugin/scripts/codex-runner.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

function parseArgs(argv) {
  const out = { uninstall: false, defaultModel: '' };
  for (const arg of argv) {
    if (arg === '--uninstall') out.uninstall = true;
    else if (arg.startsWith('--default-model=')) {
      out.defaultModel = arg.slice('--default-model='.length).trim();
    }
  }
  return out;
}

function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const dstPath = path.join(dst, entry.name);
    if (entry.isDirectory()) {
      copyDir(srcPath, dstPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, dstPath);
    }
  }
}

async function tryRefreshMcp() {
  const addr = process.env.ANTIGRAVITY_LS_ADDRESS;
  const token = process.env.ANTIGRAVITY_CSRF_TOKEN;
  if (!addr) return false;
  try {
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers['x-codeium-csrf-token'] = token;
    const res = await fetch(
      `http://${addr}/exa.language_server_pb.LanguageServerService/RefreshMcpServers`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({ serverName: 'codex-delegate_codex' }),
      },
    );
    return res.ok;
  } catch {
    return false;
  }
}

async function install(args) {
  const configRoot = path.join(os.homedir(), '.gemini', 'config');
  const pluginSrc = path.join(REPO_ROOT, 'plugin');
  const skillSrc = path.join(REPO_ROOT, 'skills', 'codex');
  const pluginDest = path.join(configRoot, 'plugins', 'codex-delegate');
  const skillDest = path.join(configRoot, 'skills', 'codex');
  const dataDir = path.join(os.homedir(), '.gemini', 'antigravity', 'plugin_data', 'codex-delegate');

  if (!fs.existsSync(path.join(pluginSrc, 'plugin.json')) || !fs.existsSync(path.join(skillSrc, 'SKILL.md'))) {
    throw new Error('安装源目录不完整，缺少 plugin/plugin.json 或 skills/codex/SKILL.md');
  }

  // 清理旧版内嵌同名冗余技能目录，保留 ~/.gemini/config/skills/codex 作为唯一标准入口
  fs.rmSync(path.join(pluginDest, 'skills'), { recursive: true, force: true });

  copyDir(pluginSrc, pluginDest);
  copyDir(skillSrc, skillDest);

  // 将当前 node 绝对路径写入已安装的 mcp_config.json，避免 GUI 宿主缺少 shell PATH
  const mcpConfigPath = path.join(pluginDest, 'mcp_config.json');
  const mcpConfig = JSON.parse(fs.readFileSync(mcpConfigPath, 'utf8'));
  mcpConfig.mcpServers.codex.command = process.execPath;
  fs.writeFileSync(mcpConfigPath, JSON.stringify(mcpConfig, null, 2), 'utf8');

  if (args.defaultModel) {
    fs.mkdirSync(dataDir, { recursive: true });
    const userConfigPath = path.join(dataDir, 'config.json');
    if (!fs.existsSync(userConfigPath)) {
      fs.writeFileSync(
        userConfigPath,
        JSON.stringify(
          {
            default_model: args.defaultModel,
            default_sandbox: 'read-only',
            default_timeout_sec: 1800,
            models: [{ id: args.defaultModel, tier: '默认', hint: '初始安装默认模型' }],
          },
          null,
          2,
        ),
        'utf8',
      );
    }
  }

  const codexBin = resolveCodexBin();
  const refreshed = await tryRefreshMcp();

  console.log('');
  console.log('✓ 已安装 Antigravity /codex 协作技能与 codex-delegate 插件：');
  console.log(`  - /codex Skill : ${skillDest}`);
  console.log(`  - Plugin & MCP : ${pluginDest}`);
  console.log(`  - Node 运行时  : ${process.execPath}`);
  console.log(`  - 用户数据目录 : ${dataDir}（已有模型与历史任务已保留）`);
  if (codexBin) {
    console.log(`  - Codex CLI    : ${codexBin}`);
  } else {
    console.log('  ! 未在默认路径检测到 codex CLI，请先安装 OpenAI Codex CLI 或设置环境变量 CODEX_BIN');
  }
  if (refreshed) {
    console.log('  - MCP 服务已触发热重载');
  }
  console.log('');
  console.log('使用方式：');
  console.log('  1. 若 Antigravity 正在运行且尚未加载新入口，刷新或重启一次桌面端。');
  console.log('  2. 在聊天框输入 `/codex <你的任务目标>` 即可进入「主控决策、Codex 执行」协作模式。');
  console.log('  3. 点击侧栏 `+` ->「Codex 任务」可打开监控面板并进入 `⚙ 设置` 自定义多档模型。');
  console.log('');
}

function uninstall() {
  const configRoot = path.join(os.homedir(), '.gemini', 'config');
  const pluginDest = path.join(configRoot, 'plugins', 'codex-delegate');
  const skillDest = path.join(configRoot, 'skills', 'codex');

  fs.rmSync(pluginDest, { recursive: true, force: true });
  fs.rmSync(skillDest, { recursive: true, force: true });

  console.log('✓ 已卸载 Antigravity /codex Skill 与 codex-delegate 插件。');
  console.log('  历史任务与设置数据保留在 ~/.gemini/antigravity/plugin_data/codex-delegate（如需彻底清除可手动删除）。');
}

const args = parseArgs(process.argv.slice(2));
if (args.uninstall) {
  uninstall();
} else {
  await install(args);
}

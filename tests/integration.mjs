import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-delegate-test-'));
const dataDir = path.join(tmpRoot, 'data');
const workDir = path.join(tmpRoot, 'repo');
fs.mkdirSync(workDir, { recursive: true });
fs.writeFileSync(path.join(workDir, 'README.md'), '# Demo Workspace\n', 'utf8');

const promptFile = path.join(tmpRoot, 'prompt.md');
const resultFile = path.join(tmpRoot, 'result.md');
const slowPromptFile = path.join(tmpRoot, 'slow_prompt.md');
const slowResultFile = path.join(tmpRoot, 'slow_result.md');
const stallPromptFile = path.join(tmpRoot, 'stall_prompt.md');
const stallResultFile = path.join(tmpRoot, 'stall_result.md');
const billingPromptFile = path.join(tmpRoot, 'billing_prompt.md');
const billingResultFile = path.join(tmpRoot, 'billing_result.md');

fs.writeFileSync(promptFile, '检查 README.md 并在最后一行输出 INTEGRATION_VERIFY_OK。', 'utf8');
fs.writeFileSync(slowPromptFile, 'SLOW_CANCEL_TEST 请长时间等待以便测试中止流程。', 'utf8');
fs.writeFileSync(stallPromptFile, 'STALL_SCORE_TEST 模拟中转站连续 503 波动导致健康度跌破阈值。', 'utf8');
fs.writeFileSync(billingPromptFile, 'BILLING_STOP_TEST 模拟账户余额不足。', 'utf8');

const codexBin =
  process.env.CODEX_E2E_REAL === '1'
    ? process.env.CODEX_BIN || ''
    : path.join(REPO_ROOT, 'tests', 'fixtures', 'mock-codex-cli.mjs');

const serverPath = path.join(REPO_ROOT, 'plugin', 'scripts', 'server.mjs');
const childEnv = { ...process.env };
if (codexBin) childEnv.CODEX_BIN = codexBin;

const server = spawn(process.execPath, [serverPath, `--data-dir=${dataDir}`], {
  stdio: ['pipe', 'pipe', 'pipe'],
  env: childEnv,
});

let nextId = 1;
const pending = new Map();
let stdoutBuf = '';
server.stdout.setEncoding('utf8');
server.stdout.on('data', (chunk) => {
  stdoutBuf += chunk;
  let idx;
  while ((idx = stdoutBuf.indexOf('\n')) !== -1) {
    const line = stdoutBuf.slice(0, idx).trim();
    stdoutBuf = stdoutBuf.slice(idx + 1);
    if (!line) continue;
    const msg = JSON.parse(line);
    if (msg.id !== undefined && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result);
    }
  }
});

function rpc(method, params = {}) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    server.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  });
}

function runCommandString(cmd) {
  return new Promise((resolve, reject) => {
    const shell = process.platform === 'win32' ? 'powershell.exe' : 'bash';
    const shellArgs = process.platform === 'win32' ? ['-NoProfile', '-Command', cmd] : ['-lc', cmd];
    const p = spawn(shell, shellArgs, { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => {
      out += d.toString('utf8');
    });
    p.stderr.on('data', (d) => {
      err += d.toString('utf8');
    });
    p.on('close', (code) => {
      if (code !== 0) reject(new Error(`command exit ${code}: ${err || out}`));
      else resolve(out.trim());
    });
  });
}

try {
  // 1. Initialize + tools + UI resource + default config
  const initRes = await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {} });
  assert.equal(initRes.serverInfo.name, 'codex-delegate');

  const toolsRes = await rpc('tools/list');
  const toolNames = new Set(toolsRes.tools.map((t) => t.name));
  for (const required of [
    'codex_start_file',
    'codex_run_file',
    'codex_dashboard',
    'codex_jobs',
    'codex_log',
    'codex_cancel',
    'codex_get_config',
    'codex_save_config',
  ]) {
    assert.ok(toolNames.has(required), `missing tool ${required}`);
  }

  const uiRes = await rpc('resources/read', { uri: 'ui://codex-delegate/dashboard.html' });
  assert.ok(uiRes.contents[0].text.includes('<!doctype html>'));
  assert.ok(uiRes.contents[0].text.includes('data-slot="settings"'));

  const cfgRes = await rpc('tools/call', { name: 'codex_get_config', arguments: {} });
  const cfg = JSON.parse(cfgRes.content[0].text);
  assert.ok(cfg.default_model);
  assert.ok(Array.isArray(cfg.models) && cfg.models.length >= 1);

  const saveCfgRes = await rpc('tools/call', {
    name: 'codex_save_config',
    arguments: {
      default_model: 'gpt-6.2-sol',
      default_sandbox: 'read-only',
      default_timeout_sec: 1200,
      stall_score_threshold: 30,
      models: [
        { id: 'gpt-6.2-sol', tier: '主力', hint: '复杂任务' },
        { id: 'gpt-6-luna', tier: '轻量', hint: '快速调研' },
      ],
    },
  });
  const savedCfg = JSON.parse(saveCfgRes.content[0].text);
  assert.equal(savedCfg.ok, true);
  assert.equal(savedCfg.config.default_model, 'gpt-6.2-sol');
  assert.equal(savedCfg.config.stall_score_threshold, 30);
  assert.equal(savedCfg.config.models.length, 2);
  console.log('[PASS] MCP protocol, tools, UI resource, and config save');

  // 2. codex_start_file + brief auto-extract + stream_cmd filtering
  const startRes = await rpc('tools/call', {
    name: 'codex_start_file',
    arguments: {
      cwd: workDir,
      prompt_file: promptFile,
      result_file: resultFile,
      title: '集成流式测试',
      sandbox: 'read-only',
      subagent_role: 'Codex: 集成验证',
    },
  });
  const started = JSON.parse(startRes.content[0].text);
  assert.equal(started.ok, true);
  assert.ok(started.brief.includes('README.md'));
  assert.ok(started.startup_md.includes('集成流式测试'));
  assert.ok(!started.startup_md.includes('Worked for'));
  assert.ok(started.stream_cmd.includes('--mode=stream'));

  const streamOut = await runCommandString(started.stream_cmd);
  assert.ok(!streamOut.includes('Get-Content'), 'raw command should be filtered out in stream output');
  const relayMatch = streamOut.match(/RELAY_JSON:\s*(\{.*\})/);
  assert.ok(relayMatch, 'missing RELAY_JSON');
  const relayJson = JSON.parse(relayMatch[1]);
  assert.equal(relayJson.ok, true);
  assert.ok(fs.readFileSync(resultFile, 'utf8').includes('INTEGRATION_VERIFY_OK'));
  console.log('[PASS] codex_start_file + auto brief + filtered stream_cmd');

  // 3. Cancel active task cleanly
  const cancelStart = await rpc('tools/call', {
    name: 'codex_start_file',
    arguments: {
      cwd: workDir,
      prompt_file: slowPromptFile,
      result_file: slowResultFile,
      title: '中止测试',
      sandbox: 'read-only',
    },
  });
  const cancelStarted = JSON.parse(cancelStart.content[0].text);
  const streamPromise = runCommandString(cancelStarted.stream_cmd);
  await new Promise((r) => setTimeout(r, 400));
  const cancelRes = await rpc('tools/call', {
    name: 'codex_cancel',
    arguments: { job_id: cancelStarted.job_id },
  });
  assert.equal(JSON.parse(cancelRes.content[0].text).ok, true);
  const cancelOut = await streamPromise;
  const cancelRelay = JSON.parse(cancelOut.match(/RELAY_JSON:\s*(\{.*\})/)[1]);
  assert.equal(cancelRelay.ok, false);
  assert.ok(cancelOut.includes('已中止'));
  console.log('[PASS] live codex_cancel + stream cancellation output');

  // 4. Health-score stall auto-pause + billing stop (mock CLI only)
  if (process.env.CODEX_E2E_REAL !== '1') {
    const stallStart = await rpc('tools/call', {
      name: 'codex_start_file',
      arguments: {
        cwd: workDir,
        prompt_file: stallPromptFile,
        result_file: stallResultFile,
        title: '风控熔断测试',
        model: 'gpt-6-luna',
        sandbox: 'read-only',
      },
    });
    const stallStarted = JSON.parse(stallStart.content[0].text);
    const stallOut = await runCommandString(stallStarted.stream_cmd);
    const stallRelay = JSON.parse(stallOut.match(/RELAY_JSON:\s*(\{.*\})/)[1]);
    assert.equal(stallRelay.ok, false);
    assert.equal(stallRelay.stalled, true);
    assert.equal(stallRelay.failure_kind, 'slow_or_stalled');
    assert.ok(stallRelay.health_score < 30);
    assert.ok(stallOut.includes('模型缓慢已暂停'));

    const stallLogRes = await rpc('tools/call', {
      name: 'codex_log',
      arguments: { job_id: stallStarted.job_id },
    });
    assert.equal(stallLogRes.structuredContent.job.status, 'stalled');
    console.log('[PASS] composite risk-score stall auto-pause');

    const billingStart = await rpc('tools/call', {
      name: 'codex_start_file',
      arguments: {
        cwd: workDir,
        prompt_file: billingPromptFile,
        result_file: billingResultFile,
        title: '欠费停止测试',
        model: 'gpt-6-luna',
        sandbox: 'read-only',
      },
    });
    const billingStarted = JSON.parse(billingStart.content[0].text);
    const billingOut = await runCommandString(billingStarted.stream_cmd);
    const billingRelay = JSON.parse(billingOut.match(/RELAY_JSON:\s*(\{.*\})/)[1]);
    assert.equal(billingRelay.ok, false);
    assert.equal(billingRelay.stalled, false);
    assert.equal(billingRelay.failure_kind, 'billing_exhausted');
    assert.ok(billingOut.includes('欠费') || billingOut.includes('额度不足'));
    console.log('[PASS] billing exhausted stops without stall retry');
  }

  // 5. Skill & plugin manifest sanity
  const skillMd = fs.readFileSync(path.join(REPO_ROOT, 'skills', 'codex', 'SKILL.md'), 'utf8');
  assert.ok(skillMd.includes('name: codex'));
  const pluginJson = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, 'plugin', 'plugin.json'), 'utf8'),
  );
  assert.equal(pluginJson.name, 'codex-delegate');
  console.log('[PASS] skill & plugin bundle structure');

  console.log('ALL_INTEGRATION_TESTS_PASSED');
} finally {
  server.kill();
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}

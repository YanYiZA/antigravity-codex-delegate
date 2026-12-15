import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

const ANSI_REGEX = /\x1B\[[0-?]*[ -/]*[@-~]/g;
const DEFAULT_TIMEOUT_SEC = 1800;
const BILLING_ERROR_REGEX =
  /insufficient_quota|exceeded your current quota|billing_hard_limit|payment required|credit balance|out of credits|quota exceeded|余额不足|欠费|\b402\b/i;
const RETRY_SIGNAL_REGEX =
  /\b503\b|\b502\b|\b504\b|\b429\b|overloaded|reconnecting|rate.?limit|stream disconnected|upstream/i;

export function resolveCodexBin() {
  const envBin = String(process.env.CODEX_BIN || '').trim();
  if (envBin) {
    if (fs.existsSync(envBin)) return envBin;
    // 支持传入 PATH 中的可执行文件名（如 mock 测试或别名）
    if (!envBin.includes('/') && !envBin.includes('\\')) return envBin;
    return envBin;
  }

  const candidates = [];
  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    candidates.push(
      path.join(localAppData, 'Programs', 'OpenAI', 'Codex', 'bin', 'codex.exe'),
      path.join(appData, 'npm', 'codex.cmd'),
      path.join(localAppData, 'Programs', 'nodejs', 'codex.cmd'),
    );
  } else {
    if (process.platform === 'darwin') {
      candidates.push('/Applications/Codex.app/Contents/Resources/codex');
    }
    candidates.push(
      '/opt/homebrew/bin/codex',
      '/usr/local/bin/codex',
      path.join(os.homedir(), '.local', 'bin', 'codex'),
      path.join(os.homedir(), '.npm-global', 'bin', 'codex'),
    );
  }

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }

  const lookupCmd = process.platform === 'win32' ? 'where.exe' : 'which';
  const lookup = spawnSync(lookupCmd, ['codex'], {
    encoding: 'utf8',
    windowsHide: true,
  });
  if (lookup.status === 0 && lookup.stdout) {
    const lines = lookup.stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const preferred =
      process.platform === 'win32'
        ? lines.find((l) => /\.(exe|cmd|bat)$/i.test(l)) || lines[0]
        : lines[0];
    if (preferred) return preferred;
  }

  return null;
}

function stripAnsi(str) {
  return String(str || '').replace(ANSI_REGEX, '');
}

function truncate(str, maxLen = 160, preserveNewlines = false) {
  const cleaned = stripAnsi(str);
  const clean = preserveNewlines
    ? cleaned.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim()
    : cleaned.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 3)}...`;
}

function isIgnorableConfigWarning(msg) {
  const text = String(msg || '');
  return /ignoring \d+ unrecognized configuration setting/i.test(text);
}

function classifyFailureKind(rawErr) {
  const text = String(rawErr || '');
  if (BILLING_ERROR_REGEX.test(text)) return 'billing_exhausted';
  if (RETRY_SIGNAL_REGEX.test(text)) return 'relay_overloaded';
  return 'error';
}

export function simplifyCommand(rawCmd) {
  let cmd = stripAnsi(rawCmd).trim();
  const psMatch = cmd.match(
    /^(?:"[^"]*(?:powershell|pwsh)(?:\.exe)?"|(?:powershell|pwsh)(?:\.exe)?)\s+(?:-\w+\s+)*-(?:Command|c)\s+([\s\S]+)$/i,
  );
  if (psMatch) {
    cmd = psMatch[1].trim();
    if ((cmd.startsWith('"') && cmd.endsWith('"')) || (cmd.startsWith("'") && cmd.endsWith("'"))) {
      cmd = cmd.slice(1, -1);
    }
    cmd = cmd.replace(/\\"/g, '"').replace(/\\\\/g, '\\');
  }
  return truncate(cmd, 140);
}

export function killProcessTree(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  if (process.platform === 'win32') {
    const res = spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
      stdio: 'ignore',
      windowsHide: true,
    });
    return res.status === 0;
  }
  try {
    process.kill(-pid, 'SIGKILL');
    return true;
  } catch {
    try {
      process.kill(pid, 'SIGKILL');
      return true;
    } catch {
      return false;
    }
  }
}

export function buildCodexArgs({ cwd, model, sandbox, resultFile, threadId }) {
  const useExplicitModel = Boolean(model && model !== 'auto');
  if (threadId) {
    // codex exec resume 不接受子命令后的 -C/-s，将全局选项置于 resume 之前
    const args = ['exec', '-C', cwd, '-s', sandbox, 'resume', '--json'];
    if (useExplicitModel) args.push('-m', model);
    args.push('-o', resultFile, '--skip-git-repo-check', threadId, '-');
    return args;
  }
  const args = ['exec', '--json', '-C', cwd, '-s', sandbox];
  if (useExplicitModel) args.push('-m', model);
  args.push('-o', resultFile, '--skip-git-repo-check', '-');
  return args;
}

function summarizeItem(item, phase) {
  if (!item || typeof item !== 'object') return null;
  const type = item.type || '';
  if (type === 'agent_message') {
    const text = item.text || '';
    if (!text) return null;
    const isCommentary = item.phase === 'commentary';
    return {
      kind: isCommentary ? 'progress' : 'message',
      text: truncate(text, 360, !isCommentary),
      fullMessage: text,
    };
  }
  if (type === 'reasoning') {
    const text = item.text || '';
    if (!text) return null;
    return { kind: 'reasoning', text: truncate(text, 360, true) };
  }
  if (type === 'command_execution') {
    const cmd = simplifyCommand(item.command || '');
    const statusLabel =
      phase === 'started'
        ? '执行中'
        : item.exit_code === 0
          ? '已完成'
          : `失败(${item.exit_code ?? '?'})`;
    return {
      kind: 'command',
      text: `${statusLabel}: ${cmd}`,
      key: item.id || null,
      updateSummary: false,
    };
  }
  if (type === 'file_change') {
    const changes = Array.isArray(item.changes) ? item.changes : [];
    const paths = changes
      .map((c) => (c && c.path ? path.basename(c.path) : ''))
      .filter(Boolean)
      .slice(0, 6);
    return {
      kind: 'file',
      text: paths.length > 0 ? `文件变更: ${paths.join(', ')}` : '文件变更',
      key: item.id || null,
    };
  }
  if (type === 'mcp_tool_call') {
    const toolName = item.tool || item.name || 'unknown';
    return { kind: 'tool', text: `调用工具: ${toolName}`, key: item.id || null };
  }
  if (type === 'web_search') {
    return { kind: 'search', text: `检索: ${truncate(item.query || '', 160)}`, key: item.id || null };
  }
  if (type === 'error') {
    if (isIgnorableConfigWarning(item.message)) return null;
    return { kind: 'error', text: `错误: ${truncate(item.message || '', 240)}`, errorText: item.message };
  }
  return null;
}

export function startCodexFromFile(store, params, configStore = null) {
  const cfg = configStore ? configStore.getConfig() : null;
  const fallbackModel = (cfg && cfg.default_model) || 'auto';
  const fallbackSandbox = (cfg && cfg.default_sandbox) || 'read-only';
  const fallbackTimeout = (cfg && cfg.default_timeout_sec) || DEFAULT_TIMEOUT_SEC;
  const stallThreshold =
    cfg && Number.isFinite(Number(cfg.stall_score_threshold))
      ? Number(cfg.stall_score_threshold)
      : 30;

  const cwd = path.resolve(String(params.cwd || ''));
  const promptFile = path.resolve(String(params.prompt_file || ''));
  const resultFile = path.resolve(String(params.result_file || ''));
  const model = String(params.model || fallbackModel).trim() || fallbackModel;
  const rawSandbox = params.sandbox || fallbackSandbox;
  const sandbox = rawSandbox === 'workspace-write' ? 'workspace-write' : 'read-only';
  const threadId = params.thread_id ? String(params.thread_id).trim() : null;
  const title = params.title ? String(params.title).trim() : '';
  const brief = params.brief ? String(params.brief).trim() : '';
  const subagentId = params.subagent_id ? String(params.subagent_id).trim() : null;
  const subagentRole = params.subagent_role ? String(params.subagent_role).trim() : null;
  const timeoutSec = Math.max(10, Math.min(7200, Number(params.timeout_sec) || fallbackTimeout));

  if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) {
    return { ok: false, error: `工作目录不存在或不是目录: ${cwd}` };
  }
  if (!fs.existsSync(promptFile) || !fs.statSync(promptFile).isFile()) {
    return { ok: false, error: `提示词文件不存在: ${promptFile}` };
  }

  const promptContent = fs.readFileSync(promptFile, 'utf8');
  if (!promptContent.trim()) {
    return { ok: false, error: `提示词文件为空: ${promptFile}` };
  }

  let effectiveBrief = brief;
  if (!effectiveBrief) {
    const lines = promptContent
      .split(/\r?\n/)
      .map((l) => l.replace(/^[#>*\-\d.\s`]+/, '').trim())
      .filter(Boolean);
    effectiveBrief = truncate(lines.slice(0, 2).join(' '), 110);
  }

  const codexBin = resolveCodexBin();
  if (!codexBin) {
    return {
      ok: false,
      error: '未检测到本地 codex 可执行文件，请安装 OpenAI Codex CLI 或配置环境变量 CODEX_BIN',
    };
  }

  fs.mkdirSync(path.dirname(resultFile), { recursive: true });

  const job = store.createJob({
    title,
    brief: effectiveBrief,
    cwd,
    model,
    sandbox,
    promptFile,
    resultFile,
    threadId,
    subagentId,
    subagentRole,
  });

  const args = buildCodexArgs({ cwd, model, sandbox, resultFile, threadId });
  store.appendRawLog(job.job_id, `SPAWN ${codexBin} ${args.join(' ')}`);
  store.appendEvent(job.job_id, 'start', `启动 Codex (${model}, ${sandbox})`);

  const isJsScript = /\.(mjs|cjs|js)$/i.test(codexBin);
  const spawnExec = isJsScript ? process.execPath : codexBin;
  const spawnArgs = isJsScript ? [codexBin, ...args] : args;
  const isWinBatch = process.platform === 'win32' && /\.(cmd|bat)$/i.test(spawnExec);

  const completion = new Promise((resolve) => {
    let settled = false;
    let timedOut = false;
    let stalled = false;
    let stallReason = '';
    let billingDetected = false;
    let stdoutBuf = '';
    let stderrBuf = '';
    const stderrLines = [];
    const errorMessages = [];
    let lastAgentMessage = '';

    let healthScore = 100;
    let lastPersistedScore = 100;
    let reconnectCount = 0;
    let lastRetryPenaltyAtMs = 0;
    let lastWorkAtMs = Date.now();
    let activeTurnStartedMs = null;
    let firstItemInTurnMs = null;
    let turnTimerPenalized = 0;
    let lastHealthReason = null;
    let warnedLowHealth = false;

    const child = spawn(spawnExec, spawnArgs, {
      cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      shell: isWinBatch,
      env: { ...process.env },
    });

    store.registerProcess(job.job_id, child);

    const triggerStallPause = (reason) => {
      if (settled || stalled || billingDetected) return;
      stalled = true;
      stallReason = reason || lastHealthReason || '持续响应缓慢';
      const scoreInt = Math.round(healthScore);
      store.updateJob(job.job_id, {
        status: 'stalled',
        health_score: scoreInt,
        reconnect_count: reconnectCount,
        last_health_reason: stallReason,
        failure_kind: 'slow_or_stalled',
        summary: `响应缓慢已暂停（健康度 ${scoreInt} 分）`,
        error: `模型 ${model} 响应缓慢/卡顿（健康度 ${scoreInt} 分：${stallReason}），已自动暂停`,
      });
      store.appendEvent(
        job.job_id,
        'error',
        `⏸️ 模型健康度降至 ${scoreInt} 分（${stallReason}），已自动暂停并通知主控切换模型`,
        false,
      );
      store.appendRawLog(
        job.job_id,
        `STALL_PAUSE score=${scoreInt} reconnects=${reconnectCount} reason=${stallReason}`,
      );
      killProcessTree(child.pid);
    };

    const applyHealthDelta = (delta, reason = null) => {
      if (settled || stalled || timedOut) return;
      healthScore = Math.max(0, Math.min(100, healthScore + delta));
      const nextRounded = Math.round(healthScore);
      if (delta < 0 && reason) {
        lastHealthReason = reason;
      }

      if (
        stallThreshold > 0 &&
        !warnedLowHealth &&
        delta < 0 &&
        nextRounded >= stallThreshold &&
        nextRounded <= Math.min(55, stallThreshold + 25)
      ) {
        warnedLowHealth = true;
        store.appendEvent(
          job.job_id,
          'error',
          `⚠️ 模型响应较慢，健康度降至 ${nextRounded} 分（${reason || '响应偏慢'}），低于 ${stallThreshold} 分将自动暂停并建议切换模型`,
          false,
        );
      }

      if (
        Math.abs(nextRounded - lastPersistedScore) >= 5 ||
        delta <= -10 ||
        (stallThreshold > 0 && healthScore < stallThreshold)
      ) {
        lastPersistedScore = nextRounded;
        store.updateJob(job.job_id, {
          health_score: nextRounded,
          reconnect_count: reconnectCount,
          last_health_reason: lastHealthReason,
        });
      }

      if (stallThreshold > 0 && !billingDetected && healthScore < stallThreshold) {
        triggerStallPause(reason);
      }
    };

    const recordRetryPenalty = (label) => {
      const now = Date.now();
      if (now - lastRetryPenaltyAtMs < 1200) return;
      lastRetryPenaltyAtMs = now;
      reconnectCount += 1;
      applyHealthDelta(-25, `${label}（累计 ${reconnectCount} 次）`);
    };

    const healthTimer = setInterval(() => {
      if (settled || stalled || timedOut || billingDetected) return;
      const noWorkSec = (Date.now() - lastWorkAtMs) / 1000;
      if (noWorkSec <= 25) return;
      const penalty = noWorkSec > 75 ? 5 : 2.5;
      if (activeTurnStartedMs) turnTimerPenalized += penalty;
      const stageTag =
        activeTurnStartedMs && !firstItemInTurnMs ? '首字等待中' : '无实质进展';
      applyHealthDelta(-penalty, `连续 ${Math.round(noWorkSec)}s ${stageTag}`);
    }, 5000);
    if (typeof healthTimer.unref === 'function') {
      healthTimer.unref();
    }

    const timer = setTimeout(() => {
      timedOut = true;
      store.appendEvent(job.job_id, 'error', `任务超时（超过 ${timeoutSec} 秒），正在终止进程`);
      store.appendRawLog(job.job_id, `TIMEOUT after ${timeoutSec}s`);
      killProcessTree(child.pid);
    }, timeoutSec * 1000);

    const handleJsonLine = (rawLine) => {
      const line = rawLine.trim();
      if (!line) return;
      store.appendRawLog(job.job_id, line);

      let evt = null;
      try {
        evt = JSON.parse(line);
      } catch {
        return;
      }

      if (evt.type === 'thread.started' && evt.thread_id) {
        store.updateJob(job.job_id, { thread_id: evt.thread_id });
        store.appendEvent(job.job_id, 'info', `会话已建立: ${evt.thread_id}`, false);
        return;
      }

      if (evt.type === 'turn.started') {
        activeTurnStartedMs = Date.now();
        firstItemInTurnMs = null;
        turnTimerPenalized = 0;
        store.appendEvent(job.job_id, 'turn', 'Codex 开始推理与执行');
        return;
      }

      if (evt.type === 'item.started' || evt.type === 'item.completed') {
        const phase = evt.type === 'item.started' ? 'started' : 'completed';
        const info = summarizeItem(evt.item, phase);
        if (info) {
          if (!info.errorText && activeTurnStartedMs && !firstItemInTurnMs) {
            firstItemInTurnMs = Date.now();
            const ttftSec = (firstItemInTurnMs - activeTurnStartedMs) / 1000;
            if (ttftSec > 25) {
              const targetPenalty = Math.min(25, (ttftSec - 25) * 0.5);
              const extraPenalty = Math.max(0, targetPenalty - turnTimerPenalized);
              if (extraPenalty > 0) {
                turnTimerPenalized += extraPenalty;
                applyHealthDelta(-extraPenalty, `首字耗时 ${Math.round(ttftSec)}s`);
              } else {
                lastHealthReason = `首字耗时 ${Math.round(ttftSec)}s`;
              }
            }
          }
          if (info.fullMessage) lastAgentMessage = info.fullMessage;
          if (info.errorText) {
            errorMessages.push(info.errorText);
            if (BILLING_ERROR_REGEX.test(info.errorText)) {
              billingDetected = true;
              store.updateJob(job.job_id, {
                failure_kind: 'billing_exhausted',
                summary: '账户欠费/额度不足，已停止',
              });
            } else if (RETRY_SIGNAL_REGEX.test(info.errorText)) {
              recordRetryPenalty('中转站 503/重连波动');
            } else {
              applyHealthDelta(-15, truncate(info.errorText, 80));
            }
          } else if (info.kind === 'file' || info.kind === 'message') {
            lastWorkAtMs = Date.now();
            applyHealthDelta(15, null);
          } else if (
            info.kind === 'progress' ||
            info.kind === 'search' ||
            info.kind === 'tool' ||
            info.kind === 'command'
          ) {
            lastWorkAtMs = Date.now();
            applyHealthDelta(phase === 'completed' ? 10 : 5, null);
          } else if (info.kind === 'reasoning') {
            applyHealthDelta(4, null);
          }

          store.appendEvent(
            job.job_id,
            info.kind,
            info.text,
            info.updateSummary !== false,
            info.key || null,
          );
        }
        return;
      }

      if (evt.type === 'turn.completed') {
        const turnSec = activeTurnStartedMs ? (Date.now() - activeTurnStartedMs) / 1000 : 0;
        activeTurnStartedMs = null;
        firstItemInTurnMs = null;
        turnTimerPenalized = 0;
        lastWorkAtMs = Date.now();
        if (evt.usage) {
          store.updateJob(job.job_id, { usage: evt.usage });
        }
        store.appendEvent(job.job_id, 'info', '回合完成');
        const outTokens = Number(evt.usage?.output_tokens || 0);
        const tps = outTokens > 0 && turnSec >= 15 ? outTokens / turnSec : null;
        if (tps !== null && tps <= 3) {
          applyHealthDelta(
            -25,
            `单条耗时 ${Math.round(turnSec)}s，生成速率仅 ${tps.toFixed(1)} t/s`,
          );
        } else if (tps !== null && tps < 8 && turnSec > 35) {
          applyHealthDelta(
            -15,
            `单条耗时 ${Math.round(turnSec)}s，速率偏低 (${tps.toFixed(1)} t/s)`,
          );
        } else if (turnSec > 60) {
          applyHealthDelta(-12, `单条耗时过长 (${Math.round(turnSec)}s)`);
        } else {
          applyHealthDelta(15, null);
        }
        return;
      }

      if (evt.type === 'turn.failed') {
        activeTurnStartedMs = null;
        firstItemInTurnMs = null;
        turnTimerPenalized = 0;
        const msg = (evt.error && evt.error.message) || evt.message || 'Codex 回合执行失败';
        errorMessages.push(msg);
        store.appendEvent(job.job_id, 'error', truncate(msg, 180));
        if (BILLING_ERROR_REGEX.test(msg)) {
          billingDetected = true;
          store.updateJob(job.job_id, {
            failure_kind: 'billing_exhausted',
            summary: '账户欠费/额度不足，已停止',
          });
        } else if (RETRY_SIGNAL_REGEX.test(msg)) {
          recordRetryPenalty('回合遭遇 503/重连失败');
        } else {
          applyHealthDelta(-20, truncate(msg, 80));
        }
        return;
      }

      if (evt.type === 'error') {
        const msg = evt.message || (evt.error && evt.error.message) || line;
        errorMessages.push(msg);
        store.appendEvent(job.job_id, 'error', truncate(msg, 180));
        if (BILLING_ERROR_REGEX.test(msg)) {
          billingDetected = true;
          store.updateJob(job.job_id, {
            failure_kind: 'billing_exhausted',
            summary: '账户欠费/额度不足，已停止',
          });
        } else if (RETRY_SIGNAL_REGEX.test(msg)) {
          recordRetryPenalty('接口波动/重连');
        } else {
          applyHealthDelta(-15, truncate(msg, 80));
        }
      }
    };

    const handleStderrLine = (rawLine) => {
      const clean = stripAnsi(rawLine).trim();
      if (!clean) return;
      store.appendRawLog(job.job_id, `[stderr] ${clean}`);
      stderrLines.push(clean);
      if (stderrLines.length > 40) stderrLines.shift();
      if (BILLING_ERROR_REGEX.test(clean)) {
        billingDetected = true;
        store.updateJob(job.job_id, {
          failure_kind: 'billing_exhausted',
          summary: '账户欠费/额度不足，已停止',
        });
      } else if (RETRY_SIGNAL_REGEX.test(clean)) {
        recordRetryPenalty('stderr 503/重连波动');
      }
    };

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdoutBuf += chunk;
      let idx;
      while ((idx = stdoutBuf.indexOf('\n')) !== -1) {
        const line = stdoutBuf.slice(0, idx);
        stdoutBuf = stdoutBuf.slice(idx + 1);
        handleJsonLine(line);
      }
    });

    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => {
      stderrBuf += chunk;
      let idx;
      while ((idx = stderrBuf.indexOf('\n')) !== -1) {
        const line = stderrBuf.slice(0, idx);
        stderrBuf = stderrBuf.slice(idx + 1);
        handleStderrLine(line);
      }
    });

    const finalize = (exitCode, spawnErr) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearInterval(healthTimer);
      store.unregisterProcess(job.job_id);

      if (stdoutBuf.trim()) handleJsonLine(stdoutBuf);
      if (stderrBuf.trim()) handleStderrLine(stderrBuf);

      const current = store.getJob(job.job_id);
      const wasCancelled = current && current.status === 'cancelled';
      const finishedAt = new Date().toISOString();
      const scoreInt = Math.round(healthScore);

      if (stalled) {
        const errMsg = `模型 ${model} 响应缓慢/卡顿（健康度 ${scoreInt} 分：${stallReason}），已自动暂停`;
        const updated = store.updateJob(job.job_id, {
          status: 'stalled',
          finished_at: finishedAt,
          exit_code: exitCode,
          health_score: scoreInt,
          reconnect_count: reconnectCount,
          last_health_reason: stallReason,
          failure_kind: 'slow_or_stalled',
          error: errMsg,
          summary: `响应缓慢已暂停（健康度 ${scoreInt} 分）`,
        });
        resolve({
          ok: false,
          stalled: true,
          failure_kind: 'slow_or_stalled',
          job_id: job.job_id,
          model,
          thread_id: updated.thread_id,
          health_score: scoreInt,
          reconnect_count: reconnectCount,
          exit_code: exitCode,
          error: errMsg,
          log_file: job.log_file,
          elapsed_sec: updated.elapsed_sec,
        });
        return;
      }

      if (spawnErr) {
        const errMsg = `启动 Codex 失败: ${spawnErr.message}`;
        const updated = store.updateJob(job.job_id, {
          status: 'failed',
          finished_at: finishedAt,
          exit_code: -1,
          failure_kind: 'error',
          error: errMsg,
          summary: truncate(errMsg, 140),
        });
        resolve({
          ok: false,
          stalled: false,
          failure_kind: 'error',
          job_id: job.job_id,
          model,
          exit_code: -1,
          error: errMsg,
          log_file: job.log_file,
          elapsed_sec: updated.elapsed_sec,
        });
        return;
      }

      if (wasCancelled) {
        const updated = store.updateJob(job.job_id, {
          status: 'cancelled',
          finished_at: finishedAt,
          exit_code: exitCode,
          failure_kind: 'cancelled',
          error: '任务已被手动中止',
          summary: '已手动中止',
        });
        resolve({
          ok: false,
          stalled: false,
          failure_kind: 'cancelled',
          job_id: job.job_id,
          model,
          exit_code: exitCode,
          error: '任务已被手动中止',
          log_file: job.log_file,
          elapsed_sec: updated.elapsed_sec,
        });
        return;
      }

      if (timedOut) {
        const errMsg = `任务执行超时（超过 ${timeoutSec} 秒）`;
        const updated = store.updateJob(job.job_id, {
          status: 'timeout',
          finished_at: finishedAt,
          exit_code: exitCode,
          failure_kind: 'timeout',
          error: errMsg,
          summary: errMsg,
        });
        resolve({
          ok: false,
          stalled: false,
          failure_kind: 'timeout',
          job_id: job.job_id,
          model,
          exit_code: exitCode,
          error: errMsg,
          log_file: job.log_file,
          elapsed_sec: updated.elapsed_sec,
        });
        return;
      }

      if (exitCode === 0 && !billingDetected) {
        let finalText = '';
        if (fs.existsSync(resultFile)) {
          finalText = fs.readFileSync(resultFile, 'utf8');
        }
        if (!finalText.trim() && lastAgentMessage.trim()) {
          fs.writeFileSync(resultFile, lastAgentMessage, 'utf8');
          finalText = lastAgentMessage;
        }
        store.setResultPreview(job.job_id, finalText);
        const updated = store.updateJob(job.job_id, {
          status: 'done',
          finished_at: finishedAt,
          exit_code: 0,
          health_score: scoreInt,
          reconnect_count: reconnectCount,
          summary: '任务已完成',
        });
        resolve({
          ok: true,
          job_id: job.job_id,
          result_file: resultFile,
          thread_id: updated.thread_id,
          elapsed_sec: updated.elapsed_sec,
        });
        return;
      }

      const rawErr =
        errorMessages.length > 0
          ? errorMessages.join(' | ')
          : stderrLines.slice(-8).join('\n') || `Codex 异常退出，退出码 ${exitCode}`;
      const failureKind = billingDetected ? 'billing_exhausted' : classifyFailureKind(rawErr);

      const updated = store.updateJob(job.job_id, {
        status: 'failed',
        finished_at: finishedAt,
        exit_code: exitCode,
        health_score: scoreInt,
        reconnect_count: reconnectCount,
        failure_kind: failureKind,
        error: rawErr,
        summary:
          failureKind === 'billing_exhausted'
            ? '账户欠费/额度不足，已停止'
            : `失败: ${truncate(rawErr, 120)}`,
      });
      resolve({
        ok: false,
        stalled: false,
        failure_kind: failureKind,
        job_id: job.job_id,
        model,
        exit_code: exitCode,
        error: rawErr,
        log_file: job.log_file,
        elapsed_sec: updated.elapsed_sec,
      });
    };

    child.on('error', (err) => finalize(-1, err));
    child.on('close', (code) => finalize(code ?? -1, null));

    try {
      child.stdin.write(promptContent, 'utf8');
      child.stdin.end();
    } catch (err) {
      store.appendRawLog(job.job_id, `[stdin-error] ${err.message}`);
    }
  });

  return { ok: true, job, completion };
}

export async function runCodexFromFile(store, params, configStore = null) {
  const started = startCodexFromFile(store, params, configStore);
  if (!started.ok) {
    return { ok: false, error: started.error };
  }
  return await started.completion;
}

export function cancelCodexJob(store, jobId) {
  const job = store.getJob(jobId);
  if (!job) {
    return { ok: false, error: `未找到任务: ${jobId}` };
  }
  if (job.status !== 'running') {
    return { ok: false, error: `任务当前状态为 ${job.status}，无需中止`, job_id: jobId };
  }

  store.updateJob(jobId, {
    status: 'cancelled',
    summary: '正在中止任务...',
    error: '任务已被手动中止',
  });
  store.appendEvent(jobId, 'error', '收到中止指令，正在结束进程树');

  const child = store.getProcess(jobId);
  const pid = (child && child.pid) || job.pid;
  const killed = killProcessTree(pid);

  return {
    ok: true,
    job_id: jobId,
    pid,
    killed,
    status: 'cancelled',
  };
}

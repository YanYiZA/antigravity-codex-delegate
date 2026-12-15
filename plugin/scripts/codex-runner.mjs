import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

const ANSI_REGEX = /\x1B\[[0-?]*[ -/]*[@-~]/g;
const DEFAULT_TIMEOUT_SEC = 1800;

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
    let stdoutBuf = '';
    let stderrBuf = '';
    const stderrLines = [];
    const errorMessages = [];
    let lastAgentMessage = '';

    const child = spawn(spawnExec, spawnArgs, {
      cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      shell: isWinBatch,
      env: { ...process.env },
    });

    store.registerProcess(job.job_id, child);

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
        store.appendEvent(job.job_id, 'turn', 'Codex 开始推理与执行');
        return;
      }

      if (evt.type === 'item.started' || evt.type === 'item.completed') {
        const phase = evt.type === 'item.started' ? 'started' : 'completed';
        const info = summarizeItem(evt.item, phase);
        if (info) {
          if (info.fullMessage) lastAgentMessage = info.fullMessage;
          if (info.errorText) errorMessages.push(info.errorText);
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
        if (evt.usage) {
          store.updateJob(job.job_id, { usage: evt.usage });
        }
        store.appendEvent(job.job_id, 'info', '回合完成');
        return;
      }

      if (evt.type === 'turn.failed') {
        const msg = (evt.error && evt.error.message) || evt.message || 'Codex 回合执行失败';
        errorMessages.push(msg);
        store.appendEvent(job.job_id, 'error', truncate(msg, 180));
        return;
      }

      if (evt.type === 'error') {
        const msg = evt.message || (evt.error && evt.error.message) || line;
        errorMessages.push(msg);
        store.appendEvent(job.job_id, 'error', truncate(msg, 180));
      }
    };

    const handleStderrLine = (rawLine) => {
      const clean = stripAnsi(rawLine).trim();
      if (!clean) return;
      store.appendRawLog(job.job_id, `[stderr] ${clean}`);
      stderrLines.push(clean);
      if (stderrLines.length > 40) stderrLines.shift();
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
      store.unregisterProcess(job.job_id);

      if (stdoutBuf.trim()) handleJsonLine(stdoutBuf);
      if (stderrBuf.trim()) handleStderrLine(stderrBuf);

      const current = store.getJob(job.job_id);
      const wasCancelled = current && current.status === 'cancelled';
      const finishedAt = new Date().toISOString();

      if (spawnErr) {
        const errMsg = `启动 Codex 失败: ${spawnErr.message}`;
        const updated = store.updateJob(job.job_id, {
          status: 'failed',
          finished_at: finishedAt,
          exit_code: -1,
          error: errMsg,
          summary: truncate(errMsg, 140),
        });
        resolve({
          ok: false,
          job_id: job.job_id,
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
          error: '任务已被手动中止',
          summary: '已手动中止',
        });
        resolve({
          ok: false,
          job_id: job.job_id,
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
          error: errMsg,
          summary: errMsg,
        });
        resolve({
          ok: false,
          job_id: job.job_id,
          exit_code: exitCode,
          error: errMsg,
          log_file: job.log_file,
          elapsed_sec: updated.elapsed_sec,
        });
        return;
      }

      if (exitCode === 0) {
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

      const updated = store.updateJob(job.job_id, {
        status: 'failed',
        finished_at: finishedAt,
        exit_code: exitCode,
        error: rawErr,
        summary: `失败: ${truncate(rawErr, 120)}`,
      });
      resolve({
        ok: false,
        job_id: job.job_id,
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

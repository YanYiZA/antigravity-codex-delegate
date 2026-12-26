import fs from 'node:fs';
import path from 'node:path';

// 与监控面板 app.ts 的 READABLE_KINDS 保持一致，过滤底层命令噪声
const READABLE_KINDS = new Set([
  'start',
  'progress',
  'reasoning',
  'message',
  'file',
  'search',
  'tool',
  'error',
]);

const KIND_ICON = {
  start: '🚀',
  progress: '💭',
  reasoning: '🧠',
  message: '💬',
  file: '📄',
  search: '🔍',
  tool: '🔧',
  error: '⚠️',
};

const HEARTBEAT_MS = 30000;

function parseArgs(argv) {
  const out = {};
  for (const arg of argv) {
    if (arg.startsWith('--data-dir=')) out.dataDir = arg.slice('--data-dir='.length);
    else if (arg.startsWith('--job-id=')) out.jobId = arg.slice('--job-id='.length);
    else if (arg.startsWith('--interval-ms=')) out.intervalMs = Number(arg.slice('--interval-ms='.length));
    else if (arg.startsWith('--mode=')) out.mode = arg.slice('--mode='.length);
    else if (arg.startsWith('--since-seq=')) out.sinceSeq = Number(arg.slice('--since-seq='.length));
    else if (arg === '--no-header') out.noHeader = true;
  }
  return out;
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err && err.code === 'EPERM';
  }
}

function formatClock(startedAt, tsOrNowMs) {
  const startMs = Date.parse(startedAt);
  const targetMs = typeof tsOrNowMs === 'number' ? tsOrNowMs : Date.parse(tsOrNowMs);
  if (!Number.isFinite(startMs) || !Number.isFinite(targetMs)) return '00:00';
  const totalSec = Math.max(0, Math.floor((targetMs - startMs) / 1000));
  const mm = String(Math.floor(totalSec / 60)).padStart(2, '0');
  const ss = String(totalSec % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

function compactText(text, maxLen = 220) {
  const normalized = String(text || '').replace(/\s+/g, ' ').trim();
  if (normalized.length <= maxLen) return normalized;
  return `${normalized.slice(0, maxLen - 1)}…`;
}

function eventSeq(evt, idx) {
  return typeof evt?.seq === 'number' ? evt.seq : idx + 1;
}

function liveElapsedSec(job) {
  if (job.status !== 'running' && Number.isFinite(job.elapsed_sec)) {
    return job.elapsed_sec;
  }
  const startMs = Date.parse(job.started_at);
  if (!Number.isFinite(startMs)) return job.elapsed_sec ?? 0;
  return Math.max(0, Math.round((Date.now() - startMs) / 100) / 10);
}

function formatFinal(job) {
  if (job.status === 'done') {
    return {
      ok: true,
      job_id: job.job_id,
      model: job.model || null,
      result_file: job.result_file,
      thread_id: job.thread_id,
      elapsed_sec: job.elapsed_sec,
    };
  }
  const failureKind =
    job.failure_kind || (job.status === 'stalled' ? 'slow_or_stalled' : null);
  return {
    ok: false,
    stalled: job.status === 'stalled',
    failure_kind: failureKind,
    job_id: job.job_id,
    model: job.model || null,
    thread_id: job.thread_id || null,
    health_score: typeof job.health_score === 'number' ? job.health_score : null,
    reconnect_count: job.reconnect_count || 0,
    exit_code: job.exit_code ?? -1,
    error: job.error || `任务状态异常: ${job.status}`,
    log_file: job.log_file,
    elapsed_sec: job.elapsed_sec ?? 0,
  };
}

function buildFinishedMarkdown(job, relayJson) {
  const preview = compactText(job.result_preview || job.readable_summary || '', 320);

  if (relayJson.ok) {
    const body = [
      `### ✅ Codex 任务已完成（耗时 ${relayJson.elapsed_sec ?? 0}s）`,
      `- **任务**：\`${job.title || job.job_id}\` ｜ **模型**：\`${job.model || '-'}\` ｜ **Thread**：\`${relayJson.thread_id || '-'}\``,
    ];
    if (preview) {
      body.push(`- **结果摘要**：${preview}`);
    }
    body.push(`- **结果文件**：\`${relayJson.result_file}\``);
    body.push('');
    body.push('> 💬 已将结果回报主控；你可以直接在这里让我展开解读完整结果，或基于当前上下文继续追问/修改。');
    return body.join('\n');
  }

  if (job.status === 'stalled') {
    return [
      `### ⏸️ Codex 模型响应异常，已自动暂停（耗时 ${relayJson.elapsed_sec ?? 0}s）`,
      `- **任务**：\`${job.title || job.job_id}\` ｜ **当前模型**：\`${job.model || '-'}\` ｜ **波动/重连次数**：\`${relayJson.reconnect_count ?? 0}\``,
      `- **暂停原因**：${relayJson.error || '连续无响应或 503 波动'}`,
      `- **日志文件**：\`${relayJson.log_file}\``,
      '',
      '> ⚠️ 已通知主控切换其他可用模型重新开启（自动避开故障模型与 `6.3astra`）。',
    ].join('\n');
  }

  if (job.failure_kind === 'billing_exhausted') {
    return [
      `### 💳 Codex 账户欠费或额度不足，已停止任务（耗时 ${relayJson.elapsed_sec ?? 0}s）`,
      `- **任务**：\`${job.title || job.job_id}\` ｜ **模型**：\`${job.model || '-'}\``,
      `- **错误信息**：${relayJson.error || '额度不足/欠费'}`,
      `- **日志文件**：\`${relayJson.log_file}\``,
      '',
      '> ⛔ 检测到账户欠费或配额耗尽，已通知主控直接停止（不自动换模型重试）。',
    ].join('\n');
  }

  if (job.status === 'cancelled') {
    return [
      `### ⏹️ Codex 任务已中止（耗时 ${relayJson.elapsed_sec ?? 0}s）`,
      `- **任务**：\`${job.title || job.job_id}\` ｜ **模型**：\`${job.model || '-'}\``,
      `- **日志文件**：\`${relayJson.log_file}\``,
      '',
      '> 已通知主控；如需重新执行可直接在此说明。',
    ].join('\n');
  }

  const lastStage = [...(job.events || [])]
    .reverse()
    .find((e) => e.kind === 'progress' || e.kind === 'file' || e.kind === 'search');
  const body = [
    `### ❌ Codex 任务失败（退出码 ${relayJson.exit_code ?? -1} · 耗时 ${relayJson.elapsed_sec ?? 0}s）`,
    `- **任务**：\`${job.title || job.job_id}\` ｜ **模型**：\`${job.model || '-'}\``,
    `- **失败原因**：${relayJson.error || '未知错误'}`,
  ];
  if (lastStage) {
    body.push(`- **最后阶段**：${compactText(lastStage.text, 140)}`);
  }
  if (relayJson.log_file) {
    body.push(`- **日志文件**：\`${relayJson.log_file}\``);
  }
  body.push('');
  body.push('> 💬 失败原因已原样回报主控；你可直接在这里要求重试、调整超时或切换模型。');
  return body.join('\n');
}

const { dataDir, jobId, intervalMs, mode, sinceSeq, noHeader } = parseArgs(process.argv.slice(2));
if (!dataDir || !jobId) {
  console.log(JSON.stringify({ ok: false, error: '缺少 --data-dir 或 --job-id 参数' }));
  process.exit(1);
}

const pollMs = Math.max(200, Math.min(3000, Number(intervalMs) || 500));
const isStreamMode = mode === 'stream';
const jobPath = path.join(dataDir, 'jobs', `${jobId}.json`);
let deadPidStreak = 0;

function readJobSafe() {
  if (!fs.existsSync(jobPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(jobPath, 'utf8'));
  } catch {
    return null;
  }
}

async function runBlockingWait() {
  while (true) {
    const job = readJobSafe();
    if (job && job.status && job.status !== 'running') {
      console.log(JSON.stringify(formatFinal(job)));
      process.exit(0);
    }
    if (job && job.pid && !isPidAlive(job.pid)) {
      deadPidStreak += 1;
      if (deadPidStreak >= 6) {
        console.log(
          JSON.stringify({
            ok: false,
            job_id: job.job_id,
            exit_code: -1,
            error: 'Codex 进程已意外退出',
            log_file: job.log_file,
            elapsed_sec: job.elapsed_sec ?? 0,
          }),
        );
        process.exit(0);
      }
    } else {
      deadPidStreak = 0;
    }
    await new Promise((r) => setTimeout(r, pollMs));
  }
}

async function runStreamWait() {
  let printedHeader = Boolean(noHeader);
  let lastSeq = Number.isFinite(sinceSeq) && sinceSeq > 0 ? sinceSeq : 0;
  let lastOutputMs = Date.now();

  while (true) {
    const now = Date.now();
    const job = readJobSafe();

    if (job) {
      if (!printedHeader) {
        printedHeader = true;
        console.log(
          `[00:00] 📋 任务：${job.title || job.job_id} | 模型：${job.model || '-'} (${job.sandbox || '-'})`,
        );
        if (job.brief) {
          console.log(`[00:00] 📝 简介：${compactText(job.brief, 220)}`);
        }
        lastOutputMs = now;
      }

      const events = Array.isArray(job.events) ? job.events : [];
      for (let i = 0; i < events.length; i += 1) {
        const evt = events[i];
        const seq = eventSeq(evt, i);
        if (seq <= lastSeq) continue;
        lastSeq = seq;
        if (!READABLE_KINDS.has(evt.kind)) continue;
        const clock = formatClock(job.started_at, evt.ts);
        const icon = KIND_ICON[evt.kind] || '•';
        console.log(`[${clock}] ${icon} ${compactText(evt.text, 240)}`);
        lastOutputMs = now;
      }

      if (job.status && job.status !== 'running') {
        const relayJson = formatFinal(job);
        const clock = formatClock(job.started_at, now);
        if (relayJson.ok) {
          console.log(`[${clock}] ✅ Codex 任务已完成 (${relayJson.elapsed_sec ?? 0}s)`);
        } else if (job.status === 'stalled') {
          console.log(
            `[${clock}] ⏸️ 模型缓慢已暂停：${relayJson.error || '连续无响应或 503 波动'}`,
          );
        } else if (job.failure_kind === 'billing_exhausted') {
          console.log(`[${clock}] 💳 账户欠费/额度不足已停止：${relayJson.error || '请检查余额'}`);
        } else if (job.status === 'cancelled') {
          console.log(`[${clock}] ⏹️ Codex 任务已中止 (${relayJson.elapsed_sec ?? 0}s)`);
        } else {
          console.log(`[${clock}] ❌ Codex 任务失败：${relayJson.error || '未知错误'}`);
        }
        console.log('---');
        console.log(`RELAY_JSON: ${JSON.stringify(relayJson)}`);
        console.log(`DISPLAY_MD:\n${buildFinishedMarkdown(job, relayJson)}`);
        process.exit(0);
      }

      if (job.review_required) {
        const clock = formatClock(job.started_at, now);
        const reviewPayload = {
          action: 'review_health',
          job_id: job.job_id,
          model: job.model || null,
          health_score: typeof job.health_score === 'number' ? job.health_score : null,
          reconnect_count: job.reconnect_count || 0,
          reason: job.last_health_reason || '响应偏慢或波动',
          elapsed_sec: liveElapsedSec(job),
        };
        console.log(
          `[${clock}] 🔍 健康度降至 ${reviewPayload.health_score ?? '-'} 分（${reviewPayload.reason}），暂停流式等待并唤醒助手核查日志`,
        );
        console.log('---');
        console.log(`REVIEW_HEALTH_JSON: ${JSON.stringify(reviewPayload)}`);
        process.exit(0);
      }

      if (job.pid && !isPidAlive(job.pid)) {
        deadPidStreak += 1;
        if (deadPidStreak >= 6) {
          const syntheticJob = {
            ...job,
            status: 'error',
            exit_code: -1,
            error: 'Codex 进程已意外退出',
            elapsed_sec: liveElapsedSec(job),
          };
          const relayJson = formatFinal(syntheticJob);
          const clock = formatClock(job.started_at, now);
          console.log(`[${clock}] ❌ Codex 进程已意外退出`);
          console.log('---');
          console.log(`RELAY_JSON: ${JSON.stringify(relayJson)}`);
          console.log(`DISPLAY_MD:\n${buildFinishedMarkdown(syntheticJob, relayJson)}`);
          process.exit(0);
        }
      } else {
        deadPidStreak = 0;
      }

      if (now - lastOutputMs >= HEARTBEAT_MS) {
        const clock = formatClock(job.started_at, now);
        console.log(`[${clock}] ⏳ Codex 仍在后台执行中（已耗时 ${liveElapsedSec(job)}s）`);
        lastOutputMs = now;
      }
    }

    await new Promise((r) => setTimeout(r, pollMs));
  }
}

if (isStreamMode) {
  runStreamWait();
} else {
  runBlockingWait();
}

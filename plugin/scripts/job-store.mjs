import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';

const MAX_EVENTS = 150;
const MAX_RESULT_PREVIEW = 600;

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err && err.code === 'EPERM';
  }
}

export function resolveDataDir(cliDataDir) {
  const base =
    cliDataDir ||
    process.env.CODEX_DELEGATE_DATA_DIR ||
    path.join(os.homedir(), '.gemini', 'antigravity', 'plugin_data', 'codex-delegate');
  const jobsDir = path.join(base, 'jobs');
  fs.mkdirSync(jobsDir, { recursive: true });
  return { base, jobsDir };
}

export class JobStore {
  constructor(cliDataDir) {
    const dirs = resolveDataDir(cliDataDir);
    this.dataDir = dirs.base;
    this.jobsDir = dirs.jobsDir;
    this.jobs = new Map();
    this.processes = new Map();
    this.healthControls = new Map();
    this.loadFromDisk();
  }

  jobJsonPath(jobId) {
    return path.join(this.jobsDir, `${jobId}.json`);
  }

  jobLogPath(jobId) {
    return path.join(this.jobsDir, `${jobId}.log`);
  }

  loadFromDisk() {
    let entries = [];
    try {
      entries = fs.readdirSync(this.jobsDir);
    } catch {
      return;
    }

    const nowIso = new Date().toISOString();
    for (const entry of entries) {
      if (!entry.endsWith('.json')) continue;
      const fullPath = path.join(this.jobsDir, entry);
      try {
        const raw = fs.readFileSync(fullPath, 'utf8');
        const job = JSON.parse(raw);
        if (!job || !job.job_id) continue;

        // 服务端重启后无法继续托管旧子进程，未存活的 running 任务标记为中断
        if (job.status === 'running' && !isPidAlive(job.pid)) {
          job.status = 'failed';
          job.finished_at = nowIso;
          job.updated_at = nowIso;
          job.error = job.error || 'MCP 服务已重启，原任务进程已终止';
          job.summary = '任务中断（服务重启）';
          this.persistJob(job);
        }
        this.jobs.set(job.job_id, job);
      } catch {
        // 忽略损坏的历史记录文件
      }
    }
  }

  persistJob(job) {
    try {
      fs.writeFileSync(this.jobJsonPath(job.job_id), JSON.stringify(job, null, 2), 'utf8');
    } catch {
      // 忽略瞬时写入异常，保留内存态
    }
  }

  createJob({
    title,
    brief,
    cwd,
    model,
    sandbox,
    promptFile,
    resultFile,
    threadId,
    subagentId,
    subagentRole,
  }) {
    const stamp = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
    const suffix = crypto.randomBytes(3).toString('hex');
    const jobId = `job_${stamp}_${suffix}`;
    const nowIso = new Date().toISOString();
    const logFile = this.jobLogPath(jobId);

    const job = {
      job_id: jobId,
      title: title || path.basename(promptFile, path.extname(promptFile)) || jobId,
      brief: String(brief || '').trim(),
      status: 'running',
      cwd,
      model,
      sandbox,
      prompt_file: promptFile,
      result_file: resultFile,
      log_file: logFile,
      thread_id: threadId || null,
      subagent_id: subagentId || null,
      subagent_role: subagentRole || null,
      pid: null,
      started_at: nowIso,
      updated_at: nowIso,
      finished_at: null,
      elapsed_sec: 0,
      exit_code: null,
      error: null,
      failure_kind: null,
      health_score: 100,
      reconnect_count: 0,
      review_required: false,
      review_seq: 0,
      last_health_reason: null,
      summary: '正在启动 Codex...',
      readable_summary: '',
      result_preview: '',
      usage: null,
      event_seq: 0,
      events: [],
    };

    this.jobs.set(jobId, job);
    this.persistJob(job);
    return job;
  }

  getJob(jobId) {
    const job = this.jobs.get(jobId);
    if (!job) return null;
    return this.withLiveElapsed(job);
  }

  withLiveElapsed(job) {
    if (job.status !== 'running') {
      return job;
    }
    const startedMs = Date.parse(job.started_at);
    const elapsedSec = Number.isFinite(startedMs)
      ? Math.max(0, Math.round((Date.now() - startedMs) / 100) / 10)
      : job.elapsed_sec;
    return { ...job, elapsed_sec: elapsedSec };
  }

  updateJob(jobId, patch) {
    const job = this.jobs.get(jobId);
    if (!job) return null;
    Object.assign(job, patch, { updated_at: new Date().toISOString() });
    const startedMs = Date.parse(job.started_at);
    const endMs = job.finished_at ? Date.parse(job.finished_at) : Date.now();
    if (Number.isFinite(startedMs) && Number.isFinite(endMs)) {
      job.elapsed_sec = Math.max(0, Math.round((endMs - startedMs) / 100) / 10);
    }
    this.persistJob(job);
    return job;
  }

  appendEvent(jobId, kind, text, updateSummary = true, eventKey = null) {
    const job = this.jobs.get(jobId);
    if (!job) return;
    const cleanText = String(text || '').trim();
    if (!cleanText) return;

    const nowIso = new Date().toISOString();
    const seq = (job.event_seq || 0) + 1;
    job.event_seq = seq;

    if (eventKey) {
      const existing = job.events.find((e) => e.key === eventKey);
      if (existing) {
        existing.ts = nowIso;
        existing.kind = kind;
        existing.text = cleanText;
        existing.seq = seq;
        if (updateSummary) {
          job.summary = cleanText.slice(0, 140);
        }
        job.updated_at = nowIso;
        const startedMs = Date.parse(job.started_at);
        if (Number.isFinite(startedMs)) {
          job.elapsed_sec = Math.max(0, Math.round((Date.now() - startedMs) / 100) / 10);
        }
        this.persistJob(job);
        return;
      }
    }

    const entry = eventKey
      ? { seq, ts: nowIso, kind, text: cleanText, key: eventKey }
      : { seq, ts: nowIso, kind, text: cleanText };
    job.events.push(entry);
    if (job.events.length > MAX_EVENTS) {
      job.events.splice(0, job.events.length - MAX_EVENTS);
    }
    if (updateSummary) {
      job.summary = cleanText.slice(0, 140);
    }
    if (kind === 'progress' || kind === 'reasoning' || kind === 'message') {
      job.readable_summary = cleanText.slice(0, 220);
    }
    job.updated_at = nowIso;
    const startedMs = Date.parse(job.started_at);
    if (Number.isFinite(startedMs)) {
      job.elapsed_sec = Math.max(0, Math.round((Date.now() - startedMs) / 100) / 10);
    }
    this.persistJob(job);
  }

  appendRawLog(jobId, line) {
    const job = this.jobs.get(jobId);
    if (!job) return;
    const entry = `[${new Date().toISOString()}] ${line}\n`;
    try {
      fs.appendFileSync(job.log_file, entry, 'utf8');
    } catch {
      // 忽略日志追加错误
    }
  }

  setResultPreview(jobId, text) {
    const job = this.jobs.get(jobId);
    if (!job) return;
    const trimmed = String(text || '').trim();
    job.result_preview =
      trimmed.length > MAX_RESULT_PREVIEW ? `${trimmed.slice(0, MAX_RESULT_PREVIEW)}...` : trimmed;
    this.persistJob(job);
  }

  registerProcess(jobId, child) {
    this.processes.set(jobId, child);
    this.updateJob(jobId, { pid: child.pid || null });
  }

  getProcess(jobId) {
    return this.processes.get(jobId) || null;
  }

  unregisterProcess(jobId) {
    this.processes.delete(jobId);
    this.healthControls.delete(jobId);
  }

  registerHealthControl(jobId, control) {
    this.healthControls.set(jobId, control);
  }

  ackHealthReview(jobId, resetScore = 80) {
    const job = this.jobs.get(jobId);
    if (!job) return null;
    const ctrl = this.healthControls.get(jobId);
    if (ctrl && typeof ctrl.resetHealth === 'function') {
      ctrl.resetHealth(resetScore);
    }
    return this.updateJob(jobId, {
      review_required: false,
      health_score: resetScore,
      last_health_reason: null,
    });
  }

  toListItem(rawJob) {
    const job = this.withLiveElapsed(rawJob);
    let readableSummary = job.readable_summary || '';
    if (!readableSummary && Array.isArray(job.events)) {
      for (let i = job.events.length - 1; i >= 0; i -= 1) {
        const ev = job.events[i];
        if (ev && (ev.kind === 'progress' || ev.kind === 'reasoning' || ev.kind === 'message')) {
          readableSummary = String(ev.text || '').slice(0, 220);
          break;
        }
      }
    }
    return {
      job_id: job.job_id,
      title: job.title,
      brief: job.brief || '',
      status: job.status,
      cwd: job.cwd,
      model: job.model,
      sandbox: job.sandbox,
      prompt_file: job.prompt_file,
      result_file: job.result_file,
      log_file: job.log_file,
      thread_id: job.thread_id,
      subagent_id: job.subagent_id || null,
      subagent_role: job.subagent_role || null,
      started_at: job.started_at,
      updated_at: job.updated_at,
      finished_at: job.finished_at,
      elapsed_sec: job.elapsed_sec,
      exit_code: job.exit_code,
      error: job.error,
      failure_kind: job.failure_kind || null,
      health_score: typeof job.health_score === 'number' ? job.health_score : 100,
      reconnect_count: job.reconnect_count || 0,
      review_required: Boolean(job.review_required),
      last_health_reason: job.last_health_reason || null,
      summary: job.summary,
      readable_summary: readableSummary,
      usage: job.usage,
      event_count: Array.isArray(job.events) ? job.events.length : 0,
    };
  }

  listJobs({ status = 'all', limit = 30 } = {}) {
    const all = Array.from(this.jobs.values())
      .map((j) => this.withLiveElapsed(j))
      .sort((a, b) => Date.parse(b.started_at) - Date.parse(a.started_at));

    const filtered =
      status === 'all'
        ? all
        : all.filter((j) => {
            if (status === 'failed') {
              return (
                j.status === 'failed' ||
                j.status === 'stalled' ||
                j.status === 'timeout' ||
                j.status === 'cancelled'
              );
            }
            return j.status === status;
          });

    const cappedLimit = Math.max(1, Math.min(100, Number(limit) || 30));
    return {
      total: all.length,
      counts: {
        running: all.filter((j) => j.status === 'running').length,
        done: all.filter((j) => j.status === 'done').length,
        failed: all.filter(
          (j) =>
            j.status === 'failed' ||
            j.status === 'stalled' ||
            j.status === 'timeout' ||
            j.status === 'cancelled',
        ).length,
      },
      jobs: filtered.slice(0, cappedLimit).map((j) => this.toListItem(j)),
    };
  }

  readTailLog(jobId, tail = 40) {
    const job = this.jobs.get(jobId);
    if (!job || !fs.existsSync(job.log_file)) {
      return [];
    }
    try {
      const content = fs.readFileSync(job.log_file, 'utf8');
      const lines = content.split(/\r?\n/).filter((l) => l.length > 0);
      const count = Math.max(1, Math.min(200, Number(tail) || 40));
      return lines.slice(-count);
    } catch {
      return [];
    }
  }

  readResultContent(jobId, maxChars = 12000) {
    const job = this.jobs.get(jobId);
    if (!job || !job.result_file || !fs.existsSync(job.result_file)) {
      return null;
    }
    try {
      const text = fs.readFileSync(job.result_file, 'utf8');
      if (text.length <= maxChars) return text;
      return `${text.slice(0, maxChars)}\n\n...(已截断，完整内容请打开文件: ${job.result_file})`;
    } catch {
      return null;
    }
  }

  clearFinishedJobs() {
    let removed = 0;
    for (const [jobId, job] of this.jobs.entries()) {
      if (job.status === 'running') continue;
      this.jobs.delete(jobId);
      removed += 1;
      for (const filePath of [this.jobJsonPath(jobId), this.jobLogPath(jobId)]) {
        try {
          if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
        } catch {
          // 忽略单个文件删除失败
        }
      }
    }
    return removed;
  }
}

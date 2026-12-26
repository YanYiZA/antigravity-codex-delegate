import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';
import { z } from 'zod';
import { escapeHtml, renderInlineMd, renderMarkdown } from './markdown';

interface JobEvent {
  ts: string;
  kind: string;
  text: string;
  key?: string;
}

interface JobUsage {
  input_tokens?: number;
  cached_input_tokens?: number;
  output_tokens?: number;
}

interface CodexJob {
  job_id: string;
  title: string;
  status: 'running' | 'done' | 'failed' | 'stalled' | 'cancelled' | 'timeout';
  cwd: string;
  model: string;
  sandbox: string;
  prompt_file: string;
  result_file: string;
  log_file: string;
  thread_id: string | null;
  subagent_id?: string | null;
  subagent_role?: string | null;
  started_at: string;
  updated_at: string;
  finished_at: string | null;
  elapsed_sec: number;
  exit_code: number | null;
  error: string | null;
  failure_kind?: string | null;
  health_score?: number;
  reconnect_count?: number;
  last_health_reason?: string | null;
  summary: string;
  readable_summary?: string;
  usage: JobUsage | null;
  events?: JobEvent[];
}

interface ModelOption {
  id: string;
  tier: string;
  hint: string;
}

interface CodexConfig {
  default_model: string;
  default_sandbox: 'read-only' | 'workspace-write';
  default_timeout_sec: number;
  health_review_threshold: number;
  models: ModelOption[];
}

interface JobsPayload {
  total: number;
  counts: { running: number; done: number; failed: number };
  jobs: CodexJob[];
  config?: CodexConfig;
  server_time?: string;
}

interface LogDetail {
  events: JobEvent[];
  rawTail: string[];
  resultContent: string | null;
  loading: boolean;
  showResult: boolean;
  rawResultMode: boolean;
}

interface ScrollSnapshot {
  winX: number;
  winY: number;
  eventScrollTops: Map<string, number>;
  resultScrollTops: Map<string, number>;
  logScrollTops: Map<string, number>;
}

type FilterStatus = 'all' | 'running' | 'done' | 'failed';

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

const DEFAULT_CONFIG: CodexConfig = {
  default_model: 'gpt-6.2-sol',
  default_sandbox: 'read-only',
  default_timeout_sec: 1800,
  health_review_threshold: 40,
  models: [
    { id: 'gpt-6.2-sol', tier: '均衡/主力', hint: '常规代码调研、模块分析、功能实现与测试验证' },
  ],
};

const state: {
  payload: JobsPayload;
  hasPayload: boolean;
  config: CodexConfig;
  configDraft: CodexConfig;
  showSettings: boolean;
  savingSettings: boolean;
  filter: FilterStatus;
  autoRefresh: boolean;
  readableOnly: boolean;
  loading: boolean;
  expandedLogs: Map<string, LogDetail>;
  stickBottom: Map<string, boolean>;
  cancelling: Set<string>;
  notice: string | null;
} = {
  payload: { total: 0, counts: { running: 0, done: 0, failed: 0 }, jobs: [] },
  hasPayload: false,
  config: DEFAULT_CONFIG,
  configDraft: structuredClone(DEFAULT_CONFIG),
  showSettings: false,
  savingSettings: false,
  filter: 'all',
  autoRefresh: true,
  readableOnly: true,
  loading: true,
  expandedLogs: new Map(),
  stickBottom: new Map(),
  cancelling: new Set(),
  notice: null,
};

let pollTimer: number | null = null;
let lastMainSignature = '';
let lastSettingsSignature = '';
let settingsRevision = 0;
let shellMounted = false;
const root = document.getElementById('app')!;

function formatDuration(sec: number): string {
  const s = Math.max(0, Number(sec) || 0);
  if (s < 60) return `${s.toFixed(1)}s`;
  const mins = Math.floor(s / 60);
  const rem = Math.round(s % 60);
  return `${mins}m ${rem}s`;
}

function formatClock(iso: string | null): string {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function toFileUri(winPath: string): string {
  const normalized = winPath.replace(/\\/g, '/');
  if (/^[A-Za-z]:\//.test(normalized)) {
    return `file:///${encodeURI(normalized)}`;
  }
  return `file://${encodeURI(normalized)}`;
}

function statusLabel(status: CodexJob['status']): string {
  switch (status) {
    case 'running':
      return '运行中';
    case 'done':
      return '已完成';
    case 'stalled':
      return '缓慢暂停';
    case 'cancelled':
      return '已中止';
    case 'timeout':
      return '已超时';
    default:
      return '失败';
  }
}

function kindLabel(kind: string): string {
  const map: Record<string, string> = {
    start: '启动',
    turn: '回合',
    progress: '进展',
    reasoning: '思考',
    command: '命令',
    file: '文件',
    tool: '工具',
    search: '检索',
    message: '回复',
    error: '错误',
    info: '信息',
  };
  return map[kind] || kind;
}

function isReadableEvent(ev: JobEvent): boolean {
  if (READABLE_KINDS.has(ev.kind)) return true;
  if (ev.kind === 'info' && !ev.text.startsWith('会话已建立:')) return true;
  return false;
}

function isNearBottom(el: HTMLElement): boolean {
  return el.scrollHeight - el.clientHeight - el.scrollTop <= 28;
}

function captureScrollState(): ScrollSnapshot {
  const eventScrollTops = new Map<string, number>();
  const resultScrollTops = new Map<string, number>();
  const logScrollTops = new Map<string, number>();

  for (const el of root.querySelectorAll<HTMLElement>('[data-event-list]')) {
    const id = el.dataset.eventList;
    if (!id) continue;
    eventScrollTops.set(id, el.scrollTop);
    if (!state.stickBottom.has(id)) {
      state.stickBottom.set(id, isNearBottom(el));
    }
  }
  for (const el of root.querySelectorAll<HTMLElement>('[data-result-pre]')) {
    const id = el.dataset.resultPre;
    if (id) resultScrollTops.set(id, el.scrollTop);
  }
  for (const el of root.querySelectorAll<HTMLElement>('[data-log-pre]')) {
    const id = el.dataset.logPre;
    if (id) logScrollTops.set(id, el.scrollTop);
  }

  return {
    winX: window.scrollX || document.documentElement.scrollLeft || 0,
    winY: window.scrollY || document.documentElement.scrollTop || 0,
    eventScrollTops,
    resultScrollTops,
    logScrollTops,
  };
}

function restoreScrollState(snapshot: ScrollSnapshot) {
  for (const el of root.querySelectorAll<HTMLElement>('[data-event-list]')) {
    const id = el.dataset.eventList;
    if (!id) continue;
    const stick = state.stickBottom.get(id) !== false;
    if (stick) {
      el.scrollTop = el.scrollHeight;
    } else if (snapshot.eventScrollTops.has(id)) {
      el.scrollTop = snapshot.eventScrollTops.get(id)!;
    }
  }
  for (const el of root.querySelectorAll<HTMLElement>('[data-result-pre]')) {
    const id = el.dataset.resultPre;
    if (id && snapshot.resultScrollTops.has(id)) {
      el.scrollTop = snapshot.resultScrollTops.get(id)!;
    }
  }
  for (const el of root.querySelectorAll<HTMLElement>('[data-log-pre]')) {
    const id = el.dataset.logPre;
    if (id && snapshot.logScrollTops.has(id)) {
      el.scrollTop = snapshot.logScrollTops.get(id)!;
    }
  }
  window.scrollTo(snapshot.winX, snapshot.winY);
}

function bumpSettings() {
  settingsRevision += 1;
}

function buildMainSignature(): string {
  const expandedSnap = Array.from(state.expandedLogs.entries()).map(([id, d]) => ({
    id,
    loading: d.loading,
    showResult: d.showResult,
    rawResultMode: d.rawResultMode,
    eventsLen: d.events.length,
    lastEventTs: d.events[d.events.length - 1]?.ts || '',
    lastEventText: d.events[d.events.length - 1]?.text || '',
    rawLen: d.rawTail.length,
    resultLen: d.resultContent ? d.resultContent.length : -1,
  }));
  return JSON.stringify({
    filter: state.filter,
    autoRefresh: state.autoRefresh,
    readableOnly: state.readableOnly,
    showSettings: state.showSettings,
    defaultModel: state.config.default_model,
    loading: state.loading,
    notice: state.notice,
    cancelling: Array.from(state.cancelling),
    counts: state.payload.counts,
    jobs: state.payload.jobs.map((j) => ({
      id: j.job_id,
      status: j.status,
      elapsed: j.elapsed_sec,
      health: j.health_score ?? 100,
      summary: j.summary,
      readable: j.readable_summary || '',
    })),
    expandedSnap,
  });
}

function buildSettingsSignature(): string {
  return JSON.stringify({
    showSettings: state.showSettings,
    savingSettings: state.savingSettings,
    settingsRevision,
  });
}

function showNotice(msg: string) {
  state.notice = msg;
  render(true);
  window.setTimeout(() => {
    if (state.notice === msg) {
      state.notice = null;
      render(true);
    }
  }, 3500);
}

const app = new App({ name: 'Codex 任务面板', version: '1.1.0' }, {});

function applyConfig(cfg: unknown) {
  if (!cfg || typeof cfg !== 'object') return;
  const candidate = cfg as Partial<CodexConfig>;
  if (!candidate.default_model) return;
  const rawReview = Number(candidate.health_review_threshold);
  state.config = {
    default_model: candidate.default_model,
    default_sandbox: candidate.default_sandbox === 'workspace-write' ? 'workspace-write' : 'read-only',
    default_timeout_sec: Number(candidate.default_timeout_sec) || 1800,
    health_review_threshold: Number.isFinite(rawReview) ? Math.max(0, Math.min(80, Math.round(rawReview))) : 40,
    models: Array.isArray(candidate.models) ? candidate.models : [],
  };
  if (!state.showSettings) {
    state.configDraft = structuredClone(state.config);
    bumpSettings();
  }
}

function applyPayload(data: unknown) {
  if (!data || typeof data !== 'object') return;
  const candidate = data as Partial<JobsPayload>;
  if (!Array.isArray(candidate.jobs) || !candidate.counts) return;
  state.payload = {
    total: candidate.total ?? candidate.jobs.length,
    counts: candidate.counts,
    jobs: candidate.jobs,
    config: candidate.config,
    server_time: candidate.server_time,
  };
  if (candidate.config) {
    applyConfig(candidate.config);
  }
  state.hasPayload = true;
  state.loading = false;
  schedulePoll();
  render();
}

async function fetchJobs(silent = false) {
  if (!silent) {
    state.loading = true;
    render(true);
  }
  try {
    const res = await app.callServerTool({
      name: 'codex_jobs',
      arguments: { status: state.filter, limit: 40 },
    });
    if (res && res.structuredContent) {
      applyPayload(res.structuredContent);
    } else {
      state.loading = false;
      render();
    }
  } catch (err) {
    state.loading = false;
    if (!silent) {
      showNotice(`刷新失败: ${err instanceof Error ? err.message : String(err)}`);
    } else {
      render();
    }
  }
}

async function fetchJobLog(jobId: string, includeResult = false, silent = false) {
  const prev = state.expandedLogs.get(jobId);
  if (!prev) {
    state.stickBottom.set(jobId, true);
  }
  if (!silent || !prev) {
    state.expandedLogs.set(jobId, {
      events: prev?.events || [],
      rawTail: prev?.rawTail || [],
      resultContent: prev?.resultContent || null,
      loading: true,
      showResult: includeResult || Boolean(prev?.showResult),
      rawResultMode: Boolean(prev?.rawResultMode),
    });
    render(true);
  }

  try {
    const res = await app.callServerTool({
      name: 'codex_log',
      arguments: { job_id: jobId, tail: 50, include_result: includeResult },
    });
    const sc = (res?.structuredContent || {}) as {
      job?: CodexJob;
      raw_tail?: string[];
      result_content?: string | null;
    };
    state.expandedLogs.set(jobId, {
      events: sc.job?.events || [],
      rawTail: sc.raw_tail || [],
      resultContent: includeResult
        ? (sc.result_content ?? '(结果文件为空或不存在)')
        : (prev?.resultContent || null),
      loading: false,
      showResult: includeResult || Boolean(prev?.showResult),
      rawResultMode: Boolean(prev?.rawResultMode),
    });
  } catch (err) {
    if (!silent) {
      state.expandedLogs.delete(jobId);
      showNotice(`读取日志失败: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  render();
}

async function handleCancel(jobId: string) {
  if (state.cancelling.has(jobId)) return;
  state.cancelling.add(jobId);
  render(true);
  try {
    await app.callServerTool({
      name: 'codex_cancel',
      arguments: { job_id: jobId },
    });
    showNotice(`已发送中止指令: ${jobId}`);
    await fetchJobs(true);
  } catch (err) {
    showNotice(`中止失败: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    state.cancelling.delete(jobId);
    render(true);
  }
}

async function openFileUri(uri: string, fallbackJobId?: string) {
  try {
    const res = await app.request(
      {
        method: 'com.google.antigravity/toggle-aux-pane',
        params: {
          tabType: 'fileView',
          uri,
        },
      },
      z.object({ isError: z.boolean().optional() }).passthrough(),
    );
    if (!res?.isError) return true;
  } catch {
    // 当前视图可能为无侧栏的全页模式，降级为面板内展示
  }
  if (fallbackJobId) {
    await fetchJobLog(fallbackJobId, true);
  } else {
    showNotice(`当前全页视图不支持侧栏文件标签，文件路径: ${uri}`);
  }
  return false;
}

async function handleOpenResult(job: CodexJob) {
  if (!job.result_file) return;
  await openFileUri(toFileUri(job.result_file), job.job_id);
}

async function handleSaveSettings() {
  if (state.savingSettings) return;
  syncDraftFromDom();
  const validModels = state.configDraft.models
    .map((m) => ({
      id: m.id.trim(),
      tier: m.tier.trim() || '常规',
      hint: m.hint.trim(),
    }))
    .filter((m) => m.id.length > 0);

  const defaultModel = state.configDraft.default_model.trim() || validModels[0]?.id || 'gpt-6.2-sol';
  if (validModels.length === 0) {
    validModels.push({ id: defaultModel, tier: '默认', hint: '' });
  }

  state.savingSettings = true;
  bumpSettings();
  render(true);
  try {
    const res = await app.callServerTool({
      name: 'codex_save_config',
      arguments: {
        default_model: defaultModel,
        default_sandbox: state.configDraft.default_sandbox,
        default_timeout_sec: Number(state.configDraft.default_timeout_sec) || 1800,
        health_review_threshold: state.configDraft.health_review_threshold,
        models: validModels,
      },
    });
    const sc = res?.structuredContent as { config?: CodexConfig } | undefined;
    if (sc?.config) {
      applyConfig(sc.config);
      state.configDraft = structuredClone(state.config);
    }
    state.showSettings = false;
    bumpSettings();
    showNotice(`已保存默认模型设置: ${state.config.default_model}`);
  } catch (err) {
    showNotice(`保存设置失败: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    state.savingSettings = false;
    bumpSettings();
    render(true);
  }
}

function syncDraftFromDom() {
  const defaultModelEl = root.querySelector<HTMLInputElement>('[data-cfg="default_model"]');
  const defaultSandboxEl = root.querySelector<HTMLSelectElement>('[data-cfg="default_sandbox"]');
  const defaultTimeoutEl = root.querySelector<HTMLInputElement>('[data-cfg="default_timeout_sec"]');
  const reviewThresholdEl = root.querySelector<HTMLInputElement>('[data-cfg="health_review_threshold"]');

  if (defaultModelEl) state.configDraft.default_model = defaultModelEl.value;
  if (defaultSandboxEl) {
    state.configDraft.default_sandbox =
      defaultSandboxEl.value === 'workspace-write' ? 'workspace-write' : 'read-only';
  }
  if (defaultTimeoutEl) {
    state.configDraft.default_timeout_sec = Number(defaultTimeoutEl.value) || 1800;
  }
  if (reviewThresholdEl) {
    const rawReview = Number(reviewThresholdEl.value);
    state.configDraft.health_review_threshold = Number.isFinite(rawReview)
      ? Math.max(0, Math.min(80, Math.round(rawReview)))
      : 40;
  }

  const nextModels: ModelOption[] = [];
  const rows = root.querySelectorAll<HTMLElement>('[data-model-idx]');
  if (rows.length > 0) {
    for (const row of rows) {
      const id = row.querySelector<HTMLInputElement>('[data-m-field="id"]')?.value ?? '';
      const tier = row.querySelector<HTMLInputElement>('[data-m-field="tier"]')?.value ?? '';
      const hint = row.querySelector<HTMLInputElement>('[data-m-field="hint"]')?.value ?? '';
      const isDefault = id.trim().length > 0 && id.trim() === state.configDraft.default_model.trim();
      const btn = row.querySelector<HTMLButtonElement>('[data-action="set-default-model"]');
      if (btn) {
        btn.classList.toggle('btn-active', isDefault);
        btn.textContent = isDefault ? '默认' : '设为默认';
      }
      nextModels.push({ id, tier, hint });
    }
    state.configDraft.models = nextModels;
  }
}

async function handleClearHistory() {
  try {
    const res = await app.callServerTool({
      name: 'codex_clear_history',
      arguments: {},
    });
    if (res?.structuredContent) {
      state.expandedLogs.clear();
      state.stickBottom.clear();
      applyPayload(res.structuredContent);
      showNotice('已清理非运行中的历史记录');
    }
  } catch (err) {
    showNotice(`清理失败: ${err instanceof Error ? err.message : String(err)}`);
  }
}

function schedulePoll() {
  if (pollTimer !== null) {
    window.clearTimeout(pollTimer);
    pollTimer = null;
  }
  if (!state.autoRefresh) return;
  const intervalMs = state.payload.counts.running > 0 ? 2500 : 10000;
  pollTimer = window.setTimeout(async () => {
    await fetchJobs(true);
    for (const [jobId, detail] of state.expandedLogs.entries()) {
      const target = state.payload.jobs.find((j) => j.job_id === jobId);
      if (target && target.status === 'running') {
        await fetchJobLog(jobId, detail.showResult, true);
      }
    }
  }, intervalMs);
}

function pickSummaryText(job: CodexJob, isFailed: boolean): string {
  if (isFailed && job.error) return job.error;
  if (state.readableOnly && job.readable_summary) {
    return job.readable_summary;
  }
  return job.summary || '等待输出...';
}

function renderSettingsPanel(): string {
  if (!state.showSettings) return '';
  const d = state.configDraft;
  const modelOptions = d.models
    .map((m) => m.id.trim())
    .filter(Boolean);

  return `
    <section class="settings-box">
      <div class="section-head">
        <div class="section-title">模型与默认参数设置（主控派发任务前会读取可选清单并按难度选型）</div>
        <div class="section-actions">
          <button class="btn btn-xs" data-action="close-settings">收起</button>
        </div>
      </div>

      <div class="settings-grid">
        <div class="field">
          <label>默认模型（可直接输入或从下方选取）</label>
          <input class="input" data-cfg="default_model" list="codex-model-datalist" value="${escapeHtml(d.default_model)}" placeholder="例如 gpt-6.2-sol" />
          <datalist id="codex-model-datalist">
            ${modelOptions.map((id) => `<option value="${escapeHtml(id)}"></option>`).join('')}
          </datalist>
        </div>
        <div class="field">
          <label>默认沙箱</label>
          <select class="select" data-cfg="default_sandbox">
            <option value="read-only" ${d.default_sandbox === 'read-only' ? 'selected' : ''}>只读沙箱 (read-only)</option>
            <option value="workspace-write" ${d.default_sandbox === 'workspace-write' ? 'selected' : ''}>可写工作区 (workspace-write)</option>
          </select>
        </div>
        <div class="field">
          <label>默认超时（秒）</label>
          <input class="input" type="number" min="10" max="7200" data-cfg="default_timeout_sec" value="${escapeHtml(String(d.default_timeout_sec))}" />
        </div>
        <div class="field">
          <label>健康分审核阈值（默认 40，填 0 关闭）</label>
          <input class="input" type="number" min="0" max="80" data-cfg="health_review_threshold" value="${escapeHtml(String(d.health_review_threshold))}" />
        </div>
      </div>

      <div class="section-title">可选模型与难度分级清单</div>
      <div class="model-rows">
        ${d.models
          .map(
            (m, idx) => `
          <div class="model-row" data-model-idx="${idx}">
            <input class="input" data-m-field="id" value="${escapeHtml(m.id)}" placeholder="模型名 (如 gpt-6.2-sol)" />
            <input class="input" data-m-field="tier" value="${escapeHtml(m.tier)}" placeholder="难度标签 (如 轻量/高难)" />
            <input class="input" data-m-field="hint" value="${escapeHtml(m.hint)}" placeholder="适用场景说明（给主控参考）" />
            <button class="btn btn-xs ${m.id === d.default_model ? 'btn-active' : ''}" data-action="set-default-model" data-idx="${idx}">
              ${m.id === d.default_model ? '默认' : '设为默认'}
            </button>
            <button class="btn btn-xs btn-danger" data-action="remove-model" data-idx="${idx}" ${d.models.length <= 1 ? 'disabled' : ''}>删</button>
          </div>`,
          )
          .join('')}
      </div>

      <div class="section-actions">
        <button class="btn btn-xs" data-action="add-model">+ 添加可选模型</button>
        <button class="btn btn-xs btn-primary" data-action="save-settings" ${state.savingSettings ? 'disabled' : ''}>
          ${state.savingSettings ? '保存中...' : '保存设置'}
        </button>
      </div>
    </section>
  `;
}

function renderCard(job: CodexJob): string {
  const isRunning = job.status === 'running';
  const isFailed =
    job.status === 'failed' ||
    job.status === 'stalled' ||
    job.status === 'timeout' ||
    job.status === 'cancelled';
  const detail = state.expandedLogs.get(job.job_id);
  const cancelling = state.cancelling.has(job.job_id);
  const usageText =
    job.usage && (job.usage.input_tokens || job.usage.output_tokens)
      ? `tokens: ${job.usage.input_tokens ?? 0} in / ${job.usage.output_tokens ?? 0} out`
      : '';

  let eventsHtml = '';
  if (detail) {
    const allEvents = detail.events || [];
    const visibleEvents = state.readableOnly ? allEvents.filter(isReadableEvent) : allEvents;
    const hiddenCmdCount = allEvents.length - visibleEvents.length;
    const emptyTip =
      allEvents.length === 0
        ? '暂无事件记录'
        : `暂无思考/说明等可读动态，已折叠 ${hiddenCmdCount} 条底层命令（可切换「含底层命令」查看）`;

    eventsHtml = `
      <div class="detail-box">
        ${detail.loading ? '<div class="muted">正在加载日志...</div>' : ''}
        ${
          detail.showResult && detail.resultContent !== null
            ? `<div class="section-head">
                 <div class="section-title">结果正文（${escapeHtml(job.result_file)}）</div>
                 <button class="btn btn-xs" data-action="toggle-raw-result" data-id="${escapeHtml(job.job_id)}">
                   ${detail.rawResultMode ? '渲染 MD' : '查看源码'}
                 </button>
               </div>
               ${
                 detail.rawResultMode
                   ? `<pre class="result-pre" data-result-pre="${escapeHtml(job.job_id)}">${escapeHtml(detail.resultContent)}</pre>`
                   : `<div class="md-body" data-result-pre="${escapeHtml(job.job_id)}">${renderMarkdown(detail.resultContent)}</div>`
               }`
            : ''
        }
        <div class="section-head">
          <div class="section-title">
            ${state.readableOnly ? `可读动态（${visibleEvents.length} 条${hiddenCmdCount > 0 ? `，已折叠 ${hiddenCmdCount} 条命令` : ''}）` : `全部事件（${visibleEvents.length} 条）`}
          </div>
          <div class="section-actions">
            <button class="btn btn-xs ${state.readableOnly ? 'btn-active' : ''}" data-action="toggle-readable">
              ${state.readableOnly ? '仅可读动态' : '含底层命令'}
            </button>
            <button class="btn btn-xs" data-action="scroll-latest" data-id="${escapeHtml(job.job_id)}">↓ 最新</button>
          </div>
        </div>
        <div class="event-list" data-event-list="${escapeHtml(job.job_id)}">
          ${
            visibleEvents.length === 0
              ? `<div class="muted">${emptyTip}</div>`
              : visibleEvents
                  .map((e) => {
                    const textHtml =
                      e.kind === 'progress' || e.kind === 'reasoning' || e.kind === 'message'
                        ? renderInlineMd(e.text)
                        : escapeHtml(e.text);
                    return `
                  <div class="event-row">
                    <span class="event-ts">${escapeHtml(e.ts.slice(11, 19))}</span>
                    <span class="event-kind kind-${escapeHtml(e.kind)}">${escapeHtml(kindLabel(e.kind))}</span>
                    <span class="event-text">${textHtml}</span>
                  </div>`;
                  })
                  .join('')
          }
        </div>
        ${
          isFailed && detail.rawTail.length > 0
            ? `<div class="section-title">原始日志末尾</div>
               <pre class="log-pre" data-log-pre="${escapeHtml(job.job_id)}">${escapeHtml(detail.rawTail.slice(-15).join('\n'))}</pre>`
            : ''
        }
      </div>
    `;
  }

  const subagentLabel = job.subagent_role || (job.subagent_id ? `子助手 ${job.subagent_id.slice(0, 8)}` : '');

  return `
    <article class="card status-${escapeHtml(job.status)}" data-job-id="${escapeHtml(job.job_id)}">
      <div class="card-head">
        <div class="title-wrap">
          <span class="badge badge-${escapeHtml(job.status)}">
            ${isRunning ? '<span class="pulse-dot"></span>' : ''}
            ${escapeHtml(statusLabel(job.status))}
          </span>
          <span class="job-title" title="${escapeHtml(job.title)}">${escapeHtml(job.title)}</span>
        </div>
        <span class="elapsed">${escapeHtml(formatDuration(job.elapsed_sec))}</span>
      </div>

      <div class="meta-row">
        <span>${escapeHtml(job.model)}</span>
        <span>${job.sandbox === 'workspace-write' ? '可写工作区' : '只读沙箱'}</span>
        <span>${escapeHtml(formatClock(job.started_at))}</span>
        ${
          typeof job.health_score === 'number' && (isRunning || job.health_score < 100)
            ? `<span>健康 ${job.health_score}分</span>`
            : ''
        }
        ${usageText ? `<span>${escapeHtml(usageText)}</span>` : ''}
        ${
          subagentLabel
            ? `<button class="subagent-chip" data-action="copy-subagent" data-subid="${escapeHtml(job.subagent_id || '')}" title="点击复制子智能体 ID，或在主控派发回执点击直达链接">${escapeHtml(subagentLabel)}</button>`
            : ''
        }
      </div>

      <div class="summary ${isFailed ? 'summary-error' : ''}">
        ${isFailed ? escapeHtml(pickSummaryText(job, isFailed)) : renderInlineMd(pickSummaryText(job, isFailed))}
      </div>

      <div class="actions">
        ${
          isRunning
            ? `<button class="btn btn-danger" data-action="cancel" data-id="${escapeHtml(job.job_id)}" ${cancelling ? 'disabled' : ''}>${cancelling ? '中止中...' : '停止任务'}</button>`
            : ''
        }
        <button class="btn" data-action="toggle-log" data-id="${escapeHtml(job.job_id)}">
          ${detail ? '收起详情' : '查看日志'}
        </button>
        ${
          job.status === 'done' && job.result_file
            ? `<button class="btn btn-primary" data-action="open-result" data-id="${escapeHtml(job.job_id)}">查看结果</button>`
            : ''
        }
      </div>
      ${eventsHtml}
    </article>
  `;
}

function ensureShell() {
  if (shellMounted) return;
  shellMounted = true;
  root.innerHTML = `
    <div class="shell">
      <header class="topbar" data-slot="topbar"></header>
      <div data-slot="settings"></div>
      <nav class="filters" data-slot="filters"></nav>
      <div data-slot="notice"></div>
      <main class="list" data-slot="list"></main>
    </div>
  `;
}

function render(force = false) {
  ensureShell();

  const settingsSig = buildSettingsSignature();
  if (settingsSig !== lastSettingsSignature) {
    lastSettingsSignature = settingsSig;
    const settingsSlot = root.querySelector<HTMLElement>('[data-slot="settings"]');
    if (settingsSlot) {
      settingsSlot.innerHTML = renderSettingsPanel();
    }
  }

  const mainSig = buildMainSignature();
  if (!force && mainSig === lastMainSignature) {
    return;
  }
  lastMainSignature = mainSig;

  const snapshot = captureScrollState();
  const { counts, jobs } = state.payload;
  const filterButtons: Array<{ key: FilterStatus; label: string; count: number }> = [
    { key: 'all', label: '全部', count: state.payload.total },
    { key: 'running', label: '运行中', count: counts.running },
    { key: 'done', label: '已完成', count: counts.done },
    { key: 'failed', label: '失败/中止', count: counts.failed },
  ];

  const topbarSlot = root.querySelector<HTMLElement>('[data-slot="topbar"]');
  const filtersSlot = root.querySelector<HTMLElement>('[data-slot="filters"]');
  const noticeSlot = root.querySelector<HTMLElement>('[data-slot="notice"]');
  const listSlot = root.querySelector<HTMLElement>('[data-slot="list"]');

  if (topbarSlot) {
    topbarSlot.innerHTML = `
      <div class="brand">
        <h1>Codex 任务</h1>
        <span class="sub">${counts.running > 0 ? `${counts.running} 个运行中` : `默认 ${escapeHtml(state.config.default_model)}`}</span>
      </div>
      <div class="toolbar">
        <button class="btn ${state.showSettings ? 'btn-active' : ''}" data-action="toggle-settings">⚙ 设置</button>
        <button class="btn ${state.readableOnly ? 'btn-active' : ''}" data-action="toggle-readable" title="默认仅显示思考、进度说明、文件变更等人类可读动态">
          ${state.readableOnly ? '动态: 仅可读' : '动态: 全部'}
        </button>
        <button class="btn ${state.autoRefresh ? 'btn-active' : ''}" data-action="toggle-auto">
          ${state.autoRefresh ? '自动刷新: 开' : '自动刷新: 关'}
        </button>
        <button class="btn" data-action="refresh">刷新</button>
        ${
          counts.done + counts.failed > 0
            ? '<button class="btn" data-action="clear">清理历史</button>'
            : ''
        }
      </div>
    `;
  }

  if (filtersSlot) {
    filtersSlot.innerHTML = filterButtons
      .map(
        (b) => `
          <button class="filter-pill ${state.filter === b.key ? 'active' : ''}" data-action="filter" data-status="${b.key}">
            ${b.label} <span class="pill-count">${b.count}</span>
          </button>`,
      )
      .join('');
  }

  if (noticeSlot) {
    noticeSlot.innerHTML = state.notice ? `<div class="notice">${escapeHtml(state.notice)}</div>` : '';
  }

  if (listSlot) {
    listSlot.innerHTML =
      state.loading && jobs.length === 0
        ? '<div class="empty">正在连接 Codex 任务服务...</div>'
        : jobs.length === 0
          ? '<div class="empty">暂无符合条件的 Codex 任务。主控委派调研或实施任务后，此处会实时显示执行进度。</div>'
          : jobs.map(renderCard).join('');
  }

  restoreScrollState(snapshot);
}

root.addEventListener(
  'scroll',
  (ev) => {
    const target = ev.target as HTMLElement | null;
    const jobId = target?.dataset?.eventList;
    if (!target || !jobId) return;
    state.stickBottom.set(jobId, isNearBottom(target));
  },
  true,
);

root.addEventListener('input', (ev) => {
  const target = ev.target as HTMLElement | null;
  if (target?.closest('[data-slot="settings"]')) {
    syncDraftFromDom();
  }
});

root.addEventListener('change', (ev) => {
  const target = ev.target as HTMLElement | null;
  if (target?.closest('[data-slot="settings"]')) {
    syncDraftFromDom();
  }
});

root.addEventListener('click', (ev) => {
  const linkEl = (ev.target as HTMLElement | null)?.closest<HTMLAnchorElement>('a[data-open-file], a[data-open-url]');
  if (linkEl) {
    ev.preventDefault();
    const fileUri = linkEl.dataset.openFile;
    const extUrl = linkEl.dataset.openUrl;
    if (fileUri) {
      openFileUri(fileUri);
    } else if (extUrl) {
      app.openLink({ url: extUrl }).catch(() => {});
    }
    return;
  }

  const target = (ev.target as HTMLElement | null)?.closest<HTMLButtonElement>('button[data-action]');
  if (!target) return;
  const action = target.dataset.action;
  const id = target.dataset.id || '';

  if (action === 'toggle-settings' || action === 'close-settings') {
    if (!state.showSettings) {
      state.configDraft = structuredClone(state.config);
      state.showSettings = true;
    } else {
      state.showSettings = false;
    }
    bumpSettings();
    render(true);
    return;
  }
  if (action === 'add-model') {
    syncDraftFromDom();
    state.configDraft.models.push({ id: '', tier: '常规', hint: '' });
    bumpSettings();
    render(true);
    return;
  }
  if (action === 'remove-model') {
    syncDraftFromDom();
    const idx = Number(target.dataset.idx);
    if (Number.isInteger(idx) && state.configDraft.models.length > 1) {
      state.configDraft.models.splice(idx, 1);
      bumpSettings();
      render(true);
    }
    return;
  }
  if (action === 'set-default-model') {
    syncDraftFromDom();
    const idx = Number(target.dataset.idx);
    const chosen = state.configDraft.models[idx];
    if (chosen && chosen.id.trim()) {
      state.configDraft.default_model = chosen.id.trim();
      bumpSettings();
      render(true);
    }
    return;
  }
  if (action === 'save-settings') {
    handleSaveSettings();
    return;
  }
  if (action === 'copy-subagent') {
    const subId = target.dataset.subid || '';
    if (subId && navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(subId).catch(() => {});
    }
    showNotice(subId ? `已复制子智能体 ID: ${subId}（或在主控派发回复中点击直达链接）` : '该任务未关联子智能体 ID');
    return;
  }
  if (action === 'refresh') {
    fetchJobs(false);
    return;
  }
  if (action === 'toggle-readable') {
    state.readableOnly = !state.readableOnly;
    render(true);
    return;
  }
  if (action === 'toggle-raw-result' && id) {
    const detail = state.expandedLogs.get(id);
    if (detail) {
      detail.rawResultMode = !detail.rawResultMode;
      render(true);
    }
    return;
  }
  if (action === 'scroll-latest' && id) {
    state.stickBottom.set(id, true);
    const el = root.querySelector<HTMLElement>(`[data-event-list="${id}"]`);
    if (el) el.scrollTop = el.scrollHeight;
    return;
  }
  if (action === 'toggle-auto') {
    state.autoRefresh = !state.autoRefresh;
    schedulePoll();
    render(true);
    return;
  }
  if (action === 'clear') {
    handleClearHistory();
    return;
  }
  if (action === 'filter') {
    const next = (target.dataset.status as FilterStatus) || 'all';
    if (next !== state.filter) {
      state.filter = next;
      fetchJobs(false);
    }
    return;
  }
  if (action === 'cancel' && id) {
    handleCancel(id);
    return;
  }
  if (action === 'toggle-log' && id) {
    if (state.expandedLogs.has(id)) {
      state.expandedLogs.delete(id);
      state.stickBottom.delete(id);
      render(true);
    } else {
      fetchJobLog(id, false);
    }
    return;
  }
  if (action === 'open-result' && id) {
    const job = state.payload.jobs.find((j) => j.job_id === id);
    if (job) handleOpenResult(job);
  }
});

// 在 connect() 之前注册所有宿主事件处理器
app.ontoolinput = () => {
  if (!state.hasPayload) {
    state.loading = true;
    render(true);
  }
};

app.ontoolresult = (result) => {
  if (result && result.structuredContent) {
    applyPayload(result.structuredContent);
  }
};

app.onhostcontextchanged = (ctx) => {
  if (ctx.theme) applyDocumentTheme(ctx.theme);
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
};

async function bootstrap() {
  render(true);
  await app.connect();
  const ctx = app.getHostContext();
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
  // 若宿主已通过 ontoolresult 推入首屏数据，跳过重复 RPC 加快打开速度
  if (!state.hasPayload) {
    await fetchJobs(true);
  } else {
    schedulePoll();
  }
}

bootstrap().catch((err) => {
  state.loading = false;
  state.notice = `初始化失败: ${err instanceof Error ? err.message : String(err)}`;
  render(true);
});

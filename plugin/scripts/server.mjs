import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JobStore } from './job-store.mjs';
import { ConfigStore } from './config-store.mjs';
import { buildNodeScriptCmd } from './platform-cmd.mjs';
import { startCodexFromFile, runCodexFromFile, cancelCodexJob } from './codex-runner.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PLUGIN_ROOT = path.resolve(__dirname, '..');
const APP_URI = 'ui://codex-delegate/dashboard.html';
const APP_MIME = 'text/html;profile=mcp-app';

function parseCliDataDir(argv) {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith('--data-dir=')) {
      return arg.slice('--data-dir='.length);
    }
    if (arg === '--data-dir' && argv[i + 1]) {
      return argv[i + 1];
    }
  }
  return null;
}

const store = new JobStore(parseCliDataDir(process.argv.slice(2)));
const configStore = new ConfigStore(store.dataDir);

const RUN_FILE_SCHEMA = {
  type: 'object',
  properties: {
    cwd: { type: 'string', description: 'Codex 执行的工作目录绝对路径' },
    prompt_file: { type: 'string', description: 'UTF-8 提示词文件绝对路径' },
    result_file: { type: 'string', description: 'Codex 最终结果写入的绝对路径' },
    title: { type: 'string', description: '展示在侧栏面板中的简短任务标题' },
    model: {
      type: 'string',
      description: '可选，Codex 模型名（填 auto 跟随 Codex CLI 默认配置）；未填时使用插件默认设置',
    },
    sandbox: {
      type: 'string',
      enum: ['read-only', 'workspace-write'],
      description: '可选，沙箱权限：调研检索用 read-only，代码修改与测试用 workspace-write',
    },
    thread_id: {
      type: 'string',
      description: '可选，续跑已有 Codex 会话时传入上次返回的 thread_id',
    },
    timeout_sec: {
      type: 'number',
      description: '可选，超时秒数，默认读取用户配置',
    },
    subagent_id: {
      type: 'string',
      description: '可选，关联派发的子智能体会话 ID，便于面板展示定位',
    },
    subagent_role: {
      type: 'string',
      description: '可选，关联派发的子智能体角色名',
    },
    brief: {
      type: 'string',
      description: '可选，1-2 句任务简介，用于在子助手启动界面说明本次 Codex 任务目标',
    },
  },
  required: ['cwd', 'prompt_file', 'result_file'],
};

const TOOLS = [
  {
    name: 'codex_start_file',
    title: '非阻塞启动 Codex 任务',
    description:
      '立即在后台启动 Codex CLI 并返回 job_id、stream_cmd 与 wait_cmd（毫秒级返回，不阻塞调用方会话）。',
    inputSchema: RUN_FILE_SCHEMA,
    _meta: {
      ui: {
        visibility: ['model'],
      },
    },
  },
  {
    name: 'codex_run_file',
    title: '按文件运行 Codex 任务',
    description: '读取本地提示词文件并等待 Codex CLI 执行完成，返回极简 JSON 状态。',
    inputSchema: RUN_FILE_SCHEMA,
    _meta: {
      ui: {
        visibility: ['model'],
      },
    },
  },
  {
    name: 'codex_dashboard',
    title: 'Codex 任务面板',
    description:
      '打开或刷新 Codex 后台任务实时监控面板（右侧侧栏辅助面板），查看任务状态、事件流、结果预览或中止任务。',
    inputSchema: {
      type: 'object',
      properties: {
        status: {
          type: 'string',
          enum: ['all', 'running', 'done', 'failed'],
          description: '可选，按状态筛选任务',
        },
        limit: {
          type: 'number',
          description: '可选，返回任务条数上限，默认 30',
        },
      },
    },
    _meta: {
      ui: {
        resourceUri: APP_URI,
        visibility: ['model', 'app'],
      },
      'com.google.antigravity/ui': {
        entrypoints: [
          { type: 'aux_pane', title: 'Codex 任务' },
        ],
      },
    },
  },
  {
    name: 'codex_jobs',
    title: '查询 Codex 任务列表',
    description: '查询当前运行中与近期的 Codex 任务状态、耗时与最新进度摘要。',
    inputSchema: {
      type: 'object',
      properties: {
        status: {
          type: 'string',
          enum: ['all', 'running', 'done', 'failed'],
          description: '可选，按状态筛选',
        },
        limit: {
          type: 'number',
          description: '可选，返回条数上限，默认 30',
        },
      },
    },
    _meta: {
      ui: {
        visibility: ['model', 'app'],
      },
    },
  },
  {
    name: 'codex_log',
    title: '查看 Codex 任务日志',
    description: '读取指定 Codex 任务的结构化事件列表、原始日志末尾及可选结果正文。',
    inputSchema: {
      type: 'object',
      properties: {
        job_id: { type: 'string', description: '任务 ID' },
        tail: { type: 'number', description: '可选，读取原始日志最后 N 行，默认 40' },
        include_result: {
          type: 'boolean',
          description: '可选，是否附带结果文件内容（面板预览用），默认 false',
        },
      },
      required: ['job_id'],
    },
    _meta: {
      ui: {
        visibility: ['model', 'app'],
      },
    },
  },
  {
    name: 'codex_cancel',
    title: '中止 Codex 任务',
    description: '立即终止正在运行的 Codex 任务及其子进程树。',
    inputSchema: {
      type: 'object',
      properties: {
        job_id: { type: 'string', description: '要中止的任务 ID' },
        reason: {
          type: 'string',
          enum: ['user', 'model_slow'],
          description: '可选，中止原因；助手核查日志确认卡慢时传 model_slow',
        },
      },
      required: ['job_id'],
    },
    _meta: {
      ui: {
        visibility: ['model', 'app'],
      },
    },
  },
  {
    name: 'codex_ack_review',
    title: '确认健康分告警为误报并恢复监听',
    description:
      '当传话助手检查 codex_log 后确认任务仍在正常推进时调用：重置健康分并生成续接 stream_cmd，不打断正在运行的 Codex。',
    inputSchema: {
      type: 'object',
      properties: {
        job_id: { type: 'string', description: '任务 ID' },
      },
      required: ['job_id'],
    },
    _meta: {
      ui: {
        visibility: ['model'],
      },
    },
  },
  {
    name: 'codex_clear_history',
    title: '清理已完成历史任务',
    description: '清理所有非运行中的历史任务记录（仅面板调用）。',
    inputSchema: {
      type: 'object',
      properties: {},
    },
    _meta: {
      ui: {
        visibility: ['app'],
      },
    },
  },
  {
    name: 'codex_get_config',
    title: '获取 Codex 模型与默认设置',
    description:
      '读取用户配置的 Codex 默认模型、可选模型列表（含适用任务难度说明）、默认沙箱与超时设置，用于派发前按任务难度选型。',
    inputSchema: {
      type: 'object',
      properties: {},
    },
    _meta: {
      ui: {
        visibility: ['model', 'app'],
      },
    },
  },
  {
    name: 'codex_save_config',
    title: '保存 Codex 模型与默认设置',
    description: '更新并持久化 Codex 默认模型、可选模型清单、默认沙箱与超时设置（仅面板调用）。',
    inputSchema: {
      type: 'object',
      properties: {
        default_model: { type: 'string' },
        default_sandbox: { type: 'string', enum: ['read-only', 'workspace-write'] },
        default_timeout_sec: { type: 'number' },
        stall_idle_sec: { type: 'number' },
        models: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              tier: { type: 'string' },
              hint: { type: 'string' },
            },
          },
        },
      },
    },
    _meta: {
      ui: {
        visibility: ['app'],
      },
    },
  },
];

let cachedHtml = '';
let cachedHtmlPath = '';
let cachedHtmlMtimeMs = 0;

function loadDashboardHtml() {
  const htmlPath =
    process.env.CODEX_DELEGATE_APP_HTML || path.join(PLUGIN_ROOT, 'ui', 'dashboard.html');
  if (!fs.existsSync(htmlPath)) {
    throw new Error(`未找到面板 HTML 资源: ${htmlPath}`);
  }
  const stat = fs.statSync(htmlPath);
  if (cachedHtml && cachedHtmlPath === htmlPath && cachedHtmlMtimeMs === stat.mtimeMs) {
    return cachedHtml;
  }
  cachedHtml = fs.readFileSync(htmlPath, 'utf8');
  cachedHtmlPath = htmlPath;
  cachedHtmlMtimeMs = stat.mtimeMs;
  return cachedHtml;
}

function formatJobsSummaryText(payload) {
  if (!payload.jobs || payload.jobs.length === 0) {
    return '当前没有 Codex 任务记录。';
  }
  const header = `Codex 任务概览: 共 ${payload.total} 条（运行中 ${payload.counts.running} / 已完成 ${payload.counts.done} / 失败或中止 ${payload.counts.failed}）`;
  const lines = payload.jobs.slice(0, 12).map((j) => {
    const roleTag = j.subagent_role ? ` [${j.subagent_role}]` : '';
    return `- [${j.status}] ${j.title} (${j.job_id}, ${j.model}, ${j.elapsed_sec}s)${roleTag}: ${j.readable_summary || j.summary}`;
  });
  return `${header}\n${lines.join('\n')}`;
}

async function callTool(name, args = {}) {
  if (name === 'codex_start_file') {
    const started = startCodexFromFile(store, args, configStore);
    if (!started.ok) {
      const errPayload = { ok: false, error: started.error };
      return {
        content: [{ type: 'text', text: JSON.stringify(errPayload) }],
        isError: true,
      };
    }
    started.completion.catch(() => {});
    const waitScript = path.join(__dirname, 'wait-job.mjs');
    const baseArgs = [`--data-dir=${store.dataDir}`, `--job-id=${started.job.job_id}`];
    const waitCmd = buildNodeScriptCmd(process.execPath, waitScript, baseArgs);
    const streamCmd = buildNodeScriptCmd(process.execPath, waitScript, [...baseArgs, '--mode=stream']);
    const briefLine = started.job.brief || '按提示词文件执行异步调研/分析或代码任务';
    const startupMd = [
      `### 🚀 Codex 任务：\`${started.job.title}\``,
      `- **任务 ID**：\`${started.job.job_id}\` ｜ **模型**：\`${started.job.model}\` ｜ **沙箱**：\`${started.job.sandbox}\``,
      `- **任务简介**：${briefLine}`,
      `- **工作目录**：\`${started.job.cwd}\``,
      `- **结果文件**：\`${started.job.result_file}\``,
    ].join('\n');
    const payload = {
      ok: true,
      job_id: started.job.job_id,
      title: started.job.title,
      brief: briefLine,
      status: 'running',
      model: started.job.model,
      sandbox: started.job.sandbox,
      cwd: started.job.cwd,
      result_file: started.job.result_file,
      log_file: started.job.log_file,
      wait_cmd: waitCmd,
      stream_cmd: streamCmd,
      startup_md: startupMd,
    };
    return {
      content: [{ type: 'text', text: JSON.stringify(payload) }],
    };
  }

  if (name === 'codex_run_file') {
    const result = await runCodexFromFile(store, args, configStore);
    return {
      content: [{ type: 'text', text: JSON.stringify(result) }],
      isError: !result.ok,
    };
  }

  if (name === 'codex_dashboard' || name === 'codex_jobs') {
    const payload = store.listJobs({
      status: args.status || 'all',
      limit: args.limit || 30,
    });
    const structured = {
      ...payload,
      config: configStore.getConfig(),
      server_time: new Date().toISOString(),
      filter: args.status || 'all',
    };
    return {
      content: [{ type: 'text', text: formatJobsSummaryText(payload) }],
      structuredContent: structured,
    };
  }

  if (name === 'codex_log') {
    const jobId = String(args.job_id || '').trim();
    const job = store.getJob(jobId);
    if (!job) {
      return {
        content: [{ type: 'text', text: JSON.stringify({ ok: false, error: `未找到任务: ${jobId}` }) }],
        isError: true,
      };
    }
    const rawTail = store.readTailLog(jobId, args.tail || 40);
    const resultContent = args.include_result ? store.readResultContent(jobId) : null;
    const structured = {
      ok: true,
      job,
      raw_tail: rawTail,
      result_content: resultContent,
    };
    const eventText = job.events
      .slice(-15)
      .map((e) => `[${e.ts.slice(11, 19)}] (${e.kind}) ${e.text}`)
      .join('\n');
    return {
      content: [
        {
          type: 'text',
          text: `任务 ${job.title} (${job.job_id}) 状态: ${job.status}, 耗时: ${job.elapsed_sec}s\n${eventText || '(暂无事件)'}`,
        },
      ],
      structuredContent: structured,
    };
  }

  if (name === 'codex_cancel') {
    const res = cancelCodexJob(
      store,
      String(args.job_id || '').trim(),
      args.reason === 'model_slow' ? 'model_slow' : 'user',
    );
    return {
      content: [{ type: 'text', text: JSON.stringify(res) }],
      structuredContent: res,
      isError: !res.ok,
    };
  }

  if (name === 'codex_ack_review') {
    const jobId = String(args.job_id || '').trim();
    const existing = store.getJob(jobId);
    if (!existing) {
      return {
        content: [{ type: 'text', text: JSON.stringify({ ok: false, error: `未找到任务: ${jobId}` }) }],
        isError: true,
      };
    }
    if (existing.status !== 'running') {
      const finishedPayload = {
        ok: true,
        already_finished: true,
        job_id: existing.job_id,
        status: existing.status,
        relay_json:
          existing.status === 'done'
            ? {
                ok: true,
                job_id: existing.job_id,
                model: existing.model || null,
                result_file: existing.result_file,
                thread_id: existing.thread_id,
                elapsed_sec: existing.elapsed_sec,
              }
            : {
                ok: false,
                stalled: existing.status === 'stalled',
                failure_kind: existing.failure_kind || null,
                job_id: existing.job_id,
                model: existing.model || null,
                thread_id: existing.thread_id || null,
                error: existing.error || `任务状态异常: ${existing.status}`,
                log_file: existing.log_file,
                elapsed_sec: existing.elapsed_sec ?? 0,
              },
      };
      return {
        content: [{ type: 'text', text: JSON.stringify(finishedPayload) }],
        structuredContent: finishedPayload,
      };
    }
    const job = store.ackHealthReview(jobId, 80);
    const waitScript = path.join(__dirname, 'wait-job.mjs');
    const resumeCmd = buildNodeScriptCmd(process.execPath, waitScript, [
      `--data-dir=${store.dataDir}`,
      `--job-id=${job.job_id}`,
      '--mode=stream',
      `--since-seq=${job.event_seq || 0}`,
      '--no-header',
    ]);
    const ackPayload = {
      ok: true,
      already_finished: false,
      job_id: job.job_id,
      health_score: 80,
      stream_cmd: resumeCmd,
    };
    return {
      content: [{ type: 'text', text: JSON.stringify(ackPayload) }],
      structuredContent: ackPayload,
    };
  }

  if (name === 'codex_clear_history') {
    const removed = store.clearFinishedJobs();
    const payload = store.listJobs({ status: 'all', limit: 30 });
    const structured = {
      ok: true,
      removed,
      ...payload,
      config: configStore.getConfig(),
      server_time: new Date().toISOString(),
    };
    return {
      content: [{ type: 'text', text: `已清理 ${removed} 条历史任务记录。` }],
      structuredContent: structured,
    };
  }

  if (name === 'codex_get_config') {
    const config = configStore.getConfig();
    return {
      content: [{ type: 'text', text: JSON.stringify(config) }],
      structuredContent: { ok: true, config },
    };
  }

  if (name === 'codex_save_config') {
    const config = configStore.saveConfig(args);
    return {
      content: [{ type: 'text', text: JSON.stringify({ ok: true, config }) }],
      structuredContent: { ok: true, config },
    };
  }

  throw { code: -32601, message: `未知工具: ${name}` };
}

let useContentLengthFraming = false;

function sendMessage(msg) {
  const json = JSON.stringify(msg);
  if (useContentLengthFraming) {
    const len = Buffer.byteLength(json, 'utf8');
    process.stdout.write(`Content-Length: ${len}\r\n\r\n${json}`);
  } else {
    process.stdout.write(`${json}\n`);
  }
}

function sendResult(id, result) {
  sendMessage({ jsonrpc: '2.0', id, result });
}

function sendError(id, code, message) {
  sendMessage({ jsonrpc: '2.0', id, error: { code, message } });
}

async function handleRequest(msg) {
  const { id, method, params } = msg;
  const hasId = id !== undefined && id !== null;

  if (method === 'notifications/initialized' || method === 'notifications/cancelled') {
    return;
  }

  try {
    if (method === 'initialize') {
      const protocolVersion = (params && params.protocolVersion) || '2025-03-26';
      sendResult(id, {
        protocolVersion,
        capabilities: {
          tools: {},
          resources: {},
        },
        serverInfo: {
          name: 'codex-delegate',
          version: '1.0.0',
        },
      });
      return;
    }

    if (method === 'ping') {
      if (hasId) sendResult(id, {});
      return;
    }

    if (method === 'tools/list') {
      sendResult(id, { tools: TOOLS });
      return;
    }

    if (method === 'tools/call') {
      const result = await callTool(params?.name, params?.arguments || {});
      sendResult(id, result);
      return;
    }

    if (method === 'resources/list') {
      sendResult(id, {
        resources: [
          {
            uri: APP_URI,
            name: 'Codex 任务面板',
            description: '实时监控 Codex 后台任务进度、日志、结果与中止控制',
            mimeType: APP_MIME,
            _meta: {
              ui: {
                prefersBorder: false,
              },
            },
          },
        ],
      });
      return;
    }

    if (method === 'resources/read') {
      const uri = params?.uri;
      if (uri !== APP_URI) {
        sendError(id, -32602, `未知资源 URI: ${uri}`);
        return;
      }
      const html = loadDashboardHtml();
      sendResult(id, {
        contents: [
          {
            uri: APP_URI,
            mimeType: APP_MIME,
            text: html,
            _meta: {
              ui: {
                prefersBorder: false,
              },
            },
          },
        ],
      });
      return;
    }

    if (hasId) {
      sendError(id, -32601, `不支持的方法: ${method}`);
    }
  } catch (err) {
    if (!hasId) return;
    const code = typeof err?.code === 'number' ? err.code : -32603;
    const message = err?.message || String(err);
    sendError(id, code, message);
  }
}

let inputBuffer = Buffer.alloc(0);

function drainInputBuffer() {
  while (inputBuffer.length > 0) {
    const headPreview = inputBuffer.subarray(0, 64).toString('utf8');
    if (/^Content-Length:/i.test(headPreview)) {
      useContentLengthFraming = true;
      const headerEnd = inputBuffer.indexOf('\r\n\r\n');
      if (headerEnd === -1) return;
      const headerText = inputBuffer.subarray(0, headerEnd).toString('utf8');
      const match = headerText.match(/Content-Length:\s*(\d+)/i);
      if (!match) {
        inputBuffer = inputBuffer.subarray(headerEnd + 4);
        continue;
      }
      const bodyLen = Number(match[1]);
      const frameEnd = headerEnd + 4 + bodyLen;
      if (inputBuffer.length < frameEnd) return;
      const bodyText = inputBuffer.subarray(headerEnd + 4, frameEnd).toString('utf8');
      inputBuffer = inputBuffer.subarray(frameEnd);
      dispatchJson(bodyText);
      continue;
    }

    const nlIdx = inputBuffer.indexOf(0x0a);
    if (nlIdx === -1) return;
    const lineText = inputBuffer.subarray(0, nlIdx).toString('utf8').trim();
    inputBuffer = inputBuffer.subarray(nlIdx + 1);
    if (!lineText) continue;
    dispatchJson(lineText);
  }
}

function dispatchJson(rawText) {
  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return;
  }
  handleRequest(parsed).catch((err) => {
    if (parsed && parsed.id !== undefined && parsed.id !== null) {
      sendError(parsed.id, -32603, err?.message || String(err));
    }
  });
}

process.stdin.on('data', (chunk) => {
  inputBuffer = Buffer.concat([inputBuffer, chunk]);
  drainInputBuffer();
});

process.stdin.on('end', () => {
  process.exit(0);
});

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const outHtmlPath =
  process.argv[2] ||
  path.resolve(__dirname, '..', 'plugin', 'ui', 'dashboard.html');

const buildResult = await esbuild.build({
  entryPoints: [path.join(__dirname, 'src', 'app.ts')],
  bundle: true,
  minify: true,
  charset: 'utf8',
  format: 'iife',
  target: ['es2022'],
  write: false,
});

const bundledJs = buildResult.outputFiles[0].text.replace(/<\/script>/gi, '<\\/script>');

const css = `
:root {
  color-scheme: light dark;
}
* {
  box-sizing: border-box;
}
html, body {
  margin: 0;
  padding: 0;
  background: var(--color-background-primary, #141518);
  color: var(--color-text-primary, #e8eaed);
  font-family: var(--font-sans, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif);
  font-size: 13px;
  line-height: 1.45;
}
.shell {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px;
  max-width: 960px;
  margin: 0 auto;
}
.topbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.brand {
  display: flex;
  align-items: baseline;
  gap: 8px;
}
.brand h1 {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
}
.brand .sub {
  font-size: 12px;
  color: var(--color-text-secondary, #9aa0a6);
}
.toolbar {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.filters {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}
.filter-pill {
  appearance: none;
  border: 1px solid var(--color-border-primary, rgba(128,128,128,0.28));
  background: var(--color-background-secondary, rgba(128,128,128,0.08));
  color: var(--color-text-secondary, #9aa0a6);
  border-radius: 999px;
  padding: 3px 10px;
  font-size: 12px;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.filter-pill.active {
  background: var(--color-background-info, rgba(59,130,246,0.16));
  border-color: var(--color-border-info, rgba(59,130,246,0.5));
  color: var(--color-text-primary, #e8eaed);
  font-weight: 500;
}
.pill-count {
  opacity: 0.8;
  font-variant-numeric: tabular-nums;
}
.notice {
  padding: 7px 10px;
  border-radius: 6px;
  background: var(--color-background-info, rgba(59,130,246,0.14));
  border: 1px solid var(--color-border-info, rgba(59,130,246,0.35));
  color: var(--color-text-primary, #e8eaed);
  font-size: 12px;
}
.list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.empty {
  padding: 24px 14px;
  text-align: center;
  border-radius: 8px;
  border: 1px dashed var(--color-border-primary, rgba(128,128,128,0.3));
  color: var(--color-text-secondary, #9aa0a6);
}
.card {
  border: 1px solid var(--color-border-primary, rgba(128,128,128,0.25));
  background: var(--color-background-secondary, rgba(128,128,128,0.06));
  border-radius: 8px;
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 7px;
}
.card.status-running {
  border-color: var(--color-border-info, rgba(59,130,246,0.5));
}
.card.status-failed, .card.status-timeout {
  border-color: var(--color-border-danger, rgba(239,68,68,0.45));
}
.card.status-stalled {
  border-color: var(--color-border-warning, rgba(245,158,11,0.5));
}
.card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.title-wrap {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}
.job-title {
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.elapsed {
  font-size: 12px;
  color: var(--color-text-secondary, #9aa0a6);
  font-variant-numeric: tabular-nums;
  flex-shrink: 0;
}
.badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 7px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  flex-shrink: 0;
}
.badge-running {
  background: var(--color-background-info, rgba(59,130,246,0.18));
  color: var(--color-text-info, #60a5fa);
}
.badge-done {
  background: var(--color-background-success, rgba(34,197,94,0.16));
  color: var(--color-text-success, #4ade80);
}
.badge-failed, .badge-timeout {
  background: var(--color-background-danger, rgba(239,68,68,0.16));
  color: var(--color-text-danger, #f87171);
}
.badge-cancelled, .badge-stalled {
  background: var(--color-background-warning, rgba(245,158,11,0.16));
  color: var(--color-text-warning, #fbbf24);
}
.pulse-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
  animation: pulse 1.4s ease-in-out infinite;
}
@keyframes pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.3; }
}
.meta-row {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  font-size: 11px;
  color: var(--color-text-secondary, #9aa0a6);
}
.summary {
  font-size: 12px;
  color: var(--color-text-primary, #e8eaed);
  word-break: break-word;
  white-space: pre-wrap;
}
.summary-error {
  color: var(--color-text-danger, #f87171);
  background: var(--color-background-danger, rgba(239,68,68,0.08));
  padding: 6px 8px;
  border-radius: 6px;
}
.actions {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}
.btn {
  appearance: none;
  border: 1px solid var(--color-border-primary, rgba(128,128,128,0.32));
  background: var(--color-background-primary, transparent);
  color: var(--color-text-primary, #e8eaed);
  border-radius: 6px;
  padding: 4px 9px;
  font-size: 12px;
  cursor: pointer;
}
.btn:hover:not(:disabled) {
  background: var(--color-background-tertiary, rgba(128,128,128,0.16));
}
.btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.btn-primary {
  border-color: var(--color-border-info, rgba(59,130,246,0.5));
  background: var(--color-background-info, rgba(59,130,246,0.16));
}
.btn-danger {
  border-color: var(--color-border-danger, rgba(239,68,68,0.5));
  color: var(--color-text-danger, #f87171);
}
.btn-active {
  border-color: var(--color-border-success, rgba(34,197,94,0.45));
  color: var(--color-text-success, #4ade80);
}
.detail-box {
  margin-top: 4px;
  padding-top: 8px;
  border-top: 1px solid var(--color-border-secondary, rgba(128,128,128,0.2));
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.section-actions {
  display: flex;
  align-items: center;
  gap: 5px;
}
.btn-xs {
  padding: 2px 7px;
  font-size: 11px;
  border-radius: 5px;
}
.section-title {
  font-size: 11px;
  font-weight: 600;
  color: var(--color-text-secondary, #9aa0a6);
}
.event-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 240px;
  overflow-y: auto;
  font-size: 11.5px;
  padding-right: 4px;
}
.event-row {
  display: flex;
  gap: 6px;
  align-items: baseline;
}
.event-ts {
  color: var(--color-text-tertiary, #7c828a);
  font-variant-numeric: tabular-nums;
  flex-shrink: 0;
}
.event-kind {
  font-size: 10.5px;
  padding: 0 5px;
  border-radius: 4px;
  background: var(--color-background-tertiary, rgba(128,128,128,0.16));
  color: var(--color-text-secondary, #9aa0a6);
  flex-shrink: 0;
}
.event-kind.kind-progress {
  background: var(--color-background-info, rgba(59,130,246,0.16));
  color: var(--color-text-info, #60a5fa);
}
.event-kind.kind-reasoning {
  background: rgba(168,85,247,0.16);
  color: #c084fc;
}
.event-kind.kind-message {
  background: var(--color-background-success, rgba(34,197,94,0.16));
  color: var(--color-text-success, #4ade80);
}
.event-kind.kind-error {
  background: var(--color-background-danger, rgba(239,68,68,0.16));
  color: var(--color-text-danger, #f87171);
}
.event-text {
  word-break: break-word;
  white-space: pre-wrap;
}
.result-pre, .log-pre {
  margin: 0;
  padding: 8px;
  border-radius: 6px;
  background: var(--color-background-primary, rgba(0,0,0,0.2));
  border: 1px solid var(--color-border-secondary, rgba(128,128,128,0.2));
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11.5px;
  white-space: pre-wrap;
  word-break: break-word;
  max-height: 260px;
  overflow-y: auto;
}
.muted {
  color: var(--color-text-secondary, #9aa0a6);
  font-size: 12px;
}
.settings-box {
  border: 1px solid var(--color-border-info, rgba(59,130,246,0.4));
  background: var(--color-background-secondary, rgba(128,128,128,0.08));
  border-radius: 8px;
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.settings-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: 8px;
}
.field {
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.field label {
  font-size: 11px;
  color: var(--color-text-secondary, #9aa0a6);
}
.input, .select {
  width: 100%;
  border: 1px solid var(--color-border-primary, rgba(128,128,128,0.32));
  background: var(--color-background-primary, #141518);
  color: var(--color-text-primary, #e8eaed);
  border-radius: 5px;
  padding: 4px 7px;
  font-size: 12px;
  font-family: inherit;
}
.model-rows {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.model-row {
  display: grid;
  grid-template-columns: minmax(110px, 1.1fr) minmax(80px, 0.8fr) minmax(130px, 1.8fr) auto auto;
  gap: 5px;
  align-items: center;
}
@media (max-width: 560px) {
  .model-row {
    grid-template-columns: 1fr 1fr;
  }
}
.subagent-chip {
  border: 1px solid var(--color-border-secondary, rgba(128,128,128,0.28));
  background: var(--color-background-tertiary, rgba(128,128,128,0.1));
  color: var(--color-text-secondary, #9aa0a6);
  border-radius: 4px;
  padding: 0 5px;
  font-size: 10.5px;
  cursor: pointer;
}
.md-body {
  padding: 9px 10px;
  border-radius: 6px;
  background: var(--color-background-primary, rgba(0,0,0,0.18));
  border: 1px solid var(--color-border-secondary, rgba(128,128,128,0.2));
  max-height: 320px;
  overflow-y: auto;
  font-size: 12.5px;
  line-height: 1.55;
  word-break: break-word;
}
.md-body > :first-child { margin-top: 0; }
.md-body > :last-child { margin-bottom: 0; }
.md-h { margin: 8px 0 4px; font-weight: 600; line-height: 1.3; }
.md-h1 { font-size: 14.5px; }
.md-h2 { font-size: 13.5px; }
.md-h3, .md-h4 { font-size: 12.5px; }
.md-p { margin: 4px 0; }
.md-list { margin: 4px 0; padding-left: 18px; }
.md-list li { margin: 2px 0; }
.md-quote {
  margin: 5px 0;
  padding: 3px 8px;
  border-left: 3px solid var(--color-border-info, rgba(59,130,246,0.5));
  color: var(--color-text-secondary, #9aa0a6);
}
.md-hr { border: 0; border-top: 1px solid var(--color-border-secondary, rgba(128,128,128,0.25)); margin: 8px 0; }
.md-inline-code {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11.5px;
  padding: 1px 4px;
  border-radius: 4px;
  background: var(--color-background-tertiary, rgba(128,128,128,0.18));
}
.md-code {
  margin: 6px 0;
  padding: 8px;
  border-radius: 6px;
  background: rgba(0,0,0,0.26);
  border: 1px solid var(--color-border-secondary, rgba(128,128,128,0.22));
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11.5px;
  overflow-x: auto;
}
.md-code-lang {
  font-size: 10px;
  color: var(--color-text-tertiary, #7c828a);
  margin-bottom: 4px;
}
.md-link {
  color: var(--color-text-info, #60a5fa);
  text-decoration: underline;
  cursor: pointer;
}
.md-table-wrap { overflow-x: auto; margin: 6px 0; }
.md-table { width: 100%; border-collapse: collapse; font-size: 11.5px; }
.md-table th, .md-table td {
  border: 1px solid var(--color-border-secondary, rgba(128,128,128,0.25));
  padding: 4px 6px;
  text-align: left;
}
.md-table th {
  background: var(--color-background-tertiary, rgba(128,128,128,0.12));
  font-weight: 600;
}
`;

const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Codex 任务监控</title>
  <style>${css}</style>
</head>
<body>
  <div id="app"></div>
  <script>${bundledJs}</script>
</body>
</html>
`;

fs.mkdirSync(path.dirname(outHtmlPath), { recursive: true });
fs.writeFileSync(outHtmlPath, html, 'utf8');
console.log(`Built ${outHtmlPath} (${Buffer.byteLength(html, 'utf8')} bytes)`);

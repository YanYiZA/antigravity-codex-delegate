import fs from 'node:fs';
import path from 'node:path';

export function buildDefaultConfig() {
  const envModel = String(process.env.CODEX_DEFAULT_MODEL || '').trim();
  const defaultModel = envModel || 'auto';
  return {
    default_model: defaultModel,
    default_sandbox: 'read-only',
    default_timeout_sec: 1800,
    health_review_threshold: 40,
    models: [
      {
        id: defaultModel,
        tier: defaultModel === 'auto' ? '跟随 CLI' : '均衡/主力',
        hint:
          defaultModel === 'auto'
            ? '跟随本地 Codex CLI (~/.codex/config.toml) 默认模型配置'
            : '常规代码调研、模块分析、功能实现与测试验证',
      },
    ],
  };
}

function normalizeModelEntry(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = String(raw.id || '').trim();
  if (!id) return null;
  return {
    id,
    tier: String(raw.tier || '常规').trim() || '常规',
    hint: String(raw.hint || '').trim(),
  };
}

export function normalizeConfig(raw, fallback = buildDefaultConfig()) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const seen = new Set();
  const models = [];
  if (Array.isArray(src.models)) {
    for (const item of src.models) {
      const normalized = normalizeModelEntry(item);
      if (normalized && !seen.has(normalized.id)) {
        seen.add(normalized.id);
        models.push(normalized);
      }
    }
  }
  if (models.length === 0) {
    for (const item of fallback.models) {
      if (!seen.has(item.id)) {
        seen.add(item.id);
        models.push({ ...item });
      }
    }
  }

  let defaultModel = String(src.default_model || fallback.default_model || models[0].id).trim();
  if (!defaultModel) defaultModel = models[0].id;
  if (!seen.has(defaultModel)) {
    models.unshift({ id: defaultModel, tier: '默认', hint: '' });
  }

  const defaultSandbox = src.default_sandbox === 'workspace-write' ? 'workspace-write' : 'read-only';
  const rawTimeout = Number(src.default_timeout_sec);
  const defaultTimeoutSec = Number.isFinite(rawTimeout)
    ? Math.max(10, Math.min(7200, Math.round(rawTimeout)))
    : fallback.default_timeout_sec;

  const rawReview = Number(src.health_review_threshold);
  const fallbackReview = Number.isFinite(Number(fallback.health_review_threshold))
    ? Number(fallback.health_review_threshold)
    : 40;
  const healthReviewThreshold = Number.isFinite(rawReview)
    ? rawReview <= 0
      ? 0
      : Math.max(10, Math.min(80, Math.round(rawReview)))
    : fallbackReview;

  return {
    default_model: defaultModel,
    default_sandbox: defaultSandbox,
    default_timeout_sec: defaultTimeoutSec,
    health_review_threshold: healthReviewThreshold,
    models,
  };
}

export class ConfigStore {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.configPath = path.join(dataDir, 'config.json');
    fs.mkdirSync(dataDir, { recursive: true });
    this.config = this.load();
  }

  load() {
    const fallback = buildDefaultConfig();
    if (!fs.existsSync(this.configPath)) {
      this.persist(fallback);
      return fallback;
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(this.configPath, 'utf8'));
      return normalizeConfig(parsed, fallback);
    } catch {
      return fallback;
    }
  }

  persist(nextConfig) {
    try {
      fs.writeFileSync(this.configPath, JSON.stringify(nextConfig, null, 2), 'utf8');
    } catch {
      // 忽略瞬时落盘异常
    }
  }

  getConfig() {
    return {
      ...this.config,
      models: this.config.models.map((m) => ({ ...m })),
    };
  }

  saveConfig(patch) {
    const merged = normalizeConfig(patch, this.config);
    this.config = merged;
    this.persist(merged);
    return this.getConfig();
  }
}

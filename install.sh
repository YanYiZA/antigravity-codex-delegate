#!/usr/bin/env bash
set -euo pipefail

REPO_OWNER="YanYiZA"
REPO_NAME="antigravity-codex-delegate"
BRANCH="main"

if ! command -v node >/dev/null 2>&1; then
  echo "未找到 Node.js (>= 18.17)，请先安装 Node.js 后重试。" >&2
  exit 1
fi

SCRIPT_DIR=""
if [ -n "${BASH_SOURCE[0]:-}" ] && [ -f "${BASH_SOURCE[0]}" ]; then
  SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
fi

if [ -n "$SCRIPT_DIR" ] && [ -f "$SCRIPT_DIR/scripts/install.mjs" ]; then
  node "$SCRIPT_DIR/scripts/install.mjs" "$@"
  exit 0
fi

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

TAR_URL="https://github.com/${REPO_OWNER}/${REPO_NAME}/archive/refs/heads/${BRANCH}.tar.gz"
echo "正在下载 ${TAR_URL} ..."
if command -v curl >/dev/null 2>&1; then
  curl -fsSL "$TAR_URL" | tar -xz -C "$TMP_DIR"
elif command -v wget >/dev/null 2>&1; then
  wget -qO- "$TAR_URL" | tar -xz -C "$TMP_DIR"
else
  echo "需要 curl 或 wget 以下载仓库归档。" >&2
  exit 1
fi

EXTRACTED_DIR="$(find "$TMP_DIR" -mindepth 1 -maxdepth 1 -type d | head -n 1)"
if [ -z "$EXTRACTED_DIR" ] || [ ! -f "$EXTRACTED_DIR/scripts/install.mjs" ]; then
  echo "解压仓库归档失败。" >&2
  exit 1
fi

node "$EXTRACTED_DIR/scripts/install.mjs" "$@"

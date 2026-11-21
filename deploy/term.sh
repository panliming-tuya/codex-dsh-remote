#!/bin/bash
# 手机端终端入口：直接在 pty 里跑 codex resume。
# 只绑 127.0.0.1，由 SSH 隧道 + 服务器 nginx 暴露，不直接对外。
set -uo pipefail

export PATH=/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin
export TERM="${TERM:-xterm-256color}"

CODEX="${CODEX_BIN:-/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex}"
[ -x "$CODEX" ] || { echo "找不到 codex: $CODEX"; exec bash -l; }

cd "${CODEX_WORKDIR:-$HOME}" 2>/dev/null || cd "$HOME"
exec "$CODEX" resume

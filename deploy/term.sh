#!/bin/bash
# 手机端终端入口：先给一个菜单，再进 codex。
# 命令退出后回到菜单，避免 ttyd 直接把会话关掉。
set -uo pipefail

export PATH=/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin
export TERM="${TERM:-xterm-256color}"
export LANG="${LANG:-zh_CN.UTF-8}"

CODEX="${CODEX_BIN:-/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex}"
WORKDIR="${CODEX_WORKDIR:-$HOME}"

cd "$WORKDIR" 2>/dev/null || cd "$HOME"

pause() {
    printf '\n\033[2m按任意键返回菜单…\033[0m'
    read -r -n1 _ || true
}

while true; do
    clear
    printf '\033[1m══ Codex on Mac ══\033[0m\n\n'
    printf '  \033[36m1\033[0m  继续最近的会话\n'
    printf '  \033[36m2\033[0m  从列表里选一个会话\n'
    printf '  \033[36m3\033[0m  新建会话\n'
    printf '  \033[36m4\033[0m  打开 shell（可手敲 codex 命令）\n'
    printf '  \033[36mq\033[0m  断开\n\n'
    printf '选择: '

    read -r -n1 choice || exit 0
    printf '\n'

    case "$choice" in
        1)
            [ -x "$CODEX" ] || { printf '找不到 codex\n'; pause; continue; }
            "$CODEX" resume --last
            pause
            ;;
        2)
            [ -x "$CODEX" ] || { printf '找不到 codex\n'; pause; continue; }
            "$CODEX" resume
            pause
            ;;
        3)
            [ -x "$CODEX" ] || { printf '找不到 codex\n'; pause; continue; }
            "$CODEX"
            pause
            ;;
        4)
            bash -l
            ;;
        q|Q)
            clear
            printf '再见。\n'
            exit 0
            ;;
        *)
            ;;
    esac
done

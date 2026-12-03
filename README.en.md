# Codex & DSH Remote

[简体中文](README.md) · English

Pick up your Mac's Codex or DeepSeek Harness sessions on Android. Your session keeps running on the Mac while you check its progress or continue from your phone.

| Android app | What you can do |
| --- | --- |
| **Codex** | Follow live output from tasks started in the web UI, approve actions, stop a task, or send a follow-up. Browse history and return to the same reading position when switching sessions. |
| **DSH** | Open an existing DeepSeek Harness desktop session running on the Mac. |

Both apps share a VPS. The Mac’s persistent reverse SSH tunnel reaches the VPS through local sing-box over Hysteria2 (UDP). Deployment, cleanup of stale tunnels, and DSH cookie refresh may still make brief direct SSH connections. [Codex capabilities and operations notes (Chinese)](docs/HANDOFF-codex-web.md)

## What you need

- A Mac running Codex or DeepSeek Harness.
- A Linux VPS with a public IPv4 address and key-based administrative SSH access. You can reuse an existing Hysteria2 server or start with a fresh VPS.
- An Android phone that can connect to the Hysteria2 server. Building the APKs on the Mac requires the Android SDK and JDK 17.

## Deploy with an AI assistant

Open this repository in a coding assistant on your Mac and give it the prompt below. Tell it whether you want **Codex**, **DSH**, or both, and whether Hysteria2 is already running on your VPS.

> Read [AGENTS.md](AGENTS.md) at the repository root, then deploy using the [AI deployment runbook (Chinese)](docs/DEPLOYMENT.md). Inspect the Mac, VPS, and Android first, and reuse working components. Verify each part of the setup and report what passed or is blocked.

For a fresh VPS, see the [Hysteria2 deployment script](https://gist.github.com/panliming-tuya/70e6f35c9db83863f1ed35923d912aa4). Keep machine-specific configuration and credentials on your own devices.

## Using the apps

1. On the Mac, open `http://127.0.0.1:7682/` (the default), choose a workspace, and start a Codex task.
2. On Android, connect to your configured Hysteria2 server, open **Codex**, and select the same session from the sidebar.
3. To use **DSH**, open DeepSeek Harness on the Mac, then open the **DSH** app on Android.

[Architecture and design notes (Chinese)](docs/design.md)

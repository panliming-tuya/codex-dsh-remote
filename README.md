# Codex & DSH Remote

简体中文 · [English](README.en.md)

在 Android 手机上接续 Mac 上的 Codex 或 DeepSeek Harness 会话。Mac 上的会话继续运行，你可以换到手机查看进度或继续操作。

| 手机入口 | 可以做什么 |
| --- | --- |
| **Codex** | 查看网页发起的任务和实时输出、审批、停止或追问。支持浏览历史和切换会话，切回时恢复阅读位置。 |
| **DSH** | 打开 Mac 上正在运行的 DeepSeek Harness 桌面会话。 |

[Codex 能力与运维说明](docs/HANDOFF-codex-web.md)

## 为什么使用 Hysteria2

Mac 在家用网络里也能主动连接 VPS，由 SSH 反向转发把手机请求带回 Mac，家里路由器无需开放入站端口。项目用 Hysteria2 把常驻 SSH 承载在 QUIC/UDP 上，减少对直接跨网 TCP SSH 长连接的依赖。Mac 上的 sing-box 负责这层出站。部署、清理旧隧道和刷新 DSH Cookie 时，仍可能短时直连 SSH。[Hysteria2 协议说明](https://v2.hysteria.network/docs/developers/Protocol/)

手机也连接同一个 Hysteria2 节点，从 VPS 内部访问只监听回环的网页入口。Codex 和 DSH 的网页端口因此无需直接开放到公网。[链路与端口图](docs/design.md#两段网络连接)

## 部署前需要什么

- 一台运行 Codex 或 DeepSeek Harness 的 Mac。
- 一台有公网 IPv4 的 Linux VPS，以及通过公钥登录的管理权限。可复用已有 Hysteria2 节点，也可从空白 VPS 开始。
- 一台能连接该 Hysteria2 节点的 Android 手机。构建 APK 需要 Mac 上的 Android SDK 和 JDK 17。

## 交给 AI 部署

在 Mac 上用编码助手打开此仓库，把下面这段话交给它。告诉它你要部署 **Codex**、**DSH** 还是两个入口，以及 VPS 上是否已经装好 Hysteria2。

> 先读根目录的 [AGENTS.md](AGENTS.md)，再按 [AI 部署手册](docs/DEPLOYMENT.md) 帮我部署。先检查 Mac、VPS 和 Android 的现状，复用已经可用的组件。部署后按手册逐段验收，说明成功项和阻塞项。

同一台 VPS 可承载多个独立 Mac 实例，Android 可以保存并切换连接。[多实例部署](docs/MULTI-INSTANCE.md)

从空白 VPS 安装时，可直接打开 [Hysteria2 部署脚本](https://gist.github.com/panliming-tuya/70e6f35c9db83863f1ed35923d912aa4)。配置和凭据保留在自己的设备上。

## 部署好之后怎么用

1. 在 Mac 浏览器打开 `http://127.0.0.1:7682/`（默认地址），选择工作目录并发起 Codex 任务。
2. Android 连上配置好的 Hysteria2 节点，打开 **Codex**，从侧边栏进入同一条会话。
3. 使用 **DSH** 时，在 Mac 上打开 DeepSeek Harness，再打开手机上的 **DSH** App。

[架构与设计记录](docs/design.md)

# YanxueHarness — 研学Agent × DeepSeek Harness 集成工作区

把「研学Agent」研学方案工作台装进 [DeepSeek Harness](https://www.deepseek.com/)（DSH）：侧边栏一键进入完整六步工作流，插件自动托管本地 Next.js 服务的启停，内嵌登录态全场景保持。

## 这是什么

研学Agent 是一个独立的 Next.js 14 全栈应用（需求采集 → 智能规划 → 资源报价 → 研学方案 → 研学手册 → 审核交付的六步闭环）。本仓库是其 DSH 生态集成工作区，采用**嵌入式启动器**路线，不重写任何业务代码：

```
┌─ DeepSeek Harness ───────────────────────────────┐
│  侧边栏入口（sidebar.panellist slot）             │
│       │ 点击                                      │
│       ▼                                           │
│  主面板（main keyed slot）                        │
│  ┌─────────────────────────────────────────────┐  │
│  │ 状态栏：●在线 / 重新连接 / 在浏览器打开       │  │
│  │ iframe ──> <主机名>:3100 嵌入代理           │  │
│  │                  │  ① Location 重写          │  │
│  │                  │  ② Origin/Host 对齐       │  │
│  │                  │  ③ WebSocket 隧道(HMR)    │  │
│  │                  ▼                          │  │
│  │            127.0.0.1:3000 研学Agent          │  │
│  └─────────────────────────────────────────────┘  │
│                                                   │
│  宿主半侧（Node）：嵌入代理 + 健康检查/自动拉起     │
└───────────────────────────────────────────────────┘
```

## 内容

| 目录 | 说明 |
| --- | --- |
| `dsh-yanxue-launcher/` | DSH 插件本体：侧边栏入口 + iframe 工作台面板 + 嵌入代理 + 服务生命周期托管。**安装使用详见其 [README](dsh-yanxue-launcher/README.md)** |

## 核心设计：嵌入代理（内嵌登录死循环的根治）

研学Agent 会话 Cookie 是 `SameSite=Lax`，而 Next.js 框架层会把回环 IP 强制归一化为 `localhost`（`NextURL` 内部行为，应用层无法绕过）。两者叠加使 iframe 直连应用时必然「登录成功却被弹回登录页」。

插件宿主半侧在回环地址启动一个反代（默认 `:3100`）：iframe 主机名始终跟随顶层页面（same-site 天然成立），代理把框架重定向改写回浏览器当前主机名、对齐 Origin/Host 校验头、透传 HMR WebSocket。**无论用 localhost 还是 127.0.0.1、web 还是桌面端访问 DSH，内嵌登录都能保持**。代理仅绑定回环，不暴露局域网。

## 快速开始

> 前置：研学Agent 应用本体（Next.js 项目）位于本工作区同级目录 `../研学Agent`（默认相对路径；不一致时在插件 config 中设 `appDir`）。

**桌面应用（推荐）**：在 DeepSeek Harness 桌面应用任意会话中发送：

```
请使用 plugin_manager 工具的 install_bundle 安装一个本地插件，target 填 <本仓库>/dsh-yanxue-launcher 的绝对路径
```

安装后立即生效、跨重启保留：侧边栏出现「研学Agent」入口，点击即用——服务未运行时插件自动拉起（冷启动编译 20–40 秒，就绪自动切入）。

**web profile**：CLI 安装与启动命令见 [dsh-yanxue-launcher/README.md](dsh-yanxue-launcher/README.md)。

## 验证状态（2026-12-12，DSH 0.2.2-rc.5）

- web profile 端到端通过：侧边栏入口、状态栏、iframe 内嵌工作台
- 代理链路 curl 五连测通过：双主机名重定向改写 / 登录 POST / 会话保持 / 已认证跳转
- 真实浏览器在 iframe（127.0.0.1 宇宙）内登录成功并渲染完整工作台

## 路线说明

研学Agent 的核心价值在于定制的六步液态玻璃工作流 UI、PPTX 外科编辑器与 WorkBuddy 同步——重写为 DSH 原生 agent 工具链等于推倒重建。嵌入式路线以极低成本保留 100% 功能；后续如需 DSH 会话直接调用研学能力（天气/预算/生成），在此插件上叠加工具桥接层即可。

# dsh-yanxue-launcher

把「研学Agent」装进 DeepSeek Harness：侧边栏一键进入完整研学方案工作台，插件自动托管本地 Next.js 服务的启停。

## 这是什么

研学Agent 是一个独立的 Next.js 14 全栈应用（六步研学方案工作流：需求 → 方案框架 → 资源预算 → 竞标方案 → 研学手册 → 审核交付）。本插件采用**嵌入式启动器**路线，不重写任何业务代码：

```
┌─ DeepSeek Harness ─────────────────────────┐
│  侧边栏入口（sidebar.panellist）            │
│       │ 点击                                │
│       ▼                                     │
│  主面板（main keyed slot）                  │
│  ┌───────────────────────────────────────┐  │
│  │ 状态栏：●在线/重连/在浏览器打开         │  │
│  │ iframe ── :3100 嵌入代理 ──> :3000 ──  │  │
│  │ （研学Agent 完整 UI，100% 功能保留）   │  │
│  └───────────────────────────────────────┘  │
│                                             │
│  宿主半侧（Node）：嵌入代理 + 健康检查      │
│  npm run dev → 退出时终止进程组              │
└─────────────────────────────────────────────┘
```

- **宿主半侧**（`index.js`，Cordis 插件）：启动时探测 `http://127.0.0.1:3000`，不可达则在研学Agent项目目录自动执行 `npm run dev`；插件卸载时终止由它拉起的进程组。你已手动运行的 dev server 会被直接复用，不会被重复拉起、也不会被误杀。
- **浏览器半侧**（`client.js`）：注册侧边栏入口与主面板，冷启动期间显示启动进度，服务就绪自动切入 iframe。

## 安装

> 已在本机 web profile 完成端到端验证（DSH 0.2.2-rc.5）：侧边栏入口、主面板、iframe 内嵌登录页全部正常。

### 方式一：桌面应用内安装（推荐，desktop profile）

`desktop` profile 由 Electron 应用排他管理，CLI 无法写入，需在应用内安装：打开 DeepSeek Harness 桌面应用，在任意会话中让 agent 调用 `plugin_manager` 工具的 `install_bundle`，`target` 传本目录绝对路径：

```
/Users/zhangjiayi/Desktop/反重力项目/研学Agent综合/dsh-yanxue-launcher
```

安装后立即生效并跨重启保留。

### 方式二：CLI 装入 web profile

`dsh` CLI 不在 PATH 上，且需要 pnpm，可用应用内置运行时（把两条路径拼成一行命令）：

```bash
# 0. 一次性准备 pnpm shim（利用应用内置 pnpm 11.28.5）
mkdir -p /tmp/dsh-pnpm-shim && printf '#!/bin/sh\nexec node "/Applications/DeepSeek Harness.app/Contents/Resources/runtime/primary-runtime/dependencies/pnpm/bin/pnpm.cjs" "$@"\n' > /tmp/dsh-pnpm-shim/pnpm && chmod +x /tmp/dsh-pnpm-shim/pnpm

# 1. 安装（link 模式：插件目录原地改动即生效，适合开发）
PATH="/tmp/dsh-pnpm-shim:$PATH" node "/Applications/DeepSeek Harness.app/Contents/Resources/app/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js" \
  plugin --profile web add "link:/Users/zhangjiayi/Desktop/反重力项目/研学Agent综合/dsh-yanxue-launcher"

# 2. 启动 web profile（自动打开浏览器，地址 http://127.0.0.1:3080）
PATH="/tmp/dsh-pnpm-shim:$PATH" node "/Applications/DeepSeek Harness.app/Contents/Resources/app/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js" web
```

## 配置

全部可选，在 profile 的用户 patch 层覆盖（研学Agent综合/dsh-yanxue-launcher/cordis.patch.yml 已带默认值）：

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `appDir` | `../../研学Agent`（相对插件目录） | 研学Agent Next.js 项目路径。只要插件与应用都保持在「反重力项目」目录下，零配置可用 |
| `port` | `3000` | 服务端口 |
| `host` | `127.0.0.1` | 监听/探测地址 |
| `proxyPort` | `3100` | 嵌入代理端口，仅绑定回环地址（127.0.0.1 与 ::1） |
| `autostart` | `true` | 服务不可达时是否自动 `npm run dev`；关闭后仅做入口跳转 |

浏览器半侧的 iframe 地址自动跟随 DSH 页面主机名 + `proxyPort`（默认 3100）。若你改了 `proxyPort`，在 DSH 页面控制台执行一次即可对齐：

```js
localStorage.setItem('dsh-yanxue.url', 'http://localhost:<proxyPort>')
```

## 嵌入代理（登录死循环的终极解法）

**问题链**：研学Agent 会话 Cookie 是 `SameSite=Lax`——跨站 iframe 内浏览器拒绝发送；而 Next.js 框架层会把回环 IP 强制归一化为 `localhost`（`NextURL` 内部正则，middleware 重定向全经过它，应用层无法绕过）。两者叠加使 iframe 直连应用时，无论用哪个主机名都会陷入「登录成功却被弹回登录页」的死循环。

**解法**：宿主半侧在 `127.0.0.1` 与 `[::1]` 上启动一个仅回环的反代（默认 `:3100`），iframe 一律经代理访问应用：

```
iframe ──> <顶层主机名>:3100（嵌入代理）
              │  ① Location 重写：Next 归一化到 localhost 的重定向，改写回浏览器当前主机名
              │  ② Origin/Host 统一改写为 localhost:3000，登录接口 same-origin 校验通过
              │  ③ WebSocket 隧道：Next dev HMR 热更新照常工作
              ▼
         127.0.0.1:3000（研学Agent dev server）
```

iframe 主机名始终跟随顶层页面（client.js 按 `window.location.hostname` 拼接）——主机名相同即 same-site（端口无关），因此**无论用 localhost 还是 127.0.0.1 访问 DSH、web 还是桌面端，内嵌登录都能保持**。代理离线或应用未启动时返回自动刷新的启动页。代理仅绑定回环地址，不暴露局域网。

## 使用注意

- **登录**：面板内首次使用需在 iframe 中登录研学Agent（与你平时浏览器访问一致），会话 Cookie 随 DSH 持久化；嵌入代理保证任意主机名下登录态不丢失。
- **不要重复占用端口**：若终端里已有 `npm run dev` 在跑，插件直接复用；两边同时改代码时 Next dev 热更新照常生效。
- **构建纪律**：研学Agent项目规则仍然适用——dev server 运行期间不要执行 `npm run build`（`.next` 缓存混杂会导致 chunk 404）。
- **故障排查**：面板显示「未连接」时，先看状态栏端口是否正确，再按提示手动 `cd 研学Agent && npm run dev` 后点「重新连接」。

## 文件清单

```
dsh-yanxue-launcher/
├── package.json        # dsh.bundle + dsh.client 清单
├── cordis.patch.yml    # bundle 挂载层（id 与包名一致）
├── index.js            # 宿主半侧：服务健康检查/拉起/清理
├── client.js           # 浏览器半侧：slots 注册 + iframe 面板
├── icon.svg            # 插件图标
└── README.md
```

## 路线说明（为什么不是原生重写）

研学Agent 的核心价值在于其定制的六步液态玻璃工作流 UI、PPTX 外科编辑器、WorkBuddy 同步等深度耦合 Next.js 的能力。将其重写为 DSH 原生 agent 工具链等于推倒重建且丧失全部 UI 价值；嵌入式路线以极低成本保留 100% 功能，同时获得 DSH 统一入口的便利。后续如需让 DSH 会话直接调用研学能力（天气/预算/PPT 生成），可在此插件基础上增加工具桥接层。

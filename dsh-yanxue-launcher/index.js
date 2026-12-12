// ============================================================================
// dsh-yanxue-launcher —— 宿主半侧（Cordis 插件）
//
// 职责：
//   1. 启动时健康检查研学Agent Next.js 服务（默认 http://127.0.0.1:3000）
//   2. 服务不可达且 autostart 开启时，在 appDir 内 spawn `npm run dev`
//   3. 插件卸载/宿主退出时终止由本插件拉起的进程组（外部已运行的服务不动）
//
// 浏览器半侧（client.js）独立做可达性探测并渲染 iframe，
// 两侧通过「服务是否可达」这一事实天然同步，无需额外 RPC。
// ============================================================================

import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const name = 'dsh-yanxue-launcher'
export const inject = []

const LOG = '[yanxue-launcher]'

function pluginDir() {
  return path.dirname(fileURLToPath(import.meta.url))
}

function expandHome(p) {
  if (!p) return p
  if (p === '~') return os.homedir()
  if (p.startsWith('~/')) return path.join(os.homedir(), p.slice(2))
  return p
}

/** 默认应用目录：插件位于 <反重力项目>/研学Agent综合/dsh-yanxue-launcher，应用是其同级 研学Agent */
function resolveAppDir(config) {
  if (config?.appDir) return path.resolve(expandHome(config.appDir))
  return path.resolve(pluginDir(), '..', '..', '研学Agent')
}

function log(...args) {
  console.log(LOG, ...args)
}

function logError(...args) {
  console.error(LOG, ...args)
}

/** 任意 HTTP 响应（含 307/404/401）都视为服务在线；连接拒绝/超时视为离线 */
function probeOnce({ host, port, timeoutMs = 2500 }) {
  return new Promise((resolve) => {
    const req = http.get({ host, port, path: '/', timeout: timeoutMs }, (res) => {
      res.resume()
      resolve(true)
    })
    req.on('timeout', () => {
      req.destroy()
      resolve(false)
    })
    req.on('error', () => resolve(false))
  })
}

/** Electron/打包宿主 PATH 可能极简，补齐常见 node 安装位置 */
function enrichedEnv() {
  const extra = ['/usr/local/bin', '/opt/homebrew/bin', '/usr/local/opt/node/bin']
  const home = os.homedir()
  if (home) {
    extra.push(path.join(home, '.volta', 'bin'))
    extra.push(path.join(home, '.nvm', 'current', 'bin'))
    extra.push(path.join(home, 'Library', 'pnpm'))
  }
  const current = process.env.PATH || ''
  const parts = current.split(path.delimiter).filter(Boolean)
  const merged = [...parts]
  for (const dir of extra) {
    if (!merged.includes(dir) && existsSync(dir)) merged.push(dir)
  }
  return { ...process.env, PATH: merged.join(path.delimiter) }
}

// ---------------------------------------------------------------------------
// 反向代理层（解决内嵌登录死循环的关键）
//
// 背景：Next.js 的 NextURL 会把回环 IP 强制归一化为 localhost，middleware 重定向
// 因此永远跳出当前主机名宇宙；而 SameSite=Lax 会话 Cookie 要求 iframe 与顶层页面
// same-site（同主机名）。两者叠加使「iframe 直连应用」在任何主机名下都无法同时
// 满足「重定向不跳走」与「Cookie 同站」。
//
// 解法：iframe 不直连应用，而是经本代理——浏览器地址与顶层页面始终同主机名
// （客户端按 window.location.hostname 拼接），代理把 Next 重定向 Location 里的
// 主机名改写回浏览器所用主机名，链路全程不跨主机名，任何访问方式下均 same-site。
// 同时把 Origin/Referer/Host 统一改写为 localhost:3000，对齐 Next 的归一化主机名，
// 保证登录接口的 same-origin 校验通过。代理仅绑定回环地址，不暴露局域网。
// ---------------------------------------------------------------------------

/** 请求头改写：Host/Origin/Referer 统一指向上游归一化主机名 */
function rewriteRequestHeaders(req, upstreamAuthority) {
  const headers = {}
  for (const [key, value] of Object.entries(req.headers)) {
    if (value === undefined) continue
    headers[key] = value
  }
  headers.host = upstreamAuthority
  for (const key of ['origin', 'referer']) {
    const raw = headers[key]
    if (typeof raw !== 'string') continue
    try {
      const u = new URL(raw)
      u.host = upstreamAuthority
      headers[key] = key === 'origin' ? u.origin : u.toString()
    } catch { /* 非法值原样透传 */ }
  }
  return headers
}

/** 响应 Location 改写：把指向上游的重定向拽回浏览器当前主机名宇宙 */
function rewriteLocation(location, browserAuthority, upstreamPort) {
  if (typeof location !== 'string') return location
  try {
    const u = new URL(location)
    const loopback = u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]'
    if (loopback && Number(u.port || 80) === upstreamPort) {
      const proto = u.protocol
      return `${proto}//${browserAuthority}${u.pathname}${u.search}${u.hash}`
    }
    return location
  } catch {
    return location // 相对路径 Location 天然安全，原样透传
  }
}

const STARTING_PAGE = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta http-equiv="refresh" content="4"><title>研学Agent 正在启动…</title>
<style>body{margin:0;height:100vh;display:grid;place-items:center;background:#F5F4F0;
font-family:-apple-system,'PingFang SC',sans-serif;color:#4A4944}
.c{text-align:center}.spin{width:26px;height:26px;border-radius:50%;margin:0 auto 14px;
border:3px solid rgba(46,107,230,.18);border-top-color:#2E6BE6;animation:s .9s linear infinite}
@keyframes s{to{transform:rotate(360deg)}}p{font-size:13px;color:#8A887F}</style></head>
<body><div class="c"><div class="spin"></div><div>研学Agent 服务正在启动，稍候自动接入…</div>
<p>若长时间停留在此页，请在插件面板点击「重新连接」</p></div></body></html>`

function startingPage(res) {
  res.writeHead(503, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
  res.end(STARTING_PAGE)
}

/** 创建共享 handler 的代理服务器对（IPv4 + IPv6 回环） */
function startProxy({ targetHost, targetPort, proxyPort }) {
  const upstreamAuthority = `localhost:${targetPort}`

  function handler(req, res) {
    const upstream = http.request({
      host: targetHost,
      port: targetPort,
      path: req.url,
      method: req.method,
      headers: rewriteRequestHeaders(req, upstreamAuthority),
      timeout: 15000,
    }, (upRes) => {
      const headers = { ...upRes.headers }
      if (headers.location) {
        const browserAuthority = req.headers.host || `localhost:${proxyPort}`
        headers.location = rewriteLocation(headers.location, browserAuthority, targetPort)
      }
      res.writeHead(upRes.statusCode || 502, headers)
      upRes.pipe(res)
    })
    upstream.on('timeout', () => upstream.destroy(new Error('upstream timeout')))
    upstream.on('error', () => {
      if (!res.headersSent) startingPage(res)
      else try { res.end() } catch { /* ignore */ }
    })
    req.pipe(upstream)
  }

  function upgradeHandler(req, socket, head) {
    const upstream = net.connect(targetPort, targetHost, () => {
      const headers = rewriteRequestHeaders(req, upstreamAuthority)
      const lines = [`${req.method} ${req.url} HTTP/${req.httpVersion}`]
      for (const [key, value] of Object.entries(headers)) {
        if (Array.isArray(value)) for (const v of value) lines.push(`${key}: ${v}`)
        else lines.push(`${key}: ${value}`)
      }
      upstream.write(lines.join('\r\n') + '\r\n\r\n')
      if (head && head.length) upstream.write(head)
      upstream.pipe(socket)
      socket.pipe(upstream)
    })
    upstream.on('error', () => socket.destroy())
    socket.on('error', () => upstream.destroy())
  }

  const servers = []
  for (const bindHost of ['127.0.0.1', '::1']) {
    const server = http.createServer(handler)
    server.on('upgrade', upgradeHandler)
    server.on('error', (err) => {
      if (err?.code !== 'EADDRNOTAVAIL' && err?.code !== 'EAFNOSUPPORT') {
        logError(`代理监听失败（${bindHost}:${proxyPort}）：`, err.message)
      }
    })
    try {
      server.listen(proxyPort, bindHost, () => {
        log(`嵌入代理就绪：http://${bindHost === '::1' ? '[::1]' : bindHost}:${proxyPort} → ${targetHost}:${targetPort}`)
      })
    } catch { /* 单栈环境忽略 */ }
    servers.push(server)
  }
  return servers
}

export function apply(ctx, config) {
  const port = Number(config?.port) > 0 ? Number(config.port) : 3000
  const host = typeof config?.host === 'string' && config.host ? config.host : '127.0.0.1'
  const autostart = config?.autostart !== false
  const proxyPort = Number(config?.proxyPort) > 0 ? Number(config.proxyPort) : 3100
  const appDir = resolveAppDir(config)

  // 代理层独立生命周期：不管应用是否在线都常驻，应用离线时返回自动刷新启动页
  ctx.effect(() => {
    const servers = startProxy({ targetHost: host, targetPort: port, proxyPort })
    return () => {
      for (const server of servers) {
        try { server.close() } catch { /* ignore */ }
      }
    }
  }, 'yanxue-launcher: embedding proxy')

  ctx.effect(() => {
    let disposed = false
    let child = null
    let timer = null
    let starting = false

    const state = {
      managed: false, // 是否由本插件拉起
      up: false,
    }

    let lastLoggedUp = null

    async function ensureRunning() {
      if (disposed) return
      const up = await probeOnce({ host, port })
      state.up = up
      if (up) {
        // 仅在状态跃迁时记录，避免 30s 巡检日志刷屏
        if (lastLoggedUp !== true) {
          log(state.managed
            ? `研学Agent服务已就绪（本插件拉起），接入 http://${host}:${port}`
            : `研学Agent服务已在线（外部进程），直接接入 http://${host}:${port}`)
        }
        lastLoggedUp = true
        return
      }
      lastLoggedUp = false
      if (!autostart) {
        log(`研学Agent服务未在线且 autostart 已关闭，等待用户手动启动（cd ${appDir} && npm run dev）`)
        return
      }
      if (starting) return
      if (!existsSync(path.join(appDir, 'package.json'))) {
        logError(`未找到研学Agent项目目录：${appDir}，请在插件 config 中设置 appDir`)
        return
      }
      starting = true
      log(`正在启动研学Agent服务：cd ${appDir} && npm run dev -- -p ${port} -H ${host}`)
      try {
        child = spawn('npm', ['run', 'dev', '--', '-p', String(port), '-H', host], {
          cwd: appDir,
          env: enrichedEnv(),
          detached: true, // 独立进程组，便于整体终止 npm→next 子孙进程
          stdio: ['ignore', 'pipe', 'pipe'],
        })
        state.managed = true
        child.stdout?.on('data', (chunk) => {
          const line = String(chunk).trim()
          if (line) log('[dev]', line.slice(0, 400))
        })
        child.stderr?.on('data', (chunk) => {
          const line = String(chunk).trim()
          if (line) logError('[dev]', line.slice(0, 400))
        })
        child.on('error', (err) => {
          logError('spawn 失败：', err.message)
          starting = false
          child = null
        })
        child.on('exit', (code) => {
          if (!disposed) logError(`研学Agent dev 进程退出（code=${code}），将在 5s 后重试拉起`)
          child = null
          starting = false
          state.managed = false
          if (!disposed) timer = setTimeout(ensureRunning, 5000)
        })
      } catch (err) {
        logError('启动失败：', err?.message || err)
        starting = false
      }
    }

    function killChild() {
      if (!child) return
      try {
        // detached 子进程自成进程组，负 pid 终止整组（npm 及其 next-server 子孙）
        process.kill(-child.pid, 'SIGTERM')
        log('已终止由本插件拉起的研学Agent dev 进程组')
      } catch {
        try { child.kill('SIGTERM') } catch { /* 已退出 */ }
      }
      child = null
    }

    // 首检稍延迟，避开宿主启动高峰期；之后低频巡检保证崩溃自愈
    timer = setTimeout(ensureRunning, 1500)
    const interval = setInterval(() => {
      if (!child && !starting) void ensureRunning()
    }, 30000)

    return () => {
      disposed = true
      if (timer) clearTimeout(timer)
      clearInterval(interval)
      killChild()
    }
  }, 'yanxue-launcher: dev server lifecycle')
}

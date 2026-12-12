// ============================================================================
// dsh-yanxue-launcher —— 浏览器半侧
//
// 注册两个 slot 条目：
//   1. main（keyed）—— 研学Agent工作台面板：全尺寸 iframe 内嵌 Next.js 应用，
//      顶部一条 36px 状态栏（在线状态 / 重连 / 外部浏览器打开）
//   2. sidebar.panellist —— 侧边栏入口图标，id 与 main key 一致即完成联动
//
// 可达性探测：fetch(mode: no-cors) —— 服务在线时 promise 兑现（opaque），
// 离线时拒绝。探测与宿主半侧的自动拉起天然互补：dev server 冷启动期间
// 面板显示「正在启动」，一旦可达自动切入 iframe。
// ============================================================================

window.__ModuleLoader__.load({
  id: "dsh-yanxue-launcher",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

    const react = require("react");
    const h = react.createElement;
    const { useEffect, useRef, useState } = react;

    const PANEL_ID = "yanxue-agent";
    const LABEL = "研学Agent";

    // iframe 不直连应用，而是走宿主半侧的嵌入代理（默认端口 3100）：
    // 代理把 Next.js 归一化到 localhost 的重定向改写回浏览器当前主机名，
    // 并统一 Origin/Host，彻底解决 SameSite=Lax Cookie 跨站拦截导致的登录死循环。
    // iframe 主机名始终跟随顶层页面主机名 —— 同主机名即 same-site（端口无关），
    // 因此无论用 localhost 还是 127.0.0.1 访问 DSH，内嵌登录都能保持。
    function appUrl() {
      try {
        const override = window.localStorage.getItem("dsh-yanxue.url");
        if (override) return override.replace(/\/+$/, "");
      } catch { /* ignore */ }
      return `${window.location.protocol}//${window.location.hostname}:3100`;
    }

    // 「在浏览器打开」走应用直连地址（localhost:3000），作为内嵌链路的兜底
    function directAppUrl() {
      try {
        const override = window.localStorage.getItem("dsh-yanxue.direct-url");
        if (override) return override.replace(/\/+$/, "");
      } catch { /* ignore */ }
      return "http://localhost:3000";
    }

    async function probeServer(url) {
      try {
        await fetch(url, { mode: "no-cors", cache: "no-store", credentials: "omit" });
        return true;
      } catch {
        return false;
      }
    }

    const css = {
      root: { display: "flex", flexDirection: "column", width: "100%", height: "100%", minHeight: 0, background: "#F5F4F0" },
      bar: {
        flex: "0 0 36px", display: "flex", alignItems: "center", gap: 8, padding: "0 12px",
        background: "rgba(255,255,255,0.72)", backdropFilter: "blur(12px)",
        borderBottom: "1px solid rgba(0,0,0,0.06)", fontSize: 12, color: "#4A4944",
        fontFamily: "-apple-system, 'PingFang SC', sans-serif", userSelect: "none",
      },
      dot: (color) => ({ width: 8, height: 8, borderRadius: 4, background: color, flex: "0 0 auto" }),
      title: { fontWeight: 650, marginRight: 2 },
      muted: { color: "#8A887F", fontSize: 11 },
      spacer: { flex: 1 },
      btn: {
        border: "1px solid rgba(0,0,0,0.1)", background: "#fff", borderRadius: 7, padding: "3px 10px",
        fontSize: 11.5, color: "#33322E", cursor: "pointer", lineHeight: "16px",
      },
      frame: { flex: 1, width: "100%", border: 0, display: "block", background: "#fff" },
      center: {
        flex: 1, display: "grid", placeItems: "center", padding: 24,
        fontFamily: "-apple-system, 'PingFang SC', sans-serif",
      },
      card: {
        maxWidth: 420, width: "100%", background: "rgba(255,255,255,0.86)", border: "1px solid rgba(0,0,0,0.07)",
        borderRadius: 16, padding: "26px 28px", boxShadow: "0 12px 40px rgba(30,30,60,0.08)", textAlign: "center",
      },
      cardTitle: { fontSize: 16, fontWeight: 700, color: "#2E2D28", marginBottom: 8 },
      cardText: { fontSize: 12.5, color: "#6B6960", lineHeight: 1.8, marginBottom: 16, textAlign: "left" },
      code: {
        fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", fontSize: 11.5,
        background: "rgba(0,0,0,0.05)", borderRadius: 5, padding: "1px 5px",
      },
      row: { display: "flex", gap: 10, justifyContent: "center" },
      primary: {
        border: 0, background: "#2E6BE6", color: "#fff", borderRadius: 8, padding: "7px 18px",
        fontSize: 12.5, cursor: "pointer", fontWeight: 600,
      },
      ghost: {
        border: "1px solid rgba(0,0,0,0.12)", background: "#fff", color: "#33322E", borderRadius: 8,
        padding: "7px 18px", fontSize: 12.5, cursor: "pointer",
      },
      spinner: {
        width: 26, height: 26, borderRadius: "50%", border: "3px solid rgba(46,107,230,0.18)",
        borderTopColor: "#2E6BE6", margin: "0 auto 12px", animation: "dshYanxueSpin 0.9s linear infinite",
      },
    };

    // 一次性注入 keyframes（spinner）
    let styleInjected = false;
    function ensureStyle() {
      if (styleInjected || typeof document === "undefined") return;
      styleInjected = true;
      const el = document.createElement("style");
      el.textContent = "@keyframes dshYanxueSpin{to{transform:rotate(360deg)}}";
      document.head.appendChild(el);
    }

    function StatusBar({ status, onRetry }) {
      const url = appUrl();
      const dotColor = status === "ready" ? "#34C759" : status === "starting" ? "#FF9F0A" : "#C7C6C1";
      const text = status === "ready" ? "服务在线" : status === "starting" ? "正在启动本地服务…" : "服务未连接";
      return h("div", { style: css.bar },
        h("span", { style: css.dot(dotColor) }),
        h("span", { style: css.title }, LABEL),
        h("span", { style: css.muted }, `${text} · ${url.replace(/^https?:\/\//, "")}`),
        h("span", { style: css.spacer }),
        h("button", { type: "button", style: css.btn, onClick: onRetry }, "重新连接"),
        h("button", {
          type: "button", style: css.btn,
          onClick: () => window.open(directAppUrl(), "_blank"),
        }, "在浏览器打开"));
    }

    function YanxuePage() {
      ensureStyle();
      const [status, setStatus] = useState("probing"); // probing | starting | ready | unreachable
      const [epoch, setEpoch] = useState(0);
      const aliveRef = useRef(true);
      const url = appUrl();

      useEffect(() => {
        aliveRef.current = true;
        let timer = null;
        let cancelled = false;

        async function probe(round) {
          const up = await probeServer(url);
          if (cancelled) return;
          if (up) {
            setStatus("ready");
            return;
          }
          // 头 ~90s 视为 dev server 冷启动窗口（宿主半侧正在拉起），之后判定未连接但继续低频重试
          setStatus(round < 30 ? "starting" : "unreachable");
          timer = setTimeout(() => probe(round + 1), round < 30 ? 3000 : 10000);
        }

        probe(0);
        return () => {
          cancelled = true;
          aliveRef.current = false;
          if (timer) clearTimeout(timer);
        };
      }, [epoch, url]);

      const retry = () => {
        setStatus("probing");
        setEpoch((e) => e + 1);
      };

      let body;
      if (status === "ready") {
        // key 带 epoch：手动重连时强制 iframe 重新挂载，拿到全新会话上下文
        body = h("iframe", {
          key: `${url}#${epoch}`,
          src: url,
          style: css.frame,
          allow: "clipboard-read; clipboard-write; fullscreen",
        });
      } else {
        const starting = status === "starting" || status === "probing";
        body = h("div", { style: css.center },
          h("div", { style: css.card },
            starting ? h("div", { style: css.spinner }) : null,
            h("div", { style: css.cardTitle }, starting ? "正在启动研学Agent…" : "未能连接研学Agent服务"),
            h("div", { style: css.cardText },
              starting
                ? "插件正在后台拉起本地 Next.js 服务（首次冷启动可能需要 20–40 秒编译）。服务就绪后本面板会自动切入完整工作台，无需手动操作。"
                : h("span", null,
                    "自动拉起未完成。你可以手动启动：在终端执行 ",
                    h("code", { style: css.code }, "cd 研学Agent && npm run dev"),
                    "，然后点击「重新连接」；也可以检查插件 config 中的 appDir / port 是否与实际项目一致。")),
            h("div", { style: css.row },
              h("button", { type: "button", style: css.primary, onClick: retry }, starting ? "立即检测" : "重新连接"),
              h("button", { type: "button", style: css.ghost, onClick: () => window.open(directAppUrl(), "_blank") }, "在浏览器打开"))));
      }

      return h("div", { style: css.root },
        h(StatusBar, { status, onRetry: retry }),
        body);
    }

    function YanxueIcon({ size }) {
      const edge = size || 20;
      return h("svg", {
        width: edge, height: edge, viewBox: "0 0 64 64", fill: "none",
        style: { display: "block", borderRadius: edge * 0.22, overflow: "hidden" },
      },
        h("rect", { x: 2, y: 2, width: 60, height: 60, rx: 14, fill: "#2E6BE6" }),
        h("path", { d: "M32 14 L54 24 L32 34 L10 24 Z", fill: "#FFFFFF" }),
        h("path", { d: "M20 29 v8 c0 4 5.4 7 12 7 s12 -3 12 -7 v-8 l-12 6 z", fill: "#AEC6F8" }),
        h("rect", { x: 50.5, y: 24, width: 2.6, height: 12, rx: 1.3, fill: "#FFD66B" }),
        h("circle", { cx: 51.8, cy: 39, r: 2.6, fill: "#FFD66B" }),
        h("path", { d: "M24 50 q8 -6 16 0", stroke: "#FFD66B", strokeWidth: 3, strokeLinecap: "round" }),
        h("circle", { cx: 24, cy: 50, r: 2.4, fill: "#FFFFFF" }),
        h("circle", { cx: 40, cy: 50, r: 2.4, fill: "#FFFFFF" }));
    }

    function apply(ctx) {
      // inject(slot, cb)：待 slot 属主声明后才执行注册；插件卸载时自动清理
      ctx.slots.inject("main", () => ctx.slots.register({
        name: "main",
        key: PANEL_ID,
        order: 10,
      }, YanxuePage));

      ctx.slots.inject("sidebar.panellist", () => ctx.slots.register({
        name: "sidebar.panellist",
        id: PANEL_ID,
        order: 20,
        label: () => LABEL,
      }, YanxueIcon));
    }

    exports.name = "dsh-yanxue-launcher";
    exports.inject = ["slots"];
    exports.apply = apply;
    return module.exports;
  }
});

import { Hono } from "hono";
import { portalScript } from "./portal-client.ts";
import type { ConsoleEnv } from "./routes/shared.ts";

const styles = `
:root{color-scheme:light;font-family:system-ui,-apple-system,"PingFang SC",sans-serif;color:#1d2939;background:#f5f7fa;font-size:15px}
*{box-sizing:border-box}body{margin:0}header{background:#173247;color:white;border-bottom:3px solid #4dbba6}
.frame{max-width:1120px;margin:auto;padding:24px}header .frame{display:flex;align-items:center;justify-content:space-between;gap:18px}
h1{font-size:1.3rem;margin:0}h2{font-size:1.15rem;margin:0 0 16px}h3{font-size:1rem;margin:16px 0 10px}
p{line-height:1.55}main.frame{padding-top:24px}.layout{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,320px),1fr));gap:16px}
section{padding:20px;border:1px solid #d7e0e8;border-radius:12px;background:#fff;margin:0 0 16px}
.narrow{max-width:460px;margin:24px auto}.muted{color:#526476;font-size:.92rem}.toolbar{display:flex;gap:10px;align-items:center;flex-wrap:wrap}
form{display:grid;gap:12px;margin:0 0 12px}label{display:grid;gap:5px;font-weight:600}input,select,textarea,button{font:inherit}
input,select,textarea{width:100%;min-height:40px;padding:8px 10px;background:#fff;border:1px solid #9eaebb;border-radius:7px;color:#1d2939}
input[type=checkbox]{width:1rem;min-height:1rem}select:focus,input:focus,textarea:focus,button:focus-visible{outline:3px solid #73b8e0;outline-offset:2px}
button{background:#146b62;color:#fff;border:1px solid transparent;border-radius:7px;padding:9px 13px;cursor:pointer;font-weight:600}
button.secondary{background:#fff;color:#234357;border-color:#a5b5c1}button:disabled{opacity:.55;cursor:default}
.rows{display:grid;gap:8px}.row{border:1px solid #e0e7ed;border-radius:8px;padding:10px 12px;overflow-wrap:anywhere}
.row p{margin:4px 0 0}#message:empty{display:none}#message{display:block;padding:10px 12px;border-radius:7px;margin:0 0 16px;background:#e3f4ed;color:#155348}
#message[data-error=true]{background:#fff0ee;color:#8c2d25}.secret{white-space:pre-wrap;overflow-wrap:anywhere;background:#edf4f9;padding:12px}
dl{display:grid;grid-template-columns:1fr auto;gap:6px 14px;margin:0}dd{margin:0;font-variant-numeric:tabular-nums;font-weight:650}
@media(max-width:600px){.frame{padding:16px}section{padding:15px}header .frame{align-items:flex-start}}
`;

function html(mode: "client" | "admin") {
  const title = mode === "client" ? "网关工作区" : "企业管理";
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<link rel="stylesheet" href="/portal.css">
<script src="/portal.js" defer></script>
</head>
<body data-mode="${mode}">
<header><div class="frame"><h1>${title}</h1><div id="controls" class="toolbar"></div></div></header>
<main class="frame"><p id="message" role="status" aria-live="polite"></p><div id="content"></div></main>
</body>
</html>`;
}

export function attachConsolePortal(app: Hono<ConsoleEnv>, mode: "client" | "admin") {
  const security = {
    "content-security-policy":
      "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff",
    "cache-control": "no-store",
  };
  const page = () =>
    new Response(html(mode), {
      headers: { ...security, "content-type": "text/html; charset=utf-8" },
    });
  app.get("/", page);
  if (mode === "client") {
    app.get("/activate", page);
    app.get("/join", page);
  }
  app.get(
    "/portal.css",
    () =>
      new Response(styles, {
        headers: { ...security, "content-type": "text/css; charset=utf-8" },
      }),
  );
  app.get(
    "/portal.js",
    () =>
      new Response(portalScript, {
        headers: { ...security, "content-type": "text/javascript; charset=utf-8" },
      }),
  );
}

const escape = (s: string): string => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

/** The share link opens this page: it hands the invite to the launcher (custom links are not clickable in most messengers). */
export function joinPage(code: string, launcherUrl: string): string {
  return `<!doctype html>
<html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Сервер друга · MC World</title>
<style>
body{margin:0;min-height:100vh;display:grid;place-items:center;background:#191b1f;color:#eceef2;font:16px/1.5 system-ui,sans-serif}
main{text-align:center;padding:32px}
.code{font:700 34px/1.2 ui-monospace,monospace;letter-spacing:.08em;margin:12px 0 24px}
a{display:inline-block;background:#5fbf4a;color:#10130f;text-decoration:none;font-weight:700;padding:12px 22px;border-radius:6px}
</style></head>
<body><main>
<h1>Сервер друга</h1>
<div class="code">${escape(code)}</div>
<a href="${escape(launcherUrl)}">Открыть в MC World Launcher</a>
</main></body></html>`
}

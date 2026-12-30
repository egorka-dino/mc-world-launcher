import { joinLauncherUrl } from '../../src/shared/joinLinks'
import type { JoinLink } from '../../src/shared/joinLinks'
import { formatInviteCode } from '../../src/shared/p2pProtocol'

const escape = (s: string): string => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
const DOWNLOAD = 'https://mc-world.egorka.fun/launcher'

const page = (o: { title: string; shown?: string; note?: string; description: string; url: string; script?: string }): string => `<!doctype html>
<html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escape(o.title)} · MC World</title>
<meta property="og:title" content="${escape(o.title)}"><meta property="og:site_name" content="MC World"><meta property="og:description" content="${escape(o.description)}">
<style>
body{margin:0;min-height:100vh;display:grid;place-items:center;background:#191b1f;color:#eceef2;font:16px/1.5 system-ui,sans-serif}
main{text-align:center;padding:32px;max-width:480px}
.code{font:700 34px/1.2 ui-monospace,monospace;letter-spacing:.08em;margin:12px 0 24px}
.address{font:700 22px/1.3 ui-monospace,monospace;margin:12px 0 24px;overflow-wrap:anywhere}
.open{display:inline-block;background:#5fbf4a;color:#10130f;text-decoration:none;font-weight:700;padding:12px 22px;border-radius:6px}
.note{color:#b4bac6;margin:24px 0 0}.note a{color:#8fdc7d}
a:focus-visible{outline:3px solid #eceef2;outline-offset:3px}
</style></head>
<body><main>
<h1>${escape(o.title)}</h1>
${o.shown ?? ''}<a class="open" href="${escape(o.url)}">Открыть в MC World Launcher</a>
${o.note ?? ''}</main>${o.script ?? ''}</body></html>`

/** The plain invitation: it hands the code to the launcher (custom links are not clickable in most messengers), which adds the server. */
export const invitePage = (code: string): string => page({
  title: 'Сервер друга', shown: `<div class="code">${escape(formatInviteCode(code))}</div>\n`, description: 'Открой ссылку, и сервер появится в MC World Launcher.',
  url: `mcworld-launcher://friends/join?code=${code}`,
})

/**
 * Opens the launcher by itself when the person has followed the link: once and on screen, not when the browser restores its tabs, reloads the
 * page or goes back to it. The browser asks before it opens an application.
 */
const OPEN = `const open=()=>{location.href=document.querySelector('.open').href}
const [visit]=performance.getEntriesByType('navigation')
if(!visit||visit.type==='navigate'){if(document.visibilityState==='visible')open();else document.addEventListener('visibilitychange',open,{once:true})}`

/** A link straight into the game. `nonce` lets the only script of the page run. */
export function joinPage(link: JoinLink, nonce: string): string {
  const shown = link.kind === 'friend' ? `<div class="code">${escape(formatInviteCode(link.code))}</div>\n` : link.kind === 'external' ? `<div class="address">${escape(link.address)}</div>\n` : ''
  return page({
    title: link.kind === 'friend' ? 'Сервер друга' : link.kind === 'world' ? 'Сервер MC World' : 'Сервер Minecraft', shown,
    description: 'Открой ссылку, и MC World Launcher сразу зайдёт на сервер.', url: joinLauncherUrl(link),
    note: `<p class="note">Браузер спросит, открыть ли лаунчер. Разреши, и вход на сервер начнётся сам.</p>
<p class="note">Лаунчера ещё нет или вход не начался? <a href="${DOWNLOAD}">Скачай свежую версию</a> и открой ссылку снова.</p>
`,
    script: `<script nonce="${nonce}">${OPEN}</script>`,
  })
}

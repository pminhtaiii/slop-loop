import { threadClient } from './thread-client.ts';
import { threadStyle } from './thread-style.ts';

export const threadPage = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Studio</title><style>${threadStyle}</style></head>
<body>
<aside id="sidebar">
<div class="brand"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 8l9-5 9 5-9 5zM3 12l9 5 9-5M3 16l9 5 9-5"/></svg>Studio<button id="close" aria-label="Close sidebar">×</button></div>
<button id="new"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M13 4H5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h13a2 2 0 0 0 2-2v-8M9 15l1-4 9-9 3 3-9 9z"/></svg><span id="newLabel"></span></button>
<label for="project" id="projectLabel"></label><select id="project" disabled></select>
<label for="find" id="recent"></label><input type="search" autocomplete="off" id="find">
<nav id="history"></nav><a id="legacy" href="/conversation"></a>
</aside>
<main>
<header><button id="menu" aria-controls="sidebar"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" rx="3" width="18" height="16"/><path d="M10 4v16"/></svg></button><strong id="title"></strong>
<select id="lang" aria-label="Language / Ngôn ngữ"><option value="en">English</option><option value="vi">Tiếng Việt</option></select>
<button id="operator"></button></header>
<div id="feed"><section id="home"><h1 id="welcome"></h1>
<form id="auth"><input type="password" required autocomplete="off" id="token"><button id="connect" class="primary"></button></form></section>
<div id="thread" role="log"></div></div>
<div class="dock"><div role="status" id="notice"></div><form id="compose">
<textarea id="prompt" rows="2" maxlength="8192" disabled></textarea>
<div class="actions"><span id="scope"></span><button id="send" class="primary" disabled><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20V4m-7 7 7-7 7 7"/></svg></button></div>
</form><footer id="disclosure"></footer></div>
</main><script>${threadClient}</script></body></html>`;

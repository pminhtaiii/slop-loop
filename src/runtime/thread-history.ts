// Keep conversation DOM and drafts local to this tab and the current identity.
export const threadHistory = String.raw`
let threads = [],
  current = null;
const small = matchMedia('(max-width:720px)');
let drawerLayout = small.matches;
function sidebar(open) {
  drawerLayout = small.matches;
  $('sidebar').hidden = !open;
  $('menu').setAttribute('aria-expanded', String(open));
  $('sidebar').inert = !open;
  document.querySelector('main').inert = open && small.matches;
  if (open && small.matches) $('close').focus();
}
// A press can reach the new viewport before its media query event.
function syncLayout() {
  if (drawerLayout !== small.matches) sidebar(!small.matches);
}
small.onchange = syncLayout;
$('menu').onclick = () => {
  syncLayout();
  sidebar($('sidebar').hidden);
};
function dismiss() {
  sidebar(false);
  $('menu').focus();
}
$('close').onclick = dismiss;
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && small.matches && !$('sidebar').hidden && !$('recovery').open) dismiss();
});
function showWork(t) {
  if (t.working) {
    t.icon.setAttribute('role', 'img');
    t.icon.setAttribute('aria-label', tr('Working', 'Đang xử lý'));
  } else {
    t.icon.removeAttribute('role');
    t.icon.removeAttribute('aria-label');
  }
}
function setWorking(t, active) {
  if (!t || t.controller.signal.aborted || t.working === active) return;
  t.working = active;
  showWork(t);
}
function recent() {
  const term = $('find').value.trim().toLocaleLowerCase();
  $('history').replaceChildren();
  for (const t of threads) {
    if (!t.title.toLocaleLowerCase().includes(term)&&!t.issueTitle?.toLocaleLowerCase().includes(term)) continue;
    const b = el('button');
    b.append(t.icon, el('span', t.title, 'thread-title'));
    showWork(t);
    b.title = t.title;
    if (t === current) b.setAttribute('aria-current', 'page');
    b.onclick = () => openThread(t);
    $('history').append(b);
  }
}
$('find').oninput = recent;
function openThread(t) {
  if (current) current.draft = $('prompt').value;
  if (current !== t) current?.reader?.detach();
  current = t;
  t?.reader?.open();
  $('notice').textContent = '';
  $('prompt').value = t?.draft || '';
  $('thread').replaceChildren(...(t ? [t.view] : []));
  if (small.matches) sidebar(false);
  render();
  latest();
  if (project) $('prompt').focus();
}
function clearThreads() {
  for (const t of threads) t.controller.abort();
  threads = [];
  $('find').value = '';
  openThread(null);
}
function createThread(title) {
  if (threads.length >= 20) {
    const victim = threads.findLast(t => !t.busy && !t.pending);
    if (!victim) {
      $('notice').textContent = tr(
        'All 20 threads have unfinished work. Resolve one first.',
        'Cả 20 cuộc trò chuyện đều chưa xong. Hãy hoàn tất một cuộc trước.',
      );
      return;
    }
    victim.controller.abort();
    threads.splice(threads.indexOf(victim), 1);
  }
  const t = { title, project, view: el('article'), icon: el('span', null, 'thread-icon'), controller: new AbortController() };
  threads.unshift(t);
  openThread(t);
  return t;
}
$('new').onclick = () => openThread(null);
sidebar(!small.matches);
`;

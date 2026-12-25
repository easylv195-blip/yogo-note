// 用語ノート 再生アプリ
// data/library.json（ノートと、音声の区切りの開始時刻）を読み、1ページ＝1本の音声を流しながら
// 読んでいる場所をハイライトし、終わったら次の用語へ自動でめくる。

const AUDIO_CACHE = 'yogo-audio-v1';
const STORE_KEY = 'yogo-note:v1';
const SPEEDS = [0.8, 1, 1.25, 1.5];

const $ = (sel, root = document) => root.querySelector(sel);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const audio = $('#audio');
const noteEl = $('#note');
const appEl = $('.app');
const menu = $('#menu');

// ---- 端末に覚えておくこと（続きの位置と設定）--------------------------------
const settings = { noteId: null, rate: 1, muted: false, shuffle: false, genres: null };
try { Object.assign(settings, JSON.parse(localStorage.getItem(STORE_KEY)) ?? {}); } catch { /* 初回 */ }
const save = () => { try { localStorage.setItem(STORE_KEY, JSON.stringify(settings)); } catch { /* 保存できなくても再生は続ける */ } };

let lib = null;
let notesById = new Map();
let genreNames = new Map();
let order = [];        // 再生する用語の並び（id）
let idx = 0;           // order の中の現在位置
let activeKey = null;  // いま読んでいる区切り
const current = () => notesById.get(order[idx]);

// ---- 再生範囲と順番 ----------------------------------------------------------
function computeOrder(keepId) {
  const inRange = lib.notes.filter((n) => !settings.genres || settings.genres.includes(n.genre));
  const ids = (inRange.length ? inRange : lib.notes).map((n) => n.id);
  if (settings.shuffle) {
    for (let i = ids.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [ids[i], ids[j]] = [ids[j], ids[i]];
    }
    const at = ids.indexOf(keepId);
    if (at > 0) { ids.splice(at, 1); ids.unshift(keepId); }
  }
  order = ids;
  idx = Math.max(0, order.indexOf(keepId));
}

// ---- ノート1ページの表示 -----------------------------------------------------
function markKeywords(text, keywords) {
  const sorted = [...keywords].sort((a, b) => b.length - a.length).map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (!sorted.length) return esc(text);
  return text.split(new RegExp(`(${sorted.join('|')})`)).map((part, i) => (i % 2 ? `<mark>${esc(part)}</mark>` : esc(part))).join('');
}

function renderNote(note) {
  const hasCircles = note.parts.some((p) => p.initial);
  const row = (cls, label, pick) => `<span class="label">${label}</span>` +
    note.parts.map((p, i) => `<span class="cell ${cls}" data-seg="part${i}"${cls === 'en' ? ` lang="en" style="--len:${p.en.length}"` : ''}>${pick(p)}</span>`).join('');
  const parts = note.parts.length ? `
    <div class="parts${note.parts.length >= 4 ? ' wide' : ''}" style="--n:${note.parts.length}">
      ${hasCircles ? row('circle-cell', '', (p) => (p.initial ? `<span class="circle">${esc(p.initial)}</span>` : '')) : ''}
      ${row('en', '英', (p) => esc(p.en))}
      ${row('kana', 'カナ', (p) => esc(p.kana))}
      ${row('ja', '日', (p) => esc(p.ja))}
    </div>` : '';
  const questions = note.questions.map((qa, i) => `
    <li class="question">
      <p class="q seg" data-seg="q${i}">${esc(qa.q)}</p>
      <p class="answer seg" data-seg="a${i}">
        <span class="a-label">答え</span>
        <span class="a-text" hidden>${esc(qa.a)}</span>
        <button class="a-peek" type="button">答えを見る</button>
      </p>
    </li>`).join('');

  noteEl.innerHTML = `
    <div class="head seg" data-seg="head">
      <h1 class="term">${esc(note.term)}</h1>
      ${note.nameJa ? `<p class="name-ja">${esc(note.nameJa)}</p>` : ''}
    </div>
    ${parts}
    <section class="block">
      <h2 class="two-line" aria-label="キーワード"><span>キー</span><span>ワード</span></h2>
      <ul class="keywords seg" data-seg="kw">${note.keywords.map((k) => `<li>${markKeywords(k, note.emphasis)}</li>`).join('')}</ul>
    </section>
    <section class="block">
      <h2>説明</h2>
      <p class="desc seg" data-seg="desc">${markKeywords(note.description, note.emphasis)}</p>
    </section>
    ${questions ? `<section class="block"><h2>例問</h2><ol class="questions">${questions}</ol></section>` : ''}`;
  noteEl.scrollTop = 0;
  activeKey = null;
}

function revealAnswer(key) {
  const el = $(`.answer[data-seg="${key}"]`, noteEl);
  if (!el || !$('.a-text', el).hidden) return;
  $('.a-text', el).hidden = false;
  $('.a-peek', el).hidden = true;
}

function setActive(key) {
  activeKey = key;
  noteEl.querySelectorAll('.active').forEach((el) => el.classList.remove('active'));
  if (!key) return;
  const els = noteEl.querySelectorAll(`[data-seg="${key}"]`);
  els.forEach((el) => el.classList.add('active'));
  if (els.length && !audio.paused && document.visibilityState === 'visible') {
    const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
    els[els.length - 1].scrollIntoView({ block: 'nearest', behavior: calm ? 'auto' : 'smooth' });
  }
}

// ---- 再生 --------------------------------------------------------------------
function show(i, { play = false } = {}) {
  idx = ((i % order.length) + order.length) % order.length;
  const note = current();
  settings.noteId = note.id;
  save();
  renderNote(note);
  $('#genre-name').textContent = genreNames.get(note.genre) ?? '';
  $('#position').textContent = `${idx + 1} / ${order.length}`;
  $('#progress-bar').style.transform = 'scaleX(0)';
  audio.src = note.audio;
  audio.defaultPlaybackRate = settings.rate;
  audio.playbackRate = settings.rate;
  audio.muted = settings.muted;
  setMediaSession(note);
  if (play) startPlayback();
  prefetchAhead();
}

function startPlayback() {
  $('#start').hidden = true;
  audio.play().catch((err) => {
    if (err.name === 'AbortError') return; // 次のページへ切り替えた直後
    toast(err.name === 'NotAllowedError' ? '再生ボタンを押すと始まります' : '音声を読み込めませんでした。通信状況を確認してください');
  });
}
const togglePlay = () => (audio.paused ? startPlayback() : audio.pause());
const next = (play = !audio.paused) => show(idx + 1, { play });
function prev(play = !audio.paused) {
  // 読み始めて少し経っていたら、まずこのページの頭に戻る
  if (audio.currentTime > 3) { audio.currentTime = 0; if (play) startPlayback(); return; }
  show(idx - 1, { play });
}

function onTime() {
  const note = current();
  if (!note) return;
  const t = audio.currentTime;
  $('#progress-bar').style.transform = `scaleX(${Math.min(1, t / (note.duration || audio.duration || 1))})`;
  if (t === 0 && audio.paused) return;
  let key = null;
  for (const cue of note.cues) {
    if (cue.t > t + 0.05) break;
    key = cue.k;
    if (cue.k[0] === 'a') revealAnswer(cue.k); // 答えは読み上げが届いたところで見せる
  }
  if (key !== activeKey) setActive(key);
}

audio.addEventListener('timeupdate', onTime);
audio.addEventListener('seeked', onTime);
audio.addEventListener('play', () => { appEl.classList.add('playing'); $('#btn-play').setAttribute('aria-label', '一時停止'); syncWakeLock(); });
audio.addEventListener('pause', () => { appEl.classList.remove('playing'); $('#btn-play').setAttribute('aria-label', '再生'); syncWakeLock(); });
audio.addEventListener('ended', () => next(true)); // 自動でめくる
audio.addEventListener('error', () => { if (audio.src) toast('音声を読み込めませんでした。通信状況を確認してください'); });

// ロック画面・イヤホンのボタン
function setMediaSession(note) {
  if (!('mediaSession' in navigator)) return;
  navigator.mediaSession.metadata = new MediaMetadata({
    title: note.term,
    artist: note.nameJa || genreNames.get(note.genre) || '',
    album: `用語ノート ${genreNames.get(note.genre) ?? ''}`,
  });
}
if ('mediaSession' in navigator) {
  const handlers = { play: startPlayback, pause: () => audio.pause(), previoustrack: () => prev(true), nexttrack: () => next(true) };
  for (const [action, fn] of Object.entries(handlers)) {
    try { navigator.mediaSession.setActionHandler(action, fn); } catch { /* 未対応の操作は飛ばす */ }
  }
}

// 再生中は画面が自動で消えないようにする
let wakeLock = null;
async function syncWakeLock() {
  if (!('wakeLock' in navigator)) return;
  const want = !audio.paused && document.visibilityState === 'visible';
  if (want && !wakeLock) {
    try {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    } catch { /* 省電力モードなどで断られたら何もしない */ }
  } else if (!want && wakeLock) {
    wakeLock.release().catch(() => {});
    wakeLock = null;
  }
}
document.addEventListener('visibilitychange', syncWakeLock);

// ---- 端末への保存（電波がなくても再生できるように）---------------------------
const canStore = 'caches' in window;
async function isStored(url) {
  if (!canStore) return false;
  return Boolean(await (await caches.open(AUDIO_CACHE)).match(url));
}
async function storeAudio(url) {
  if (!canStore) return false;
  if (await isStored(url)) return true;
  try { await (await caches.open(AUDIO_CACHE)).add(url); return true; } catch { return false; }
}
function prefetchAhead() {
  if (navigator.connection?.saveData) return;
  for (let k = 0; k < Math.min(3, order.length); k++) storeAudio(notesById.get(order[(idx + k) % order.length]).audio);
}
async function dropOldAudio() {
  if (!canStore) return;
  const cache = await caches.open(AUDIO_CACHE);
  const valid = new Set(lib.notes.map((n) => new URL(n.audio, location.href).href));
  for (const req of await cache.keys()) if (!valid.has(req.url)) cache.delete(req);
}
async function saveGenre(slug, button) {
  const notes = lib.notes.filter((n) => n.genre === slug);
  button.disabled = true;
  navigator.storage?.persist?.().catch(() => {});
  let done = 0;
  let failed = 0;
  for (const n of notes) {
    if (await storeAudio(n.audio)) done++; else failed++;
    button.textContent = `保存中 ${done}/${notes.length}`;
  }
  button.textContent = failed ? `${failed}件失敗・もう一度` : '保存済み';
  button.disabled = !failed;
}

// ---- メニュー ----------------------------------------------------------------
function renderMenu() {
  menu.querySelectorAll('[data-shuffle]').forEach((b) => b.setAttribute('aria-pressed', String((b.dataset.shuffle === '1') === settings.shuffle)));
  const nowId = current().id;
  $('#genre-list').innerHTML = lib.genres.map((g) => {
    const notes = lib.notes.filter((n) => n.genre === g.slug);
    const checked = !settings.genres || settings.genres.includes(g.slug);
    return `
      <div class="genre">
        <div class="genre-row">
          <label><input type="checkbox" data-genre="${esc(g.slug)}"${checked ? ' checked' : ''}>
            <span>${esc(g.name)}</span><span class="count">${notes.length}語</span></label>
          ${canStore ? `<button class="save-btn" type="button" data-save="${esc(g.slug)}">端末に保存</button>` : ''}
        </div>
        <details${notes.some((n) => n.id === nowId) ? ' open' : ''}>
          <summary>用語の一覧</summary>
          <ul>${notes.map((n) => `<li><button type="button" data-jump="${esc(n.id)}"${n.id === nowId ? ' aria-current="true"' : ''}>
            <span>${esc(n.term)}</span><small>${esc(n.nameJa)}</small></button></li>`).join('')}</ul>
        </details>
      </div>`;
  }).join('');
  // すでに全部保存してあるジャンルは、ボタンをその表示にする
  menu.querySelectorAll('[data-save]').forEach(async (button) => {
    const notes = lib.notes.filter((n) => n.genre === button.dataset.save);
    const stored = await Promise.all(notes.map((n) => isStored(n.audio)));
    if (stored.every(Boolean)) { button.textContent = '保存済み'; button.disabled = true; }
  });
}

function applyRange(keepId, play) {
  computeOrder(keepId);
  if (order[idx] === keepId && current().id === settings.noteId) {
    $('#position').textContent = `${idx + 1} / ${order.length}`; // 同じページのまま、位置の表示だけ更新
    prefetchAhead();
  } else {
    show(idx, { play });
  }
}

menu.addEventListener('click', (e) => {
  const shuffle = e.target.closest('[data-shuffle]');
  if (shuffle) {
    settings.shuffle = shuffle.dataset.shuffle === '1';
    save();
    applyRange(current().id, !audio.paused);
    renderMenu();
    return;
  }
  const saveBtn = e.target.closest('[data-save]');
  if (saveBtn) { saveGenre(saveBtn.dataset.save, saveBtn); return; }
  const jump = e.target.closest('[data-jump]');
  if (jump) {
    const id = jump.dataset.jump;
    if (!order.includes(id)) { settings.genres = null; save(); computeOrder(id); }
    menu.close();
    show(order.indexOf(id), { play: true });
    return;
  }
  if (e.target === menu) menu.close(); // 外側をタップで閉じる
});
menu.addEventListener('change', (e) => {
  if (!e.target.matches('[data-genre]')) return;
  const checked = [...menu.querySelectorAll('[data-genre]:checked')].map((el) => el.dataset.genre);
  if (!checked.length) { e.target.checked = true; toast('ジャンルを1つ以上選んでください'); return; }
  settings.genres = checked.length === lib.genres.length ? null : checked;
  save();
  applyRange(current().id, !audio.paused);
});
const openMenu = () => { renderMenu(); menu.showModal(); };
$('#btn-menu').addEventListener('click', openMenu);
$('#btn-genre').addEventListener('click', openMenu);
$('#btn-close').addEventListener('click', () => menu.close());

// ---- 操作 --------------------------------------------------------------------
$('#btn-play').addEventListener('click', togglePlay);
$('#btn-start').addEventListener('click', startPlayback);
$('#btn-next').addEventListener('click', () => next());
$('#btn-prev').addEventListener('click', () => prev());

function applyMute() {
  audio.muted = settings.muted;
  const b = $('#btn-mute');
  b.setAttribute('aria-pressed', String(settings.muted));
  b.setAttribute('aria-label', settings.muted ? '消音中（押すと音を出す）' : '消音');
}
$('#btn-mute').addEventListener('click', () => {
  settings.muted = !settings.muted;
  save();
  applyMute();
  toast(settings.muted ? '消音：音を出さずに自動でめくります' : '音を出します');
});

function applyRate() {
  audio.defaultPlaybackRate = settings.rate;
  audio.playbackRate = settings.rate;
  $('#btn-speed').textContent = `${settings.rate}×`;
}
$('#btn-speed').addEventListener('click', () => {
  settings.rate = SPEEDS[(SPEEDS.indexOf(settings.rate) + 1) % SPEEDS.length];
  save();
  applyRate();
});

// ノートの各部分をタップ → そこから読み直す
noteEl.addEventListener('click', (e) => {
  const peek = e.target.closest('.a-peek');
  if (peek) { revealAnswer(peek.closest('[data-seg]').dataset.seg); return; }
  const seg = e.target.closest('[data-seg]');
  const cue = seg && current().cues.find((c) => c.k === seg.dataset.seg);
  if (!cue) return;
  audio.currentTime = cue.t;
  startPlayback();
});

// 左右スワイプで前後の用語へ
let touch = null;
noteEl.addEventListener('touchstart', (e) => { touch = e.touches.length === 1 ? { x: e.touches[0].clientX, y: e.touches[0].clientY } : null; }, { passive: true });
noteEl.addEventListener('touchend', (e) => {
  if (!touch) return;
  const dx = e.changedTouches[0].clientX - touch.x;
  const dy = e.changedTouches[0].clientY - touch.y;
  touch = null;
  if (Math.abs(dx) > 70 && Math.abs(dy) < 40) (dx < 0 ? next : prev)();
}, { passive: true });

document.addEventListener('keydown', (e) => {
  if (menu.open || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === ' ' && !e.target.closest('button, input, summary')) { e.preventDefault(); togglePlay(); }
  else if (e.key === 'ArrowRight') next();
  else if (e.key === 'ArrowLeft') prev();
  else if (e.key === 'm' || e.key === 'M') $('#btn-mute').click();
});

let toastTimer = 0;
function toast(message) {
  const el = $('#toast');
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 3200);
}

// ---- 起動 --------------------------------------------------------------------
async function init() {
  try {
    const res = await fetch('data/library.json');
    if (!res.ok) throw new Error(String(res.status));
    lib = await res.json();
  } catch {
    noteEl.innerHTML = '<p class="hint" style="padding:24px 8px">ノートのデータを読み込めませんでした。通信できる場所でもう一度開いてください。</p>';
    return;
  }
  notesById = new Map(lib.notes.map((n) => [n.id, n]));
  genreNames = new Map(lib.genres.map((g) => [g.slug, g.name]));
  if (settings.genres) settings.genres = settings.genres.filter((slug) => genreNames.has(slug));
  if (settings.genres && !settings.genres.length) settings.genres = null;
  if (!SPEEDS.includes(settings.rate)) settings.rate = 1;

  const resumeId = notesById.has(settings.noteId) ? settings.noteId : null;
  computeOrder(resumeId);
  applyMute();
  applyRate();
  show(idx);

  // 起動直後は「続きから再生」1タップで始められるようにする
  $('#start-label').textContent = resumeId ? '続きから再生' : '再生をはじめる';
  $('#start-sub').textContent = `「${current().term}」から・全${order.length}語`;
  $('#start').hidden = false;

  dropOldAudio();
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
}
init();

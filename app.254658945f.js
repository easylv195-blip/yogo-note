// 用語ノート 再生アプリ
// data/library.json（ノートと、音声の区切りの開始時刻）を読み、1ページ＝1本の音声を流しながら
// 読んでいる場所をハイライトし、終わったら次の用語へ自動でめくる。

const AUDIO_CACHE = 'yogo-audio-v1';
const STORE_KEY = 'yogo-note:v1';
const SPEEDS = [0.8, 1, 1.25, 1.5];
const MAX_DELAY = 60;

// 読み上げる範囲として選べるまとまり
const GROUPS = [
  { id: 'term', label: '用語', hint: 'ジャンルと用語名' },
  { id: 'parts', label: '英・カナ・日', hint: '単語ごとの分解' },
  { id: 'kw', label: 'キーワード', hint: '' },
  { id: 'desc', label: '説明', hint: '' },
  { id: 'qa', label: '問いと答え', hint: '' },
];
const PRESETS = [
  { label: 'すべて', ids: ['term', 'parts', 'kw', 'desc', 'qa'] },
  { label: '用語＋キーワード', ids: ['term', 'kw'] },
  { label: '用語＋説明', ids: ['term', 'desc'] },
  { label: '問い＋答え', ids: ['qa'] },
];
// 音声の区切り（head / part0 / kw / desc / q0 / w0 / a0 …）が、どのまとまりに属するか
const groupOf = (key) => (key === 'head' ? 'term' : key.startsWith('part') ? 'parts' : key === 'kw' || key === 'desc' ? key : 'qa');

const $ = (sel, root = document) => root.querySelector(sel);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const audio = $('#audio');
const noteEl = $('#note');
const appEl = $('.app');
const menu = $('#menu');

// ---- 端末に覚えておくこと（続きの位置と設定）--------------------------------
const settings = {
  noteId: null, rate: 1, muted: false, shuffle: false, genres: null,
  sections: { term: true, parts: true, kw: true, desc: true, qa: true }, // 読み上げる範囲
  answerDelay: 4, // 答えを読むまでの秒数
};
try { Object.assign(settings, JSON.parse(localStorage.getItem(STORE_KEY)) ?? {}); } catch { /* 初回 */ }
const save = () => { try { localStorage.setItem(STORE_KEY, JSON.stringify(settings)); } catch { /* 保存できなくても再生は続ける */ } };

let lib = null;
let notesById = new Map();
let genreNames = new Map();
let order = [];        // 再生する用語の並び（id）
let idx = 0;           // order の中の現在位置
let activeKey = null;  // いま読んでいる区切り
let pageStart = 0;     // このページの読み始め位置（秒）。範囲の設定で先頭を飛ばすと 0 より後ろになる
let wait = null;       // 考える間の残り時間の管理
const forced = new Set(); // タップで「今回だけ読む」ことにした区切り
const isOn = (key) => settings.sections[groupOf(key)] || forced.has(key);
const hasAudio = (note) => note.cues.some((c) => settings.sections[groupOf(c.k)]);
const current = () => notesById.get(order[idx]);

// ---- 再生範囲と順番 ----------------------------------------------------------
function computeOrder(keepId) {
  const inGenre = lib.notes.filter((n) => !settings.genres || settings.genres.includes(n.genre));
  const genreNotes = inGenre.length ? inGenre : lib.notes;
  // 選んだ範囲に読む所が1つもない用語（例問のない用語など）は飛ばす
  const readable = genreNotes.filter(hasAudio);
  const ids = (readable.length ? readable : genreNotes).map((n) => n.id);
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
  markSkipped();
}

// 読み上げない部分は、画面では少し薄く見せる
function markSkipped() {
  noteEl.querySelectorAll('[data-seg]').forEach((el) => el.classList.toggle('skipped', !settings.sections[groupOf(el.dataset.seg)]));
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
  forced.clear();
  wait = null;
  audio.src = note.audio;
  const first = note.cues.find((c) => isOn(c.k));
  pageStart = first && first.t > 0 ? Math.max(0, first.t - PREROLL) : 0;
  if (pageStart) audio.currentTime = pageStart;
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
  if (audio.currentTime - pageStart > 3) { audio.currentTime = pageStart; if (play) startPlayback(); return; }
  show(idx - 1, { play });
}

// 音声は1ページ1本のまま、読まない部分は再生位置を飛ばして対応する。
// 区切りの直前には必ず無音があるので、その無音の中で先読みして飛ぶ（読まない部分の頭が聞こえないように）。
const PREROLL = 0.2; // 飛んだ先で、読み始めの前に残す無音（秒）
const indexAt = (cues, t) => {
  let i = 0;
  while (i + 1 < cues.length && cues[i + 1].t <= t) i++;
  return i;
};

/** 再生位置を見て、必要なら飛ばす・待つ。ページを移ったら true。 */
function steer(note, t) {
  const cues = note.cues;
  const look = Math.max(0.3, 0.3 * audio.playbackRate);
  const cur = indexAt(cues, t + look);
  if (forced.size && !forced.has(cues[cur].k)) forced.clear();

  if (!isOn(cues[cur].k)) {
    let n = cur;
    while (n < cues.length && !isOn(cues[n].k)) n++;
    if (n >= cues.length) { next(true); return true; } // このページで読む所はもうない → 次の用語へ
    audio.currentTime = Math.max(0, cues[n].t - PREROLL);
    return false;
  }

  // 考える間：入れてある無音（数秒）の中を行き来して、設定された秒数に合わせる
  const i = indexAt(cues, t);
  if (cues[i].k[0] === 'w' && cues[i + 1]) {
    const now = performance.now();
    if (!wait || wait.key !== cues[i].k) wait = { key: cues[i].k, left: settings.answerDelay, last: now };
    else { wait.left -= Math.min(1, (now - wait.last) / 1000); wait.last = now; }
    const answerAt = cues[i + 1].t;
    if (wait.left <= 0) {
      if (answerAt - t > PREROLL + 0.1) audio.currentTime = answerAt - PREROLL;
    } else if (answerAt - t < 0.7 * audio.playbackRate) {
      audio.currentTime = cues[i].t + 0.1;
    }
  } else {
    wait = null;
  }
  return false;
}

function onTime() {
  const note = current();
  if (!note) return;
  const t = audio.currentTime;
  $('#progress-bar').style.transform = `scaleX(${Math.min(1, t / (note.duration || audio.duration || 1))})`;
  if (audio.paused && Math.abs(t - pageStart) < 0.05) return;
  if (!audio.paused && !audio.seeking && steer(note, t)) return;

  let key = null;
  for (const cue of note.cues) {
    if (cue.t > t + 0.05) break;
    if (!isOn(cue.k)) continue;
    key = cue.k[0] === 'w' ? `q${cue.k.slice(1)}` : cue.k; // 考える間は、問題をハイライトしたまま
    if (cue.k[0] === 'a') revealAnswer(cue.k); // 答えは読み上げが届いたところで見せる
  }
  if (key !== activeKey) setActive(key);
}

audio.addEventListener('timeupdate', onTime);
audio.addEventListener('seeked', onTime);
audio.addEventListener('loadedmetadata', () => { if (pageStart && audio.currentTime < pageStart - 0.3) audio.currentTime = pageStart; });
// timeupdate は1秒に4回ほどしか来ないので、再生中は細かく見て飛ばし遅れを防ぐ
let ticker = 0;
audio.addEventListener('play', () => { clearInterval(ticker); ticker = setInterval(onTime, 100); });
audio.addEventListener('pause', () => clearInterval(ticker));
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
function renderSectionControls() {
  const on = GROUPS.filter((g) => settings.sections[g.id]).map((g) => g.id).join();
  $('#presets').innerHTML = PRESETS.map((p, i) => `<button type="button" data-preset="${i}" aria-pressed="${p.ids.join() === on}">${esc(p.label)}</button>`).join('');
  $('#section-list').innerHTML = GROUPS.map((g) => `
    <label><input type="checkbox" data-section="${g.id}"${settings.sections[g.id] ? ' checked' : ''}>
      <span>${esc(g.label)}</span>${g.hint ? `<small>${esc(g.hint)}</small>` : ''}</label>`).join('');
  $('#delay-out').textContent = `${settings.answerDelay}秒`;
  $('#delay-minus').disabled = settings.answerDelay <= 0;
  $('#delay-plus').disabled = settings.answerDelay >= MAX_DELAY;
}

function applySections() {
  save();
  forced.clear();
  const first = current().cues.find((c) => isOn(c.k));
  pageStart = first && first.t > 0 ? Math.max(0, first.t - PREROLL) : 0;
  if (audio.paused && audio.currentTime < pageStart) audio.currentTime = pageStart; // 止まっている間に、読み始めの位置へ移しておく
  markSkipped();
  renderSectionControls();
  applyRange(current().id, !audio.paused);
  onTime();
}

function setDelay(seconds) {
  settings.answerDelay = Math.min(MAX_DELAY, Math.max(0, seconds));
  save();
  renderSectionControls();
}
$('#delay-minus').addEventListener('click', () => setDelay(settings.answerDelay - 1));
$('#delay-plus').addEventListener('click', () => setDelay(settings.answerDelay + 1));

function renderMenu() {
  renderSectionControls();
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
  const preset = e.target.closest('[data-preset]');
  if (preset) {
    const ids = PRESETS[Number(preset.dataset.preset)].ids;
    for (const g of GROUPS) settings.sections[g.id] = ids.includes(g.id);
    applySections();
    return;
  }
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
  if (e.target.matches('[data-section]')) {
    const picked = [...menu.querySelectorAll('[data-section]:checked')].map((el) => el.dataset.section);
    if (!picked.length) { e.target.checked = true; toast('読み上げる範囲を1つ以上選んでください'); return; }
    for (const g of GROUPS) settings.sections[g.id] = picked.includes(g.id);
    applySections();
    return;
  }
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
  // 読み上げる範囲から外している部分も、タップしたときはその回だけ読む
  forced.clear();
  wait = null;
  const key = cue.k;
  if (!settings.sections[groupOf(key)]) {
    forced.add(key);
    if (key[0] === 'q') { forced.add(`w${key.slice(1)}`); forced.add(`a${key.slice(1)}`); }
  }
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
    // ノートのデータの場所は index.html が指している（版ごとに名前が変わる）
    const res = await fetch($('meta[name="yogo-library"]')?.content ?? 'data/library.json');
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
  settings.sections = Object.fromEntries(GROUPS.map((g) => [g.id, settings.sections?.[g.id] !== false]));
  if (!GROUPS.some((g) => settings.sections[g.id])) for (const g of GROUPS) settings.sections[g.id] = true;
  settings.answerDelay = Number.isFinite(settings.answerDelay) ? Math.min(MAX_DELAY, Math.max(0, Math.round(settings.answerDelay))) : 4;

  const resumeId = notesById.has(settings.noteId) ? settings.noteId : null;
  computeOrder(resumeId);
  applyMute();
  applyRate();
  show(idx);

  // 起動直後は「続きから再生」1タップで始められるようにする
  $('#start-label').textContent = resumeId ? '続きから再生' : '再生をはじめる';
  $('#start-sub').textContent = `「${current().term}」から・全${order.length}語`;
  $('#start').hidden = false;

  $('#version-line').textContent = `版 ${$('meta[name="yogo-version"]')?.content ?? '-'}`;
  dropOldAudio();
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
}
init();

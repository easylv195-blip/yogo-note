// 電波がなくても動くようにするための仕組み（サービスワーカー）。
// ・入口の index.html：通信できれば必ず最新を取りに行き、できなければ端末に保存した分を使う
// ・アプリ本体とノートのデータ：名前に中身の指紋が入っていて、同じ名前なら中身は変わらない。
//   端末に保存した分があればそれを使い、なければ取りに行く（古い版と新しい版が混ざらない）
// ・音声：端末に保存した分があればそれを使う（保存はアプリ側が行う）
// '61efa1bcea' と ["./","app.254658945f.js","style.dc5f30677e.css","data/library.461f87b115.json","manifest.webmanifest","icon.svg"] は tools/build.mjs が書き換える。
const BUILD = '61efa1bcea';
const SHELL_FILES = ["./","app.254658945f.js","style.dc5f30677e.css","data/library.461f87b115.json","manifest.webmanifest","icon.svg"];
const SHELL = `yogo-shell-${BUILD}`;
const AUDIO = 'yogo-audio-v1';

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    if (Array.isArray(SHELL_FILES)) {
      // 配信元や端末に残った古い写しを使わず、必ず取り直して保存する
      await (await caches.open(SHELL)).addAll(SHELL_FILES.map((url) => new Request(url, { cache: 'reload' })));
    }
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) {
      if (name.startsWith('yogo-shell-') && name !== SHELL) await caches.delete(name);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.endsWith('.mp3')) event.respondWith(audioResponse(req));
  else if (req.mode === 'navigate') event.respondWith(entryPage(req));
  else event.respondWith(savedFirst(req));
});

function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), ms);
    promise.then((v) => { clearTimeout(timer); resolve(v); }, (e) => { clearTimeout(timer); reject(e); });
  });
}

async function entryPage(req) {
  const saved = await (await caches.open(SHELL)).match('./');
  try {
    // 保存分があるときは、電波が弱い場所で待たされないよう早めに切り上げる
    return await withTimeout(fetch(req.url, { cache: 'no-cache' }), saved ? 3000 : 20000);
  } catch (err) {
    if (saved) return saved;
    throw err;
  }
}

async function savedFirst(req) {
  const cache = await caches.open(SHELL);
  const saved = await cache.match(req);
  if (saved) return saved;
  const res = await fetch(req);
  if (res.ok) cache.put(req, res.clone());
  return res;
}

// 音声は「途中から何バイト目まで」という取り方をされるので、保存分から該当部分を切り出して返す
async function audioResponse(req) {
  const cached = await (await caches.open(AUDIO)).match(req.url);
  if (!cached) return fetch(req);
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get('range') ?? '');
  if (!range || (!range[1] && !range[2])) return cached;
  const buf = await cached.arrayBuffer();
  const size = buf.byteLength;
  const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
  const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
  if (start > end || start >= size) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
  return new Response(buf.slice(start, end + 1), {
    status: 206,
    headers: {
      'Content-Type': 'audio/mpeg',
      'Content-Range': `bytes ${start}-${end}/${size}`,
      'Content-Length': String(end - start + 1),
      'Accept-Ranges': 'bytes',
    },
  });
}

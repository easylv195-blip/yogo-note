// 電波がなくても動くようにするための仕組み（サービスワーカー）。
// ・アプリ本体とノートのデータ：通信できれば最新を取り、できなければ端末に保存した分を使う
// ・音声：端末に保存した分があればそれを使う（保存はアプリ側が行う）
// 'b4e1f6a841' と ["./","app.js","icon.svg","manifest.webmanifest","style.css","data/library.json"] は tools/build.mjs が書き換える。
const BUILD = '__BUILD__';
const SHELL_FILES = '__SHELL__';
const SHELL = `yogo-shell-${BUILD}`;
const AUDIO = 'yogo-audio-v1';

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    if (Array.isArray(SHELL_FILES)) await (await caches.open(SHELL)).addAll(SHELL_FILES);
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
  else event.respondWith(networkFirst(req));
});

function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), ms);
    promise.then((v) => { clearTimeout(timer); resolve(v); }, (e) => { clearTimeout(timer); reject(e); });
  });
}

async function networkFirst(req) {
  const cache = await caches.open(SHELL);
  const cached = await cache.match(req, { ignoreSearch: true });
  try {
    // 保存分があるときは、電波が弱い場所で待たされないよう早めに切り上げる
    const res = await withTimeout(fetch(req), cached ? 3000 : 20000);
    if (res.ok) cache.put(req, res.clone());
    return res;
  } catch (err) {
    if (cached) return cached;
    throw err;
  }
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

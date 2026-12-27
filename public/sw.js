const CACHE_NAME = 'shabda-hindi-offline-v17';
const AUDIO_CACHE_NAME = 'shabda-hindi-audio-v2';
const PRECACHE_URLS = /*__PRECACHE_URLS__*/[];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return cache.addAll(PRECACHE_URLS).catch(() => undefined);
    }),
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key !== CACHE_NAME && key !== AUDIO_CACHE_NAME)
          .map((key) => caches.delete(key)),
      ),
    ),
  );
  self.clients.claim();
});

/**
 * Respond to HTTP Range requests (sent by <audio> on Chrome/Safari) using a cached full 200 response.
 */
async function buildRangeResponse(request, cachedResponse) {
  const rangeHeader = request.headers.get('range');
  if (!rangeHeader) return cachedResponse;

  const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
  if (!match) return cachedResponse;

  const buffer = await cachedResponse.arrayBuffer();
  const total = buffer.byteLength;
  const start = match[1] ? Number.parseInt(match[1], 10) : 0;
  const end = match[2] ? Math.min(total - 1, Number.parseInt(match[2], 10)) : total - 1;

  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= total) {
    return new Response(null, {
      status: 416,
      headers: { 'Content-Range': `bytes */${total}` },
    });
  }

  const sliced = buffer.slice(start, end + 1);
  return new Response(sliced, {
    status: 206,
    statusText: 'Partial Content',
    headers: {
      'Content-Type': cachedResponse.headers.get('Content-Type') || 'audio/mpeg',
      'Content-Range': `bytes ${start}-${end}/${total}`,
      'Content-Length': String(sliced.byteLength),
      'Accept-Ranges': 'bytes',
    },
  });
}

function safeCachePut(cacheName, key, response) {
  if (!response || response.status !== 200) return;
  const copy = response.clone();
  caches
    .open(cacheName)
    .then((cache) => cache.put(key, copy))
    .catch(() => undefined);
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Navigation requests: network first with offline cache fallback
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          safeCachePut(CACHE_NAME, './index.html', response);
          return response;
        })
        .catch(() =>
          caches
            .match('./index.html')
            .then((cached) => cached || caches.match('./') || new Response('Offline', { status: 503 })),
        ),
    );
    return;
  }

  // Audio clips: persistent cache-first across app updates, with safe 200-only caching & Range support
  if (url.pathname.includes('/audio/')) {
    const cacheKey = new Request(url.href, { method: 'GET' });
    event.respondWith(
      caches.open(AUDIO_CACHE_NAME).then(async (cache) => {
        const cached = await cache.match(cacheKey);
        if (cached) {
          return buildRangeResponse(request, cached);
        }
        try {
          const response = await fetch(request);
          // Only cache full 200 responses; never pass 206 Partial Content to cache.put()
          if (response.status === 200) {
            cache.put(cacheKey, response.clone()).catch(() => undefined);
          } else if (response.status === 206) {
            // Opportunistically fetch full 200 copy in background for offline playback
            fetch(cacheKey)
              .then((fullRes) => {
                if (fullRes.status === 200) {
                  cache.put(cacheKey, fullRes).catch(() => undefined);
                }
              })
              .catch(() => undefined);
          }
          return response;
        } catch {
          return new Response('Audio unavailable offline', { status: 503, statusText: 'Offline' });
        }
      }),
    );
    return;
  }

  // Static assets (JS, CSS, fonts, icons): cache-first with network fallback & runtime cache
  event.respondWith(
    caches.match(request).then((cached) => {
      if (cached) return cached;
      return fetch(request)
        .then((response) => {
          safeCachePut(CACHE_NAME, request, response);
          return response;
        })
        .catch(() => new Response('Offline', { status: 503, statusText: 'Offline' }));
    }),
  );
});

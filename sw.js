// Catches a file shared to the installed app (Android share sheet), keeps it in a cache and opens the app,
// which picks it up (app.js takeShared). Everything else goes to the network as usual: no offline copy.
const CACHE = 'kanibar-share';
const EXT = { 'application/pdf': '.pdf', 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/heic': '.heic' };

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'POST' || !url.pathname.endsWith('/share')) return;
  e.respondWith((async () => {
    try {
      const file = (await e.request.formData()).getAll('file').find((f) => f && typeof f !== 'string');
      if (file) {
        const type = file.type || 'application/octet-stream';
        let name = file.name || 'shared';
        if (!/\.[a-z0-9]{2,5}$/i.test(name)) name += EXT[type] ?? '';
        const cache = await caches.open(CACHE);
        await cache.put('shared-file', new Response(file, { headers: { 'Content-Type': type, 'X-Name': encodeURIComponent(name) } }));
      }
    } catch (err) { /* open the app anyway */ }
    return Response.redirect(new URL('./?share=1', self.registration.scope).href, 303);
  })());
});

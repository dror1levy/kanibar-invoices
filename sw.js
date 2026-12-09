// Catches files shared to the installed app (Android share sheet): one invoice, several, or a WhatsApp chat export
// (.zip). Keeps them in a cache and opens the app, which picks them up (takeShared in dialog.js). Everything else goes to
// the network as usual: no offline copy.
const CACHE = 'kanibar-share';
const EXT = { 'application/pdf': '.pdf', 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/heic': '.heic', 'application/zip': '.zip', 'text/plain': '.txt' };

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'POST' || !url.pathname.endsWith('/share')) return;
  e.respondWith((async () => {
    try {
      const files = (await e.request.formData()).getAll('file').filter((f) => f && typeof f !== 'string');
      const cache = await caches.open(CACHE);
      let n = 0;
      for (const file of files) {
        const type = file.type || 'application/octet-stream';
        let name = file.name || 'shared';
        if (!/\.[a-z0-9]{2,5}$/i.test(name)) name += EXT[type] ?? '';
        await cache.put(`shared-file-${n++}`, new Response(file, { headers: { 'Content-Type': type, 'X-Name': encodeURIComponent(name) } }));
      }
      await cache.put('shared-count', new Response(String(n)));
    } catch (err) { /* open the app anyway */ }
    return Response.redirect(new URL('./?share=1', self.registration.scope).href, 303);
  })());
});

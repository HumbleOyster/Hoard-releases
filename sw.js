// Lets the web app open without internet. Hoard's own files come from the web when it answers (so a new version
// shows the next time a page opens) and from the saved copy when it doesn't. Other sites' data and pictures are
// left alone; the pages keep their own caches of those. build-web.js fills in BUILD and FILES.
const CACHE = 'hoard-' + "3ef32925625e";
const FILES = ["apple-touch-icon.png","barcode-reader.js","blokees-collection (1).html","blokees-data.js","blurry-isbn.js","book-details.js","book-scan.js","book-shelf.js","book-worm-collection.html","book-worm-io.js","boom-sticks-collection.html","card-collector-app (1).html","card-images.js","card-photos.js","collector-store.js","comic-issue.js","dcc-data.js","dcc.js","hoard-cloud.js","icon-512.png","index (1).html","index.html","lego-collection (1).html","lego-cutout.js","lorcana-decks-data.js","lorcast.js","manifest.webmanifest","milwaukee-collection.html","milwaukee.js","patch-notes.js","phone.js","rebrickable.js","scryfall.js","starrealms.js","starwars-decks-data.js","storage-collection.html","support.html","swudb.js","tailwind.css","tcgcsv.js","user-guide.js","vehicle-files.js","vehicles-collection.html","webapp.js","xmen-data.js","xmen-uxn.js","xmen.js"];

self.addEventListener('install', (e) => {
    e.waitUntil(caches.open(CACHE)
        .then((c) => c.addAll(FILES.map((f) => new Request(encodeURIComponent(f), { cache: 'no-cache' }))))
        .then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
    // Only this folder's old copies: another build of Hoard may live next to this one.
    e.waitUntil(caches.keys()
        .then((keys) => Promise.all(keys.filter((k) => k.startsWith('hoard-') && k !== CACHE).map(async (k) => {
            const first = (await (await caches.open(k)).keys())[0];
            if (!first || new URL('.', first.url).href === self.registration.scope) await caches.delete(k);
        })))
        .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
    const url = new URL(e.request.url);
    if (e.request.method !== 'GET' || !url.href.startsWith(self.registration.scope)) return;
    e.respondWith((async () => {
        const cache = await caches.open(CACHE);
        const saved = await cache.match(e.request, { ignoreSearch: true });
        const fresh = fetch(new Request(url.href, { cache: 'no-cache' }));
        if (!saved) return fresh;
        fresh.catch(() => {});
        // A very slow connection counts as none.
        const slow = new Promise((resolve) => setTimeout(() => resolve(null), 4000));
        try {
            const res = await Promise.race([fresh, slow]);
            return res && res.ok ? res : saved;
        } catch { return saved; }
    })());
});

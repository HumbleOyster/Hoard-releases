// Hoard's own online library of card pictures (window.CardImages, 1.9.28, Bob's request).
// Pictures live in Bob's Supabase project, in the public Storage bucket 'card-images'
// (docs/supabase-card-images.sql), one file per card side: '<game>/<card id>-<side>.jpg',
// e.g. 'dcc/dcc1-011-front.jpg', 'dcc/dcc1-011-back.jpg', 'dcc/dcc1-011-emerald.jpg'.
// Anyone can read them; only an app owner (public.app_owners, same as Request a Mod) can add them.
// Pages ask `load(game)` once for the list of saved files, then `url(game, file, fallback)` gives
// the online copy when it's saved and the original website's picture until then.
// `mirror()` (owner only) copies the missing ones: download from the original site, upload here,
// one at a time, 250 ms apart. Also loads in Node for testing (module.exports).
(function (root) {
    const BUCKET = 'card-images';
    const CACHE_MS = 10 * 60 * 1000;
    const saved = {};      // game -> Set of file names
    const loading = {};    // game -> Promise
    let ownerCheck = null; // { user, promise }

    function cloud() { return root.HoardCloud; }
    function base() { return cloud().CONFIG.url; }
    function publicUrl(game, file) {
        return `${base()}/storage/v1/object/public/${BUCKET}/${encodeURIComponent(game)}/${encodeURIComponent(file)}`;
    }

    function sessionGet(game) {
        try {
            const raw = root.sessionStorage && root.sessionStorage.getItem(`hoard-card-images:${game}`);
            const v = raw ? JSON.parse(raw) : null;
            return v && Date.now() - v.at < CACHE_MS ? v.files : null;
        } catch { return null; }
    }
    function sessionPut(game) {
        try { root.sessionStorage && root.sessionStorage.setItem(`hoard-card-images:${game}`, JSON.stringify({ at: Date.now(), files: [...saved[game]] })); } catch { /* not important */ }
    }

    // The list of files already saved for a game (Set). Never throws: offline means "none saved".
    async function load(game, opts = {}) {
        if (saved[game] && !opts.force) return saved[game];
        if (!opts.force) {
            const cached = sessionGet(game);
            if (cached) return (saved[game] = new Set(cached));
            if (loading[game]) return loading[game];
        }
        const f = opts.fetchImpl || root.fetch;
        loading[game] = (async () => {
            const files = new Set();
            try {
                for (let offset = 0; offset < 20000; offset += 1000) {
                    const res = await f(`${base()}/storage/v1/object/list/${BUCKET}`, {
                        method: 'POST',
                        headers: { apikey: cloud().CONFIG.key, 'Content-Type': 'application/json' },
                        body: JSON.stringify({ prefix: game, limit: 1000, offset, sortBy: { column: 'name', order: 'asc' } })
                    });
                    if (!res.ok) break;
                    const rows = await res.json();
                    (rows || []).forEach(r => { if (r && r.name && r.id) files.add(r.name); });
                    if (!rows || rows.length < 1000) break;
                }
            } catch { /* offline or the bucket isn't there yet: use the original pictures */ }
            saved[game] = files;
            sessionPut(game);
            delete loading[game];
            return files;
        })();
        return loading[game];
    }

    function has(game, file) { return !!(saved[game] && saved[game].has(file)); }
    function url(game, file, fallback) { return has(game, file) ? publicUrl(game, file) : (fallback || ''); }
    function count(game) { return saved[game] ? saved[game].size : 0; }

    // Can this local user add pictures? (Signed in online, and an app owner.)
    function canSave(localUserId) {
        const link = cloud() && cloud().getLink(localUserId);
        if (!link || !link.refreshToken) return Promise.resolve(false);
        if (!ownerCheck || ownerCheck.user !== localUserId) {
            ownerCheck = { user: localUserId, promise: cloud().isAppOwner(localUserId).catch(() => false) };
        }
        return ownerCheck.promise;
    }

    async function upload(localUserId, game, file, blob, opts = {}) {
        const f = opts.fetchImpl || root.fetch;
        const token = await cloud().accessToken(localUserId, opts);
        const res = await f(`${base()}/storage/v1/object/${BUCKET}/${encodeURIComponent(game)}/${encodeURIComponent(file)}`, {
            method: 'POST',
            headers: { apikey: cloud().CONFIG.key, Authorization: `Bearer ${token}`, 'Content-Type': blob.type || 'image/jpeg', 'x-upsert': 'true', 'cache-control': '31536000' },
            body: blob
        });
        if (!res.ok) {
            let msg = '';
            try { const j = await res.json(); msg = j.message || j.error || ''; } catch { /* no body */ }
            if (/bucket not found/i.test(msg)) throw new Error('The online picture library isn\'t set up yet. Bob needs to run docs/supabase-card-images.sql in Supabase once.');
            if (res.status === 401 || res.status === 403 || /row-level security|unauthorized/i.test(msg)) throw new Error('Only Hoard\'s owner can add pictures to the online library (or the online sign-in ran out).');
            throw new Error(`The online service said: ${msg || `error ${res.status}`}`);
        }
        saved[game] = saved[game] || new Set();
        saved[game].add(file);
        sessionPut(game);
    }

    // Copy every missing picture: items = [{ file, source }]. onProgress({ done, total, saved, failed, current }).
    // Stops at the first problem with the online side (not set up, not allowed); a picture the original site
    // doesn't have is skipped and counted as failed.
    async function mirror(localUserId, game, items, onProgress, opts = {}) {
        await load(game, { force: true, fetchImpl: opts.fetchImpl });
        const todo = items.filter(it => it.source && !has(game, it.file));
        const f = opts.fetchImpl || root.fetch;
        const wait = opts.delay === undefined ? 250 : opts.delay;
        const p = { done: 0, total: todo.length, saved: 0, failed: 0, current: '' };
        for (const it of todo) {
            if (opts.signal && opts.signal.aborted) break;
            p.current = it.file;
            onProgress && onProgress({ ...p });
            let blob = null;
            try {
                const res = await f(it.source);
                if (res.ok) blob = await res.blob();
            } catch { blob = null; }
            if (blob && blob.size) {
                await upload(localUserId, game, it.file, blob, opts);
                p.saved += 1;
            } else {
                p.failed += 1;
            }
            p.done += 1;
            onProgress && onProgress({ ...p });
            if (wait) await new Promise(r => setTimeout(r, wait));
        }
        p.current = '';
        return p;
    }

    const api = { BUCKET, publicUrl, load, has, url, count, canSave, upload, mirror };
    root.CardImages = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);

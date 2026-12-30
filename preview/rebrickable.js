// LEGO catalog for the LEGO page, from Rebrickable's free database downloads
// (https://rebrickable.com/downloads/). Rebrickable publishes every official LEGO set, theme and
// minifigure as gzipped CSV files that anyone can download without an account. We download them
// at most once a week, keep a compact copy in IndexedDB (never localStorage, so it can't crowd out
// saved collections) and load set and minifigure pictures straight from Rebrickable's CDN.
// If a download fails we keep using the last copy we have; with no copy at all the page falls
// back to its small built-in list.
// Rebrickable has no prices, so sets from it carry none.
(function () {
    const BASE = 'https://cdn.rebrickable.com/media/downloads/';
    const MAX_AGE = 7 * 24 * 60 * 60 * 1000;
    const DB_NAME = 'hoard-rebrickable';
    const STORE = 'cache';
    const KEY = 'catalog-v1';

    function openDb() {
        return new Promise((resolve) => {
            try {
                const req = indexedDB.open(DB_NAME, 1);
                req.onupgradeneeded = () => req.result.createObjectStore(STORE);
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => resolve(null);
            } catch (e) { resolve(null); }
        });
    }

    async function cacheGet(key) {
        const db = await openDb();
        if (!db) return null;
        return new Promise((resolve) => {
            try {
                const req = db.transaction(STORE, 'readonly').objectStore(STORE).get(key);
                req.onsuccess = () => resolve(req.result || null);
                req.onerror = () => resolve(null);
            } catch (e) { resolve(null); }
        });
    }

    async function cacheSet(key, value) {
        const db = await openDb();
        if (!db) return;
        await new Promise((resolve) => {
            try {
                const tx = db.transaction(STORE, 'readwrite');
                tx.objectStore(STORE).put(value, key);
                tx.oncomplete = tx.onerror = tx.onabort = () => resolve();
            } catch (e) { resolve(); }
        });
    }

    // RFC 4180 CSV: quoted fields may hold commas, quotes ("") and line breaks.
    function parseCsv(text) {
        const rows = [];
        let row = [], field = '', i = 0, quoted = false;
        const n = text.length;
        while (i < n) {
            const ch = text[i];
            if (quoted) {
                if (ch === '"') {
                    if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
                    quoted = false; i++; continue;
                }
                field += ch; i++; continue;
            }
            if (ch === '"') { quoted = true; i++; continue; }
            if (ch === ',') { row.push(field); field = ''; i++; continue; }
            if (ch === '\r') { i++; continue; }
            if (ch === '\n') { row.push(field); rows.push(row); row = []; field = ''; i++; continue; }
            field += ch; i++;
        }
        if (field !== '' || row.length) { row.push(field); rows.push(row); }
        const header = rows.shift() || [];
        return rows.filter(r => r.length > 1 || r[0]).map(r => {
            const o = {};
            header.forEach((h, k) => { o[h.trim()] = r[k] ?? ''; });
            return o;
        });
    }

    async function download(name) {
        const res = await fetch(BASE + name + '.csv.gz', { cache: 'no-store' });
        if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`);
        const buf = new Uint8Array(await res.arrayBuffer());
        let text;
        // Gzip files start with 1f 8b. Some servers already unpack them on the way, so check.
        if (buf[0] === 0x1f && buf[1] === 0x8b) {
            const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'));
            text = await new Response(stream).text();
        } else {
            text = new TextDecoder().decode(buf);
        }
        return parseCsv(text);
    }

    // Shrink the CSVs into what the page needs.
    async function build() {
        const [themes, sets] = await Promise.all([download('themes'), download('sets')]);
        const catalog = {
            fetchedAt: Date.now(),
            themes: themes.map(t => ({ id: +t.id, name: t.name, parentId: t.parent_id ? +t.parent_id : null })),
            sets: sets.map(s => ({ n: s.set_num, name: s.name, year: +s.year || null, t: +s.theme_id, p: +s.num_parts || 0, img: s.img_url || '' })),
            figs: null,
            figInfo: null
        };
        // Minifigures per set. Optional: if these files fail we still have sets and themes.
        try {
            const [inventories, invFigs, minifigs] = await Promise.all([
                download('inventories'), download('inventory_minifigs'), download('minifigs')
            ]);
            // A set can have several inventory versions; use its first one.
            const invToSet = {};
            const bestVersion = {};
            inventories.forEach(inv => {
                const v = +inv.version || 1;
                if (bestVersion[inv.set_num] == null || v < bestVersion[inv.set_num].v) {
                    bestVersion[inv.set_num] = { v, id: inv.id };
                }
            });
            Object.entries(bestVersion).forEach(([setNum, b]) => { invToSet[b.id] = setNum; });
            const figs = {};
            invFigs.forEach(f => {
                const setNum = invToSet[f.inventory_id];
                if (!setNum) return;
                (figs[setNum] = figs[setNum] || []).push([f.fig_num, +f.quantity || 1]);
            });
            const used = new Set();
            Object.values(figs).forEach(list => list.forEach(([fig]) => used.add(fig)));
            const figInfo = {};
            minifigs.forEach(m => { if (used.has(m.fig_num)) figInfo[m.fig_num] = [m.name, m.img_url || '']; });
            catalog.figs = figs;
            catalog.figInfo = figInfo;
        } catch (e) {
            console.warn('Rebrickable minifigures not loaded:', e);
        }
        return catalog;
    }

    let pending = null;

    // Returns { catalog, stale, error }. catalog is null only when nothing has ever downloaded.
    // onUpdate(catalog) is called if a fresher copy arrives after a cached one was returned.
    async function loadCatalog({ onUpdate } = {}) {
        const cached = await cacheGet(KEY);
        const fresh = cached && (Date.now() - cached.fetchedAt) < MAX_AGE;
        const refresh = () => {
            if (!pending) {
                pending = build().then(async c => { await cacheSet(KEY, c); return c; })
                    .finally(() => { pending = null; });
            }
            return pending;
        };
        if (fresh) return { catalog: cached, stale: false, error: null };
        if (cached) {
            // Show the old copy right away and swap in the new one when it arrives.
            refresh().then(c => onUpdate && onUpdate(c)).catch(e => console.warn('Rebrickable refresh failed:', e));
            return { catalog: cached, stale: true, error: null };
        }
        try {
            return { catalog: await refresh(), stale: false, error: null };
        } catch (e) {
            console.warn('Rebrickable download failed:', e);
            return { catalog: null, stale: false, error: e };
        }
    }

    window.Rebrickable = { loadCatalog, parseCsv };
})();

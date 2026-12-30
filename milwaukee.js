// Milwaukee tool catalog for the Milwaukee page (window.Milwaukee).
//
// Milwaukee has no public API or free database, so the catalog comes from Red Tool Store
// (redtoolstore.com), a Milwaukee-only dealer whose shop is on Shopify. Every Shopify shop serves
// its products as JSON (`/collections/<name>/products.json?limit=250&page=N`, CORS `*`), so we read
// a set of its collections (M12, M18, MX FUEL, batteries and chargers, PACKOUT, power tools, combo
// kits, lighting, outdoor power, hand tools, bags) one page at a time, 300 ms apart, at most once a
// week, and keep a compact copy in IndexedDB (`hoard-milwaukee`; never localStorage). If the
// download fails we keep using the last copy. Pictures load straight from the shop's CDN.
//
// Each tool: { id, m: model, n: name, p: platform ('M12' | 'M18' | 'MX FUEL' | 'M4' | 'USB' | ''),
//   f: FUEL (bool), c: category, k: 'Bare tool' | 'Kit' | '', img, $: price (number|null),
//   y: year listed }. Every PACKOUT tool counts as a storage piece on the page.
// Ids are `mw-<MODEL>` (e.g. mw-2767-20), so they don't depend on the shop; tools with no model
// number in their name use `mw-h-<shop handle>`.
(function (root) {
    const BASE = 'https://www.redtoolstore.com';
    const MAX_AGE = 7 * 24 * 60 * 60 * 1000;
    const DB_NAME = 'hoard-milwaukee';
    const STORE = 'cache';
    const KEY = 'catalog-v1';
    const GAP_MS = 300;

    // Shop collection -> what it tells us about the tools in it.
    const SOURCES = [
        { handle: 'packout-storage', hint: 'packout' },
        { handle: 'packout-rolling-storage', hint: 'packout' },
        { handle: 'packout-shop-storage', hint: 'packout' },
        { handle: 'packout-accessories', hint: 'packout' },
        { handle: 'milwaukee-packout-tool-boxes-on-sale', hint: 'packout' },
        { handle: 'batteries-and-chargers', hint: 'battery' },
        { handle: 'combo-kits', hint: 'combo' },
        { handle: 'mx-fuel', hint: 'power' },
        { handle: 'm18-tools', hint: 'power' },
        { handle: 'm12-tools', hint: 'power' },
        { handle: 'power-tools', hint: 'power' },
        { handle: 'lighting', hint: 'power' },
        { handle: 'outdoor-power-tools', hint: 'power' },
        { handle: 'hand-tools', hint: 'hand' },
        { handle: 'tool-belts-and-bags', hint: 'bags' }
    ];

    const CATEGORIES = ['Power Tools', 'Combo Kits', 'Batteries & Chargers', 'PACKOUT', 'Hand Tools', 'Bags & Apparel', 'Accessories', 'Other'];
    const PLATFORMS = ['M12', 'M18', 'MX FUEL', 'M4', 'USB'];

    function cleanTitle(t) {
        return String(t || '').replace(/[™®]/g, '').replace(/([A-Z]{3,})TM\b/g, '$1').replace(/\s+/g, ' ').trim();
    }

    // "Milwaukee 2767-20 M18 FUEL ..." -> 2767-20. Falls back to the picture's file name
    // ("Milwaukee-2848-20_01.jpg") when the title has no model.
    function modelOf(title, imgSrc) {
        const t = cleanTitle(title);
        const m = t.match(/^Milwaukee\s+([A-Z0-9]{1,6}(?:-[A-Z0-9]{1,6})+|\d{3,}[A-Z0-9]*|[A-Z]{2,5}\d{2,}[A-Z0-9]*|MXF[A-Z0-9]{1,8})\b/i);
        if (m && (/\d/.test(m[1]) || /^MXF/i.test(m[1]))) return m[1].toUpperCase();
        const f = String(imgSrc || '').match(/\/files\/(?:Milw(?:aukee)?-)([A-Z0-9]+(?:-[A-Z0-9]+)+)_\d/i);
        if (f && /\d/.test(f[1]) && /^Milwaukee\s/i.test(t)) return f[1].toUpperCase();
        return '';
    }

    function nameOf(title, model) {
        let n = cleanTitle(title).replace(/^Milwaukee\s+/i, '');
        if (model && n.toUpperCase().startsWith(model)) n = n.slice(model.length).trim();
        n = n.replace(/^Milwaukee\s+/i, '').replace(/^[-–,\s]+/, '');
        return n || cleanTitle(title);
    }

    function platformOf(title) {
        const t = cleanTitle(title);
        if (/\bMX\s*FUEL\b/i.test(t)) return 'MX FUEL';
        if (/\bM18\b/i.test(t)) return 'M18';
        if (/\bM12\b/i.test(t)) return 'M12';
        if (/\bM4\b/i.test(t)) return 'M4';
        if (/\bUSB\b/i.test(t) && /recharg|redlithium usb|usb rechargeable/i.test(t)) return 'USB';
        return '';
    }

    function kindOf(model, title) {
        if (/-20$/.test(model) || /\b(bare|tool only)\b/i.test(title)) return 'Bare tool';
        if (/-\d{2}[A-Z]*$/.test(model) && /\bkit\b/i.test(title)) return 'Kit';
        if (/\bkit\b/i.test(title) && platformOf(title)) return 'Kit';
        return '';
    }

    // Promotional bundles ("... w/ FREE 48-11-1850 Battery") aren't real products.
    function isPromoBundle(p) {
        const tags = (p.tags || []).map(t => String(t).toLowerCase());
        return /\bw\/?\s*free\b|\bwith free\b|\+\s*free\b/i.test(p.title || '') ||
            tags.includes('unpublished-test') || tags.includes('feed-cl1-isbundle');
    }

    function categoryOf(title, hints, tags, platform, model) {
        const t = cleanTitle(title);
        const tagSet = new Set((tags || []).map(x => String(x).toLowerCase()));
        const powered = !!platform || (hints.has('power') && !hints.has('hand'));
        // PACKOUT pieces; powered PACKOUT gear (radio, vacuum, fan, chargers...) stays with the tools.
        const poweredPackout = platform && /\b(radio|vacuum|vac|fan|charger|light|compressor|blower|speaker|heater|cooler|cooling)\b/i.test(t);
        if (/\bPACKOUT\b/i.test(t) && !poweredPackout) return 'PACKOUT';
        if (hints.has('packout') && !platform) return 'PACKOUT';
        // "Kit with 1 Battery" or "Vest with Battery and Charger" are tools, so only look before "w/" / "with".
        const head = t.split(/\s(?:w\/|with)\s?/i)[0];
        const powerWords = /\b(battery|batteries|charger|charging|power supply|starter kit|power station)\b/i;
        const toolWords = /\b(drill|driver|saw|wrench|light|grinder|hammer|nailer|vacuum|radio|fan|blower|combo|shear|vest|jacket|hoodie)\b/i;
        if ((hints.has('battery') || tagSet.has('batteries and chargers') || platform) && powerWords.test(head) && !toolWords.test(head)) return 'Batteries & Chargers';
        if (hints.has('combo') && (platform || /combo kit/i.test(t))) return 'Combo Kits';
        if (/combo kit/i.test(t)) return 'Combo Kits';
        if (tagSet.has('apparel') || /\b(heated|jacket|hoodie|vest|apparel)\b/i.test(t)) return 'Bags & Apparel';
        // Milwaukee's 48- / 49- numbers are accessories (boots, trimmer line, attachments, blades...).
        if (/^(48|49)-/.test(model || '') && powered) return 'Accessories';
        if (powered || /\b(cordless|corded|amp|volt)\b/i.test(t)) return 'Power Tools';
        if (hints.has('bags') || /\b(bag|backpack|tool belt|pouch|tote)\b/i.test(t)) return 'Bags & Apparel';
        if (hints.has('hand') || tagSet.has('hand tools')) return 'Hand Tools';
        if (tagSet.has('tool accessories') || tagSet.has('accessories')) return 'Accessories';
        return 'Other';
    }

    function imageOf(p) {
        const src = (p.images && p.images[0] && p.images[0].src) || '';
        return src;
    }

    // Shopify product (+ the collection hints it was found under) -> catalog tool.
    function toTool(p, hints) {
        const img = imageOf(p);
        const title = cleanTitle(p.title);
        const model = modelOf(title, img);
        const platform = platformOf(title);
        const category = categoryOf(title, hints, p.tags, platform, model);
        const v = (p.variants || [])[0] || {};
        const price = Number(v.price);
        const year = p.published_at ? Number(String(p.published_at).slice(0, 4)) || null : null;
        return {
            id: model ? `mw-${model}` : `mw-h-${p.handle}`,
            m: model,
            n: nameOf(title, model),
            p: platform,
            f: /\bFUEL\b/i.test(title) && platform !== 'MX FUEL',
            c: category,
            k: kindOf(model, title),
            img,
            $: Number.isFinite(price) && price > 0 ? price : null,
            y: year
        };
    }

    // Many shop collections overlap; keep one entry per id and merge what each source said.
    function buildCatalog(batches) {
        const byHandle = new Map();
        batches.forEach(({ hint, products }) => {
            (products || []).forEach(p => {
                if (!p || !p.title || isPromoBundle(p)) return;
                if (!/^Milwaukee\b/i.test(cleanTitle(p.title)) && String(p.vendor || '').toLowerCase() !== 'milwaukee') return;
                const e = byHandle.get(p.handle) || { p, hints: new Set() };
                e.hints.add(hint);
                byHandle.set(p.handle, e);
            });
        });
        const byId = new Map();
        byHandle.forEach(({ p, hints }) => {
            const tool = toTool(p, hints);
            const prev = byId.get(tool.id);
            // Same model twice (a re-listed product): keep the one with a picture and a price.
            if (!prev || (!prev.img && tool.img) || (prev.$ == null && tool.$ != null)) byId.set(tool.id, tool);
        });
        const tools = [...byId.values()].sort((a, b) => a.n.localeCompare(b.n));
        return { fetchedAt: Date.now(), source: 'redtoolstore.com', tools };
    }

    // ---- IndexedDB cache ----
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

    const sleep = (ms) => new Promise(r => setTimeout(r, ms));

    async function fetchCollection(handle, onPage) {
        const out = [];
        for (let page = 1; page <= 20; page++) {
            const res = await fetch(`${BASE}/collections/${handle}/products.json?limit=250&page=${page}`);
            if (res.status === 429) { await sleep(3000); page--; continue; }
            if (!res.ok) throw new Error(`${handle}: HTTP ${res.status}`);
            const json = await res.json();
            const list = json.products || [];
            // Keep only what we use; product pages carry long HTML descriptions.
            list.forEach(p => out.push({ title: p.title, handle: p.handle, vendor: p.vendor, tags: p.tags,
                published_at: p.published_at, images: (p.images || []).slice(0, 1).map(i => ({ src: i.src })),
                variants: (p.variants || []).slice(0, 1).map(v => ({ price: v.price })) }));
            if (onPage) onPage();
            await sleep(GAP_MS);
            if (list.length < 250) break;
        }
        return out;
    }

    async function build(onProgress) {
        const batches = [];
        let done = 0;
        for (const src of SOURCES) {
            try {
                const products = await fetchCollection(src.handle, () => onProgress && onProgress({ pages: ++done, collection: src.handle }));
                batches.push({ hint: src.hint, products });
            } catch (e) {
                // One missing collection shouldn't stop the rest (the shop renames them now and then).
                console.warn('Milwaukee catalog: skipped', src.handle, e);
            }
        }
        if (!batches.length) throw new Error("Can't reach redtoolstore.com");
        const catalog = buildCatalog(batches);
        if (catalog.tools.length < 100) throw new Error('The tool list came back almost empty.');
        return catalog;
    }

    let pending = null;

    // Returns { catalog, stale, error }. catalog is null only when nothing has ever downloaded.
    // onUpdate(catalog) is called when a fresher copy arrives after an older one was returned.
    async function loadCatalog({ onUpdate, onProgress, force } = {}) {
        const cached = await cacheGet(KEY);
        const fresh = cached && (Date.now() - cached.fetchedAt) < MAX_AGE;
        const refresh = () => {
            if (!pending) {
                pending = build(onProgress).then(async c => { await cacheSet(KEY, c); return c; })
                    .finally(() => { pending = null; });
            }
            return pending;
        };
        if (fresh && !force) return { catalog: cached, stale: false, error: null };
        if (cached) {
            refresh().then(c => onUpdate && onUpdate(c)).catch(e => console.warn('Milwaukee catalog refresh failed:', e));
            return { catalog: cached, stale: true, error: null };
        }
        try {
            return { catalog: await refresh(), stale: false, error: null };
        } catch (e) {
            console.warn('Milwaukee catalog download failed:', e);
            return { catalog: null, stale: false, error: e };
        }
    }

    // Smaller picture for tiles (Shopify's CDN resizes on request).
    function thumb(src, width = 400) {
        if (!src || !/cdn\.shopify\.com/.test(src)) return src || '';
        return src + (src.includes('?') ? '&' : '?') + 'width=' + width;
    }

    // Asks the shop's own search box (`/search/suggest.json`) for up to 10 products matching what was
    // typed. Used by Find Tools for tools that aren't in the downloaded list: the shop's collections
    // leave some tools out (2401-20 isn't in any of them). Returns tools in the catalog's shape.
    async function searchShop(query) {
        const q = String(query || '').trim();
        if (q.length < 3) return [];
        const url = `${BASE}/search/suggest.json?q=${encodeURIComponent(q)}&resources[type]=product&resources[limit]=10`;
        const res = await fetch(url);
        if (!res.ok) throw new Error(`redtoolstore.com search answered ${res.status}`);
        const json = await res.json();
        const products = ((json.resources || {}).results || {}).products || [];
        const hints = new Set(['power']);
        return products
            .map(p => ({ title: p.title, handle: p.handle, vendor: p.vendor, tags: p.tags || [],
                images: p.image ? [{ src: p.image }] : [], variants: [{ price: p.price }] }))
            .filter(p => p.title && !isPromoBundle(p) &&
                (/^Milwaukee\b/i.test(cleanTitle(p.title)) || String(p.vendor || '').toLowerCase() === 'milwaukee'))
            .map(p => toTool(p, hints));
    }

    const api = { loadCatalog, searchShop, buildCatalog, toTool, modelOf, nameOf, platformOf, categoryOf, kindOf, thumb, CATEGORIES, PLATFORMS, SOURCES };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    root.Milwaukee = api;
})(typeof window !== 'undefined' ? window : globalThis);

// TCGplayer card data (via tcgcsv.com) for the Transformers TCG section of Card Vault.
//
// tcgcsv.com republishes TCGplayer's public catalog and daily prices as plain JSON files,
// refreshed once a day around 20:00 UTC (https://tcgcsv.com/faq). We use it politely:
// - requests go out one at a time, at least 250 ms apart (the pace tcgcsv's own example uses);
// - everything is cached for 24 hours in IndexedDB, since the files only change once a day;
// - the desktop app sends a clear "Hoard" User-Agent to tcgcsv.com (see desktop/main.js);
// - card images load straight from TCGplayer's CDN.
(function () {
    const API = 'https://tcgcsv.com/tcgplayer';
    const MAX_AGE = 24 * 60 * 60 * 1000;
    const GAP = 250;

    // ---------- small IndexedDB cache ----------
    const DB_NAME = 'hoard-tcgcsv';
    const STORE = 'cache';
    let dbPromise = null;

    function openDb() {
        if (!dbPromise) {
            dbPromise = new Promise((resolve) => {
                try {
                    const req = indexedDB.open(DB_NAME, 1);
                    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
                    req.onsuccess = () => resolve(req.result);
                    req.onerror = () => resolve(null);
                } catch (e) {
                    resolve(null);
                }
            });
        }
        return dbPromise;
    }

    async function cacheGet(key) {
        const db = await openDb();
        if (!db) return null;
        return new Promise((resolve) => {
            try {
                const req = db.transaction(STORE, 'readonly').objectStore(STORE).get(key);
                req.onsuccess = () => resolve(req.result || null);
                req.onerror = () => resolve(null);
            } catch (e) {
                resolve(null);
            }
        });
    }

    async function cachePut(key, data) {
        const db = await openDb();
        if (!db) return;
        return new Promise((resolve) => {
            try {
                const tx = db.transaction(STORE, 'readwrite');
                tx.objectStore(STORE).put({ savedAt: Date.now(), data }, key);
                tx.oncomplete = () => resolve();
                tx.onerror = () => resolve();
            } catch (e) {
                resolve();
            }
        });
    }

    const isFresh = (entry) => entry && Date.now() - entry.savedAt < MAX_AGE;

    // ---------- polite, one-at-a-time requests ----------
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    let queue = Promise.resolve();
    let lastAt = 0;

    function request(url) {
        const run = async () => {
            for (let attempt = 0; attempt < 2; attempt++) {
                const wait = lastAt + GAP - Date.now();
                if (wait > 0) await sleep(wait);
                lastAt = Date.now();
                const res = await fetch(url, { headers: { Accept: 'application/json' } });
                if (res.status === 429) {
                    if (attempt === 0) { await sleep(30000); continue; }
                    throw new Error('TCGplayer data server asked us to slow down. Please try again in a minute.');
                }
                if (res.status === 404) return null;
                if (!res.ok) throw new Error(`TCGplayer data server returned an error (${res.status}).`);
                const body = await res.json();
                return (body && body.results) || [];
            }
        };
        const p = queue.then(run, run);
        queue = p.catch(() => {});
        return p;
    }

    // ---------- shaping ----------
    function ext(product, name) {
        const e = (product.extendedData || []).find(d => d.name === name);
        return e ? String(e.value) : '';
    }

    function num(v) {
        const n = parseFloat(v);
        return Number.isFinite(n) ? n : null;
    }

    // Only single cards: sealed products (boxes, packs, decks) have no card number.
    function trimCards(products, prices, set) {
        const priceBy = {};
        (prices || []).forEach(p => {
            const entry = priceBy[p.productId] || (priceBy[p.productId] = {});
            entry[String(p.subTypeName || 'Normal').toLowerCase()] = num(p.marketPrice);
        });
        return (products || [])
            .filter(p => ext(p, 'Number'))
            .map(p => {
                const price = priceBy[p.productId] || {};
                const cardType = ext(p, 'CardType');
                return {
                    id: `tcg-${p.productId}`,
                    name: p.name,
                    set: set.code,
                    setName: set.name,
                    collector_number: ext(p, 'Number'),
                    rarity: ext(p, 'Rarity').toLowerCase().replace(/\s+/g, '_'),
                    type: [cardType.replace(/ Card$/, ''), ext(p, 'SubType')].filter(Boolean).join(' - '),
                    stars: ext(p, 'Stars'),
                    cmc: num(ext(p, 'Stars')) || 0,
                    image: p.imageUrl || null,
                    price: price.normal ?? null,
                    price_foil: price.foil ?? null,
                };
            });
    }

    async function getGroups(categoryId) {
        const key = `groups:${categoryId}`;
        const cached = await cacheGet(key);
        if (isFresh(cached)) return cached.data;
        try {
            const groups = await request(`${API}/${categoryId}/groups`);
            await cachePut(key, groups);
            return groups;
        } catch (err) {
            if (cached) return cached.data;
            throw err;
        }
    }

    function trimSet(g) {
        return {
            id: String(g.groupId),
            groupId: g.groupId,
            code: g.abbreviation || String(g.groupId),
            name: g.name,
            card_count: 0,
            set_type: g.isSupplemental ? 'promo' : 'expansion',
            released_at: g.isSupplemental ? '' : String(g.publishedOn || '').slice(0, 10),
            icon_svg_uri: '',
            parent_set_code: null,
        };
    }

    async function getSetCards(categoryId, set) {
        const key = `cards:${categoryId}:${set.groupId}`;
        const cached = await cacheGet(key);
        if (isFresh(cached)) return cached.data;
        try {
            const products = await request(`${API}/${categoryId}/${set.groupId}/products`);
            const prices = await request(`${API}/${categoryId}/${set.groupId}/prices`);
            const cards = trimCards(products, prices, set);
            await cachePut(key, cards);
            return cards;
        } catch (err) {
            if (cached) return cached.data;
            throw err;
        }
    }

    // Sets with their card counts filled in (that needs each set's card list, which is cached
    // and reused when the set is opened).
    async function getSets(categoryId) {
        const sets = (await getGroups(categoryId)).map(trimSet)
            .sort((a, b) => String(b.released_at || '0').localeCompare(String(a.released_at || '0')));
        for (const set of sets) {
            try {
                set.card_count = (await getSetCards(categoryId, set)).length;
            } catch (e) {
                set.card_count = 0;
            }
        }
        return sets.filter(s => s.card_count > 0);
    }

    // Searches the cached card lists of every set (TCGplayer data has no search endpoint).
    async function searchCards(categoryId, query) {
        const q = query.trim().toLowerCase();
        const all = [];
        for (const set of await getSets(categoryId)) all.push(...await getSetCards(categoryId, set));
        return all.filter(c => c.name.toLowerCase().includes(q) || c.type.toLowerCase().includes(q));
    }

    // One game's view of the data, shaped like the Scryfall / swu-db clients.
    function forCategory(categoryId) {
        const sets = () => getSets(categoryId);
        return {
            getSets: sets,
            getSetCards: async (code) => {
                const set = (await sets()).find(s => s.code === code);
                return set ? getSetCards(categoryId, set) : [];
            },
            searchCards: (query) => searchCards(categoryId, query),
        };
    }

    window.TcgCsv = { forCategory, TRANSFORMERS: 57 };
})();

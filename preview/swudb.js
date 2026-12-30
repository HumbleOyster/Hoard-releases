// swu-db.com data for the Star Wars: Unlimited section of Card Vault.
//
// Polite use of https://www.swu-db.com/api (it publishes no rate limit, so we copy Scryfall's):
// - requests go out one at a time, at least 150 ms apart;
// - an HTTP 429 is respected: we wait 30 seconds before trying once more;
// - downloaded data is cached for 24 hours in IndexedDB (prices are daily market prices);
// - card images load straight from cdn.swu-db.com.
(function () {
    const API = 'https://api.swu-db.com';
    const MAX_AGE = 24 * 60 * 60 * 1000;
    const GAP = 150;

    // ---------- small IndexedDB cache ----------
    const DB_NAME = 'hoard-swudb';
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
                    throw new Error('swu-db asked us to slow down. Please try again in a minute.');
                }
                if (res.status === 404) return null;
                if (!res.ok) throw new Error(`swu-db returned an error (${res.status}).`);
                return res.json();
            }
        };
        const p = queue.then(run, run);
        queue = p.catch(() => {});
        return p;
    }

    // ---------- shaping ----------
    // "7/11/25" -> "2025-07-11"
    function isoDate(d) {
        const m = String(d || '').match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
        if (!m) return '';
        const year = m[3].length === 2 ? '20' + m[3] : m[3];
        return `${year}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`;
    }

    function trimSet(s) {
        return {
            id: s.setId,
            code: s.setId,
            name: s.fullName,
            card_count: s.numberCards || 0,
            set_type: s.isBaseSet ? 'main' : (s.parentSetId ? 'promo' : 'other'),
            released_at: isoDate(s.releaseDate),
            icon_svg_uri: '',
            parent_set_code: s.parentSetId || null,
        };
    }

    function priceOf(v) {
        const n = parseFloat(v);
        return Number.isFinite(n) ? n : null;
    }

    function lower(v) {
        return String(v || '').toLowerCase();
    }

    // What the deck builder needs beyond the card's face: where a unit fights, its traits, and the copy limit
    // some cards print for themselves ("A deck can have up to 15 copies of this card").
    function deckFields(c) {
        const own = String(c.FrontText || '').match(/up to (\d+) copies of this card/i);
        return {
            arena: (Array.isArray(c.Arenas) ? c.Arenas : []).join('/'),
            traits: (Array.isArray(c.Traits) ? c.Traits : []).join(' '),
            copy_limit: own ? parseInt(own[1], 10) : 0,
        };
    }

    // One of swu-db's entries as a Card Vault card. A foil's price is its foil price.
    function toCard(c, foil) {
        const variant = String(c.VariantType || 'Normal');
        return {
            id: `swu-${c.Set}-${c.Number}`,
            name: c.Subtitle ? `${c.Name} - ${c.Subtitle}` : c.Name,
            set: c.Set,
            setName: '',
            collector_number: String(c.Number || ''),
            rarity: lower(c.Rarity),
            variant: variant === 'Normal' ? '' : variant,
            type: c.Type || '',
            aspect: Array.isArray(c.Aspects) && c.Aspects.length ? c.Aspects.join('/') : 'Neutral',
            cost: c.Cost != null ? String(c.Cost) : '',
            cmc: Number.isFinite(parseInt(c.Cost, 10)) ? parseInt(c.Cost, 10) : 0,
            power: c.Power != null ? String(c.Power) : null,
            hp: c.HP != null ? String(c.HP) : null,
            image: c.FrontArt || null,
            landscape: /^(leader|base)$/i.test(c.Type || ''),
            price: foil ? null : priceOf(c.MarketPrice),
            price_foil: foil ? priceOf(c.MarketPrice) : null,
            ...deckFields(c),
        };
    }

    // swu-db lists a foil printing as its own entry. We fold each foil into its non-foil card, so one card
    // carries both counters and both prices, like Magic. Up to Twilight of the Republic a foil has the
    // plain card's number with an "F" on the end; from Jump to Lightspeed on it has a number of its own,
    // and belongs to the card with the same name and type in the same style ("Foil" -> normal,
    // "Hyperspace Foil" -> Hyperspace, "Prestige Foil" -> Prestige). `foil_number` keeps the foil's number.
    function trimCards(list) {
        const cards = [];
        const byNumber = {};
        const byName = {};
        const foils = [];
        const nameKey = (c, style) => [c.Set, style, c.Name, c.Subtitle || '', c.Type || ''].join('|');
        (list || []).forEach(c => {
            const style = String(c.VariantType || 'Normal');
            if (/foil/i.test(style)) { foils.push(c); return; }
            const card = toCard(c, false);
            byNumber[`${c.Set}-${c.Number}`] = card;
            (byName[nameKey(c, style)] = byName[nameKey(c, style)] || []).push(card);
            cards.push(card);
        });
        foils.forEach(c => {
            const number = String(c.Number || '');
            const style = String(c.VariantType).replace(/\s*foil\s*/i, '').trim() || 'Normal';
            const same = byName[nameKey(c, style)] || [];
            const base = (/F$/i.test(number) && byNumber[`${c.Set}-${number.slice(0, -1)}`])
                || (same.length === 1 && !same[0].foil_number ? same[0] : null);
            if (base) {
                base.price_foil = priceOf(c.MarketPrice);
                base.foil_number = number;
            } else {
                // A foil with no plain version: list it on its own, counted in the foil column.
                cards.push(toCard(c, true));
            }
        });
        return cards;
    }

    // ---------- main cards, Hyperspace, Showcase, Prestige (Bob's call, 1.9.42) ----------
    // A main set is shown as separate groups, like Collectors in Magic: its normal cards, then one
    // group for each special style. Serialized cards are apart from Prestige, so Prestige can be finished.
    // Tokens, normal and Hyperspace, are one group (Bob's call, 1.9.43): the main cards are then the set's printed count.
    const PART_ORDER = ['Hyperspace', 'Showcase', 'Prestige', 'Serialized', 'Tokens'];

    function partsOf(set, cards) {
        const parts = { main: [] };
        cards.forEach(c => {
            const style = /token/i.test(c.type) ? 'Tokens' : /serialized/i.test(c.variant) ? 'Serialized' : c.variant.replace(/\s*foil\s*/i, '').trim();
            const name = set.set_type === 'main' && style ? style : 'main';
            (parts[name] = parts[name] || []).push(c.id);
        });
        return parts;
    }

    // Puts a set's groups in the set list: the set itself keeps the main cards, and each group follows it as
    // a set of its own (`splitOf`). Sets already in the list are updated in place. Returns true if anything changed.
    function applyParts(sets, set, parts) {
        let changed = false;
        const update = (s, ids) => {
            if (s.cardIds && s.cardIds.join() === ids.join()) return;
            s.cardIds = ids;
            s.card_count = ids.length;
            changed = true;
        };
        update(set, parts.main);
        set.noCards = !parts.main.length && set.set_type !== 'main';
        set.splitMain = true;
        const names = Object.keys(parts).filter(n => n !== 'main');
        const place = n => (PART_ORDER.indexOf(n) + 1) || PART_ORDER.length + 1;
        names.sort((a, b) => place(a) - place(b)).forEach((name, i) => {
            const id = `${set.id}~${name.toLowerCase()}`;
            let part = sets.find(s => s.id === id);
            if (!part) {
                part = { ...set, id, code: id, name: `${set.name} ${name}`, set_type: `${name.replace(/s$/, '')} cards`, parent_set_code: set.code,
                    splitOf: set, splitMain: false, partOrder: place(name), hide_code: true, cardIds: null };
                sets.splice(sets.indexOf(set) + 1 + i, 0, part);
            }
            update(part, parts[name]);
        });
        return changed;
    }

    // Works out a set's groups from its downloaded cards and updates the set list. swu-db names a promo set
    // (Spark of Rebellion - OP Promo - Judge) that it has no cards for: such a set is marked `noCards`, which
    // keeps it off the Sets page until swu-db adds them. A set that had cards before keeps its count.
    function updateSet(sets, set, cards) {
        if (!cards.length && (set.set_type === 'main' || (set.cardIds && set.cardIds.length))) return false;
        return applyParts(sets, set, partsOf(set, cards));
    }

    // swu-db's own card count (numberCards) leaves out tokens and special styles, so the groups of each
    // set whose cards were ever downloaded are remembered and used from the start (however old they are).
    async function withParts(sets) {
        const known = await Promise.all(sets.map(s => cacheGet(`parts2:${s.code}`)));
        const out = sets.slice();
        sets.forEach((s, i) => { if (known[i] && known[i].data) applyParts(out, s, known[i].data); });
        return out;
    }

    // ---------- public API ----------
    async function getSets() {
        return withParts(await listSets());
    }

    async function listSets() {
        const cached = await cacheGet('sets');
        if (isFresh(cached)) return cached.data;
        try {
            const body = await request(`${API}/sets`);
            const seen = new Set();
            const sets = (Array.isArray(body) ? body : (body && body.data) || [])
                .filter(s => s && s.setId && s.numberCards > 0)
                .map(trimSet)
                .filter(s => (seen.has(s.code) ? false : (seen.add(s.code), true)))
                // Newest first, like the Magic list; sets with no date go last.
                .sort((a, b) => String(b.released_at || '0').localeCompare(String(a.released_at || '0')));
            await cachePut('sets', sets);
            return sets;
        } catch (err) {
            if (cached) return cached.data;
            throw err;
        }
    }

    // Two pages of the app asking for the same set at once share one download.
    const loading = {};
    function getSetCards(code) {
        if (!loading[code]) loading[code] = fetchSetCards(code).finally(() => { delete loading[code]; });
        return loading[code];
    }

    async function fetchSetCards(code) {
        const key = `set4:${code}`;
        const cached = await cacheGet(key);
        if (isFresh(cached)) return cached.data;
        try {
            const body = await request(`${API}/cards/${encodeURIComponent(code.toLowerCase())}?format=json`);
            const cards = trimCards(body && body.data);
            await cachePut(key, cards);
            const set = (await listSets().catch(() => [])).find(s => s.code === code);
            if (set && (cards.length || (set.set_type !== 'main' && !(await cacheGet(`parts2:${code}`))))) {
                await cachePut(`parts2:${code}`, partsOf(set, cards));
            }
            return cards;
        } catch (err) {
            if (cached) return cached.data;
            throw err;
        }
    }

    async function searchCards(query) {
        const key = `search3:${query.toLowerCase()}`;
        const cached = await cacheGet(key);
        if (isFresh(cached)) return cached.data;
        const body = await request(`${API}/cards/search?q=${encodeURIComponent(query)}&format=json`);
        const cards = await foldLooseFoils(trimCards(body && body.data));
        await cachePut(key, cards);
        return cards;
    }

    // A search can find a foil without its plain card; show the plain card from the set's list instead.
    async function foldLooseFoils(cards) {
        const out = [];
        for (const card of cards) {
            let use = card;
            if (/foil/i.test(card.variant)) {
                const list = await getSetCards(card.set).catch(() => []);
                use = list.find(c => c.foil_number === card.collector_number) || card;
            }
            if (!out.some(c => c.id === use.id)) out.push(use);
        }
        return out;
    }

    window.SwuDb = { getSets, getSetCards, searchCards, updateSet };
})();

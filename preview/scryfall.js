// Scryfall data for the Magic: The Gathering pages of Card Vault.
//
// Follows Scryfall's API guidance (https://scryfall.com/docs/api/rate-limits):
// - requests go out one at a time, at most 2 a second for /cards/search and 10 a second otherwise;
// - an HTTP 429 is respected: we wait 30 seconds before trying once more;
// - downloaded data is cached for 24 hours (in IndexedDB, so it never crowds out saved collections);
// - card images come straight from the cards.scryfall.io CDN, which has no rate limit.
(function () {
    const API = 'https://api.scryfall.com';
    const CACHE_HOURS = 24;
    const MAX_AGE = CACHE_HOURS * 60 * 60 * 1000;
    const GAP_SEARCH = 550;   // ms between /cards/search requests (limit: 2 per second)
    const GAP_OTHER = 120;    // ms between other requests (limit: 10 per second)

    // ---------- small IndexedDB cache ----------
    const DB_NAME = 'hoard-scryfall';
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
    let lastSearchAt = 0;
    let lastOtherAt = 0;

    function request(url, body) {
        const run = async () => {
            const isSearch = url.includes('/cards/search');
            for (let attempt = 0; attempt < 2; attempt++) {
                const last = isSearch ? lastSearchAt : lastOtherAt;
                const wait = last + (isSearch ? GAP_SEARCH : GAP_OTHER) - Date.now();
                if (wait > 0) await sleep(wait);
                if (isSearch) lastSearchAt = Date.now(); else lastOtherAt = Date.now();

                const res = await fetch(url, body
                    ? { method: 'POST', headers: { Accept: 'application/json;q=0.9,*/*;q=0.8', 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
                    : { headers: { Accept: 'application/json;q=0.9,*/*;q=0.8' } });
                if (res.status === 429) {
                    if (attempt === 0) { await sleep(30000); continue; }
                    throw new Error('Scryfall asked us to slow down. Please try again in a minute.');
                }
                if (res.status === 404) return null; // Scryfall's "no cards matched"
                if (!res.ok) throw new Error(`Scryfall returned an error (${res.status}).`);
                return res.json();
            }
        };
        const p = queue.then(run, run);
        queue = p.catch(() => {});
        return p;
    }

    // ---------- shaping ----------
    function trimSet(s) {
        return {
            id: s.code,
            code: s.code,
            name: s.name,
            card_count: s.card_count,
            set_type: s.set_type,
            released_at: s.released_at || '',
            icon_svg_uri: s.icon_svg_uri || '',
            digital: !!s.digital,
            parent_set_code: s.parent_set_code || null,
        };
    }

    function faceImage(face) {
        return face && face.image_uris ? face.image_uris.normal : null;
    }

    function priceOf(c, key) {
        const v = c.prices && c.prices[key] != null ? parseFloat(c.prices[key]) : NaN;
        return Number.isFinite(v) ? v : null;
    }

    function trimCard(c) {
        const faces = c.card_faces || [];
        const front = faces[0] || {};
        // Secret Lair cards are filed under their drop (or a yearly subset); see splitSecretLair.
        const sldSet = c.set === SLD ? secretLairSetFor(c) : null;
        return {
            id: c.id,
            // Universes Beyond printings carry their own printed name (e.g. "He-Man, Champion of
            // Eternia" on Winota); show that, with the Magic name in brackets.
            name: c.flavor_name ? `${c.flavor_name} (${c.name})` : c.name,
            set: sldSet ? sldSet.code : c.set,
            setName: sldSet ? sldSet.name : c.set_name,
            collector_number: c.collector_number,
            rarity: c.rarity,
            mana_cost: c.mana_cost != null ? c.mana_cost : (front.mana_cost || ''),
            cmc: typeof c.cmc === 'number' ? c.cmc : 0,
            type: c.type_line || front.type_line || '',
            colors: c.colors || front.colors || [],
            color_identity: c.color_identity || [],
            // Deck-building rules (formats the card is legal / restricted in, special copy limits).
            legal: Object.keys(c.legalities || {}).filter((k) => c.legalities[k] === 'legal').join(' '),
            restricted: Object.keys(c.legalities || {}).filter((k) => c.legalities[k] === 'restricted').join(' '),
            ...deckRuleFlags(c),
            image: (c.image_uris && c.image_uris.normal) || faceImage(faces[0]),
            backImage: c.image_uris ? null : faceImage(faces[1]),
            scryfall_uri: c.scryfall_uri,
            price: priceOf(c, 'usd'),
            price_foil: priceOf(c, 'usd_foil') != null ? priceOf(c, 'usd_foil') : priceOf(c, 'usd_etched'),
            // Finishes the printing comes in: 'nonfoil', 'foil', 'etched' (etched counts on the Foil counter).
            ...(Array.isArray(c.finishes) && c.finishes.length ? { finishes: c.finishes.slice() } : {}),
            // Tokens this card makes (Scryfall's related cards); used to list a deck's tokens.
            ...(tokenParts(c).length ? { token_parts: tokenParts(c) } : {}),
            // Borderless, showcase, extended art or full art (not a basic land): the collector-booster
            // look. Used to split a set into its main cards and its collector cards (collectorSplit).
            ...(isCollectorArt(c) ? { collector_art: true } : {}),
            // A promo printed with the set's own numbers but sold outside its boosters (bundle, buy-a-box,
            // promo pack, Planeswalker deck...): gets its own Box Promos tile, so it never counts against
            // the main set (Bob's call).
            ...(isBoxPromo(c) ? { box_promo: true } : {}),
        };
    }

    const BOX_PROMO_TYPES = ['bundle', 'buyabox', 'promopack', 'planeswalkerdeck', 'starterdeck', 'intropack',
        'prerelease', 'release', 'datestamped', 'gameday', 'storechampionship', 'playerrewards'];
    function isBoxPromo(c) {
        return (c.promo_types || []).some((t) => BOX_PROMO_TYPES.includes(t));
    }

    function isCollectorArt(c) {
        const fx = c.frame_effects || [];
        return c.border_color === 'borderless' || fx.includes('extendedart') || fx.includes('showcase')
            || (!!c.full_art && !/Basic Land/.test(c.type_line || ''));
    }

    // "A deck can have any number of cards named ..." (or up to seven / nine), and "can be your commander".
    function deckRuleFlags(c) {
        const text = [c.oracle_text, ...((c.card_faces || []).map((f) => f.oracle_text))].filter(Boolean).join('\n');
        const out = {};
        const m = text.match(/A deck can have (any number|up to (\w+)) cards? named/i);
        if (m) out.copy_limit = m[2] ? ({ seven: 7, nine: 9 }[m[2].toLowerCase()] || 99) : 99;
        if (/can be your commander/i.test(text)) out.can_command = true;
        if (/\bPartner\b|Choose a Background|Friends forever|Doctor's companion/i.test(text)) out.partner = true;
        if (c.flavor_name) out.oracle_name = c.name;
        return out;
    }

    // Which counter a printing can be logged on. Scryfall's finishes: 'nonfoil' = Standard,
    // 'foil' or 'etched' = Foil. A card with no finishes saved (older data, other games) allows both.
    function hasFinish(card, type) {
        const f = card && Array.isArray(card.finishes) && card.finishes.length ? card.finishes : null;
        if (!f) return true;
        return type === 'foil' ? (f.includes('foil') || f.includes('etched')) : f.includes('nonfoil');
    }

    // A deck entry's foil flag, moved to the finish the printing really comes in.
    function fitFinish(card, foil) {
        if (foil && !hasFinish(card, 'foil')) return false;
        if (!foil && !hasFinish(card, 'standard')) return true;
        return !!foil;
    }

    function tokenParts(c) {
        return (c.all_parts || []).filter((p) => p.component === 'token' && p.id !== c.id).map((p) => ({ id: p.id, name: p.name }));
    }

    // ---------- Secret Lair ----------
    // Scryfall files every Secret Lair drop (thousands of cards, new drops every month) under one
    // set, "Secret Lair Drop", dated 2019, with nothing that says which drop a card came from.
    // MTGJSON's copy of the set does: each card lists its drop ("subsets", e.g. "Masters of the
    // Universe: By the Power of Grayskull!") and release date, plus its Scryfall id. So the
    // Secret Lair tile becomes a heading dated by its newest drop, with one subset per drop.
    // Cards that belong to no drop (bonus cards, extras) get one "extras" subset per year, and
    // cards newer than MTGJSON's copy get "New Secret Lair cards". If MTGJSON can't be reached,
    // the set is split by year instead, using Scryfall searches.
    const SLD = 'sld';
    const FIRST_SLD_YEAR = 2019;
    const PRINT_FLAGS = 'unique=prints&include_extras=true&include_variations=true';
    const MTGJSON_SLD = 'https://mtgjson.com/api/v5/SLD.json.gz';
    const SLD_NEW = 'sld-new';
    let sldById = null;      // Scryfall card id -> drop subset
    let sldNewSince = '';    // cards released after this date are "new" (not in MTGJSON yet)

    function slug(text) {
        return String(text).toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '');
    }

    function secretLairSetFor(c) {
        if (sldById && sldById[c.id]) return sldById[c.id];
        if (sldById && sldNewSince && String(c.released_at) > sldNewSince) return { code: SLD_NEW, name: 'New Secret Lair cards' };
        const year = c.released_at ? c.released_at.slice(0, 4) : '';
        return year ? { code: `${SLD}-${year}`, name: `Secret Lair Drop ${year}` } : null;
    }

    function rememberSecretLair(sets) {
        const index = {};
        let newest = '';
        sets.forEach((s) => {
            if (s.cardIds) s.cardIds.forEach((id) => { index[id] = { code: s.code, name: s.name }; });
            if (s.code === SLD && s.sld_newest) newest = s.sld_newest;
        });
        sldById = Object.keys(index).length ? index : null;
        sldNewSince = sldById ? newest : '';
    }

    function setQuery(code) {
        const m = /^sld-(\d{4})$/.exec(code);
        if (m) return `e:${SLD} year=${m[1]}`;
        if (code === SLD_NEW) return `e:${SLD} date>${sldNewSince || '2100-01-01'}`;
        return `e:${code}`;
    }

    async function loadMtgjsonSecretLair() {
        if (typeof DecompressionStream === 'undefined') throw new Error('no gzip support');
        const res = await fetch(MTGJSON_SLD);
        if (!res.ok) throw new Error(`MTGJSON returned ${res.status}`);
        const text = await new Response(res.body.pipeThrough(new DecompressionStream('gzip'))).text();
        const data = JSON.parse(text).data;
        // Tokens carry no drop name or date, so they get one subset of their own.
        const tokens = (data.tokens || []).map((t) => ({ ...t, subsets: ['Secret Lair tokens'], originalReleaseDate: '2019-12-02' }));
        return [...data.cards, ...tokens];
    }

    function dropSets(root, mtgCards) {
        const drops = {};
        const seen = new Set();
        let newest = '';
        mtgCards.forEach((c) => {
            const id = c.identifiers && c.identifiers.scryfallId;
            if (!id || seen.has(id)) return; // the two halves of a double-faced card share one id
            seen.add(id);
            const drop = c.subsets && c.subsets[0];
            if (c.originalReleaseDate && c.originalReleaseDate > newest) newest = c.originalReleaseDate;
            const year = (c.originalReleaseDate || root.released_at).slice(0, 4);
            // Bonus and extra cards are listed after the year's drops, so they're dated 1 January.
            const date = drop ? (c.originalReleaseDate || root.released_at) : `${year}-01-01`;
            const name = drop || `Bonus and extra cards ${year}`;
            const code = drop ? `sld:${slug(name)}` : `sld-x${year}`;
            const d = drops[code] || (drops[code] = { code, name, released_at: '', cardIds: [] });
            d.cardIds.push(id);
            if (date > d.released_at) d.released_at = date;
        });
        const list = Object.values(drops).map((d) => ({
            id: d.code, code: d.code, name: d.name, card_count: d.cardIds.length,
            set_type: 'secret_lair', released_at: d.released_at, icon_svg_uri: root.icon_svg_uri,
            digital: false, parent_set_code: SLD, hide_code: true, cardIds: d.cardIds,
        }));
        list.newest = newest; // the newest card MTGJSON knows; anything later is "new"
        return list;
    }

    async function yearSets(root) {
        const years = [];
        for (let y = new Date().getFullYear(); y >= FIRST_SLD_YEAR; y--) {
            const q = encodeURIComponent(setQuery(`${SLD}-${y}`));
            const body = await request(`${API}/cards/search?q=${q}&${PRINT_FLAGS}&order=released&dir=desc`);
            if (!body || !body.total_cards) continue;
            const newest = (body.data[0] && body.data[0].released_at) || `${y}-01-01`;
            years.push({
                id: `${SLD}-${y}`, code: `${SLD}-${y}`, name: `${root.name} ${y}`, card_count: body.total_cards,
                set_type: root.set_type, released_at: newest, icon_svg_uri: root.icon_svg_uri,
                digital: false, parent_set_code: SLD, hide_code: true,
            });
        }
        return years;
    }

    // Bob's call: every set that carries Scryfall's star symbol (Secret Lair's symbol, which
    // Scryfall also gives to promo series such as Friday Night Magic, Judge Gift Cards and
    // MagicFest) is listed inside the Secret Lair tile.
    const isStarSet = (s) => /\/sets\/star\.svg/.test(String(s.icon_svg_uri || ''));

    function gatherStarSets(sets) {
        return sets.map((s) => (s.code !== SLD && isStarSet(s) ? { ...s, parent_set_code: SLD, star_set: true } : s));
    }

    async function splitSecretLair(sets) {
        const root = sets.find((s) => s.code === SLD);
        if (!root) return sets;
        sets = gatherStarSets(sets);
        let subsets = [];
        let newest = '';
        try {
            subsets = dropSets(root, await loadMtgjsonSecretLair());
            newest = subsets.newest;
            const q = encodeURIComponent(`e:${SLD} date>${newest}`);
            const body = await request(`${API}/cards/search?q=${q}&${PRINT_FLAGS}&order=released&dir=desc`);
            if (body && body.total_cards) {
                subsets.push({
                    id: SLD_NEW, code: SLD_NEW, name: 'New Secret Lair cards', card_count: body.total_cards,
                    set_type: 'secret_lair', released_at: (body.data[0] && body.data[0].released_at) || newest,
                    icon_svg_uri: root.icon_svg_uri, digital: false, parent_set_code: SLD, hide_code: true,
                });
            }
        } catch (e) {
            subsets = await yearSets(root);
        }
        if (!subsets.length) return sets;
        subsets.sort((a, b) => String(b.released_at).localeCompare(String(a.released_at)) || a.name.localeCompare(b.name));
        // The old single set becomes a heading: its cards are all in the subsets.
        const heading = { ...root, name: 'Secret Lair', card_count: 0, released_at: subsets[0].released_at, heading: true, sld_newest: newest };
        const rest = sets.filter((s) => s.code !== SLD);
        const at = rest.findIndex((s) => String(s.released_at) <= heading.released_at);
        const pos = at === -1 ? rest.length : at;
        return [...rest.slice(0, pos), heading, ...subsets, ...rest.slice(pos)];
    }

    // A drop's cards, fetched by their Scryfall ids (75 per request, Scryfall's limit).
    async function getCardsById(ids, onProgress) {
        const cards = [];
        for (let i = 0; i < ids.length; i += 75) {
            const body = await request(`${API}/cards/collection`, { identifiers: ids.slice(i, i + 75).map((id) => ({ id })) });
            if (body && body.data) cards.push(...body.data.map(trimCard));
            if (onProgress) onProgress(cards.slice());
        }
        const num = (c) => parseInt(c.collector_number, 10) || 0;
        return cards.sort((a, b) => num(a) - num(b) || String(a.collector_number).localeCompare(String(b.collector_number)));
    }

    // Find printings for a scan import (TCG Archivist / ManaBox CSV rows). Each identifier is one of
    // {id}, {set, collector_number}, {name, set} or {name}, as Scryfall's /cards/collection takes them.
    // Returns one trimmed card (or null when Scryfall has no match) per identifier, in the same order.
    async function lookupCards(identifiers, onProgress) {
        const low = (v) => String(v == null ? '' : v).trim().toLowerCase();
        const keyOf = (i) => i.id ? 'id:' + low(i.id)
            : i.collector_number != null ? 'sn:' + low(i.set) + '|' + low(i.collector_number)
            : i.set ? 'ns:' + low(i.set) + '|' + low(i.name) : 'n:' + low(i.name);
        const names = (c) => [c.name, c.flavor_name, ...((c.card_faces || []).map((f) => f.name))].filter(Boolean).map(low);
        const unique = [];
        const seen = new Set();
        identifiers.forEach((i) => { const k = keyOf(i); if (!seen.has(k)) { seen.add(k); unique.push(i); } });
        const found = {};
        for (let n = 0; n < unique.length; n += 75) {
            const batch = unique.slice(n, n + 75);
            const body = await request(`${API}/cards/collection`, { identifiers: batch });
            const data = (body && body.data) || [];
            batch.forEach((i) => {
                const k = keyOf(i);
                const c = data.find((d) => {
                    if (i.id) return low(d.id) === low(i.id);
                    if (i.collector_number != null) return low(d.set) === low(i.set) && low(d.collector_number) === low(i.collector_number);
                    if (i.set && low(d.set) !== low(i.set)) return false;
                    return names(d).includes(low(i.name)) || low(d.name).startsWith(low(i.name) + ' //');
                });
                if (c) found[k] = trimCard(c);
            });
            if (onProgress) onProgress(Math.min(n + 75, unique.length), unique.length);
        }
        return identifiers.map((i) => found[keyOf(i)] || null);
    }

    // ---------- Universes Beyond ----------
    // Scryfall's set list doesn't say which sets are Universes Beyond (crossovers), but its card
    // search does (is:ub). These parent sets were checked by hand in December 2026; any main or
    // commander set released after that is checked with one search when the set list loads.
    const UB_SETS = ['40k', 'acr', 'fin', 'hob', 'ltr', 'mar', 'mdd', 'msh', 'pip', 'spm', 'tla', 'tmt', 'trk', 'who'];
    // Crossover sets that Scryfall files under the Magic set they were released with (The Brothers'
    // War, The Lost Caverns of Ixalan). They get their own Universes Beyond tile, tokens included.
    const UB_OWN_TILE = ['bot', 'rex'];
    const UB_CHECKED_UNTIL = '2026-12-10';
    const UB_CHECK_TYPES = ['expansion', 'core', 'draft_innovation', 'commander', 'masters', 'masterpiece', 'eternal'];

    async function markUniversesBeyond(sets) {
        for (const s of sets) {
            if (UB_OWN_TILE.includes(s.code)) {
                // Remember the set its cards came in, for the small tag next to its name.
                const parent = sets.find((p) => p.code === s.parent_set_code);
                if (parent) s.found_in = parent.name.replace(/^The /, '');
                s.parent_set_code = null;
                s.ub = true;
                continue;
            }
            if (s.parent_set_code) continue;
            if (UB_SETS.includes(s.code)) { s.ub = true; continue; }
            if (String(s.released_at) <= UB_CHECKED_UNTIL || !UB_CHECK_TYPES.includes(s.set_type)) continue;
            try {
                const body = await request(`${API}/cards/search?q=${encodeURIComponent(`e:${s.code} is:ub`)}&${PRINT_FLAGS}`);
                if (body && body.total_cards * 2 > s.card_count) s.ub = true;
            } catch (e) { /* leave it where its set type puts it */ }
        }
        return sets;
    }

    // ---------- public API ----------
    async function getSets() {
        const cached = await cacheGet('sets8');
        if (isFresh(cached)) { rememberSecretLair(cached.data); return cached.data; }
        try {
            const body = await request(`${API}/sets`);
            let sets = ((body && body.data) || []).filter((s) => s.card_count > 0).map(trimSet);
            try { sets = await splitSecretLair(sets); } catch (e) { /* keep the plain list */ }
            sets = await markUniversesBeyond(sets);
            rememberSecretLair(sets);
            await cachePut('sets8', sets);
            return sets;
        } catch (err) {
            if (cached) { rememberSecretLair(cached.data); return cached.data; } // offline: an older list beats none
            throw err;
        }
    }

    // Loads every printing in a set, page by page. onProgress(cardsSoFar) runs after each page.
    async function getSetCards(code, onProgress, set) {
        const key = `set6:${code}`;
        const cached = await cacheGet(key);
        if (isFresh(cached)) return cached.data;
        if (set && set.cardIds) {
            const cards = await getCardsById(set.cardIds, onProgress);
            await cachePut(key, cards);
            return cards;
        }
        const q = encodeURIComponent(setQuery(code));
        let url = `${API}/cards/search?q=${q}&${PRINT_FLAGS}&order=set`;
        const cards = [];
        try {
            while (url) {
                const body = await request(url);
                if (!body) break;
                cards.push(...body.data.map(trimCard));
                if (onProgress) onProgress(cards.slice());
                url = body.has_more ? body.next_page : null;
            }
        } catch (err) {
            if (cached) return cached.data;
            throw err;
        }
        await cachePut(key, cards);
        return cards;
    }

    async function searchCards(query) {
        const key = `search5:${query.toLowerCase()}`;
        const cached = await cacheGet(key);
        if (isFresh(cached)) return cached.data;
        const body = await request(`${API}/cards/search?q=${encodeURIComponent(query)}&order=name`);
        const cards = body ? body.data.map(trimCard) : [];
        await cachePut(key, cards);
        return cards;
    }

    // ---------- Collector cards ----------
    // Sets since about 2019 print their main cards first (#1-290 for Reality Fracture), then the
    // collector-booster versions (borderless, showcase, extended art) after them. Scryfall has no
    // field for the printed set size, so find the number where the plain cards stop and the
    // collector-art cards start: the cut that puts the most plain cards before it and the most
    // collector-art cards after it. Returns null when a set has no clear collector section.
    // Box promos (bundle, buy-a-box, promo pack...) come out first into a part of their own.
    function splitAtCollectors(allCards) {
        const num = (c) => { const m = String(c.collector_number || '').match(/\d+/); return m ? Number(m[0]) : null; };
        const promos = allCards.filter((c) => c.box_promo);
        const cards = allCards.filter((c) => !c.box_promo);
        const promoPart = promos.length ? { promoIds: promos.map((c) => c.id), promoNumbers: promos.map(num).filter((n) => n != null).sort((a, b) => a - b) } : null;
        const noSplit = () => (promoPart ? { mainIds: cards.map((c) => c.id), extraIds: [], ...promoPart } : null);
        const list = cards.filter((c) => num(c) != null).sort((a, b) => num(a) - num(b));
        if (list.length < 40) return noSplit();
        const totalArt = list.filter((c) => c.collector_art).length;
        let best = { score: -1, at: 0 };
        let plain = 0, art = 0;
        for (let i = 1; i <= list.length; i++) {
            if (list[i - 1].collector_art) art += 1; else plain += 1;
            if (i < list.length && num(list[i]) === num(list[i - 1])) continue; // keep a number's printings together
            const score = plain + (totalArt - art);
            if (score > best.score) best = { score, at: i };
        }
        const main = list.slice(0, best.at);
        const extra = list.slice(best.at).concat(cards.filter((c) => num(c) == null));
        // Only a real collector section: at least 8 cards, 5% of the set, after a main part of some size.
        if (extra.length < 8 || extra.length < cards.length * 0.05 || main.length < cards.length * 0.3) return noSplit();
        return {
            ...(promoPart || { promoIds: [], promoNumbers: [] }),
            lastMain: num(main[main.length - 1]),
            firstExtra: num(list[best.at]) || null,
            lastExtra: list.length ? num(list[list.length - 1]) : null,
            mainIds: main.map((c) => c.id),
            extraIds: extra.map((c) => c.id),
        };
    }

    async function collectorSplit(code) {
        const cards = await getSetCards(code);
        return splitAtCollectors(cards || []);
    }

    // ---------- Official decklists (MTGJSON) ----------
    // MTGJSON lists every official deck (precons, Commander decks, Secret Lair drops and their
    // Foil Editions, Jumpstart, ...) with the exact printing of each card (Scryfall id), how many,
    // and whether it is foil or etched. Card details, pictures and prices then come from Scryfall.
    const MTGJSON_DECKS = 'https://mtgjson.com/api/v5';

    async function getDeckList() {
        const cached = await cacheGet('decklist');
        if (isFresh(cached)) return cached.data;
        try {
            const res = await fetch(`${MTGJSON_DECKS}/DeckList.json`);
            if (!res.ok) throw new Error(`MTGJSON returned ${res.status}`);
            const decks = ((await res.json()).data || []).map((d) => ({
                fileName: d.fileName, name: d.name, code: d.code, type: d.type, releaseDate: d.releaseDate || '',
            }));
            await cachePut('decklist', decks);
            return decks;
        } catch (err) {
            if (cached) return cached.data;
            throw new Error('Could not reach MTGJSON for the deck list.');
        }
    }

    const FINISH_LABELS = { galaxyfoil: 'Galaxy foil', surgefoil: 'Surge foil', halofoil: 'Halo foil', textured: 'Textured foil',
        serialized: 'Serialized', confettifoil: 'Confetti foil', raisedfoil: 'Raised foil', ripplefoil: 'Ripple foil',
        oilslick: 'Oil slick', stepandcompleat: 'Step-and-compleat foil', doublerainbow: 'Double rainbow', neonink: 'Neon ink',
        rainbowfoil: 'Rainbow foil', fracturefoil: 'Fracture foil', manafoil: 'Mana foil', firstplacefoil: 'First place foil',
        dragonscalefoil: 'Dragonscale foil', singularityfoil: 'Singularity foil', cosmicfoil: 'Cosmic foil', chocobotrackfoil: 'Chocobo track foil' };

    // What makes a printing special, in words, from MTGJSON's card fields.
    function treatments(c) {
        const out = [];
        if (c.isEtched) out.push('Etched foil');
        else if (c.isFoil) out.push('Foil');
        if (c.borderColor === 'borderless') out.push('Borderless');
        const fx = c.frameEffects || [];
        if (fx.includes('showcase')) out.push('Showcase');
        if (fx.includes('extendedart')) out.push('Extended art');
        if (fx.includes('inverted') && c.borderColor !== 'borderless') out.push('Inverted');
        if ((c.frameVersion === '1993' || c.frameVersion === '1997') && Number(String(c.releaseDate || '').slice(0, 4)) !== 0) out.push('Retro frame');
        // A foil style (surge, galaxy...) describes the printing's foil copies, so it only shows on a foil copy.
        const foilCopy = !!(c.isFoil || c.isEtched);
        (c.promoTypes || []).forEach((p) => {
            if (FINISH_LABELS[p] && (foilCopy || p === 'serialized' || p === 'neonink')) out.push(FINISH_LABELS[p]);
        });
        return [...new Set(out)];
    }

    const DECK_BOARDS = [['commander', 'Commander'], ['mainBoard', 'Main deck'], ['sideBoard', 'Sideboard'],
        ['planes', 'Planes'], ['schemes', 'Schemes'], ['tokens', 'Tokens']];

    // MTGJSON lists no tokens for most decks, so work them out: the tokens the deck's cards make
    // (Scryfall's related cards), using the printing from the product's own token set (t<code>)
    // when it has one with the same name. One of each.
    async function deckTokens(deck) {
        const wanted = new Map();
        deck.entries.forEach((e) => (e.card && e.card.token_parts || []).forEach((t) => {
            if (!wanted.has(t.name)) wanted.set(t.name, t.id);
        }));
        if (!wanted.size) return [];
        const own = {};
        try {
            const body = await request(`${API}/cards/search?q=${encodeURIComponent(`e:t${String(deck.code).toLowerCase()}`)}&${PRINT_FLAGS}`);
            ((body && body.data) || []).forEach((c) => { if (!own[c.name]) own[c.name] = c.id; });
        } catch (err) { /* no token set for this product */ }
        const ids = [...wanted].map(([name, id]) => own[name] || id);
        const cards = await getCardsById([...new Set(ids)]);
        return cards.sort((a, b) => a.name.localeCompare(b.name)).map((c) => ({
            board: 'Tokens', count: 1, foil: fitFinish(c, false), scryfallId: c.id, name: c.name,
            setCode: c.set, number: c.collector_number, treatments: [], card: c, derived: true,
        }));
    }

    async function getDeck(fileName, onProgress) {
        const key = `deck6:${fileName}`;
        const cached = await cacheGet(key);
        if (isFresh(cached)) return cached.data;
        const res = await fetch(`${MTGJSON_DECKS}/decks/${encodeURIComponent(fileName)}.json`);
        if (!res.ok) throw new Error(`Could not load that deck from MTGJSON (${res.status}).`);
        const d = (await res.json()).data;
        const entries = [];
        DECK_BOARDS.forEach(([field, label]) => {
            (d[field] || []).forEach((c) => entries.push({
                board: label, count: c.count || 1, foil: !!(c.isFoil || c.isEtched),
                scryfallId: c.identifiers && c.identifiers.scryfallId, name: c.name,
                setCode: c.setCode, number: c.number, treatments: treatments(c),
            }));
        });
        const ids = [...new Set(entries.map((e) => e.scryfallId).filter(Boolean))];
        const cards = await getCardsById(ids, onProgress);
        const byId = {};
        cards.forEach((c) => { byId[c.id] = c; });
        const deck = {
            fileName, name: d.name, code: d.code, type: d.type, releaseDate: d.releaseDate || '',
            entries: entries.map((e) => { const card = byId[e.scryfallId] || null; return { ...e, foil: card ? fitFinish(card, e.foil) : e.foil, card }; }),
        };
        if (!(d.tokens || []).length && /commander/i.test(d.type || '')) {
            try { deck.entries.push(...await deckTokens(deck)); } catch (err) { /* tokens are a bonus */ }
        }
        await cachePut(key, deck);
        return deck;
    }

    // Token search for the deck builder: every printing of tokens matching the words, newest first.
    async function searchTokens(query, setCodes) {
        const q = String(query || '').trim();
        const codes = (setCodes || []).filter(Boolean);
        if (!q && !codes.length) return [];
        const sets = codes.length ? ` (${codes.map((c) => `e:${c}`).join(' or ')})` : '';
        const full = `${q}${sets}`;
        const key = `tokens3:${full.toLowerCase()}`;
        const cached = await cacheGet(key);
        if (isFresh(cached)) return cached.data;
        let cards = [];
        try {
            const body = await request(`${API}/cards/search?q=${encodeURIComponent(`t:token ${full}`)}&${PRINT_FLAGS}&order=released&dir=desc`);
            cards = body && body.data ? body.data.slice(0, 120).map(trimCard) : [];
        } catch (err) {
            if (!/404|not found|didn't match/i.test(String(err && err.message))) throw err;
        }
        await cachePut(key, cards);
        return cards;
    }

    window.Scryfall = { hasFinish, fitFinish, getSets, getSetCards, collectorSplit, splitAtCollectors, searchCards, getDeckList, getDeck, getCardsById, lookupCards, searchTokens };
})();

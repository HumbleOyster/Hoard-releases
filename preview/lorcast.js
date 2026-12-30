// Lorcast data for the Disney Lorcana section of Card Vault.
//
// Follows Lorcast's API guidance (https://lorcast.com/docs/api):
// - requests go out one at a time, with at least 100 ms between them (about 10 a second at most);
// - an HTTP 429 is respected: we wait 30 seconds before trying once more;
// - downloaded data is cached for 24 hours (in IndexedDB, so it never crowds out saved
//   collections); Lorcast's prices only change once a day anyway;
// - card images come straight from cards.lorcast.io, which has no rate limit.
(function () {
    const API = 'https://api.lorcast.com/v0';
    const MAX_AGE = 24 * 60 * 60 * 1000;
    const GAP = 120; // ms between requests

    // ---------- small IndexedDB cache ----------
    const DB_NAME = 'hoard-lorcast';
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
                    throw new Error('Lorcast asked us to slow down. Please try again in a minute.');
                }
                if (res.status === 404) return null;
                if (!res.ok) throw new Error(`Lorcast returned an error (${res.status}).`);
                return res.json();
            }
        };
        const p = queue.then(run, run);
        queue = p.catch(() => {});
        return p;
    }

    // Lists come back as a bare array or wrapped in { results } / { data }.
    function listOf(body) {
        if (Array.isArray(body)) return body;
        if (body && Array.isArray(body.results)) return body.results;
        if (body && Array.isArray(body.data)) return body.data;
        return [];
    }

    // ---------- shaping ----------
    function trimSet(s) {
        return {
            id: String(s.code || s.id),
            code: String(s.code || s.id),
            name: s.name,
            card_count: null,
            set_type: 'Set ' + (s.code || ''),
            released_at: s.released_at || '',
            icon_svg_uri: '',
        };
    }

    function priceOf(c, key) {
        const v = c.prices && c.prices[key] != null ? parseFloat(c.prices[key]) : NaN;
        return Number.isFinite(v) ? v : null;
    }

    function imageOf(c) {
        const d = c.image_uris && (c.image_uris.digital || c.image_uris);
        return (d && (d.normal || d.large || d.small)) || null;
    }

    function trimCard(c) {
        const set = c.set || {};
        return {
            id: c.id,
            name: c.version ? `${c.name} - ${c.version}` : c.name,
            set: String(set.code || ''),
            setName: set.name || '',
            collector_number: c.collector_number || '',
            rarity: String(c.rarity || '').toLowerCase().replace(/\s+/g, '_'),
            cost: c.cost != null ? String(c.cost) : '',
            cmc: typeof c.cost === 'number' ? c.cost : 0,
            ink: c.ink || (Array.isArray(c.inks) ? c.inks[0] : '') || '',
            inks: Array.isArray(c.inks) && c.inks.length ? c.inks : (c.ink ? [c.ink] : []),
            type: Array.isArray(c.type) ? c.type.join(' · ') : (c.type || ''),
            image: imageOf(c),
            price: priceOf(c, 'usd'),
            price_foil: priceOf(c, 'usd_foil'),
        };
    }


    // ---------- Lorcana Gateway (Bob's request, 1.9.18) ----------
    // Gateway (Aug 2024) is a learn-to-play box: two 30-card starting decks and four reward packs for
    // each. Its cards are reprints from sets 1-4, and Lorcast has no set for it, so the list lives here
    // (from the Mushu Report wiki) and each card is the same Lorcast card as in its source set: one copy
    // counts in both places. Rows: [quantity, "Name - Version", source set code, label].
    const GATEWAY_RELEASED = '2024-08-09';
    const GW = (rows, label) => rows.map(r => [r[0], r[1], r[2], label]);
    const GATEWAY_SETS = [
        { code: 'gw-sm', name: 'Gateway: Stitch & Maleficent Starting Deck', cards: GW([
            [1, 'Christopher Robin - Adventurer', '2'], [2, 'Daisy Duck - Lovely Lady', '4'], [1, 'Mickey Mouse - True Friend', '1'],
            [2, 'Minnie Mouse - Beloved Princess', '1'], [2, 'Piglet - Very Small Animal', '2'], [1, 'Pluto - Rescue Dog', '4'],
            [1, 'Rolly - Hungry Pup', '3'], [2, 'Stitch - Alien Dancer', '4'], [2, 'Stitch - New Dog', '1'],
            [2, 'Jafar - Lamp Thief', '3'], [2, 'Jafar - Wicked Sorcerer', '1'], [2, 'Magica De Spell - Ambitious Witch', '3'],
            [1, 'Magical Maid - Feather Duster', '4'], [2, 'Maleficent - Sorceress', '1'], [1, 'Merlin - Rabbit', '2'],
            [2, 'Olaf - Friendly Snowman', '1'], [1, "The Wardrobe - Belle's Confidant", '1'], [2, 'Winnie the Pooh - Hunny Wizard', '2'],
            [1, "I'm Stuck!", '2'],
        ], 'Starting deck') },
        { code: 'gw-em', name: 'Gateway: Elsa & Mickey Mouse Starting Deck', cards: GW([
            [1, 'Card Soldiers - Full Deck', '2'], [2, 'Donald Duck - Boisterous Fowl', '1'], [2, 'Elsa - Ice Surfer', '1'],
            [1, 'Goofy - Super Goof', '4'], [1, 'Khan - Beloved Steed', '4'], [2, 'Minnie Mouse - Always Classy', '1'],
            [3, 'Webby Vanderquack - Enthusiastic Duck', '3'], [1, "He's Got a Sword!", '1'], [2, 'Anna - Braving the Storm', '4'],
            [2, 'Aurora - Regal Princess', '1'], [1, "Fa Li - Mulan's Mother", '4'], [1, 'Hans - Noble Scoundrel', '4'],
            [2, 'Iduna - Caring Mother', '4'], [2, 'Mickey Mouse - Detective', '1'], [2, 'Olaf - Trusting Companion', '4'],
            [2, 'Pascal - Inquisitive Pet', '4'], [1, 'Rabbit - Reluctant Host', '2'], [1, 'Rapunzel - Appreciative Artist', '4'],
            [1, 'Sisu - Wise Friend', '4'],
        ], 'Starting deck') },
        { code: 'gw-sm-rp', name: 'Gateway: Stitch & Maleficent Reward Packs', cards: [
            ...GW([[1, 'Piglet - Pooh Pirate Captain', '3'], [1, 'Hakuna Matata', '1'], [1, 'Lost in the Woods', '4'], [1, 'Part of Your World', '1'],
                [1, "World's Greatest Criminal Mind", '2'], [2, 'Friends on the Other Side', '1'], [1, 'Legend of the Sword in the Stone', '2'],
                [1, 'Reflection', '1']], 'Reward Pack 1'),
            ...GW([[1, 'Mickey Mouse - Leader of the Band', '4'], [2, 'Dinglehopper', '1'], [1, 'Lantern', '1'], [1, 'Record Player', '4'],
                [1, 'Magica De Spell - Thieving Sorceress', '3'], [1, 'Rose Lantern', '4'], [1, "Triton's Trident", '4'],
                [1, "Ursula's Cauldron", '1']], 'Reward Pack 2'),
            ...GW([[2, 'Nani - Protective Sister', '3'], [2, 'Pluto - Friendly Pooch', '3'], [1, 'Pluto - Determined Defender', '3'],
                [1, 'Stitch - Rock Star', '1'], [1, 'Madam Mim - Rival of Merlin', '2'], [2, 'Madam Mim - Snake', '2']], 'Reward Pack 3'),
            ...GW([[1, 'Bernard - Brand-New Agent', '3'], [1, 'Cobra Bubbles - Just a Social Worker', '2'], [1, 'Cogsworth - Majordomo', '4'],
                [1, 'Minnie Mouse - Musketeer Champion', '4'], [2, 'Mr. Snoops - Inept Businessman', '3'], [1, 'Madam Mim - Fox', '2'],
                [2, 'Mama Odie - Voice of Wisdom', '3']], 'Reward Pack 4'),
        ] },
        { code: 'gw-em-rp', name: 'Gateway: Elsa & Mickey Mouse Reward Packs', cards: [
            ...GW([[1, 'Ariel - Adventurous Collector', '3'], [1, 'Go the Distance', '2'], [1, 'Teeth and Ambitions', '2'], [2, 'You Can Fly!', '2'],
                [1, "How Far I'll Go", '3'], [1, 'Let It Go', '1'], [2, 'Seldom All They Seem', '4']], 'Reward Pack 1'),
            ...GW([[1, 'Medallion Weights', '4'], [1, 'Shield of Virtue', '1'], [1, 'Sumerian Talisman', '3'], [1, 'Vitalisphere', '4'],
                [1, 'Belle - Inventive Engineer', '1'], [1, 'Field of Ice', '4'], [1, 'Ice Block', '4'], [2, 'Scepter of Arendelle', '1']], 'Reward Pack 2'),
            ...GW([[1, 'Minnie Mouse - Wide-Eyed Diver', '2'], [2, 'Tigger - Wonderful Thing', '1'], [1, 'Aurora - Dreaming Guardian', '1'],
                [1, 'Aurora - Tranquil Princess', '4'], [2, 'Jasmine - Heir of Agrabah', '2'], [1, 'Jasmine - Queen of Agrabah', '1'],
                [1, 'Olaf - Carrot Enthusiast', '4']], 'Reward Pack 3'),
            ...GW([[2, 'Nessus - River Guardian', '4'], [1, 'Stitch - Abomination', '1'], [1, 'Dragon Fire', '1'], [1, 'Anna - True-Hearted', '4'],
                [1, 'Chief Tui - Respected Leader', '1'], [1, 'Gaston - Intellectual Powerhouse', '2'], [1, 'Maleficent - Uninvited', '1'],
                [1, 'Triton - The Sea King', '1']], 'Reward Pack 4'),
        ] },
    ];

    function isGatewaySet(code) { return GATEWAY_SETS.some(g => g.code === code); }

    const normName = (n) => String(n || '').toLowerCase().replace(/[‘’]/g, "'").replace(/[–—]/g, '-').replace(/\s+/g, ' ').trim();

    // A Gateway set's cards: the Lorcast cards from the source sets (1-4, cached a day), in list order,
    // labelled with the deck or reward pack and how many come in it. Found by name in the source set,
    // else by name in any of the four sets. Cards that can't be found are left out.
    async function getGatewayCards(code) {
        const g = GATEWAY_SETS.find(x => x.code === code);
        const bySet = {};
        for (const sc of [...new Set(g.cards.map(r => r[2]))].concat(['1', '2', '3', '4'])) {
            if (!bySet[sc]) bySet[sc] = await getSetCards(sc);
        }
        const find = (name, sc) => {
            const n = normName(name);
            const hit = list => (list || []).find(c => normName(c.name) === n);
            return hit(bySet[sc]) || ['1', '2', '3', '4'].map(k => hit(bySet[k])).find(Boolean) || null;
        };
        const out = [];
        g.cards.forEach(([qty, name, sc, label]) => {
            const c = find(name, sc);
            if (c) out.push({ ...c, label: `${label} · ${qty}× · from set ${c.set}`, variant: `${label}${qty > 1 ? ` (${qty}×)` : ''}` });
        });
        return out;
    }

    function gatewaySetEntries() {
        return GATEWAY_SETS.map(g => ({
            id: g.code, code: g.code, name: g.name, gateway: true,
            card_count: new Set(g.cards.map(r => r[1])).size,
            set_type: 'Gateway (reprints from sets 1-4)', released_at: GATEWAY_RELEASED, icon_svg_uri: '',
        }));
    }

    // ---------- Announced sets (Bob's request, 1.9.31) ----------
    // Lorcast lists a set only once Ravensburger starts revealing its cards, so sets that are announced
    // but not on Lorcast yet are listed here (checked Dec 2026 with lorcanaplayer.com and pcc-grading.com).
    // An entry is dropped as soon as Lorcast has a set with the same code. `when` is shown on the tile;
    // `released_at` is a best guess when there's no exact date yet, so the list stays in date order.
    const ANNOUNCED_SETS = [
        { code: '15', name: 'Into the Inkdark', released_at: '2027-02-12', when: 'Feb 12, 2027 (prerelease Feb 5)' },
        { code: '16', name: 'Cosmic Quest', released_at: '2027-05-01', when: 'Spring 2027 (no exact date yet)' },
    ];

    function isAnnouncedOnly(code) { return ANNOUNCED_SETS.some(a => a.code === code); }

    // ---------- public API ----------
    async function getSets() {
        const cached = await cacheGet('sets');
        if (isFresh(cached)) return withGateway(cached.data);
        try {
            const sets = listOf(await request(`${API}/sets`)).map(trimSet)
                .sort((a, b) => String(a.released_at).localeCompare(String(b.released_at)));
            await cachePut('sets', sets);
            return withGateway(sets);
        } catch (err) {
            if (cached) return withGateway(cached.data); // offline: an older list beats none
            throw err;
        }
    }

    // The Gateway sets go in the list by their release date (with Shimmering Skies), and announced sets
    // Lorcast doesn't have yet are added. Newest first (Bob's call, 1.9.31); on the same day numbered
    // main sets come before promos and extras.
    function withGateway(sets) {
        const listed = new Set(sets.map(s => s.code));
        const announced = ANNOUNCED_SETS.filter(a => !listed.has(a.code)).map(a => ({
            id: a.code, code: a.code, name: a.name, card_count: null, announced: true, when: a.when,
            set_type: 'Set ' + a.code, released_at: a.released_at, icon_svg_uri: '',
        }));
        const main = s => /^\d+$/.test(s.code) ? 0 : 1;
        return sets.filter(s => !isGatewaySet(s.code)).concat(gatewaySetEntries(), announced)
            .sort((a, b) => String(b.released_at).localeCompare(String(a.released_at)) || main(a) - main(b)
                || (Number(b.code) || 0) - (Number(a.code) || 0) || String(a.name).localeCompare(String(b.name)));
    }

    async function getSetCards(code) {
        if (isGatewaySet(code)) return getGatewayCards(code);
        const key = `set:${code}`;
        const cached = await cacheGet(key);
        if (isFresh(cached)) return cached.data;
        try {
            const body = await request(`${API}/sets/${encodeURIComponent(code)}/cards`);
            if (!body && isAnnouncedOnly(code)) return []; // not on Lorcast yet: no cards revealed
            const cards = listOf(body).map(trimCard);
            await cachePut(key, cards);
            return cards;
        } catch (err) {
            if (cached) return cached.data;
            throw err;
        }
    }

    async function searchCards(query) {
        const key = `search:${query.toLowerCase()}`;
        const cached = await cacheGet(key);
        if (isFresh(cached)) return cached.data;
        const cards = listOf(await request(`${API}/cards/search?q=${encodeURIComponent(query)}`)).map(trimCard);
        await cachePut(key, cards);
        return cards;
    }

    window.Lorcast = { getSets, getSetCards, searchCards, getGatewayCards, isGatewaySet, ANNOUNCED_SETS };
})();

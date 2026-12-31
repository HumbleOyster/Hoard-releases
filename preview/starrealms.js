// Star Realms card list for Card Vault, from the official card gallery at starrealms.com
// (https://www.starrealms.com/card-gallery, which loads /card-gallery/data/cards.json).
// One small file holds every card and every set; we download it at most once a day
// (cached in IndexedDB) and load card images straight from starrealms.com.
// Star Realms has no prices, and Bob doesn't want values for it, so cards carry none.
(function () {
    const BASE = 'https://www.starrealms.com/card-gallery/';
    const MAX_AGE = 24 * 60 * 60 * 1000;
    const DB_NAME = 'hoard-starrealms';
    const STORE = 'cache';

    // How the gallery's sets are grouped on the Sets page. A set named "<Group>: ..." goes under
    // <Group>; promo packs and one-off promos go under "Promos". Years are release years.
    const GROUPS = [
        { code: 'sr-core', name: 'Core Set', year: 2014, match: n => n === 'Core Set' },
        { code: 'sr-crisis', name: 'Crisis', year: 2015, match: n => n.startsWith('Crisis:') },
        { code: 'sr-colony', name: 'Colony Wars', year: 2015, match: n => n === 'Colony Wars' },
        { code: 'sr-command', name: 'Command Decks', year: 2017, match: n => n.startsWith('Command Deck:') },
        { code: 'sr-united', name: 'United', year: 2018, match: n => n.startsWith('United:') },
        { code: 'sr-frontiers', name: 'Frontiers', year: 2018, match: n => n === 'Frontiers' },
        { code: 'sr-high-alert', name: 'High Alert', year: 2023, match: n => n.startsWith('High Alert:') },
        { code: 'sr-promos', name: 'Promos', year: null, match: n => /promo|organized play/i.test(n) },
    ];

    function openDb() {
        return new Promise((resolve) => {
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

    async function cacheGet() {
        const db = await openDb();
        if (!db) return null;
        return new Promise((resolve) => {
            try {
                const req = db.transaction(STORE, 'readonly').objectStore(STORE).get('cards');
                req.onsuccess = () => resolve(req.result || null);
                req.onerror = () => resolve(null);
            } catch (e) {
                resolve(null);
            }
        });
    }

    async function cachePut(data) {
        const db = await openDb();
        if (!db) return;
        return new Promise((resolve) => {
            try {
                const tx = db.transaction(STORE, 'readwrite');
                tx.objectStore(STORE).put({ savedAt: Date.now(), data }, 'cards');
                tx.oncomplete = () => resolve();
                tx.onerror = () => resolve();
            } catch (e) {
                resolve();
            }
        });
    }

    // Card ids stay "sr_<name>" so cards saved by earlier builds keep their counts.
    function cardId(name) {
        return `sr_${String(name || 'card').toLowerCase().replace(/\s+/g, '_')}`;
    }

    function setCode(set) {
        if (set.name === 'Core Set') return 'sr-core';
        if (set.name === 'Colony Wars') return 'sr-colony';
        return `sr-${set.id}`;
    }

    function shape(raw) {
        const byId = {};
        (raw.cards || []).forEach(c => { byId[c.id] = c; });
        const sets = [];
        const cardsBySet = {};
        (raw.sets || []).forEach(s => {
            const code = setCode(s);
            const group = GROUPS.find(g => g.match(s.name));
            const isRoot = group && group.name === s.name;
            const cards = (s.cards || []).map(entry => {
                const c = byId[entry.cardId];
                if (!c) return null;
                const name = String(c.name || '').replace(/\s*\n\s*/g, ' ');
                const types = c.types || [];
                const roles = entry.roles || c.roles || [];
                return {
                    id: cardId(name),
                    name,
                    set: code,
                    setName: s.name,
                    rarity: String(roles[0] || '').toLowerCase(),
                    faction: (c.factions && c.factions.length === 1) ? c.factions[0] : ((c.factions || []).join(' / ') || 'Unaligned'),
                    type: types.join(' / ') || 'Card',
                    cost: c.cost != null ? String(c.cost) : '',
                    cmc: typeof c.cost === 'number' ? c.cost : 0,
                    defense: c.defense != null ? String(c.defense) : null,
                    text: c.text || '',
                    quantity: entry.quantity || 1,
                    image: c.image ? BASE + String(entry.image || c.image).replace(/^\/+/, '') : null,
                    landscape: types.includes('Base'),
                };
            }).filter(Boolean);
            cardsBySet[code] = cards;
            sets.push({
                id: code,
                code,
                name: s.name,
                card_count: cards.length,
                all_card_ids: cards.map(c => c.id), // a card can be in several sets (Inventory Storage looks it up here)
                set_type: /promo|organized play/i.test(s.name) ? 'promo' : 'expansion',
                released_at: group && group.year ? `${group.year}-07-01` : '',
                icon_svg_uri: '',
                parent_set_code: group && !isRoot ? group.code : null,
                hide_code: true,
            });
        });
        // Groups whose sets are all "<Group>: ..." need a heading tile of their own.
        GROUPS.forEach(g => {
            const hasChildren = sets.some(s => s.parent_set_code === g.code);
            const hasRoot = sets.some(s => s.code === g.code);
            if (hasChildren && !hasRoot) {
                sets.push({ id: g.code, code: g.code, name: g.name, card_count: 0, set_type: g.code === 'sr-promos' ? 'promo' : 'expansion',
                    released_at: g.year ? `${g.year}-07-01` : '', icon_svg_uri: '', parent_set_code: null, heading: true, hide_code: true });
            }
        });
        // Sets whose root is a real set (Core Set, Colony Wars...) point at that set's code.
        sets.forEach(s => {
            if (!s.parent_set_code) return;
            const group = GROUPS.find(g => g.code === s.parent_set_code);
            const realRoot = sets.find(r => r.name === group.name && !r.heading);
            if (realRoot) s.parent_set_code = realRoot.code;
        });
        sets.sort((a, b) => String(b.released_at || '0').localeCompare(String(a.released_at || '0')) || a.name.localeCompare(b.name));
        return { sets, cardsBySet };
    }

    let loaded = null;
    async function load() {
        if (loaded) return loaded;
        const cached = await cacheGet();
        if (cached && Date.now() - cached.savedAt < MAX_AGE) return (loaded = shape(cached.data));
        try {
            const res = await fetch(BASE + 'data/cards.json', { headers: { Accept: 'application/json' } });
            if (!res.ok) throw new Error(`starrealms.com returned an error (${res.status}).`);
            const raw = await res.json();
            await cachePut(raw);
            return (loaded = shape(raw));
        } catch (err) {
            if (cached) return (loaded = shape(cached.data)); // offline: an older list beats none
            throw err;
        }
    }

    async function getSets() {
        return (await load()).sets;
    }

    async function getSetCards(code) {
        return (await load()).cardsBySet[code] || [];
    }

    async function searchCards(query) {
        const q = query.trim().toLowerCase();
        const seen = new Set();
        const out = [];
        Object.values((await load()).cardsBySet).forEach(cards => cards.forEach(c => {
            if (seen.has(c.id)) return;
            if (`${c.name} ${c.faction} ${c.type}`.toLowerCase().includes(q)) { seen.add(c.id); out.push(c); }
        }));
        return out;
    }

    window.StarRealms = { getSets, getSetCards, searchCards };
})();

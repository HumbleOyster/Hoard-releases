// Dungeon Crawler Carl cards for Card Vault (window.DCC), built from the bundled dcc-data.js.
// Same shape as the other grouped-set clients (getSets / getSetCards / searchCards), so the page's
// grouped Sets layout works unchanged: each series is one tile ("Series 1", the parent set's `group_name`),
// and opening it lists Base Set, Emerald, Gold Foil, Rainbow Foil and Sketch & Signed.
// Every card counts on one counter, labelled per set (`counter`); `finishes: ['nonfoil']` hides the other.
(function () {
    let built = null;
    function build() {
        if (built) return built;
        const data = window.DCC_DATA || { sets: [], cards: [] };
        const setById = Object.fromEntries(data.sets.map(s => [s.id, s]));
        const cardsBySet = {};
        data.cards.forEach(c => {
            const set = setById[c.set] || {};
            (cardsBySet[c.set] = cardsBySet[c.set] || []).push({
                ...c,
                finishes: ['nonfoil'],
                counter: set.counter || 'Standard',
                label: c.setName
            });
        });
        // Sets know their cards, so a card's owned count never depends on the set code saved with it.
        const sets = data.sets.map(s => ({ ...s, cardIds: (cardsBySet[s.id] || []).map(c => c.id) }));
        return (built = { sets, cardsBySet, byId: Object.fromEntries(Object.values(cardsBySet).flat().map(c => [c.id, c])) });
    }

    async function getSets() { return build().sets; }
    async function getSetCards(code) { return (build().cardsBySet[code] || []).map(c => ({ ...c })); }
    function allCards() { return Object.values(build().cardsBySet).flat(); }
    function card(id) { return build().byId[id] || null; }

    // Every word must match the name, number, type or set ("donut emerald", "warlords", "42").
    async function searchCards(query) {
        const words = String(query || '').toLowerCase().replace(/#/g, '').split(/\s+/).filter(Boolean);
        if (!words.length) return [];
        return allCards().filter(c => {
            const hay = `${c.name} ${c.collector_number} ${Number(c.collector_number) || ''} ${c.type} ${c.setName} ${c.rarity}`.toLowerCase();
            return words.every(w => hay.includes(w));
        }).map(c => ({ ...c }));
    }

    function cardCount() { return allCards().length; }

    window.DCC = { getSets, getSetCards, searchCards, cardCount, card, allCards };
})();

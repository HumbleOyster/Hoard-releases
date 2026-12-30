// X-Men trading cards for Card Vault (window.XMen), built from the bundled checklists in xmen-data.js.
// Same shape as the other grouped-set clients (getSets / getSetCards / searchCards), so the page's
// grouped Sets layout works unchanged: each product (e.g. "Fleer Ultra X-Men 1994") is a parent set
// holding its base cards, with its chase sets as subsets. No prices. Card pictures come from the
// Marvel Database wiki on Fandom (marvel.fandom.com), where they exist (see loadImages below), and
// front and back scans from UncannyXMen.net (xmen-uxn.js, see backFor).
// Card ids: xm-<product>-<number> for base cards, xm-<product>-<chase set>-<number> for chase cards.
(function () {
    const slug = s => String(s).toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

    let built = null;
    function build() {
        if (built) return built;
        const sets = [];
        const cardsBySet = {};
        (window.XMEN_DATA || []).forEach(product => {
            const released = `${product.year}-06-01`;
            product.groups.forEach((group, index) => {
                const isBase = index === 0;
                const code = isBase ? product.code : `${product.code}-${slug(group.name)}`;
                const setName = isBase ? product.name : `${product.name}: ${group.name}`;
                cardsBySet[code] = group.cards.map(([number, name, type]) => ({
                    id: `${code}-${slug(number)}`,
                    name,
                    collector_number: number,
                    set: code,
                    setName,
                    product: product.name,
                    maker: product.maker,
                    label: `${product.year} ${isBase ? 'base set' : group.name}`,
                    rarity: isBase ? 'base' : 'chase',
                    type: type || (isBase ? 'Base' : group.name),
                    image: null,
                }));
                sets.push({
                    id: code,
                    code,
                    name: isBase ? product.name : group.name,
                    card_count: group.cards.length,
                    set_type: isBase ? product.maker : 'Chase cards',
                    // Chase sets keep their checklist order on the subsets page (it lists newest first).
                    released_at: isBase ? released : `${product.year}-05-${String(28 - index).padStart(2, '0')}`,
                    icon_svg_uri: '',
                    parent_set_code: isBase ? null : product.code,
                    hide_code: true,
                    maker: product.maker,
                });
            });
        });
        sets.sort((a, b) => String(b.released_at).localeCompare(String(a.released_at)) || a.name.localeCompare(b.name));
        return (built = { sets, cardsBySet });
    }

    async function getSets() {
        return build().sets;
    }

    async function getSetCards(code) {
        return (build().cardsBySet[code] || []).map(c => ({ ...c }));
    }

    function allCards() {
        return Object.values(build().cardsBySet).flat();
    }

    // Matches every word typed against the card's name, number, type, set and maker,
    // so "wolverine 1994" or "gambit chromium" work.
    async function searchCards(query) {
        const words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
        if (!words.length) return [];
        return allCards().filter(c => {
            const hay = `${c.name} #${c.collector_number} ${c.type} ${c.setName} ${c.maker} ${c.set.match(/\d{4}/)}`.toLowerCase();
            return words.every(w => hay.includes(w));
        }).map(c => ({ ...c }));
    }

    function cardCount() {
        return allCards().length;
    }


    // ---- Card pictures from the Marvel Database wiki (marvel.fandom.com) ----
    // Its trading card pages hold galleries of card scans, captioned "<number>. <name>". Each gallery
    // section is tied to one of our sets below; a picture goes to the card with the same number when
    // the names agree (or, failing that, the one card in the set with that name). The wiki's API sends
    // CORS for origin=*. Result: { cardId: image url }, cached a week in IndexedDB (hoard-xmen-images);
    // the old copy is kept if the wiki can't be reached. Sets with no gallery keep their text tiles.
    const WIKI = 'https://marvel.fandom.com/api.php';
    const WIKI_SOURCES = [
        ['X-Men (Trading Cards)', {
            'X-Men (1992)': 'xm-1992-series1', 'Hologram Cards': 'xm-1992-series1-holograms',
            'X-Men (1993)': 'xm-1993-series2',
            // Fleer's 1996 Wal-Mart set reprints the 1995 All-Chromium checklist.
            'X-Men (1996)': 'xm-1995-chromium' }],
        ['Ultra X-Men (Trading Cards)', {
            '1994 Series': 'xm-1994-ultra', 'Team Potrait': 'xm-1994-ultra-team-portrait', 'Team Portrait': 'xm-1994-ultra-team-portrait',
            '1995 Series': 'xm-1995-ultra', 'Hunters & Stalkers': 'xm-1995-ultra-hunters-and-stalkers-powerblast',
            'Sinister Observations': 'xm-1995-ultra-sinister-observations-chromium',
            'Chromium': 'xm-1995-chromium', 'Alternate X': 'xm-1995-chromium-alternate-x-embossed',
            '2018 Series': 'xm-2018-ultra', 'Metal Blasters': 'xm-2018-ultra-metal-blasters',
            'The Originals': 'xm-2018-ultra-the-originals', 'Dead and Gone': 'xm-2018-ultra-dead-and-gone' }],
        ['Ultra X-Men Wolverine (Trading Cards)', { '1996': 'xm-1996-wolverine' }],
        ['X-Men Timelines (Trading Cards)', { '1997 Series': 'xm-1997-timelines' }],
        ['Wolverine: Then ‘Til Now (Trading Cards)', { 'Series I': 'xm-1991-wolverine1', 'Series II': 'xm-1992-wolverine2' }],
        ['Jim Lee (Trading Cards)', { 'Jim Lee Trading Card Collection': 'xm-1991-jimlee' }],
    ];
    const IMG_DB = 'hoard-xmen-images', IMG_STORE = 'images', IMG_MAX_AGE = 7 * 24 * 3600 * 1000;
    let images = {};
    let imagesPromise = null;

    function idb(mode, fn) {
        return new Promise(resolve => {
            try {
                const req = indexedDB.open(IMG_DB, 1);
                req.onupgradeneeded = () => req.result.createObjectStore(IMG_STORE);
                req.onerror = () => resolve(null);
                req.onsuccess = () => {
                    try {
                        const tx = req.result.transaction(IMG_STORE, mode);
                        const r = fn(tx.objectStore(IMG_STORE));
                        tx.oncomplete = () => resolve(r && r.result !== undefined ? r.result : null);
                        tx.onerror = () => resolve(null);
                    } catch (e) { resolve(null); }
                };
            } catch (e) { resolve(null); }
        });
    }

    const wait = ms => new Promise(r => setTimeout(r, ms));
    async function wikiGet(params) {
        const url = `${WIKI}?format=json&origin=*&${params}`;
        const res = await fetch(url);
        if (!res.ok) throw new Error(`Wiki answered ${res.status}`);
        return res.json();
    }

    const normName = s => String(s || '').toLowerCase().replace(/&/g, ' and ').replace(/<[^>]*>/g, ' ')
        .replace(/\(.*?\)/g, ' ').replace(/[^a-z0-9]+/g, ' ').replace(/\b(the|and|vs|mr|mister)\b/g, ' ').replace(/\s+/g, ' ').trim();
    const normNum = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '').replace(/^0+(?=\d)/, '');
    const digits = s => String(s || '').replace(/\D/g, '').replace(/^0+(?=\d)/, '');
    function namesAgree(a, b) {
        a = normName(a); b = normName(b);
        if (!a || !b) return false;
        if (a === b || a.includes(b) || b.includes(a)) return true;
        const wa = new Set(a.split(' ').filter(w => w.length >= 4));
        return b.split(' ').some(w => w.length >= 4 && wa.has(w));
    }

    // Gallery lines look like: File name.jpg|12. [[Page (Earth-616)|Psylocke]]
    function parseGalleries(wikitext) {
        const out = {};
        let section = '';
        String(wikitext).split('\n').forEach(line => {
            const head = line.match(/^=+\s*(.+?)\s*=+\s*$/);
            if (head) { section = head[1]; return; }
            const m = line.match(/^\s*([^|<\n]+?\.(?:jpe?g|png|gif|webp))\s*\|(.*)$/i);
            if (!m) return;
            const caption = m[2].replace(/\[\[[^|\]]*\|([^\]]*)\]\]/g, '$1').replace(/\[\[([^\]]*)\]\]/g, '$1').replace(/'{2,}/g, '').trim();
            const cm = caption.match(/^([A-Za-z0-9-]+)\.\s*(.*)$/);
            if (!cm) return;
            (out[section] = out[section] || []).push({ number: cm[1], name: cm[2], file: m[1].trim() });
        });
        return out;
    }

    function matchGallery(entries, cards, taken) {
        const found = {};
        entries.forEach(e => {
            const free = cards.filter(c => !taken.has(c.id));
            const pick = free.find(c => normNum(c.collector_number) === normNum(e.number) && namesAgree(c.name, e.name))
                || free.find(c => digits(c.collector_number) === digits(e.number) && digits(e.number) && namesAgree(c.name, e.name))
                // Only when no card has that number (a caption whose number points at another card is skipped).
                || (cards.some(c => normNum(c.collector_number) === normNum(e.number)) ? null
                    : (() => { const same = free.filter(c => normName(c.name) === normName(e.name)); return same.length === 1 ? same[0] : null; })());
            if (pick) { taken.add(pick.id); found[pick.id] = e.file; }
        });
        return found;
    }

    async function fetchImages() {
        const { cardsBySet } = build();
        const files = {};   // cardId -> file name
        for (const [page, sections] of WIKI_SOURCES) {
            const data = await wikiGet(`action=parse&prop=wikitext&page=${encodeURIComponent(page)}`);
            const galleries = parseGalleries(data && data.parse && data.parse.wikitext ? data.parse.wikitext['*'] : '');
            const taken = new Set();
            Object.entries(sections).forEach(([section, code]) => {
                if (galleries[section] && cardsBySet[code]) Object.assign(files, matchGallery(galleries[section], cardsBySet[code], taken));
            });
            await wait(250);
        }
        // Turn file names into picture addresses, 50 at a time.
        const byTitle = {};
        const names = [...new Set(Object.values(files))];
        for (let i = 0; i < names.length; i += 50) {
            const titles = names.slice(i, i + 50).map(n => 'File:' + n).join('|');
            const data = await wikiGet(`action=query&prop=imageinfo&iiprop=url&iiurlwidth=700&titles=${encodeURIComponent(titles)}`);
            const q = (data && data.query) || {};
            const alias = {};
            (q.normalized || []).forEach(n => { alias[n.to] = n.from; });
            Object.values(q.pages || {}).forEach(p => {
                const info = p.imageinfo && p.imageinfo[0];
                if (!info) return;
                const url = info.thumburl || info.url;
                byTitle[p.title] = url;
                if (alias[p.title]) byTitle[alias[p.title]] = url;
            });
            await wait(250);
        }
        const result = {};
        Object.entries(files).forEach(([id, file]) => {
            const url = byTitle['File:' + file];
            if (url) result[id] = url;
        });
        return result;
    }

    // Loads the pictures (cache first). Resolves to the number of cards with a picture; never throws.
    function loadImages() {
        if (imagesPromise) return imagesPromise;
        imagesPromise = (async () => {
            const cached = await idb('readonly', st => st.get('images'));
            if (cached && cached.data) images = cached.data;
            if (cached && Date.now() - cached.savedAt < IMG_MAX_AGE) return Object.keys(images).length;
            try {
                const fresh = await fetchImages();
                if (Object.keys(fresh).length) {
                    images = fresh;
                    await idb('readwrite', st => st.put({ savedAt: Date.now(), data: fresh }, 'images'));
                }
            } catch (e) { /* keep the old copy */ }
            return Object.keys(images).length;
        })();
        return imagesPromise;
    }

    // UncannyXMen.net scans (xmen-uxn.js, bundled): front and back of about 570 cards. The front from Fandom wins
    // when the wiki has one (its pictures are bigger, 700 px against 300 px); the back always comes from UncannyXMen.
    function uxn(cardId, side) {
        const u = window.XMEN_UXN, f = u && u.cards[cardId];
        return f && f[side] ? u.base + f[side] : null;
    }

    function imageFor(cardId) {
        return images[cardId] || uxn(cardId, 0);
    }

    function backFor(cardId) {
        return uxn(cardId, 1);
    }

    window.XMen = { getSets, getSetCards, searchCards, cardCount, loadImages, imageFor, backFor, _parseGalleries: parseGalleries, _matchGallery: matchGallery };
})();

// Shared data layer for every collection page.
//
// Everything lives in ONE localStorage key, `collectorAppData`:
//
//   {
//     schemaVersion: 2,
//     currentUserId, appOwnerEmail,
//     users: {
//       [userId]: {
//         displayName, email, password, availableCollections, sharedCollections, ...
//         collections: {
//           'card-vault':  { counts: { [cardId]: { standard, foil } }, meta: { [cardId]: { name, set, rarity } } },
//                            (+ hiddenGames: [gameId], the Card Vault games this user turned off)
//           'lego':        { collection: { [setId]: { quantity, built, boxed, paid: [price or null per copy] } }, wishlist: { [setId]: true }, meta: { [setId]: { name, theme } }, tileSize, phonePerRow, filtersClosed },
//           'blokees':     { collection: { [figureId]: count }, wishlist: { [figureId]: true }, meta: {...},
//                            custom: [figure], edits: { [figureId]: {...fields} }, deleted: [figureId] },
//           'book-worm':   { books: [], collections: {}, wishlist: [] },   (single comic issues are books with kind: 'comic', see
//                            comic-issue.js; their photos are Blobs in IndexedDB 'hoard-book-files', synced by vehicle-files.js)
//           'boom-sticks': { records: [] },
//           'storage':     { containers: [] },
//           'milwaukee':   { owned: { [toolId]: [copy] }, meta: { [toolId]: {...} }, custom: [tool], wishlist: { [toolId]: {...} } }
//                            (copy = one tool you own: serial, purchase details, receipts, PACKOUT contents;
//                             see milwaukee-collection.html)
//           'vehicles':    { vehicles: [vehicle], closedShelves: [] }
//                            (vehicle = details, parts & specs, maintenance records, mods; pictures and receipts are
//                             Blobs in IndexedDB 'hoard-vehicle-files', synced by vehicle-files.js)
//         }
//       }
//     },
//     guest: { collections: {...} }   // used when nobody is signed in
//   }
//
// Older builds kept data under separate keys (bookWormCollectionData, legoCollectionData,
// blokeesCollectionData, boomSticksCollectionData, storageCollectionData) and kept
// Card Vault counts in users[id].cardCollection. migrate() moves all of that in here the
// first time any page loads, after copying the old values to `collectorLegacyBackup`.
(function () {
    const APP_KEY = 'collectorAppData';
    const BACKUP_KEY = 'collectorLegacyBackup';
    const SCHEMA_VERSION = 2;

    const LEGACY = {
        books: 'bookWormCollectionData',
        lego: 'legoCollectionData',
        blokees: 'blokeesCollectionData',
        boomSticks: 'boomSticksCollectionData',
        storage: 'storageCollectionData'
    };

    const COLLECTIONS = {
        'card-vault': { label: 'Card Vault', icon: '🃏', href: 'card-collector-app (1).html' },
        'lego': { label: 'LEGO', icon: '🧱', href: 'lego-collection (1).html' },
        'blokees': { label: 'Blokees', icon: '🤖', href: 'blokees-collection (1).html' },
        'book-worm': { label: 'Book Worm', icon: '📚', href: 'book-worm-collection.html' },
        'boom-sticks': { label: 'Boom Sticks', icon: '🎯', href: 'boom-sticks-collection.html' },
        'storage': { label: 'Storage', icon: '📦', href: 'storage-collection.html' },
        'milwaukee': { label: 'Milwaukee', icon: '🔧', href: 'milwaukee-collection.html' },
        'vehicles': { label: 'Vehicles', icon: '🚗', href: 'vehicles-collection.html' }
    };

    // Collections added after users already had a saved on/off list. They are switched on once
    // for every existing user (users[id].collectionsAdded remembers it, so turning one off sticks).
    const ADDED_LATER = ['milwaukee', 'vehicles'];

    const DEFAULTS = {
        'card-vault': () => ({ counts: {}, meta: {}, hiddenGames: [], mtgStorage: [] }),
        'lego': () => ({ collection: {}, wishlist: {}, meta: {} }),
        'blokees': () => ({ collection: {}, wishlist: {}, meta: {}, custom: [], edits: {}, deleted: [] }),
        'book-worm': () => ({ books: [], collections: {}, wishlist: [] }),
        'boom-sticks': () => ({ records: [] }),
        'storage': () => ({ containers: [] }),
        'milwaukee': () => ({ owned: {}, meta: {}, custom: [], wishlist: {}, closedShelves: [] }),
        'vehicles': () => ({ vehicles: [], closedShelves: [] })
    };

    // Card Vault has no prices, so it uses the same flat estimate as its own stats panel.
    const CARD_ESTIMATE = 2.5;

    function readJson(key, fallback) {
        try {
            const raw = localStorage.getItem(key);
            return raw ? JSON.parse(raw) : fallback;
        } catch {
            return fallback;
        }
    }

    function writeJson(key, value) {
        localStorage.setItem(key, JSON.stringify(value));
    }

    function isPlainObject(v) {
        return !!v && typeof v === 'object' && !Array.isArray(v);
    }

    function loadApp() {
        const app = readJson(APP_KEY, null);
        const base = isPlainObject(app) ? app : {};
        if (!isPlainObject(base.users)) base.users = {};
        if (!('currentUserId' in base)) base.currentUserId = null;
        if (!base.appOwnerEmail) base.appOwnerEmail = 'owner@collector.app';
        return base;
    }

    function saveApp(app) {
        writeJson(APP_KEY, app);
    }

    function getCurrentUserId(app = loadApp()) {
        return app.currentUserId && app.users[app.currentUserId] ? app.currentUserId : 'guest';
    }

    // The record that owns collections: a user, or the guest bucket.
    function ownerRecord(app, userId, create) {
        if (userId === 'guest') {
            if (!isPlainObject(app.guest) && create) app.guest = {};
            return app.guest || null;
        }
        return app.users[userId] || null;
    }

    // ---- Migration from the old one-key-per-page layout ----

    function backupLegacy(entries) {
        const backup = readJson(BACKUP_KEY, {});
        if (!isPlainObject(backup.keys)) backup.keys = {};
        let changed = false;
        Object.entries(entries).forEach(([key, value]) => {
            if (value !== undefined && !(key in backup.keys)) {
                backup.keys[key] = value;
                changed = true;
            }
        });
        if (changed) {
            backup.savedAt = backup.savedAt || new Date().toISOString();
            writeJson(BACKUP_KEY, backup);
        }
    }

    // Put migrated data into a user's bucket without overwriting newer data already there.
    function mergeInto(app, userId, key, incoming) {
        const owner = ownerRecord(app, userId, true);
        if (!owner) return false;
        if (!isPlainObject(owner.collections)) owner.collections = {};
        const existing = owner.collections[key];
        if (!existing) {
            owner.collections[key] = { ...DEFAULTS[key](), ...incoming };
            return true;
        }
        // Merge list/map fields: keep what is already in the new store, add what is missing.
        Object.entries(incoming).forEach(([field, value]) => {
            const cur = existing[field];
            if (Array.isArray(value)) {
                const list = Array.isArray(cur) ? cur : [];
                const ids = new Set(list.map(x => (isPlainObject(x) ? x.id : x)));
                value.forEach(x => { if (!ids.has(isPlainObject(x) ? x.id : x)) list.push(x); });
                existing[field] = list;
            } else if (isPlainObject(value)) {
                existing[field] = { ...value, ...(isPlainObject(cur) ? cur : {}) };
            }
        });
        return true;
    }

    // Dungeon Crawler Carl, 1.9.27 (Bob's call): Emerald parallels became their own cards (`dcc1-eNNN`, the
    // Emerald set) and every DCC card has one counter. Before that, Emerald copies sat on the base card's second
    // ("foil") counter, and the Gold / Faction Wars foils could have copies on either counter. This moves them:
    // base #001-080 / #100 foil -> dcc1-eNNN standard; #081-099 foil -> the same card's standard. Each user's old
    // DCC counts are copied to `collectorLegacyBackup` first, and `dccSingleCounter` marks data that is done, so
    // a copy synced from another PC before its own move is moved again the same way.
    function migrateDccEmerald(app) {
        const owners = [...Object.entries(app.users || {}), ...(isPlainObject(app.guest) ? [['guest', app.guest]] : [])];
        const todo = owners.filter(([, u]) => {
            const cv = u && u.collections && u.collections['card-vault'];
            return isPlainObject(cv) && !cv.dccSingleCounter && isPlainObject(cv.counts);
        });
        if (!todo.length) return false;
        const backup = readJson(BACKUP_KEY, {});
        if (!isPlainObject(backup.keys)) backup.keys = {};
        const saved = isPlainObject(backup.keys.dccEmerald) ? backup.keys.dccEmerald : {};
        todo.forEach(([id, u]) => {
            const cv = u.collections['card-vault'];
            const old = {};
            Object.entries(cv.counts).forEach(([cardId, c]) => {
                if (/^dcc1-\d{3}$/.test(cardId) && isPlainObject(c)) old[cardId] = { counts: { ...c }, meta: cv.meta && cv.meta[cardId] };
            });
            if (Object.keys(old).length && !saved[id]) saved[id] = { savedAt: new Date().toISOString(), cards: old };
        });
        backup.keys.dccEmerald = saved;
        writeJson(BACKUP_KEY, backup);
        todo.forEach(([, u]) => {
            const cv = u.collections['card-vault'];
            if (!isPlainObject(cv.meta)) cv.meta = {};
            Object.keys(cv.counts).forEach(cardId => {
                const m = /^dcc1-(\d{3})$/.exec(cardId);
                const c = cv.counts[cardId];
                if (!m || !isPlainObject(c) || !(Number(c.foil) > 0)) return;
                const n = Number(m[1]);
                const foil = Number(c.foil);
                c.foil = 0;
                if (n >= 81 && n <= 99) {
                    c.standard = (Number(c.standard) || 0) + foil;
                } else {
                    const eid = `dcc1-e${m[1]}`;
                    const e = isPlainObject(cv.counts[eid]) ? cv.counts[eid] : (cv.counts[eid] = { standard: 0, foil: 0 });
                    e.standard = (Number(e.standard) || 0) + foil;
                    const bm = cv.meta[cardId] || {};
                    cv.meta[eid] = { ...bm, ...(cv.meta[eid] || {}), setCode: 'dcc1-emerald', set: 'Emerald' };
                }
                if (!c.standard && !c.foil) { delete cv.counts[cardId]; }
            });
            // Saved snapshots point at the new sets (the old subsets, e.g. "Warlords", are now each card's type).
            Object.keys(cv.meta).forEach(cardId => {
                const m = /^dcc1-(\d{3})$/.exec(cardId);
                if (!m || !isPlainObject(cv.meta[cardId])) return;
                const n = Number(m[1]);
                const [code, name] = n >= 89 && n <= 99 ? ['dcc1-rainbow', 'Rainbow Foil'] : n >= 81 && n <= 88 ? ['dcc1-gold', 'Gold Foil'] : ['dcc1', 'Base Set'];
                cv.meta[cardId] = { ...cv.meta[cardId], setCode: code, set: name };
            });
            cv.dccSingleCounter = true;
        });
        return true;
    }

    // Copies entries a page is about to change into the backup (`keys[name][userId]`). An entry already there is
    // kept, so the oldest copy wins. Returns false if the backup couldn't be written.
    function backupEntries(name, userId, entries) {
        try {
            const backup = readJson(BACKUP_KEY, {});
            if (!isPlainObject(backup.keys)) backup.keys = {};
            const byUser = isPlainObject(backup.keys[name]) ? backup.keys[name] : (backup.keys[name] = {});
            byUser[userId] = { savedAt: new Date().toISOString(), entries: { ...entries, ...((byUser[userId] || {}).entries || {}) } };
            writeJson(BACKUP_KEY, backup);
            return true;
        } catch (err) {
            console.error('Could not write the backup:', err);
            return false;
        }
    }

    function migrate() {
        const app = loadApp();
        if (migrateDccEmerald(app)) saveApp(app);
        const hasLegacyKeys = Object.values(LEGACY).some(k => localStorage.getItem(k) !== null);
        const hasLegacyCards = Object.values(app.users).some(u => u && (u.cardCollection || u.cardMeta));
        if (app.schemaVersion >= SCHEMA_VERSION && !hasLegacyKeys && !hasLegacyCards) return;

        const raw = {};
        Object.values(LEGACY).forEach(k => {
            const v = readJson(k, undefined);
            if (v !== undefined) raw[k] = v;
        });
        const cardEntries = {};
        Object.entries(app.users).forEach(([id, u]) => {
            if (u.cardCollection || u.cardMeta) cardEntries[id] = { cardCollection: u.cardCollection, cardMeta: u.cardMeta };
        });
        backupLegacy({ ...raw, ...(Object.keys(cardEntries).length ? { cardVault: cardEntries } : {}) });

        const signedIn = app.currentUserId && app.users[app.currentUserId] ? app.currentUserId : null;
        const done = [];

        // Card Vault: users[id].cardCollection (+ cardMeta) -> collections['card-vault']
        Object.entries(app.users).forEach(([id, u]) => {
            if (!u.cardCollection && !u.cardMeta) return;
            mergeInto(app, id, 'card-vault', { counts: u.cardCollection || {}, meta: u.cardMeta || {} });
            delete u.cardCollection;
            delete u.cardMeta;
        });

        // Per-user keys: { [userId | 'guest']: data }
        const perUser = (legacyKey, collectionKey, convert) => {
            const all = raw[legacyKey];
            if (!isPlainObject(all)) return;
            Object.entries(all).forEach(([id, data]) => {
                if (id !== 'guest' && !app.users[id]) return; // deleted account; still in the backup
                if (isPlainObject(data)) mergeInto(app, id, collectionKey, convert(data));
            });
            done.push(legacyKey);
        };

        perUser(LEGACY.books, 'book-worm', d => ({ books: d.books || [], collections: d.collections || {}, wishlist: d.wishlist || [] }));
        perUser(LEGACY.lego, 'lego', d => ({ collection: d.collection || {}, wishlist: d.wishlist || {}, meta: d.meta || {} }));

        // Blokees was saved two ways: per user, or as one shared { collection, wishlist } object.
        const blokees = raw[LEGACY.blokees];
        if (isPlainObject(blokees)) {
            if ('collection' in blokees || 'wishlist' in blokees) {
                if (signedIn) {
                    mergeInto(app, signedIn, 'blokees', { collection: blokees.collection || {}, wishlist: blokees.wishlist || {} });
                    done.push(LEGACY.blokees);
                }
            } else {
                perUser(LEGACY.blokees, 'blokees', d => ({ collection: d.collection || {}, wishlist: d.wishlist || {}, meta: d.meta || {} }));
            }
        }

        // Boom Sticks and Storage were shared by every account on this device. They go to
        // whoever is signed in when this runs; if nobody is, they wait until someone signs in.
        if (signedIn && Array.isArray(raw[LEGACY.boomSticks])) {
            mergeInto(app, signedIn, 'boom-sticks', { records: raw[LEGACY.boomSticks] });
            done.push(LEGACY.boomSticks);
        }
        if (signedIn && Array.isArray(raw[LEGACY.storage])) {
            mergeInto(app, signedIn, 'storage', { containers: raw[LEGACY.storage] });
            done.push(LEGACY.storage);
        }
        // Unreadable leftovers are already in the backup; clear them so they are not retried.
        Object.values(LEGACY).forEach(k => {
            if (localStorage.getItem(k) !== null && !(k in raw)) done.push(k);
        });

        app.schemaVersion = SCHEMA_VERSION;
        saveApp(app);
        done.forEach(k => localStorage.removeItem(k));
    }

    // ---- Reading and writing one collection ----

    function loadCollection(key, userId = getCurrentUserId()) {
        const owner = ownerRecord(loadApp(), userId, false);
        const stored = owner?.collections?.[key];
        return { ...DEFAULTS[key](), ...(isPlainObject(stored) ? stored : {}) };
    }

    function saveCollection(key, data, userId = getCurrentUserId()) {
        const app = loadApp();
        // A friend's shared collection opened from their online account is a read-only copy.
        if (app.users[userId]?.cloudCopy) return false;
        const owner = ownerRecord(app, userId, true);
        if (!owner) return false;
        if (!isPlainObject(owner.collections)) owner.collections = {};
        owner.collections[key] = data;
        try {
            saveApp(app);
            // hoard-cloud.js uploads the change a few seconds later if this user has an online account.
            try { window.dispatchEvent(new CustomEvent('hoard:saved', { detail: { key, userId } })); } catch { /* no window */ }
            return true;
        } catch (err) {
            console.error(`Could not save ${key}:`, err);
            alert('Could not save: browser storage is full. Try removing some large images.');
            return false;
        }
    }

    // A picture file as a data URL that is small enough to keep: photos are made at most maxSide pixels on their longest
    // side and saved as JPEG (a 3-4 MB phone photo becomes roughly 200-400 KB; there is only ~5 MB for all of Hoard).
    // Files that are already small are kept as they are. Rejects when the browser can't read the file as a picture.
    function shrinkImage(file, maxSide = 1600, quality = 0.75) {
        return new Promise((resolve, reject) => {
            const url = URL.createObjectURL(file);
            const img = new Image();
            img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('This picture could not be read')); };
            img.onload = () => {
                const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
                if (scale === 1 && file.size <= 200 * 1024) {
                    URL.revokeObjectURL(url);
                    const reader = new FileReader();
                    reader.onload = () => resolve(String(reader.result));
                    reader.onerror = () => reject(reader.error);
                    reader.readAsDataURL(file);
                    return;
                }
                const cv = document.createElement('canvas');
                cv.width = Math.max(1, Math.round(img.naturalWidth * scale));
                cv.height = Math.max(1, Math.round(img.naturalHeight * scale));
                const ctx = cv.getContext('2d');
                ctx.fillStyle = '#fff';
                ctx.fillRect(0, 0, cv.width, cv.height);
                ctx.drawImage(img, 0, 0, cv.width, cv.height);
                URL.revokeObjectURL(url);
                resolve(cv.toDataURL('image/jpeg', quality));
            };
            img.src = url;
        });
    }

    // Whose data a page should show. `?sharedFrom=<ownerId>` opens another user's
    // collection read-only, if that owner shared this collection with the viewer.
    function getViewContext(key) {
        const app = loadApp();
        const viewerId = getCurrentUserId(app);
        const sharedFrom = new URLSearchParams(window.location.search).get('sharedFrom');
        if (sharedFrom && viewerId !== 'guest') {
            const owner = app.users[sharedFrom];
            const allowed = owner?.sharedCollections?.[viewerId] || [];
            if (owner && allowed.includes(key)) {
                return { ownerId: sharedFrom, viewerId, readOnly: true, ownerName: owner.displayName || 'another user', denied: false,
                    cloudSavedAt: owner.cloudCopy ? owner.savedAt || null : null };
            }
            return { ownerId: viewerId, viewerId, readOnly: false, ownerName: null, denied: true };
        }
        return { ownerId: viewerId, viewerId, readOnly: false, ownerName: null, denied: false };
    }

    // Marks the page read-only (body.collector-read-only, for pages to hide their
    // editing controls with CSS) and shows whose collection is being viewed.
    function markReadOnly(view) {
        if (!view?.readOnly) return;
        const apply = () => {
            document.body.classList.add('collector-read-only');
            const banner = document.createElement('div');
            banner.className = 'collector-read-only-banner';
            banner.style.cssText = 'position:sticky;top:0;z-index:60;padding:8px 16px;background:#312e81;color:#e0e7ff;font-size:14px;text-align:center';
            banner.textContent = `Viewing ${view.ownerName}'s collection (read-only)` +
                (view.cloudSavedAt ? ` · their upload from ${new Date(view.cloudSavedAt).toLocaleString()}` : '');
            document.body.prepend(banner);
        };
        if (document.body) apply(); else document.addEventListener('DOMContentLoaded', apply);
    }

    // ---- Turning collections on and off ----
    // Stored per user as users[id].availableCollections. Turning one off only hides it.
    function getEnabledCollections(userId = getCurrentUserId()) {
        const user = loadApp().users[userId];
        if (!user || !Array.isArray(user.availableCollections)) return Object.keys(COLLECTIONS);
        return user.availableCollections.filter(key => COLLECTIONS[key]);
    }

    function isCollectionEnabled(key, userId = getCurrentUserId()) {
        return getEnabledCollections(userId).includes(key);
    }

    function setCollectionEnabled(key, enabled, userId = getCurrentUserId()) {
        const app = loadApp();
        const user = app.users[userId];
        if (!user || !COLLECTIONS[key]) return;
        const current = new Set(getEnabledCollections(userId));
        if (enabled) current.add(key); else current.delete(key);
        user.availableCollections = Object.keys(COLLECTIONS).filter(k => current.has(k));
        saveApp(app);
    }

    // Call at the top of a collection page. Sends a signed-in user back to the
    // hub if they turned this collection off. Read-only shared views are allowed.
    function guardCollection(key) {
        if (new URLSearchParams(window.location.search).has('sharedFrom')) return true;
        if (getCurrentUserId() === 'guest' || isCollectionEnabled(key)) return true;
        window.location.replace('index (1).html');
        return false;
    }

    // ---- Combined view: one item shape for every collection ----
    //   { collection, collectionLabel, icon, href, id, name, detail, qty, value }
    //   value is the estimated total for that row (qty included), or null.

    function money(n) {
        const v = Number(n);
        return Number.isFinite(v) ? v : 0;
    }

    function item(collection, fields) {
        const meta = COLLECTIONS[collection];
        return { collection, collectionLabel: meta.label, icon: meta.icon, href: meta.href, detail: '', qty: 1, value: null, ...fields };
    }

    // Magic cards saved from Scryfall carry a price; other cards fall back to the flat estimate.
    // Star Realms cards (ids sr_<name>, or sr1..sr10 from old sample data) are never given a value.
    function isUnvaluedCard(id) {
        return /^sr_|^sr\d+$/.test(String(id));
    }

    // Which Card Vault game a saved card belongs to, from its id. Old sample ids are covered too:
    // card1.. (Magic), sor_/shd_/twi_ (Star Wars), tf1.. (Transformers), sr1.. (Star Realms).
    function cardGame(id) {
        const s = String(id);
        if (/^swu-|^(sor|shd|twi)_/.test(s)) return 'starwars';
        if (/^tcg-|^tf\d+$/.test(s)) return 'transformers';
        if (/^sr_|^sr\d+$/.test(s)) return 'starrealms';
        if (/^crd_/.test(s)) return 'lorcana';
        if (/^dcc/.test(s)) return 'dcc';
        if (/^xm-/.test(s)) return 'xmen';
        return 'mtg';
    }

    function cardValue(c, m, qty) {
        if (typeof m.price !== 'number' && typeof m.price_foil !== 'number') return qty * CARD_ESTIMATE;
        const price = typeof m.price === 'number' ? m.price : 0;
        const foil = typeof m.price_foil === 'number' ? m.price_foil : price;
        return (c.standard || 0) * price + (c.foil || 0) * foil;
    }

    const adapters = {
        'card-vault'(userId) {
            const { counts, meta } = loadCollection('card-vault', userId);
            return Object.entries(counts).map(([id, c]) => {
                const qty = (c.standard || 0) + (c.foil || 0);
                const m = meta[id] || {};
                return item('card-vault', {
                    id,
                    name: m.name || id,
                    detail: [m.set, m.rarity, c.foil ? `${c.foil} foil` : ''].filter(Boolean).join(' · '),
                    qty,
                    value: isUnvaluedCard(id) ? null : cardValue(c, m, qty)
                });
            }).filter(i => i.qty > 0);
        },

        'lego'(userId) {
            const { collection, meta } = loadCollection('lego', userId);
            return Object.entries(collection).map(([id, c]) => {
                const m = meta[id] || {};
                const qty = c.quantity || 0;
                const paid = (Array.isArray(c.paid) ? c.paid : []).slice(0, qty).filter(v => typeof v === 'number' && v >= 0);
                return item('lego', {
                    id,
                    name: m.name || `Set ${id}`,
                    detail: [`#${id}`, m.theme, c.built ? `${c.built} built` : ''].filter(Boolean).join(' · '),
                    qty,
                    value: paid.length ? paid.reduce((sum, v) => sum + v, 0) : null // what the owner paid, per copy
                });
            }).filter(i => i.qty > 0);
        },

        'blokees'(userId) {
            const { collection, meta } = loadCollection('blokees', userId);
            return Object.entries(collection).map(([id, qty]) => {
                const m = meta[id] || {};
                return item('blokees', {
                    id,
                    name: m.name || 'Blokees figure',
                    detail: [m.series, m.set].filter(Boolean).join(' · '),
                    qty: qty || 0,
                    value: m.price != null ? money(m.price) * (qty || 0) : null
                });
            }).filter(i => i.qty > 0);
        },

        'book-worm'(userId) {
            return loadCollection('book-worm', userId).books.map(b => item('book-worm', {
                id: b.id,
                name: b.kind === 'comic' && b.issue ? `${b.title} ${/^\d/.test(b.issue) ? '#' : ''}${b.issue}` : b.title || 'Untitled',
                detail: [b.variant, b.store, b.author, b.kind === 'comic' ? 'comic issue' : b.series, b.loaned?.status ? `loaned to ${b.loaned.name || 'someone'}` : ''].filter(Boolean).join(' · ')
            }));
        },

        'boom-sticks'(userId) {
            return loadCollection('boom-sticks', userId).records.map(r => item('boom-sticks', {
                id: r.id,
                name: [r.make, r.model].filter(Boolean).join(' ') || 'Unnamed',
                detail: [r.caliber, r.action, r.serialNumber ? `SN ${r.serialNumber}` : ''].filter(Boolean).join(' · '),
                value: r.cost !== '' && r.cost != null ? money(r.cost) : null
            }));
        },

        'milwaukee'(userId) {
            const { owned, meta, custom } = loadCollection('milwaukee', userId);
            const mine = Object.fromEntries((Array.isArray(custom) ? custom : []).map(c => [c.id, c]));
            return Object.entries(isPlainObject(owned) ? owned : {}).map(([id, list]) => {
                const copies = Array.isArray(list) ? list : [];
                const m = (isPlainObject(meta) && meta[id]) || {};
                const c = mine[id] || {};
                const name = m.name || c.name || id;
                const shopPrice = Number(m.price ?? c.price) || 0;
                const value = copies.reduce((sum, x) => sum + (Number(x.paid) > 0 ? Number(x.paid) : shopPrice), 0);
                return item('milwaukee', {
                    id,
                    name,
                    detail: [m.model || c.model, [m.platform, m.fuel ? 'FUEL' : ''].filter(Boolean).join(' '), m.category,
                        copies.map(x => x.serial).filter(Boolean).map(s => `SN ${s}`).join(', ')].filter(Boolean).join(' · '),
                    qty: copies.length,
                    value: value || null
                });
            }).filter(i => i.qty > 0);
        },

        'vehicles'(userId) {
            const { vehicles } = loadCollection('vehicles', userId);
            return (Array.isArray(vehicles) ? vehicles : []).map(v => {
                const name = v.nickname || [v.year, v.make, v.model].filter(Boolean).join(' ') || 'Vehicle';
                const records = Array.isArray(v.maintenance) ? v.maintenance.length : 0;
                return item('vehicles', {
                    id: v.id,
                    name,
                    detail: [v.nickname ? [v.year, v.make, v.model].filter(Boolean).join(' ') : '', v.plate ? `plate ${v.plate}` : '',
                        v.vin ? `VIN ${v.vin}` : '', records ? `${records} maintenance record${records === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · '),
                    value: Number(v.paid) > 0 ? Number(v.paid) : null
                });
            });
        },

        'storage'(userId) {
            const out = [];
            loadCollection('storage', userId).containers.forEach(c => {
                const where = [c.containerType, c.containerId, c.location].filter(Boolean).join(' · ');
                (c.items || []).forEach(i => out.push(item('storage', {
                    id: i.id,
                    name: i.description || 'Item',
                    detail: where ? `in ${where}` : '',
                    qty: Number(i.qty) || 0
                })));
            });
            return out;
        }
    };

    function getAllItems(userId = getCurrentUserId(), collections = Object.keys(adapters)) {
        return collections.flatMap(key => {
            try {
                return adapters[key] ? adapters[key](userId) : [];
            } catch (err) {
                console.warn(`Could not read ${key}:`, err);
                return [];
            }
        });
    }

    function summarize(items) {
        const byCollection = {};
        Object.keys(COLLECTIONS).forEach(key => {
            byCollection[key] = { ...COLLECTIONS[key], entries: 0, qty: 0, value: 0 };
        });
        items.forEach(i => {
            const s = byCollection[i.collection];
            s.entries += 1;
            s.qty += i.qty;
            s.value += i.value || 0;
        });
        const all = Object.values(byCollection);
        return {
            byCollection,
            entries: all.reduce((n, s) => n + s.entries, 0),
            qty: all.reduce((n, s) => n + s.qty, 0),
            value: all.reduce((n, s) => n + s.value, 0)
        };
    }

    function search(items, query) {
        const terms = (query || '').toLowerCase().split(/\s+/).filter(Boolean);
        if (!terms.length) return items;
        return items.filter(i => {
            const hay = `${i.name} ${i.detail} ${i.collectionLabel} ${i.id}`.toLowerCase();
            return terms.every(t => hay.includes(t));
        });
    }

    function addNewCollections() {
        const app = loadApp();
        let changed = false;
        Object.values(app.users).forEach(u => {
            if (!u || u.cloudCopy) return;
            const added = Array.isArray(u.collectionsAdded) ? u.collectionsAdded : [];
            ADDED_LATER.forEach(key => {
                if (added.includes(key)) return;
                if (Array.isArray(u.availableCollections) && !u.availableCollections.includes(key)) u.availableCollections.push(key);
                added.push(key);
                changed = true;
            });
            u.collectionsAdded = added;
        });
        if (changed) saveApp(app);
    }

    try {
        migrate();
    } catch (err) {
        console.error('Collector data migration failed; old data is untouched:', err);
    }
    try {
        addNewCollections();
    } catch (err) {
        console.error('Could not switch on new collections:', err);
    }

    window.CollectorStore = {
        APP_KEY,
        COLLECTIONS,
        loadApp,
        saveApp,
        getCurrentUserId,
        loadCollection,
        saveCollection,
        backupEntries,
        isUnvaluedCard,
        cardGame,
        getViewContext,
        markReadOnly,
        shrinkImage,
        getEnabledCollections,
        isCollectionEnabled,
        setCollectionEnabled,
        guardCollection,
        getAllItems,
        summarize,
        search,
        migrate
    };

    // Desktop app on Windows: after an OK / Cancel box (confirm, alert, prompt) closes, the page
    // can't take typing until the window gets focus again (an Electron bug). Every page loads this
    // file, so the boxes are wrapped here to hand the keyboard back afterwards.
    if (window.hoardDesktop && window.hoardDesktop.refocus) {
        ['confirm', 'alert', 'prompt'].forEach(name => {
            const original = window[name];
            if (typeof original !== 'function') return;
            window[name] = function () {
                const result = original.apply(window, arguments);
                try { window.hoardDesktop.refocus(); } catch (e) { /* not in the desktop app */ }
                return result;
            };
        });
    }
})();

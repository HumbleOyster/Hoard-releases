// Pictures that sync between devices: Vehicles' pictures and receipts (window.VehicleFiles) and the photos of single comic
// issues in Book Worm (window.BookFiles, 1.9.73). Loaded after hoard-cloud.js by those pages and the home page.
// Both work the same way (syncedFiles below). This text describes Vehicles; Book Worm's differences:
//   IndexedDB 'hoard-book-files'; online in the same bucket, but in the folder '<account id>/books/<file id>', so the
//   bucket's rules already cover it and neither one's tidying up touches the other's files; the event is 'hoard:book-files'.
//
// On this device they are Blobs in IndexedDB 'hoard-vehicle-files' (store 'files', keyed by file id); the vehicles
// data only holds { id, name, type, added } for each. A file never changes once saved: a new picture is a new id.
//
// Sync (1.9.65): with an online account, the files are also in Bob's Supabase project, in the PRIVATE Storage bucket
// 'vehicle-files' (docs/supabase-vehicle-files.sql) as '<account id>/<file id>'. Only that account can read them.
// A pass runs after every sync of the collections ('hoard:synced', so also Sync now) and right after Vehicles is saved:
//   in the saved vehicles, here but not online  -> upload
//   in the saved vehicles, online but not here  -> download
//   online but in no saved vehicle for 30 days  -> deleted online. The wait means a deleted picture can still come back
//      when a conflict or a backup brings its record back, and another device's new records have time to arrive.
//      Just before deleting, the online copy of Vehicles is checked too.
// Files on this device are only ever deleted by the Vehicles page itself (del), never by a sync.
// 'hoard:vehicle-files' fires on window when a file arrives (detail.id) and when the status changes.
(function (root) {
    // opts: { key: collection, db: IndexedDB name, folder: online folder inside the account's own ('' = none), linkKey: where the
    //   30-day list is kept on the user, event, filesIn(data): Map id -> file record, words: { one, many, manyOr } }
    function syncedFiles(opts) {
    const { filesIn, words } = opts;
    const Many = words.many[0].toUpperCase() + words.many.slice(1);
    const BUCKET = 'vehicle-files';
    const KEEP_DELETED_MS = 30 * 24 * 3600 * 1000;
    const LIST_PAGE = 1000;
    const cloud = () => root.HoardCloud;
    const store = () => root.CollectorStore;

    // ---- On this device ----
    let dbp = null;
    const urls = new Map();
    function db() {
        if (!dbp) {
            dbp = new Promise((resolve, reject) => {
                const req = root.indexedDB.open(opts.db, 1);
                req.onupgradeneeded = () => req.result.createObjectStore('files');
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error);
            });
            dbp.catch(() => { dbp = null; });
        }
        return dbp;
    }
    async function run(mode, fn) {
        const d = await db();
        return new Promise((resolve, reject) => {
            const tx = d.transaction('files', mode);
            const r = fn(tx.objectStore('files'));
            tx.oncomplete = () => resolve(r?.result);
            tx.onerror = () => reject(tx.error);
            tx.onabort = () => reject(tx.error || new Error('Could not save the file.'));
        });
    }
    const put = (id, blob) => run('readwrite', s => s.put(blob, id));
    const blobOf = (id) => run('readonly', s => s.get(id));
    const localIds = async () => new Set(await run('readonly', s => s.getAllKeys()));
    // An address for an <img>, or null when the file isn't on this device.
    async function get(id) {
        if (urls.has(id)) return urls.get(id);
        const blob = await blobOf(id).catch(() => null);
        if (urls.has(id)) return urls.get(id);
        const url = blob ? URL.createObjectURL(blob) : null;
        if (url) urls.set(id, url);
        return url;
    }
    async function del(ids) {
        const list = (Array.isArray(ids) ? ids : [ids]).filter(Boolean);
        if (!list.length) return;
        list.forEach(id => { if (urls.has(id)) { URL.revokeObjectURL(urls.get(id)); urls.delete(id); } });
        await run('readwrite', s => { list.forEach(id => s.delete(id)); }).catch(e => console.warn('Could not delete files', e));
    }

    // ---- Online ----
    function problem(code, message) { return Object.assign(new Error(message), { code }); }

    async function request(userId, path, { method = 'POST', body, json } = {}) {
        const headers = { apikey: cloud().CONFIG.key, Authorization: `Bearer ${await cloud().accessToken(userId)}` };
        if (json) headers['Content-Type'] = 'application/json';
        else if (body) headers['Content-Type'] = body.type;
        let res;
        try {
            res = await root.fetch(`${cloud().CONFIG.url}/storage/v1/object/${path}`, { method, headers, body: json ? JSON.stringify(json) : body });
        } catch { throw problem('offline', "Can't reach the online service."); }
        if (res.ok) return res;
        // Storage answers most problems with status 400 and the real one in the body.
        const info = await res.json().catch(() => ({}));
        const status = Number(info.statusCode) || res.status;
        const text = `${info.error || ''} ${info.message || ''}`;
        if (/bucket not found/i.test(text)) throw problem('setup', "Online storage for pictures isn't set up yet.");
        if (status === 409 || /duplicate|already exists/i.test(text)) throw problem('exists', text);
        if (status === 404) throw problem('missing', text);
        if (res.status >= 500) throw problem('offline', 'The online service is having trouble.');
        if (status === 402) throw problem('full', 'the online storage is full');
        if (status === 401 || status === 403) throw problem('denied', "The online service didn't allow this.");
        throw problem('refused', info.message || `error ${status}`);
    }

    const folderOf = (uid) => (opts.folder ? `${uid}/${opts.folder}` : uid);
    const pathOf = (uid, id) => `${BUCKET}/${folderOf(uid)}/${encodeURIComponent(id)}`;

    async function listOnline(userId, uid) {
        const out = new Map();   // file id -> size (null when unknown)
        for (let offset = 0; ; offset += LIST_PAGE) {
            const res = await request(userId, `list/${BUCKET}`, { json: { prefix: folderOf(uid), limit: LIST_PAGE, offset, sortBy: { column: 'name', order: 'asc' } } });
            const rows = await res.json();
            rows.forEach(r => { if (r.id) out.set(r.name, r.metadata?.size ?? null); });
            if (rows.length < LIST_PAGE) return out;
        }
    }

    // Brings one file down. True when it's on this device afterwards.
    const coming = new Map();
    function download(userId, uid, id, size) {
        if (!coming.has(id)) {
            coming.set(id, (async () => {
                const res = await request(userId, `authenticated/${pathOf(uid, id)}`, { method: 'GET' });
                let blob;
                try { blob = await res.blob(); } catch { throw problem('offline', 'The connection broke off.'); }
                if (!blob.size || (size != null && blob.size !== size)) throw problem('refused', 'A file arrived incomplete.');
                await put(id, blob);
                tell({ id });
                return true;
            })().finally(() => coming.delete(id)));
        }
        return coming.get(id);
    }

    function linkOf(userId) {
        const link = userId && userId !== 'guest' && cloud() ? cloud().getLink(userId) : null;
        return link && link.refreshToken ? link : null;
    }

    // For a picture on screen that isn't here yet, ahead of its turn in the pass.
    async function fetchNow(userId, id) {
        const link = linkOf(userId);
        if (!link) return false;
        try { return await download(userId, link.userId, id); } catch { return false; }
    }

    // ---- The pass ----
    // state: 'off' (no online account) | 'unknown' | 'working' | 'ok' | 'offline' | 'setup' | 'error'
    let status = { userId: null, state: 'unknown' };
    function tell(detail) {
        if (root.dispatchEvent && typeof CustomEvent !== 'undefined') root.dispatchEvent(new CustomEvent(opts.event, { detail: detail || {} }));
    }
    function setStatus(next) { status = next; tell(); }
    function getStatus(userId) {
        if (!linkOf(userId)) return { state: 'off' };
        return status.userId === userId ? status : { state: 'unknown' };
    }

    function savedFiles(userId) {
        const data = store().loadApp().users[userId]?.collections?.[opts.key];
        return data ? filesIn(data) : null;
    }

    // Remembers since when each online file has been in no vehicle, and deletes those past the 30 days.
    async function tidyOnline(userId, uid, online, wanted) {
        const saved = cloud().getLink(userId)?.[opts.linkKey];
        const before = saved && saved.uid === uid ? saved.unused || {} : {};
        const now = Date.now();
        let unused = {};
        online.forEach((_size, id) => { if (!wanted.has(id)) unused[id] = before[id] || now; });
        const old = Object.keys(unused).filter(id => now - unused[id] > KEEP_DELETED_MS);
        if (old.length) {
            const row = (await cloud().listOnline(userId))[opts.key];
            if (row) {
                const inUse = filesIn(row.data);
                const stillWanted = savedFiles(userId) || inUse;
                const drop = old.filter(id => !inUse.has(id) && !stillWanted.has(id)).slice(0, 500);
                if (drop.length) await request(userId, BUCKET, { method: 'DELETE', json: { prefixes: drop.map(id => `${folderOf(uid)}/${id}`) } });
                unused = Object.fromEntries(Object.entries(unused).filter(([id]) => !drop.includes(id)));
            }
        }
        if (JSON.stringify(unused) !== JSON.stringify(before)) cloud().saveLink(userId, { [opts.linkKey]: { uid, unused } });
    }

    async function pass(userId) {
        const link = linkOf(userId);
        const wanted = link && savedFiles(userId);
        if (!wanted) return;
        const uid = link.userId;
        const done = { uploaded: 0, downloaded: 0 };
        const failed = [];
        try {
            const online = await listOnline(userId, uid);
            const here = await localIds();
            const up = [...wanted.keys()].filter(id => here.has(id) && !online.has(id));
            const down = [...wanted.keys()].filter(id => !here.has(id) && online.has(id));
            const elsewhere = [...wanted.keys()].filter(id => !here.has(id) && !online.has(id)).length;
            let left = up.length + down.length;
            const each = async (ids, work, count) => {
                for (const id of ids) {
                    setStatus({ userId, state: 'working', left });
                    try { await work(id); done[count] += 1; }
                    catch (e) {
                        if (['offline', 'setup', 'denied', 'expired', 'full'].includes(e.code)) throw e;
                        console.warn('File not synced:', id, e);
                        failed.push(e.message);
                    }
                    left -= 1;
                }
            };
            await each(up, async (id) => {
                const blob = await blobOf(id);
                if (!blob) return;
                const type = wanted.get(id).type === 'pdf' ? 'application/pdf' : 'image/jpeg';
                try { await request(userId, pathOf(uid, id), { body: blob.type === type ? blob : new Blob([blob], { type }) }); }
                catch (e) { if (e.code !== 'exists') throw e; }
            }, 'uploaded');
            await each(down, id => download(userId, uid, id, online.get(id)), 'downloaded');
            await tidyOnline(userId, uid, online, wanted);
            setStatus({ userId, state: failed.length ? 'error' : 'ok', total: wanted.size, elsewhere, failed: failed.length, message: failed[0] || '', ...done });
        } catch (e) {
            const state = ['offline', 'setup'].includes(e.code) ? e.code : 'error';
            setStatus({ userId, state, total: wanted.size, message: e.message || String(e), ...done });
        }
    }

    let running = null, again = false, timer = null;
    function sync(userId) {
        if (running) { again = true; return running; }
        running = (async () => {
            do { again = false; await pass(userId); } while (again);
        })().finally(() => {
            running = null;
            clearTimeout(timer);
            if (['offline', 'error'].includes(status.state)) timer = setTimeout(() => { if (cloud().autoSyncOn(userId)) sync(userId); }, 60 * 1000);
        });
        return running;
    }

    // One line for the Vehicles sidebar and the Account page: { cls, text }, or null when there is nothing to say.
    function describe(userId) {
        const s = getStatus(userId);
        const n = (count, one, many) => `${count.toLocaleString()} ${count === 1 ? one : many}`;
        const auto = s.state !== 'off' && cloud().autoSyncOn(userId);
        switch (s.state) {
            case 'working': return { cls: 'text-amber-300', text: `Syncing ${words.many}, ${s.left.toLocaleString()} to go` };
            case 'ok':
                if (!s.total) return null;
                return s.elsewhere
                    ? { cls: 'text-amber-300', text: `${n(s.elsewhere, `${words.one} is`, `${words.many} are`)} still only on the device where you added ${s.elsewhere === 1 ? 'it' : 'them'}. Open Hoard there to bring ${s.elsewhere === 1 ? 'it' : 'them'} over.` }
                    : { cls: 'text-emerald-300', text: `${Many} are synced` };
            case 'offline': return { cls: 'text-amber-300', text: `${Many} sync when the internet is back` };
            case 'setup': return s.total ? { cls: 'text-amber-300', text: `${Many} can't sync yet: Bob needs to run docs/supabase-vehicle-files.sql in Supabase once` } : null;
            case 'error': return { cls: 'text-rose-300', text: `${s.failed ? `${n(s.failed, words.one, words.manyOr || words.many)} didn't sync` : `${Many} didn't sync`} (${s.message}). Hoard ${auto ? 'tries again every minute' : 'tries again at the next sync'}.` };
            default: return null;
        }
    }

    if (root.addEventListener && root.document) {
        // The timer syncs every minute, but the online list is only asked for again when something changed, when files
        // are still on their way (for 10 tries), or every 5 minutes.
        let lastPass = 0, waited = 0;
        root.addEventListener('hoard:synced', e => {
            const d = e.detail || {};
            if (d.error) return;
            const news = !d.auto || (d.uploaded || []).includes(opts.key) || (d.downloaded || []).includes(opts.key);
            if (news) waited = 0;
            const s = getStatus(d.userId);
            const missing = s.state !== 'ok' || s.elsewhere > 0;
            if (!news && Date.now() - lastPass < 5 * 60 * 1000 - 5000 && !(missing && waited++ < 10)) return;
            lastPass = Date.now();
            sync(d.userId);
        });
        let soon = null;
        root.addEventListener('hoard:saved', e => {
            const { key, userId } = e.detail || {};
            if (key !== opts.key || !linkOf(userId) || !cloud().autoSyncOn(userId)) return;
            clearTimeout(soon);
            soon = setTimeout(() => sync(userId), 500);
        });
    }

    return { BUCKET, put, get, del, filesIn, sync, fetchNow, getStatus, describe, canSync: (userId) => !!linkOf(userId) };
    }

    const arr = v => (Array.isArray(v) ? v : []);
    // Every file record in a vehicles collection: Map id -> record.
    function vehicleFilesIn(data) {
        const out = new Map();
        const add = list => arr(list).forEach(f => { if (f && f.id) out.set(String(f.id), f); });
        arr(data && data.vehicles).forEach(v => {
            if (!v) return;
            add(v.photos);
            [...arr(v.maintenance), ...arr(v.mods)].forEach(r => add(r && r.receipts));
        });
        return out;
    }
    // Every photo record in a Book Worm collection (library and wish list).
    function bookFilesIn(data) {
        const out = new Map();
        [...arr(data && data.books), ...arr(data && data.wishlist)].forEach(b => { if (b && b.photo && b.photo.id) out.set(String(b.photo.id), b.photo); });
        return out;
    }

    root.VehicleFiles = syncedFiles({
        key: 'vehicles', db: 'hoard-vehicle-files', folder: '', linkKey: 'vehicleFiles', event: 'hoard:vehicle-files', filesIn: vehicleFilesIn,
        words: { one: 'picture or receipt', many: 'pictures and receipts', manyOr: 'pictures or receipts' },
    });
    root.BookFiles = syncedFiles({
        key: 'book-worm', db: 'hoard-book-files', folder: 'books', linkKey: 'bookFiles', event: 'hoard:book-files', filesIn: bookFilesIn,
        words: { one: 'comic photo', many: 'comic photos' },
    });
})(window);

// What the pages need when Hoard runs as a web app (iPhone Home Screen), loaded first on every page by
// build-web.js: the jobs desktop/main.js and preload.js do on Windows.
(function () {
    // ---- Sites whose data a web page may not read (no CORS header) ----
    // The Windows app adds the header itself; here the request goes through Hoard's relay, a small function on
    // the Supabase project that only passes on these sites (docs/supabase-relay.ts).
    const RELAY = 'https://dlegenzwqmtpjrqatoea.supabase.co/functions/v1/relay?url=';
    const RELAYED = ['tcgcsv.com', 'cdn.rebrickable.com', 'www.redtoolstore.com', 'api.swu-db.com', 'shop.thirdeyecomics.com'];
    const webFetch = window.fetch.bind(window);
    window.fetch = function (input, init) {
        let host = '';
        try { host = new URL(typeof input === 'string' || input instanceof URL ? input : input.url, location.href).hostname; } catch { /* fetch itself reports it */ }
        if (!RELAYED.includes(host)) return webFetch(input, init);
        const url = typeof input === 'string' || input instanceof URL ? String(input) : input.url;
        return webFetch(RELAY + encodeURIComponent(url), { cache: init && init.cache, signal: init && init.signal });
    };

    // ---- Backups ----
    // Hoard writes a backup before syncing replaces anything. A web page can't quietly save files on a phone, so the
    // newest 10 are kept inside the web app; the Account page can save one to the Files app.
    const KEEP = 10;
    function store(mode, run) {
        return new Promise((resolve, reject) => {
            const open = indexedDB.open('hoard-backups', 1);
            open.onupgradeneeded = () => open.result.createObjectStore('files', { keyPath: 'id', autoIncrement: true });
            open.onerror = () => reject(open.error);
            open.onsuccess = () => {
                const db = open.result;
                const tx = db.transaction('files', mode);
                const req = run(tx.objectStore('files'));
                tx.oncomplete = () => { db.close(); resolve(req && req.result); };
                tx.onerror = tx.onabort = () => { db.close(); reject(tx.error); };
            };
        });
    }
    window.hoardDesktop = {
        // Same contract as desktop/preload.js: where the backup is, or null if it couldn't be written.
        saveBackup: async (fileName, text) => {
            try {
                await store('readwrite', (s) => s.add({ fileName, text: String(text), savedAt: new Date().toISOString() }));
                const keys = await store('readonly', (s) => s.getAllKeys());
                const old = keys.slice(0, -KEEP);
                if (old.length) await store('readwrite', (s) => { old.forEach((k) => s.delete(k)); });
                return `Hoard on this phone (Account page, Save newest backup)`;
            } catch (e) { console.error('Could not write the backup', e); return null; }
        },
    };

    // ---- Saving files (exports, receipts): the share sheet, which has Save to Files ----
    async function shareFile(blob, name) {
        const file = new File([blob], name, { type: blob.type || 'application/octet-stream' });
        if (!navigator.canShare || !navigator.canShare({ files: [file] })) return false;
        try { await navigator.share({ files: [file] }); }
        catch (e) { if (e.name !== 'AbortError') return false; }
        return true;
    }
    const touch = window.matchMedia('(hover: none) and (pointer: coarse)');
    const isFile = (a) => a && a.hasAttribute('download') && /^(blob|data):/.test(a.href);
    const click = HTMLAnchorElement.prototype.click;
    function save(a) {
        webFetch(a.href).then((r) => r.blob()).then((blob) => shareFile(blob, a.download || 'hoard-file'))
            .then((ok) => { if (!ok) click.call(a); }, () => click.call(a));
    }
    HTMLAnchorElement.prototype.click = function () { if (touch.matches && isFile(this)) save(this); else click.call(this); };
    document.addEventListener('click', (e) => {
        const a = e.isTrusted && e.target.closest && e.target.closest('a[download]');
        if (touch.matches && isFile(a)) { e.preventDefault(); save(a); }
    });

    const installed = navigator.standalone === true || window.matchMedia('(display-mode: standalone)').matches;
    window.HoardWeb = {
        installed,
        async backups() { return (await store('readonly', (s) => s.getAll())).reverse(); },
        async saveNewestBackup() {
            const [b] = await this.backups();
            if (!b) { alert('No backup yet. Hoard makes one before syncing changes anything.'); return; }
            const a = document.createElement('a');
            a.href = URL.createObjectURL(new Blob([b.text], { type: 'application/json' }));
            a.download = b.fileName;
            a.click();
            setTimeout(() => URL.revokeObjectURL(a.href), 60000);
        },
    };

    // Ask the phone not to clear Hoard's data when space runs low.
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch((e) => console.warn('No offline copy:', e));

    // Coming back to Hoard from another app: sync soon instead of at the next 5 minute check.
    document.addEventListener('visibilitychange', () => {
        if (!document.hidden && window.HoardCloud) window.HoardCloud.scheduleSync(1500);
    });

    // Opened in Safari instead of from the Home Screen: say how to add it. Safari and the Home Screen app keep
    // separate data, so this comes before signing in.
    document.addEventListener('DOMContentLoaded', () => {
        if (installed || !/iPhone|iPad|iPod/.test(navigator.userAgent) || !document.getElementById('homeSidebar')) return;
        const tip = document.createElement('div');
        tip.style.cssText = 'position:relative;z-index:80;margin:0.75rem;padding:0.9rem 2.5rem 0.9rem 1rem;border-radius:0.9rem;background:#1e1b4b;border:1px solid #6366f1;color:#e0e7ff;font-size:0.9rem;line-height:1.4';
        tip.innerHTML = '<b>Add Hoard to your Home Screen first:</b> tap Safari\'s Share button, then <b>Add to Home Screen</b>. Open it from there, then sign in. (Safari and the Home Screen app don\'t share what you save.)<button type="button" aria-label="Close" style="position:absolute;top:0.4rem;right:0.6rem;font-size:1.5rem;color:inherit;background:none;border:0">&times;</button>';
        tip.querySelector('button').onclick = () => tip.remove();
        document.body.prepend(tip);
    });
})();

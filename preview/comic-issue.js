// Book Worm: single comic issues (window.ComicIssue, 1.9.73). They have no ISBN, so they are typed in: series, issue number, cover
// variant, the store it came from, and the owner's own photo of the cover.
//
// A comic is an ordinary Book Worm book (library or wish list) with these extras:
//   { kind: 'comic', title: 'Dungeon Crawler Carl', issue: '1', variant: 'Foil cover', store: 'Third Eye Comics', isbn: '',
//     photo: { id, name, type: 'image', added } or null }
// The photo itself is in IndexedDB and syncs between devices (BookFiles in vehicle-files.js). BookWormIO.displayTitle(book) is
// the name to show ("Dungeon Crawler Carl #1").
//
//   ComicIssue.open({ load, save, makeId, changed, id, list })   id: the comic to change (none = a new one); list: 'books' or
//   'wishlist' picks the button that stands out. save(data) says whether it worked. Needs card-photos.js (camera, shrinking).
(function () {
    const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const FIELD = 'mt-1 w-full px-3 py-2 rounded-lg bg-slate-800 border border-slate-600';
    const MAIN = 'bg-indigo-600 hover:bg-indigo-500';
    const SIDE = 'bg-slate-700 hover:bg-slate-600';
    const FIELDS = ['title', 'issue', 'variant', 'store', 'author', 'tags'];
    const squash = (s) => String(s || '').replace(/\s+/g, ' ').trim();
    const comics = (data) => [...data.books, ...data.wishlist].filter(BookWormIO.isComic);

    let page = null, box = null, comic = null;
    let photo = null;     // { blob, url }: a photo picked now, kept in memory until Save
    let keepOld = true;   // the comic's saved photo stays
    let confirmed = '';   // the issue the owner has already been told they have
    let before = '';      // the fields as opened, to know whether anything was typed
    let busy = false;

    const el = (name) => box.querySelector(`[data-el="${name}"]`);
    const typed = () => Object.fromEntries(FIELDS.map((f) => [f, squash(el(f).value)]));
    const note = (text) => { el('note').textContent = text; el('note').classList.toggle('hidden', !text); };
    const wide = 'aspect-[2/3] w-full rounded-lg bg-slate-800 border border-slate-700';

    function input(name, label, placeholder, attrs = '') {
        return `<label class="block text-sm text-slate-300">${label}
            <input data-el="${name}" value="${esc(name === 'tags' ? (comic?.tags || []).join(', ') : comic?.[name] || '')}" placeholder="${esc(placeholder)}" autocomplete="off" ${attrs} class="${FIELD}"></label>`;
    }
    const options = (values) => [...new Set(values.map(squash).filter(Boolean))].sort((a, b) => a.localeCompare(b)).map((v) => `<option value="${esc(v)}">`).join('');

    function open(opts) {
        if (box) return;
        page = opts;
        const data = page.load();
        comic = opts.id ? comics(data).find((b) => b.id === opts.id) || null : null;
        photo = null; keepOld = true; confirmed = ''; busy = false;
        const saved = comics(data);
        const touch = window.matchMedia('(pointer: coarse)').matches;
        const wishFirst = opts.list === 'wishlist';
        box = document.createElement('div');
        box.id = 'comic-issue';
        box.className = 'fixed inset-0 z-[65] bg-black/80 flex items-start justify-center overflow-y-auto p-3 sm:p-6';
        box.style.paddingTop = 'max(0.75rem, env(safe-area-inset-top))';
        box.style.paddingBottom = 'max(0.75rem, env(safe-area-inset-bottom))';
        box.innerHTML = `
            <form data-el="form" role="dialog" aria-modal="true" aria-labelledby="comicHeading" class="w-full max-w-2xl rounded-2xl border border-slate-600 bg-slate-900 p-4 sm:p-5">
                <div class="flex items-center justify-between mb-3">
                    <h2 id="comicHeading" class="text-xl font-bold">${comic ? 'Edit comic issue' : 'Add a comic issue'}</h2>
                    <button type="button" data-act="close" aria-label="Close" class="w-10 h-10 rounded-full bg-slate-800 hover:bg-slate-700 text-2xl leading-none">&times;</button>
                </div>
                <div class="grid gap-4 sm:grid-cols-[11rem_minmax(0,1fr)]">
                    <div class="mx-auto w-40 sm:w-full">
                        <div data-el="photo"></div>
                        <div class="mt-2 grid gap-2">
                            ${touch ? '' : `<button type="button" data-act="camera" class="px-3 py-2 rounded-lg text-sm font-semibold ${SIDE}">📷 Take picture</button>`}
                            <label class="px-3 py-2 rounded-lg text-sm font-semibold text-center cursor-pointer ${SIDE}">${touch ? '📷 Add a photo' : '📎 Choose a file'}
                                <input data-el="file" type="file" accept="image/*" class="hidden"></label>
                            <button type="button" data-act="nophoto" data-el="nophoto" class="text-sm text-rose-300 hover:text-rose-200">Remove photo</button>
                        </div>
                    </div>
                    <div class="space-y-3">
                        ${input('title', 'Series', 'Dungeon Crawler Carl', 'required list="comicTitles"')}
                        <div class="grid grid-cols-[7rem_minmax(0,1fr)] gap-3">
                            ${input('issue', 'Issue number', '1', 'required')}
                            ${input('variant', 'Cover variant', 'e.g. Foil, Cover B, artist')}
                        </div>
                        ${input('store', 'Store', 'Where it came from, or whose exclusive it is', 'list="comicStores"')}
                        ${input('author', 'Writer (optional)', 'Matt Dinniman')}
                        ${input('tags', 'Tags (optional, comma separated)', 'signed, graded')}
                        <datalist id="comicTitles">${options(saved.map((b) => b.title))}</datalist>
                        <datalist id="comicStores">${options(saved.map((b) => b.store))}</datalist>
                    </div>
                </div>
                <p data-el="note" role="status" class="hidden mt-4 px-3 py-2 rounded-lg border border-amber-500/50 bg-amber-500/15 text-sm text-amber-200"></p>
                <div class="mt-4 flex flex-wrap justify-end gap-2">
                    ${comic ? `<button value="${esc(comic.id)}" class="px-4 py-3 rounded-lg font-semibold ${MAIN}">Save changes</button>`
                        : [['wishlist', 'Add to Wish List', wishFirst], ['books', 'Add to Library', !wishFirst]]
                            .map(([value, text, main]) => `<button value="${value}" data-to="${value}" class="px-4 py-3 rounded-lg font-semibold ${main ? `${MAIN} order-last` : SIDE}">${text}</button>`).join('')}
                </div>
            </form>`;
        box.onclick = (e) => {
            const act = e.target.closest('[data-act]')?.dataset.act;
            if (act === 'close') close();
            else if (act === 'camera') takePicture();
            else if (act === 'nophoto') { setPhoto(null); keepOld = false; drawPhoto(); }
        };
        document.body.appendChild(box);
        document.documentElement.style.overflow = 'hidden';
        // Enter in a text box uses the button that stands out.
        el('form').onsubmit = (e) => { e.preventDefault(); save(e.submitter?.dataset.to || (wishFirst ? 'wishlist' : 'books')); };
        el('form').onkeydown = (e) => {
            if (e.key !== 'Enter' || e.target.tagName !== 'INPUT' || comic) return;
            e.preventDefault();
            el('form').requestSubmit(box.querySelector(`[data-to="${wishFirst ? 'wishlist' : 'books'}"]`));
        };
        el('file').onchange = (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) usePhoto(f); };
        // The writer of an issue already saved from the same series.
        el('title').onchange = () => {
            const same = saved.find((b) => b.author && squash(b.title).toLowerCase() === squash(el('title').value).toLowerCase());
            if (same && !el('author').value) el('author').value = same.author;
        };
        before = JSON.stringify(typed());
        drawPhoto();
        if (!touch) el('title').focus();
    }

    function setPhoto(blob) {
        if (photo) URL.revokeObjectURL(photo.url);
        photo = blob ? { blob, url: URL.createObjectURL(blob) } : null;
    }
    async function drawPhoto() {
        const id = keepOld && comic?.photo?.id;
        const show = (url) => {
            el('photo').innerHTML = url ? `<img src="${url}" alt="Cover" class="${wide} object-contain">`
                : `<div class="${wide} flex flex-col items-center justify-center text-center text-sm text-slate-400 p-2"><span class="text-4xl mb-2">💬</span>${id ? "The photo isn't on this device yet" : 'No photo yet'}</div>`;
            el('nophoto').classList.toggle('hidden', !photo && !id);
        };
        show(photo?.url);
        if (photo || !id) return;
        const url = await BookFiles.get(id);
        if (box && !photo && keepOld && comic?.photo?.id === id) show(url);
    }
    async function usePhoto(src) {
        const mine = box;
        try {
            const blob = await CardPhotos.shrink(src, 1400, 0.82);
            if (box !== mine) return;
            setPhoto(blob);
            note('');
            drawPhoto();
        } catch (e) { if (box === mine) note(e.message || "That picture couldn't be read."); }
    }
    async function takePicture() {
        const shot = await CardPhotos.camera('Take a picture of the cover', 'Hold the comic up to the camera, then click Take picture.');
        if (shot && box) usePhoto(shot);
    }

    async function save(list) {
        if (busy) return;
        const f = typed();
        f.issue = f.issue.replace(/^#\s*/, '');
        for (const need of ['title', 'issue']) if (!f[need]) { el(need).focus(); note(need === 'title' ? 'Type the series first.' : 'Type the issue number first.'); return; }
        const data = page.load();
        const details = { ...f, tags: f.tags.split(',').map((t) => t.trim()).filter(Boolean), series: f.title };
        const twin = BookWormIO.sameComic(data, details, comic?.id);
        const key = JSON.stringify([list, f.title, f.issue, f.variant, f.store]);
        if (!comic && confirmed !== key) {
            const told = twin.owned ? 'You already have this issue with this cover. Tap the button again to add another copy.'
                : twin.wished && list === 'wishlist' ? "It's already on your wish list. Tap the button again to add it once more."
                : twin.wished ? "It's on your wish list. Tap the button again to add it to your library and take it off the wish list." : '';
            if (told) { confirmed = key; note(told); return; }
        }
        busy = true;
        const drop = [];   // photos no longer used, deleted once the comic is saved
        let added = null;
        try {
            if (photo) {
                added = { id: `bp_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`, name: 'Cover', type: 'image', added: new Date().toISOString() };
                await BookFiles.put(added.id, photo.blob);
            }
        } catch (e) {
            console.error(e);
            busy = false;
            note("The photo couldn't be saved on this device. Try again, or remove the photo to save the comic without it.");
            return;
        }
        // Read again: a sync or a cover look-up may have saved while the photo was stored.
        const now = page.load();
        let name;
        if (comic) {
            const saved = comics(now).find((b) => b.id === comic.id);
            if (saved) {
                if (saved.photo && (added || !keepOld)) drop.push(saved.photo.id);
                Object.assign(saved, details, { photo: added || (keepOld ? saved.photo || null : null) });
                name = saved;
            }
        } else {
            const wished = list === 'books' && !twin.owned && twin.wished ? now.wishlist.find((b) => b.id === twin.wished.id) : null;
            if (wished) now.wishlist = now.wishlist.filter((b) => b !== wished);
            if (wished?.photo && added) drop.push(wished.photo.id);
            name = { id: page.makeId(), kind: 'comic', ...details, isbn: '', lists: [], coverId: null, coverUrl: null,
                photo: added || wished?.photo || null, loaned: { status: false, type: 'external', name: '', userId: '' } };
            now[list].unshift(name);
        }
        busy = false;
        if (!name || !page.save(now)) {
            if (added) BookFiles.del(added.id);
            note(name ? "This couldn't be saved." : 'This comic is no longer in Book Worm, so nothing was saved.');
            return;
        }
        BookFiles.del(drop);
        shut();
        page.changed();
    }

    function shut() {
        setPhoto(null);
        box.remove();
        box = null;
        document.documentElement.style.overflow = '';
    }
    function close() {
        if (!box || busy) return;
        if ((photo || !keepOld || JSON.stringify(typed()) !== before) && !confirm('Close without saving this comic?')) return;
        shut();
    }
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });

    window.ComicIssue = { open, close };
})();

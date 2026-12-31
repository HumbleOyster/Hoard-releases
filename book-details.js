// Book Worm: the window that shows one book large, with details (window.BookDetails, 1.9.81).
//
//   BookDetails.open(page, { id, list })   a saved book; list: 'books' (My Library) or 'wishlist'
//   BookDetails.open(page, { book })       a book from a search or a Top 10 list, not saved yet
//
// page: { load, save, changed, readOnly, cover(book, classes), coversDrawn(), add(book, list) → { id, list }, move(id), remove(id, list), edit(id) }
//
// A book in My Library also has: read (true), readOn ('2026-12-31' or ''), notes (text). They are saved as they're filled in;
// each save reads the data again first, because a cover look-up may have saved meanwhile. The description, pages and so on
// come from BookWormIO.lookupDetails and aren't saved.
(function () {
    const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const MAIN = 'bg-indigo-600 hover:bg-indigo-500';
    const SIDE = 'bg-slate-700 hover:bg-slate-600';
    const COVER = 'block w-full aspect-[2/3] object-contain rounded-xl bg-slate-800';
    const btn = (act, text, look) => `<button type="button" data-act="${act}" class="px-4 py-3 rounded-lg font-semibold ${look}">${text}</button>`;
    const fact = (label, value) => (value ? `<div class="flex gap-3"><dt class="w-28 shrink-0 text-slate-400">${label}</dt><dd class="min-w-0 break-words">${esc(value)}</dd></div>` : '');

    let page = null, ref = null, box = null, run = 0, timer = 0, changed = false, from = null;
    const looked = new Map();   // what the book sites said, for this visit
    const el = (name) => box.querySelector(`[data-el="${name}"]`);
    const current = (data = page.load()) => (ref.book ? ref.book : data[ref.list].find((b) => b.id === ref.id) || null);

    function largeCover(book) {
        if (BookWormIO.isComic(book) && book.photo?.id) return page.cover(book, COVER);
        const id = book.coverUrl ? '' : book.coverId;
        const src = id ? `https://covers.openlibrary.org/b/id/${encodeURIComponent(id)}-L.jpg`
            : book.coverUrl ? book.coverUrl.replace(/^(https:\/\/[^/]*(?:shopify|thirdeyecomics)\.com\/.*[?&]width=)400\b/, '$1800') : '';
        return src ? `<img data-el="cover" src="${esc(src)}" alt="Cover of ${esc(BookWormIO.displayTitle(book))}" class="${COVER}">`
            : `<div class="${COVER} flex flex-col items-center justify-center text-slate-400"><span class="text-5xl mb-2">📖</span>No cover</div>`;
    }

    function facts(book, more) {
        const data = page.load();
        const shelves = ref.list === 'books' ? Object.values(data.collections || {}).filter((c) => (c.bookIds || []).includes(book.id)).map((c) => c.name).join(', ') : '';
        return fact('ISBN', book.isbn)
            + fact('Series', BookWormIO.isComic(book) ? '' : book.series)
            + fact('First published', more?.year)
            + fact('Pages', more?.pages ? `about ${more.pages}` : '')
            + fact('Rating', more?.rating ? `${more.rating.toFixed(1)} of 5 (${more.ratings} on Open Library)` : '')
            + fact('Tags', (book.tags || []).join(', '))
            + fact('Collections', shelves)
            + fact('Loaned to', book.loaned?.status ? book.loaned.name || 'someone' : '');
    }

    function reading(book) {
        const off = page.readOnly ? 'disabled' : '';
        if (page.readOnly && !book.read && !book.notes) return '';
        return `
            <div class="rounded-xl border border-slate-700 bg-slate-800/50 p-3 space-y-3">
                <div class="flex flex-wrap items-center gap-x-5 gap-y-2">
                    <label class="flex items-center gap-2 py-1 font-semibold cursor-pointer"><input data-el="read" type="checkbox" ${book.read ? 'checked' : ''} ${off} class="w-5 h-5 accent-emerald-500"> ${page.readOnly ? 'Read' : "I've read it"}</label>
                    <label data-el="readOnRow" class="${book.read ? '' : 'hidden'} flex items-center gap-2 text-sm text-slate-300">Finished on
                        <input data-el="readOn" type="date" value="${esc(book.readOn || '')}" ${off} class="px-2 py-1 rounded bg-slate-900 border border-slate-600 [color-scheme:dark]"></label>
                </div>
                <label class="block text-sm text-slate-300">Notes
                    <textarea data-el="notes" rows="4" ${off} placeholder="What you thought of it, where you got it, who to lend it to..." class="mt-1 w-full px-3 py-2 rounded-lg bg-slate-900 border border-slate-600 text-white">${esc(book.notes || '')}</textarea></label>
                <p data-el="saved" role="status" class="text-xs text-slate-400">${page.readOnly ? '' : 'Saved as you type.'}</p>
            </div>`;
    }

    function actions(book) {
        if (page.readOnly) return '';
        if (ref.book) return btn('add-books', 'Add to Library', MAIN) + btn('add-wishlist', 'Add to Wish List', SIDE);
        const edit = BookWormIO.isComic(book) ? btn('edit', 'Edit', SIDE) : '';
        const quiet = 'text-rose-300 hover:text-rose-200 text-sm sm:ml-auto';
        return ref.list === 'wishlist' ? btn('move', 'Move to Library', MAIN) + edit + btn('remove', 'Remove from Wish List', quiet)
            : edit + btn('remove', 'Remove from library', quiet);
    }

    function draw() {
        const book = current();
        if (!book) { shut(); return; }
        const comic = BookWormIO.comicDetail(book);
        const place = ref.list === 'books' ? ['✓ In your library', 'border-emerald-500/50 bg-emerald-500/15 text-emerald-200']
            : ref.list === 'wishlist' ? ['★ On your wish list', 'border-amber-500/50 bg-amber-500/15 text-amber-200'] : null;
        if (place && page.readOnly) place[0] = place[0].replace('your', 'their');
        el('body').innerHTML = `
            <div class="grid gap-5 md:grid-cols-[18rem_minmax(0,1fr)]">
                <div class="mx-auto w-52 md:w-full">${largeCover(book)}</div>
                <div class="min-w-0 space-y-4">
                    <div>
                        <h2 id="bookHeading" class="text-2xl font-bold">${esc(BookWormIO.displayTitle(book))}</h2>
                        ${comic ? `<p class="text-indigo-200">${esc(comic)}</p>` : ''}
                        <p class="text-lg text-slate-300">${esc(book.author || (BookWormIO.isComic(book) ? '' : 'Unknown author'))}</p>
                        ${place ? `<p class="mt-2 inline-block px-3 py-1 rounded-lg border text-sm font-semibold ${place[1]}">${place[0]}</p>` : ''}
                    </div>
                    ${ref.list === 'books' ? reading(book) : ''}
                    <dl data-el="facts" class="space-y-1 text-sm">${facts(book)}</dl>
                    <div data-el="about" class="text-sm text-slate-300"></div>
                    <div class="flex flex-wrap items-center gap-2">${actions(book)}</div>
                </div>
            </div>`;
        const img = el('cover');
        // The large size is missing for a few covers.
        if (img) img.onerror = () => { img.onerror = null; if (/-L\.jpg$/.test(img.src)) img.src = img.src.replace(/-L\.jpg$/, '-M.jpg'); };
        page.coversDrawn();
        if (ref.list === 'books' && el('notes') && !page.readOnly) {
            el('read').onchange = () => { el('readOnRow').classList.toggle('hidden', !el('read').checked); keep(); };
            el('readOn').onchange = keep;
            el('notes').oninput = () => { clearTimeout(timer); timer = setTimeout(keep, 700); el('saved').textContent = 'Saving…'; };
        }
        lookUp(book);
    }

    // Saves read, the date and the notes. True when there was nothing to save or it worked.
    function keep() {
        clearTimeout(timer);
        timer = 0;
        if (!box || page.readOnly || ref.list !== 'books' || !el('notes')) return true;
        const data = page.load();
        const book = current(data);
        if (!book) return true;
        const read = el('read').checked, now = { read, readOn: read ? el('readOn').value : book.readOn || '', notes: el('notes').value };
        const same = !!book.read === now.read && (book.readOn || '') === now.readOn && (book.notes || '') === now.notes;
        if (!same) {
            Object.assign(book, now);
            if (!page.save(data)) {
                el('saved').textContent = "This couldn't be saved. Hoard's storage may be full.";
                el('saved').className = 'text-xs text-rose-300';
                return false;
            }
            changed = true;
        }
        el('saved').textContent = '✓ Saved';
        el('saved').className = 'text-xs text-emerald-300';
        return true;
    }

    async function lookUp(book) {
        const mine = ++run;
        if (BookWormIO.isComic(book)) return;
        const key = [book.work, book.isbn, book.title, book.author].join('::');
        const about = el('about');
        if (!looked.has(key)) {
            about.innerHTML = '<p class="text-slate-400">Looking up more about this book…</p>';
            try { looked.set(key, await BookWormIO.lookupDetails(book, (url) => fetch(url))); }
            catch (e) {
                console.warn('Book details', e);
                if (mine === run && box) about.innerHTML = '<p class="text-slate-400">The book sites can\'t be reached right now, so there is no description.</p>';
                return;
            }
        }
        if (mine !== run || !box) return;
        const more = looked.get(key);
        el('facts').innerHTML = facts(current() || book, more);
        const text = more?.about || '';
        const long = text.length > 420;
        about.innerHTML = text
            ? `<p data-el="text" class="whitespace-pre-line ${long ? 'line-clamp-6' : ''}">${esc(text)}</p>${long ? '<button type="button" data-act="more" class="mt-1 text-indigo-300 hover:text-indigo-200 font-semibold">Show more</button>' : ''}`
            : '<p class="text-slate-400">The book sites have no description of this one.</p>';
    }

    function act(name) {
        if (name === 'close') { close(); return; }
        if (name === 'more') {
            const open = !el('text').classList.toggle('line-clamp-6');
            box.querySelector('[data-act="more"]').textContent = open ? 'Show less' : 'Show more';
        } else if (name.startsWith('add-')) {
            const saved = page.add(ref.book, name.slice(4));
            if (saved) { ref = saved; draw(); }
        } else if (name === 'move') {
            page.move(ref.id);
            ref = { id: ref.id, list: 'books' };
            draw();
        } else if (name === 'remove') {
            if (!keep()) return;
            page.remove(ref.id, ref.list);
            if (!current()) shut();
        } else if (name === 'edit') {
            const { id } = ref;
            if (close()) page.edit(id);
        }
    }

    function open(host, what) {
        if (box) return;
        page = host; ref = { ...what }; changed = false;
        if (!current()) return;
        from = document.activeElement;
        box = document.createElement('div');
        box.id = 'book-details';
        box.className = 'fixed inset-0 z-[60] bg-black/80 flex items-start justify-center overflow-y-auto p-3 sm:p-6';
        box.style.paddingTop = 'max(0.75rem, env(safe-area-inset-top))';
        box.style.paddingBottom = 'max(0.75rem, env(safe-area-inset-bottom))';
        box.innerHTML = `
            <div role="dialog" aria-modal="true" aria-labelledby="bookHeading" class="relative w-full max-w-4xl rounded-2xl border border-slate-600 bg-slate-900 p-4 sm:p-6">
                <button type="button" data-act="close" aria-label="Close" class="absolute top-3 right-3 z-10 w-10 h-10 rounded-full bg-slate-800 hover:bg-slate-700 text-2xl leading-none">&times;</button>
                <div data-el="body" class="pt-10 md:pt-2 md:pr-10"></div>
                <button type="button" data-act="close" class="mt-5 w-full px-4 py-3 rounded-lg font-semibold border border-slate-600 text-slate-200 hover:bg-slate-800">Close</button>
            </div>`;
        box.onclick = (e) => {
            if (e.target === box) { close(); return; }
            const name = e.target.closest('[data-act]')?.dataset.act;
            if (name) act(name);
        };
        document.body.appendChild(box);
        document.documentElement.style.overflow = 'hidden';
        draw();
        if (box) box.querySelector('[data-act="close"]').focus({ preventScroll: true });
    }
    function shut() {
        if (!box) return;
        clearTimeout(timer);
        run++;
        box.remove();
        box = null;
        document.documentElement.style.overflow = '';
        if (changed) page.changed();
        if (from?.isConnected) from.focus({ preventScroll: true });
    }
    function close() {
        if (!box) return true;
        if (!keep() && !confirm("Your last change couldn't be saved. Close anyway?")) return false;
        shut();
        return true;
    }

    // Esc closes a comic's large photo first when one is open on top.
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && box && !document.getElementById('photoView')) close(); });
    // A phone may end the page once Hoard is in the background.
    document.addEventListener('visibilitychange', () => { if (document.hidden && timer) keep(); });
    window.addEventListener('pagehide', () => { if (timer) keep(); });

    window.BookDetails = { open, close };
})();

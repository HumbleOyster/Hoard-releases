// Book Worm: scan a book's barcode with the camera (window.BookScan). The back camera's picture is read a few times a
// second by barcode-reader.js (loaded the first time, because Safari has no barcode reader of its own) and, when that finds
// nothing, by blurry-isbn.js, which can read the blurry or tiny barcodes a PC webcam gives. The ISBN is
// looked up (BookWormIO.lookupIsbn), and one tap puts the book in the library or on the wish list, then the camera goes
// on for the next book. Without a camera: a photo of the barcode, or the ISBN typed in.
//
//   BookScan.open({ load, save, makeId, changed, addComic })   load() / save(data): the Book Worm data; changed(): redraw the page;
//   addComic(): the form for a single comic issue, offered when a store barcode is read
(function () {
    const READ_EVERY = 120;   // ms between looks at the camera picture
    const SIZE = 1440;        // the most pixels across that are read; newer iPhones can't focus close up, so bars come out thin
    const FORMATS = ['EAN13', 'UPCA'];
    const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const btn = (act, text, look) => `<button type="button" data-act="${act}" class="px-4 py-3 rounded-lg font-semibold ${look}">${text}</button>`;
    const MAIN = 'bg-indigo-600 hover:bg-indigo-500';
    const SIDE = 'bg-slate-700 hover:bg-slate-600';
    const FIELD = 'w-full px-3 py-2 rounded-lg bg-slate-800 border border-slate-600';

    let page = null;      // what the page passed to open()
    let box = null;       // the pop-up; null while closed
    let stream = null;
    let cameraRun = 0;    // goes up on every start and stop, so a late answer from an older start is dropped
    let lookup = 0;       // the same for ISBN look-ups
    let scanning = false; // the camera picture is being read (not while a book is on screen)
    let ignore = '';      // the barcode just handled, until it leaves the picture
    let ignoreSeen = 0;   // when either reader last saw that one
    let seen = 0;         // when the quick reader last read a barcode
    let found = null;     // { isbn, book }: the book on screen
    let undo = null;      // puts back what the last tap changed

    const el = (name) => box.querySelector(`[data-el="${name}"]`);
    const show = (name, yes) => el(name).classList.toggle('hidden', !yes);
    const say = (text, bad) => { el('status').textContent = text; el('status').className = `text-sm text-center ${bad ? 'text-amber-300' : 'text-slate-300'}`; };
    const touch = () => window.matchMedia('(pointer: coarse)').matches;
    const aim = () => (touch() ? 'Hold the phone about 8 inches (20 cm) from the barcode on the back of the book.'
        : 'Hold the back of the book up to the camera, about 8 inches (20 cm) away, with the barcode in the box. Good light helps.');
    const SLOW = "Nothing read yet. Hold the book still for a moment, turn it so no light shines on the barcode, and try a bit closer or farther away. You can also type the number that starts with 978.";

    // ---- Reading barcodes ----
    let reader = null;
    function loadReader() {
        reader = reader || new Promise((resolve, reject) => {
            const s = document.createElement('script');
            s.src = 'barcode-reader.js';
            s.onload = () => resolve(window.ZXingWASM);
            s.onerror = () => { reader = null; s.remove(); reject(new Error('The barcode reader could not be loaded.')); };
            document.head.appendChild(s);
        });
        return reader;
    }
    // Part of a picture (a video frame or a photo), drawn at w x h.
    function pixels(source, sx, sy, sw, sh, w, h) {
        canvas.width = w; canvas.height = h;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(source, sx, sy, sw, sh, 0, 0, w, h);
        return ctx.getImageData(0, 0, w, h);
    }
    const canvas = document.createElement('canvas');
    async function read(...part) {
        const zxing = await loadReader();
        const hits = await zxing.readBarcodes(pixels(...part), { formats: FORMATS, tryHarder: true, tryRotate: true, maxNumberOfSymbols: 4 });
        const codes = hits.filter((x) => x.isValid).map((x) => x.text.replace(/\D/g, ''));
        // A book can carry a price barcode next to the ISBN one.
        return codes.find((c) => BookWormIO.isbn13(c)) || codes[0] || '';
    }

    // ---- Camera ----
    async function startCamera() {
        stopCamera();
        const run = ++cameraRun;
        show('camera', true); show('again', false);
        say('Starting the camera…');
        let got;
        try {
            if (!navigator.mediaDevices) throw new Error('No camera');
            got = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 2560 }, height: { ideal: 1440 } }, audio: false });
        } catch (e) {
            if (run === cameraRun && box) noCamera(e);
            return;
        }
        if (run !== cameraRun || !box) { got.getTracks().forEach((t) => t.stop()); return; }
        stream = got;
        const track = stream.getVideoTracks()[0];
        const caps = track.getCapabilities ? track.getCapabilities() : {};
        show('light', !!caps.torch);
        if (caps.focusMode && caps.focusMode.includes('continuous')) track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {});
        el('light').dataset.on = '';
        lightLabel();
        const video = el('video');
        video.srcObject = stream;
        video.play().catch(() => {});
        say(aim());
        try { await loadReader(); } catch (e) {
            if (run === cameraRun && box) { stopCamera(); show('camera', false); show('again', true); say(`${e.message} Check the internet connection, then try again.`, true); }
            return;
        }
        if (run === cameraRun && box) { loop(run, video); blurryLoop(run, video); }
    }
    function stopCamera() {
        cameraRun++;
        if (stream) stream.getTracks().forEach((t) => t.stop());
        stream = null;
        if (box) el('video').srcObject = null;
    }
    function noCamera(e) {
        show('camera', false);
        show('again', true);
        say(e.name === 'NotAllowedError'
            ? "Hoard isn't allowed to use the camera. Tap Try the camera again and choose Allow, or use a photo or the ISBN below."
            : 'No camera could be opened. Use a photo of the barcode, or type the ISBN below.', true);
    }
    // Looks at the middle square of the picture, which is also what's on screen. A square, because Home Screen apps on
    // iOS 26 can get the camera picture turned sideways; the reader finds barcodes in both directions.
    async function loop(run, video) {
        let last = '', since = Date.now();
        while (run === cameraRun && box) {
            await new Promise((r) => setTimeout(r, READ_EVERY));
            const side = Math.min(video.videoWidth, video.videoHeight);
            if (!scanning || !side || run !== cameraRun) { since = Date.now(); continue; }
            if (Date.now() - Math.max(since, ignoreSeen) > 12000) { say(SLOW, true); since = Infinity; }
            let code = '';
            try { code = await read(video, (video.videoWidth - side) / 2, (video.videoHeight - side) / 2, side, side, Math.min(side, SIZE), Math.min(side, SIZE)); }
            catch (e) { console.warn('Could not read the camera picture', e); }
            if (!scanning || run !== cameraRun || !box) continue;
            if (ignore && Date.now() - ignoreSeen > 4000) ignore = '';
            if (!code) { last = ''; continue; }
            seen = Date.now();
            if (code === ignore) { ignoreSeen = seen; continue; }
            // The same number twice in a row, so one misread picture can't pick the wrong book.
            if (code !== last) { last = code; continue; }
            last = '';
            onCode(code);
        }
    }
    // The same square again for blurry pictures, beside the page (it takes a few tenths of a second): as it is, then at half
    // size, which suits a barcode held close. Two of the last few answers have to be the same.
    async function blurryLoop(run, video) {
        let small = false, answers = [];
        while (run === cameraRun && box) {
            await new Promise((r) => setTimeout(r, READ_EVERY));
            const side = Math.min(video.videoWidth, video.videoHeight);
            // Not while the quick reader is reading something: it has the better picture.
            if (!scanning || !side || Date.now() - seen < 1500) { answers = []; continue; }
            const size = Math.round(Math.min(side, 1080) / (small ? 2 : 1));
            small = !small;
            const code = await BlurryIsbn.readAside(pixels(video, (video.videoWidth - side) / 2, (video.videoHeight - side) / 2, side, side, size, size), 700);
            if (!scanning || run !== cameraRun || !box) { answers = []; continue; }
            if (code && code === ignore) { ignoreSeen = Date.now(); continue; }
            answers = [...answers, code].slice(-5);
            if (code && answers.filter((c) => c === code).length > 1) { answers = []; onCode(code); }
        }
    }
    function lightLabel() {
        const on = !!el('light').dataset.on;
        el('light').textContent = on ? '🔦 Light off' : '🔦 Light on';
        el('light').setAttribute('aria-pressed', on);
    }
    async function toggleLight() {
        const track = stream && stream.getVideoTracks()[0];
        if (!track) return;
        const button = el('light'), on = !button.dataset.on;
        // Asked for in both ways: a camera may silently skip what's only under "advanced". That list replaces the one from
        // startCamera, so the focus setting has to be in it again.
        const caps = track.getCapabilities ? track.getCapabilities() : {};
        const more = [{ torch: on }];
        if (caps.focusMode && caps.focusMode.includes('continuous')) more.push({ focusMode: 'continuous' });
        let failed = false;
        try { await track.applyConstraints({ torch: on, advanced: more }); } catch (e) { console.warn('Light', e); failed = true; }
        if (!box || !stream || stream.getVideoTracks()[0] !== track) return;
        if (failed) { show('light', false); say("This camera's light can't be used from Hoard. Hold the book near a lamp or a window instead.", true); return; }
        button.dataset.on = on ? '1' : '';
        lightLabel();
        // Some phones say yes and do nothing. Older iPhones report the old state, so this is only a hint.
        const now = track.getSettings ? track.getSettings().torch : undefined;
        if (on && now === false) say("If the light didn't come on, your phone doesn't let Hoard use it. Hold the book near a lamp or a window instead.", true);
        else if (scanning) say(aim());
    }
    async function readPhoto(file) {
        say('Reading the photo…');
        const url = URL.createObjectURL(file);
        try {
            const img = new Image();
            img.src = url;
            await img.decode();
            // Full size first (small barcodes need it), then smaller, which helps with a blurry one.
            for (const max of [2400, 1000]) {
                const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
                const code = await read(img, 0, 0, img.naturalWidth, img.naturalHeight, Math.round(img.naturalWidth * k), Math.round(img.naturalHeight * k));
                if (code) { onCode(code); return; }
            }
            for (const max of [1400, 700]) {
                const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
                const code = await BlurryIsbn.readAside(pixels(img, 0, 0, img.naturalWidth, img.naturalHeight, Math.round(img.naturalWidth * k), Math.round(img.naturalHeight * k)), 4000);
                if (code) { onCode(code); return; }
            }
            say("No barcode found in that photo. Get the whole barcode in the picture, sharp and close up, or type the ISBN.", true);
        } catch (e) { console.warn(e); say("That photo couldn't be read. Try another one, or type the ISBN.", true); }
        finally { URL.revokeObjectURL(url); }
    }

    // ---- From barcode to book ----
    function onCode(code) {
        ignore = code;
        ignoreSeen = Date.now();
        const isbn = BookWormIO.isbn13(code);
        if (isbn) { lookUp(isbn); return; }
        show('done', false);
        say("That's a store barcode, not the book's ISBN. Look for a barcode that starts with 978 (on older paperbacks it's often inside the front cover), or type the ISBN. A single comic issue has no ISBN: add it with the button below.", true);
        show('comic', true);
    }
    async function lookUp(isbn) {
        const run = ++lookup;
        scanning = false;
        undo = null;
        show('done', false); show('comic', false);
        show('scan', false); show('result', true);
        el('result').innerHTML = `<p class="py-10 text-center text-slate-300">Looking up ${esc(isbn)}…</p>`;
        let book = null, offline = false;
        const notes = {};
        try { book = await BookWormIO.lookupIsbn(isbn, (url) => fetch(url), notes); }
        catch (e) { console.warn('ISBN lookup failed', e); offline = true; }
        if (run !== lookup || !box) return;
        found = { isbn, book };
        if (book) drawBook(); else drawForm(offline, notes);
    }
    function drawBook() {
        const { isbn, book } = found;
        const saved = BookWormIO.findSaved(page.load(), isbn, book);
        const cover = book.coverUrl || (book.coverId ? `https://covers.openlibrary.org/b/id/${encodeURIComponent(book.coverId)}-M.jpg` : '');
        const note = saved.owned.length ? ['emerald', `✓ Already in your library${saved.owned.length > 1 ? ` (${saved.owned.length} copies)` : ''}`]
            : saved.sameTitle ? ['amber', `You have this title already, with ${saved.sameTitle.isbn ? `another ISBN (${saved.sameTitle.isbn})` : 'no ISBN'}`]
            : saved.wished ? ['amber', '⭐ On your wish list'] : null;
        const looks = { emerald: 'border-emerald-500/50 bg-emerald-500/15 text-emerald-200', amber: 'border-amber-500/50 bg-amber-500/15 text-amber-200' };
        el('result').innerHTML = `
            ${note ? `<p class="mb-3 px-3 py-2 rounded-lg border text-sm font-semibold ${looks[note[0]]}">${esc(note[1])}</p>` : ''}
            <div class="flex gap-4">
                ${cover ? `<img src="${esc(cover)}" alt="" class="w-28 h-40 shrink-0 object-cover rounded-lg bg-slate-800">` : '<div class="w-28 h-40 shrink-0 rounded-lg bg-slate-800 flex items-center justify-center text-4xl">📖</div>'}
                <div class="min-w-0 flex-1">
                    ${book.source ? `
                    <p class="mb-2 text-sm text-slate-400">Found at ${esc(book.source)}, a comic shop. Check the title and author:</p>
                    <textarea data-el="title" rows="3" aria-label="Title" class="${FIELD}">${esc(book.title)}</textarea>
                    <input data-el="author" value="${esc(book.author)}" placeholder="Author" aria-label="Author" class="${FIELD} mt-2">` : `
                    <h3 class="text-lg font-bold">${esc(book.title)}</h3>
                    <p class="text-slate-300">${esc(book.author || 'Unknown author')}</p>`}
                    ${book.series ? `<p class="mt-1 text-sm text-slate-400">${esc(book.series)}</p>` : ''}
                    <p class="mt-1 text-sm text-slate-400">ISBN ${esc(isbn)}</p>
                </div>
            </div>
            <div class="mt-4 grid gap-2">
                ${saved.owned.length ? btn('next', 'Scan next book', MAIN) + btn('library', 'Add another copy', SIDE)
                    : btn('library', saved.wished ? 'Move to Library' : saved.sameTitle ? 'Add this one too' : 'Add to Library', MAIN)
                        + (saved.wished ? '' : btn('wishlist', 'Add to Wish List', SIDE)) + btn('next', "Don't add, scan next", 'text-slate-300 hover:text-white')}
            </div>`;
    }
    // Neither site knows the ISBN, or there's no internet: the title and author can be typed in.
    function drawForm(offline, notes) {
        const silent = [notes.googleFailed && 'Google Books', notes.shopFailed && 'Third Eye Comics'].filter(Boolean);
        el('result').innerHTML = `
            <p class="mb-3 text-sm text-amber-200">${offline ? "The book sites can't be reached right now. Try again, or type the title yourself."
                : silent.length ? `${esc(silent.join(' and '))} didn't answer, and the other sites don't have this ISBN. Type the title yourself and it's saved with the ISBN.` : "The book sites don't know this ISBN. Type the title yourself and it's saved with the ISBN."}</p>
            <p class="mb-2 text-sm text-slate-400">ISBN ${esc(found.isbn)}</p>
            <div class="grid gap-2">
                ${offline ? btn('retry', 'Try again', SIDE) : ''}
                <input data-el="title" placeholder="Title" class="${FIELD}">
                <input data-el="author" placeholder="Author" class="${FIELD}">
                ${btn('library', 'Add to Library', MAIN)}${btn('wishlist', 'Add to Wish List', SIDE)}${btn('next', "Don't add, scan next", 'text-slate-300 hover:text-white')}
            </div>`;
    }
    function add(where) {
        let book = found.book;
        if (!book || book.source) { // typed in, or a shop's wording that can be changed
            const title = el('title').value.replace(/\s+/g, ' ').trim();
            if (!title) { el('title').focus(); el('title').placeholder = 'Type the title first'; return; }
            book = { series: '', coverId: null, coverUrl: null, ...book, title, author: el('author').value.trim() };
        }
        const data = page.load();
        const wished = where === 'library' ? BookWormIO.findSaved(data, found.isbn, book).wished : null;
        const list = where === 'library' ? 'books' : 'wishlist';
        const wishedAt = wished ? data.wishlist.indexOf(wished) : -1;
        // A book from the wish list keeps its details; the ISBN becomes that of the copy in hand.
        const saved = wished ? { ...wished, isbn: found.isbn }
            : { id: page.makeId(), title: book.title, author: book.author || 'Unknown author', isbn: found.isbn, series: book.series, tags: [], lists: [],
                coverId: book.coverId, coverUrl: book.coverUrl, loaned: { status: false, type: 'external', name: '', userId: '' } };
        if (wished) data.wishlist.splice(wishedAt, 1);
        data[list].unshift(saved);
        page.save(data);
        page.changed();
        undo = () => {
            const now = page.load();
            now[list] = now[list].filter((b) => b.id !== saved.id);
            if (wished) now.wishlist.splice(wishedAt, 0, wished);
            page.save(now);
            page.changed();
        };
        next(`✓ ${saved.title} ${wished ? 'moved from your wish list to your library' : where === 'library' ? 'added to your library' : 'added to your wish list'}.`);
    }
    // Back to the camera for the next book.
    function next(message) {
        lookup++;
        found = null;
        show('result', false); show('scan', true);
        show('done', !!message);
        if (message) el('doneText').textContent = message;
        el('isbn').value = '';
        scanning = true;
        ignoreSeen = Date.now();
        if (stream) { say(aim()); el('video').play().catch(() => {}); }
        else if (el('camera').classList.contains('hidden')) say('Use a photo of the next barcode, or type its ISBN.');
    }

    // ---- The pop-up ----
    function open(options) {
        if (box) return;
        page = options;
        box = document.createElement('div');
        box.id = 'book-scan';
        box.className = 'fixed inset-0 z-[90] bg-black/80 flex items-start justify-center overflow-y-auto p-3 sm:p-6';
        // Some iOS versions say 0 for the status bar's height in a Home Screen app (WebKit bug 301994), and taps on
        // anything under that bar never arrive, so the X keeps clear of it there whatever the phone says.
        const homeScreen = navigator.standalone && window.innerHeight > window.innerWidth;
        box.style.paddingTop = `max(${homeScreen ? '4rem' : '0.75rem'}, env(safe-area-inset-top))`;
        box.style.paddingBottom = 'max(0.75rem, env(safe-area-inset-bottom))';
        box.innerHTML = `
            <div role="dialog" aria-modal="true" aria-label="Scan a book" class="w-full max-w-md rounded-2xl border border-slate-600 bg-slate-900 p-4">
                <div class="flex items-center justify-between mb-3">
                    <h2 class="text-xl font-bold">Scan a book</h2>
                    <button type="button" data-act="close" aria-label="Close" class="w-10 h-10 rounded-full bg-slate-800 hover:bg-slate-700 text-2xl leading-none">&times;</button>
                </div>
                <div data-el="done" class="hidden mb-3 flex items-center gap-3 rounded-lg border border-emerald-500/50 bg-emerald-500/15 px-3 py-2 text-sm text-emerald-200">
                    <span data-el="doneText" class="flex-1 min-w-0"></span>
                    <button type="button" data-act="undo" class="shrink-0 px-2 py-1 font-semibold underline">Undo</button>
                </div>
                <div data-el="scan" class="space-y-3">
                    <div data-el="camera" class="relative aspect-square overflow-hidden rounded-xl bg-black">
                        <video data-el="video" autoplay playsinline muted class="absolute inset-0 w-full h-full object-cover"></video>
                        <div class="absolute inset-x-8 top-1/3 bottom-1/3 rounded-xl border-2 border-indigo-300/90 pointer-events-none"></div>
                        <button type="button" data-el="light" data-act="light" class="hidden absolute right-3 bottom-3 px-3 py-2 rounded-lg bg-slate-900/80 text-sm font-semibold">🔦 Light</button>
                    </div>
                    <p data-el="status" role="status"></p>
                    <button type="button" data-el="again" data-act="again" class="hidden w-full px-4 py-3 rounded-lg font-semibold ${MAIN}">Try the camera again</button>
                    <button type="button" data-el="comic" data-act="comic" class="hidden w-full px-4 py-3 rounded-lg font-semibold ${SIDE}">💬 Add a comic issue</button>
                    <form data-el="form" class="flex gap-2">
                        <input data-el="isbn" placeholder="Or type the ISBN" autocomplete="off" class="flex-1 min-w-0 px-3 py-2 rounded-lg bg-slate-800 border border-slate-600">
                        <button class="shrink-0 px-4 py-2 rounded-lg font-semibold ${SIDE}">Look up</button>
                    </form>
                    <label class="block text-center text-sm text-slate-300 underline cursor-pointer py-1">Use a photo of the barcode
                        <input data-el="photo" type="file" accept="image/*" class="hidden">
                    </label>
                </div>
                <div data-el="result" class="hidden"></div>
                <button type="button" data-act="close" class="mt-3 w-full px-4 py-3 rounded-lg font-semibold border border-slate-600 text-slate-200 hover:bg-slate-800">Close</button>
            </div>`;
        box.onclick = (e) => {
            const act = e.target.closest('[data-act]')?.dataset.act;
            if (act === 'close') close();
            else if (act === 'comic') { const { addComic } = page; close(); addComic(); }
            else if (act === 'light') toggleLight();
            else if (act === 'again') startCamera();
            else if (act === 'library' || act === 'wishlist') add(act);
            else if (act === 'next') next();
            else if (act === 'retry') lookUp(found.isbn);
            else if (act === 'undo' && undo) { undo(); undo = null; show('done', false); }
        };
        document.body.appendChild(box);
        document.documentElement.style.overflow = 'hidden';
        el('form').onsubmit = (e) => {
            e.preventDefault();
            const isbn = BookWormIO.isbn13(el('isbn').value);
            el('isbn').blur();
            if (isbn) lookUp(isbn);
            else say("That isn't a complete ISBN. It has 10 or 13 digits, and one of them may be mistyped.", true);
        };
        el('photo').onchange = (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) readPhoto(f); };
        found = null; undo = null; ignore = ''; ignoreSeen = 0; seen = 0;
        scanning = true;
        startCamera();
    }
    function close() {
        if (!box) return;
        scanning = false;
        lookup++;
        // The window goes first, so trouble with the camera can never keep it on screen.
        box.remove();
        document.documentElement.style.overflow = '';
        try { stopCamera(); } finally { box = null; }
    }

    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
    // A phone cuts the camera off when Hoard goes to the background: let go of it, and start again on return.
    let resume = false;
    document.addEventListener('visibilitychange', () => {
        if (!box) return;
        if (document.hidden) { resume = !!stream; if (stream) stopCamera(); }
        else if (resume) { resume = false; startCamera(); }
    });
    window.BookScan = { open, close };
})();

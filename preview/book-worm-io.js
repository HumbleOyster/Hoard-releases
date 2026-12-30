// Book Worm import and export (window.BookWormIO).
//
// Export writes one CSV file that opens in Excel or Google Sheets and holds everything:
// library and wish list books, tags, collections and loans. Import reads that file back,
// a simple CSV made elsewhere (title, author, isbn, series, tags ... any order, extra
// columns ignored), or the older tab-separated "[LIBRARY]" .xls export.
//
// Import never replaces saved data: it only adds books that aren't already there.
// Rows that repeat on purpose (two editions of the same book) are kept as separate copies,
// and importing the same file twice doesn't double them.
(function () {
    // ---- CSV text ----------------------------------------------------------------------

    function parseCsv(text) {
        text = String(text || '').replace(/^﻿/, '');
        const firstLine = text.split(/\r?\n/, 1)[0];
        const delim = (firstLine.split('\t').length > firstLine.split(',').length) ? '\t' : ',';
        const rows = [];
        let row = [], cell = '', quoted = false;
        for (let i = 0; i < text.length; i++) {
            const ch = text[i];
            if (quoted) {
                if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
                else if (ch === '"') quoted = false;
                else cell += ch;
            } else if (ch === '"' && cell === '') quoted = true;
            else if (ch === delim) { row.push(cell); cell = ''; }
            else if (ch === '\n' || ch === '\r') {
                if (ch === '\r' && text[i + 1] === '\n') i++;
                row.push(cell); rows.push(row); row = []; cell = '';
            } else cell += ch;
        }
        if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
        return rows.filter(r => r.some(c => c.trim() !== ''));
    }

    function csvCell(value) {
        const s = String(value ?? '');
        return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    }

    // Excel turns long numbers into 9.78E+12 and drops leading zeros. Writing the ISBN as
    // ="0385549407" makes Excel keep it as text; import strips the wrapper again.
    function excelText(value) {
        return value ? `="${String(value).replace(/"/g, '')}"` : '';
    }

    function unwrapExcelText(value) {
        const m = String(value || '').trim().match(/^="(.*)"$/);
        return m ? m[1] : String(value || '').trim();
    }

    // ---- ISBN ----------------------------------------------------------------------------

    function isbn10Ok(s) {
        if (!/^\d{9}[\dX]$/.test(s)) return false;
        let sum = 0;
        for (let i = 0; i < 10; i++) sum += (s[i] === 'X' ? 10 : Number(s[i])) * (10 - i);
        return sum % 11 === 0;
    }

    function isbn13Ok(s) {
        if (!/^\d{13}$/.test(s)) return false;
        let sum = 0;
        for (let i = 0; i < 13; i++) sum += Number(s[i]) * (i % 2 ? 3 : 1);
        return sum % 10 === 0;
    }

    // Trims spaces and dashes, and puts back leading zeros a spreadsheet dropped
    // (385549407 -> 0385549407) when that gives a valid ISBN. Anything else (an Amazon
    // ASIN such as B0741TQSRM, a number in scientific notation) is kept as typed.
    function cleanIsbn(raw) {
        const typed = unwrapExcelText(raw);
        const s = typed.replace(/[\s-]/g, '').toUpperCase();
        if (!s) return '';
        if (/^\d{8,9}[\dX]?$/.test(s) && s.length < 10 && isbn10Ok(s.padStart(10, '0'))) return s.padStart(10, '0');
        if (/^\d{11,12}$/.test(s) && isbn13Ok(s.padStart(13, '0'))) return s.padStart(13, '0');
        return s.length === 10 || s.length === 13 ? s : typed;
    }

    // The 13-digit form of an ISBN, so a 10-digit one saved earlier matches a scanned barcode. '' if it isn't an ISBN.
    function isbn13(raw) {
        const s = cleanIsbn(raw);
        if (isbn13Ok(s)) return /^97[89]/.test(s) && !s.startsWith('9790') ? s : ''; // 9790 is sheet music
        if (!isbn10Ok(s)) return '';
        const twelve = `978${s.slice(0, 9)}`;
        let sum = 0;
        for (let i = 0; i < 12; i++) sum += Number(twelve[i]) * (i % 2 ? 3 : 1);
        return twelve + ((10 - (sum % 10)) % 10);
    }

    // ---- Tags and series -------------------------------------------------------------------

    // Tags that describe a copy rather than name a series.
    const DESCRIPTOR = /\b(series|standalone|stand alone|audible|audiobook|kindle|ebook|e-book|arc|trilogy|triology|duology|edition|edges|exclusive|box ?set|signed|loaned|borrowed|book of the month|owned|purchased?|release party|class book|hardcover|paperback|first print(ing)?)\b/i;

    function splitTags(raw) {
        return String(raw || '').split(/[,|;]/).map(t => t.trim()).filter(Boolean);
    }

    // If the series column is empty but the tags hold exactly one name that isn't a
    // descriptor (e.g. "series, ongoing series, Pumpkin Queen"), use that as the series.
    // The tags themselves are left as they are.
    function guessSeries(tags) {
        const names = tags.filter(t => !DESCRIPTOR.test(t));
        return names.length === 1 ? names[0] : '';
    }

    // ---- Rows to books ---------------------------------------------------------------------

    const HEADER_ALIASES = {
        title: ['title', 'book title', 'name'],
        author: ['author', 'authors', 'author(s)', 'writer'],
        isbn: ['isbn', 'isbn13', 'isbn 13', 'isbn-13', 'isbn10', 'isbn 10', 'isbn-10', 'asin'],
        series: ['series', 'series name'],
        tags: ['tags', 'tag', 'labels', 'bookshelves', 'shelves'],
        list: ['list', 'where'],
        collections: ['collections', 'collection'],
        loanedTo: ['loaned to', 'lent to'],
        loaned: ['loaned', 'lent'],
        id: ['id', 'book id'],
        cover: ['cover', 'cover url', 'coverdata'],
    };

    function mapHeader(headerRow) {
        const lower = headerRow.map(h => h.trim().toLowerCase());
        const map = {};
        Object.entries(HEADER_ALIASES).forEach(([field, names]) => {
            const idx = lower.findIndex(h => names.includes(h));
            if (idx >= 0) map[field] = idx;
        });
        return map;
    }

    function emptyLoan() {
        return { status: false, type: 'external', name: '', userId: '' };
    }

    function parseCover(raw) {
        const s = String(raw || '').trim();
        if (!s) return { coverId: null, coverUrl: null };
        if (s.includes('||')) {
            const [coverId, coverUrl] = s.split('||');
            return { coverId: coverId || null, coverUrl: coverUrl || null };
        }
        return /^\d+$/.test(s) ? { coverId: s, coverUrl: null } : { coverId: null, coverUrl: s };
    }

    // Returns { books, wishlist, collections: { name: [bookId...] }, skippedRows }.
    function rowsFromCsv(text, makeId) {
        const rows = parseCsv(text);
        const out = { books: [], wishlist: [], collections: {}, skippedRows: 0, headerFound: false };
        if (!rows.length) return out;
        const map = mapHeader(rows[0]);
        if (map.title === undefined) return out;
        out.headerFound = true;
        const get = (r, f) => (map[f] === undefined ? '' : String(r[map[f]] ?? '').trim());

        rows.slice(1).forEach(r => {
            const title = get(r, 'title');
            if (!title) { out.skippedRows++; return; }
            const tags = splitTags(get(r, 'tags'));
            const loanedTo = get(r, 'loanedTo');
            const loanedRaw = get(r, 'loaned').toLowerCase();
            const book = {
                id: get(r, 'id') || makeId(),
                title,
                author: get(r, 'author'),
                isbn: cleanIsbn(get(r, 'isbn')),
                series: get(r, 'series') || guessSeries(tags),
                tags,
                lists: [],
                ...parseCover(get(r, 'cover')),
                loaned: emptyLoan(),
            };
            if (loanedTo || ['1', 'yes', 'y', 'true'].includes(loanedRaw)) {
                book.loaned = { status: true, type: 'external', name: loanedTo, userId: '' };
            }
            if (/^wish/i.test(get(r, 'list'))) out.wishlist.push(book);
            else out.books.push(book);
            splitTags(get(r, 'collections')).forEach(name => {
                (out.collections[name] = out.collections[name] || []).push(book.id);
            });
        });
        return out;
    }

    // The tab-separated export from earlier builds ([LIBRARY], [COLLECTIONS], [WISHLIST]).
    function rowsFromOldXls(text, makeId) {
        const out = { books: [], wishlist: [], collections: {}, skippedRows: 0, headerFound: true };
        const collectionsById = {};
        let section = null;
        String(text).replace(/^﻿/, '').split(/\r?\n/).forEach(line => {
            const trimmed = line.trim();
            if (!trimmed) return;
            if (/^\[(LIBRARY|COLLECTIONS|WISHLIST)\]$/.test(trimmed)) { section = trimmed; return; }
            if (line.startsWith('id\t')) return;
            const c = line.split('\t');
            if (section === '[LIBRARY]' || section === '[WISHLIST]') {
                const wish = section === '[WISHLIST]';
                const [id, title, author, isbn, series] = c;
                if (!title) return;
                const tags = wish ? [] : splitTags(c[5]);
                const book = {
                    id: id || makeId(), title, author: author || '', isbn: cleanIsbn(isbn), series: series || '',
                    tags, lists: [], ...parseCover(wish ? c[5] : c[10]), loaned: emptyLoan(),
                };
                if (!wish && c[6] === '1') book.loaned = { status: true, type: c[7] || 'external', name: c[8] || '', userId: c[9] || '' };
                (wish ? out.wishlist : out.books).push(book);
            } else if (section === '[COLLECTIONS]') {
                const [id, name, bookIds] = c;
                if (name) collectionsById[id || name] = { name, ids: splitTags(bookIds) };
            }
        });
        Object.values(collectionsById).forEach(({ name, ids }) => {
            out.collections[name] = (out.collections[name] || []).concat(ids);
        });
        return out;
    }

    function readImport(text, makeId) {
        return /^﻿?\s*\[LIBRARY\]/.test(String(text)) ? rowsFromOldXls(text, makeId) : rowsFromCsv(text, makeId);
    }

    // ---- Merge -----------------------------------------------------------------------------

    function copyKey(b) {
        const norm = s => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');
        return [norm(b.title), norm(b.author), norm(b.isbn), (b.tags || []).map(norm).sort().join(',')].join('::');
    }

    // Adds the imported books to `data` (the saved Book Worm data) without removing anything.
    // A book is skipped when its id is already saved, or when the library already has as many
    // identical copies (same title, author, ISBN and tags) as the file does.
    function mergeImport(data, imported, makeId) {
        const result = { added: 0, wishlistAdded: 0, skipped: 0, collectionsAdded: 0 };
        const idMap = {};

        const mergeList = (existing, incoming, counter) => {
            const ids = new Set(existing.map(b => b.id));
            const have = {};
            existing.forEach(b => { const k = copyKey(b); have[k] = (have[k] || 0) + 1; });
            const seen = {};
            incoming.forEach(b => {
                const k = copyKey(b);
                seen[k] = (seen[k] || 0) + 1;
                if (ids.has(b.id)) { idMap[b.id] = b.id; result.skipped++; return; }
                if (seen[k] <= (have[k] || 0)) {
                    const match = existing.find(e => copyKey(e) === k);
                    if (match) idMap[b.id] = match.id;
                    result.skipped++;
                    return;
                }
                const oldId = b.id;
                const book = { ...b, id: ids.has(oldId) ? makeId() : oldId };
                ids.add(book.id);
                idMap[oldId] = book.id;
                existing.push(book);
                result[counter]++;
            });
        };

        mergeList(data.books, imported.books, 'added');
        mergeList(data.wishlist, imported.wishlist, 'wishlistAdded');

        Object.entries(imported.collections).forEach(([name, bookIds]) => {
            let col = Object.values(data.collections).find(c => c.name.trim().toLowerCase() === name.trim().toLowerCase());
            if (!col) {
                const id = `col_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
                col = data.collections[id] = { id, name, bookIds: [] };
                result.collectionsAdded++;
            }
            bookIds.map(id => idMap[id] || id)
                .filter(id => data.books.some(b => b.id === id) && !col.bookIds.includes(id))
                .forEach(id => col.bookIds.push(id));
        });
        return result;
    }

    // ---- Export ----------------------------------------------------------------------------

    const EXPORT_HEADER = ['title', 'author', 'isbn', 'series', 'tags', 'list', 'collections', 'loaned', 'loaned to', 'id', 'cover'];

    function toCsv(data) {
        const colNames = id => Object.values(data.collections || {})
            .filter(c => (c.bookIds || []).includes(id)).map(c => c.name).join(', ');
        const row = (b, list) => [
            b.title, b.author, excelText(b.isbn), b.series || '', (b.tags || []).join(', '), list,
            list === 'Library' ? colNames(b.id) : '',
            b.loaned?.status ? 'yes' : '', b.loaned?.status ? (b.loaned.name || '') : '',
            b.id, (b.coverId || b.coverUrl) ? `${b.coverId || ''}||${b.coverUrl || ''}` : '',
        ];
        const lines = [EXPORT_HEADER]
            .concat((data.books || []).map(b => row(b, 'Library')))
            .concat((data.wishlist || []).map(b => row(b, 'Wish List')));
        // BOM so Excel reads accents and curly quotes correctly.
        return '﻿' + lines.map(r => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
    }

    // ---- Covers ----------------------------------------------------------------------------

    function needsCover(b) {
        return !b.coverId && !b.coverUrl && !b.coverChecked;
    }

    function cleanGoogleImage(url) {
        return url.replace(/^http:/, 'https:').replace(/&edge=curl/, '');
    }

    async function googleCover(query, fetchFn) {
        const res = await fetchFn(`https://www.googleapis.com/books/v1/volumes?q=${encodeURIComponent(query)}&maxResults=5&printType=books`);
        if (!res.ok) throw new Error(`Google Books ${res.status}`);
        const json = await res.json();
        const hit = (json.items || []).find(i => i.volumeInfo?.imageLinks?.thumbnail || i.volumeInfo?.imageLinks?.smallThumbnail);
        const links = hit?.volumeInfo?.imageLinks;
        return links ? { coverUrl: cleanGoogleImage(links.thumbnail || links.smallThumbnail) } : null;
    }

    async function openLibraryCover(params, fetchFn) {
        const res = await fetchFn(`https://openlibrary.org/search.json?${new URLSearchParams({ ...params, limit: '5', fields: 'cover_i' })}`);
        if (!res.ok) throw new Error(`Open Library ${res.status}`);
        const json = await res.json();
        const doc = (json.docs || []).find(d => d.cover_i);
        return doc ? { coverId: String(doc.cover_i) } : null;
    }

    // Looks up a cover for one book: by ISBN first, then by title and author, on Google Books
    // and then Open Library. Returns { coverUrl } or { coverId }, or null if nothing was found.
    // Throws if a site couldn't be reached (so the book can be tried again later).
    async function findCover(book, fetchFn) {
        const isbn = /^\d{9}[\dX]$|^\d{13}$/.test(book.isbn || '') ? book.isbn : '';
        const title = String(book.title || '').replace(/[()"]/g, ' ').trim();
        const author = String(book.author || '').trim();
        const attempts = [];
        if (isbn) attempts.push(() => googleCover(`isbn:${isbn}`, fetchFn));
        if (title) attempts.push(() => googleCover(`intitle:"${title}"${author ? ` inauthor:"${author}"` : ''}`, fetchFn));
        if (isbn) attempts.push(() => openLibraryCover({ isbn }, fetchFn));
        if (title) attempts.push(() => openLibraryCover(author ? { title, author } : { title }, fetchFn));
        let failures = 0;
        for (const attempt of attempts) {
            try {
                const found = await attempt();
                if (found) return found;
            } catch (err) {
                failures++;
            }
        }
        if (failures && failures === attempts.length) throw new Error('Cover sites could not be reached');
        return null;
    }

    // ---- One book by its ISBN (barcode scan) -------------------------------------------------

    async function getJson(url, fetchFn) {
        const res = await fetchFn(url);
        if (!res.ok) throw new Error(`${new URL(url).hostname} ${res.status}`);
        return res.json();
    }

    // Open Library's record of this exact printing. The author is often only on the work, which its search has.
    async function openLibraryBook(isbn, fetchFn) {
        const key = `ISBN:${isbn}`;
        const d = (await getJson(`https://openlibrary.org/api/books?bibkeys=${key}&format=json&jscmd=details`, fetchFn))[key]?.details;
        const found = {
            title: d?.title || '',
            author: d?.authors?.[0]?.name || '',
            series: [].concat(d?.series || [])[0] || '',
            coverId: (d?.covers || []).find(c => c > 0) || null,
        };
        if (!found.title || !found.author || !found.coverId) {
            try {
                const doc = (await getJson(`https://openlibrary.org/search.json?${new URLSearchParams({ isbn, limit: '1', fields: 'title,author_name,cover_i' })}`, fetchFn)).docs?.[0];
                found.title = found.title || doc?.title || '';
                found.author = found.author || doc?.author_name?.[0] || '';
                found.coverId = found.coverId || doc?.cover_i || null;
            } catch (err) { if (!found.title) throw err; }
        }
        return found.title ? { ...found, coverId: found.coverId ? String(found.coverId) : null, coverUrl: null } : null;
    }

    async function googleBook(isbn, fetchFn) {
        const info = (await getJson(`https://www.googleapis.com/books/v1/volumes?q=isbn:${isbn}&maxResults=1`, fetchFn)).items?.[0]?.volumeInfo;
        if (!info?.title) return null;
        const image = info.imageLinks?.thumbnail || info.imageLinks?.smallThumbnail;
        return { title: info.title, author: info.authors?.[0] || '', series: '', coverId: null, coverUrl: image ? cleanGoogleImage(image) : null };
    }

    // { title, author, series, coverId, coverUrl }, or null when neither site knows the ISBN. Throws when Open Library
    // couldn't be reached and Google Books didn't have it. (Google often refuses requests, so its errors don't count.)
    async function lookupIsbn(isbn, fetchFn) {
        let book = null, failed = null;
        try { book = await openLibraryBook(isbn, fetchFn); } catch (err) { failed = err; }
        if (book && (book.coverId && book.author)) return book;
        let other = null;
        try { other = await googleBook(isbn, fetchFn); } catch { /* Open Library's answer stands */ }
        if (book) return { ...book, author: book.author || other?.author || '', coverUrl: book.coverId ? null : other?.coverUrl || null };
        if (!other && failed) throw failed;
        return other;
    }

    // What the saved books say about an ISBN: { owned, wished } (the same ISBN, 10 or 13 digits) and { sameTitle },
    // a library book with this title and author but another ISBN.
    function findSaved(data, isbn, book) {
        const has = b => isbn13(b.isbn) === isbn;
        const norm = s => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
        const same = b => book && norm(b.title) === norm(book.title) && norm(b.author) === norm(book.author);
        return {
            owned: (data.books || []).filter(has),
            wished: (data.wishlist || []).find(has) || (data.wishlist || []).find(same) || null,
            sameTitle: (data.books || []).find(b => !has(b) && same(b)) || null,
        };
    }

    const api = { isbn13, lookupIsbn, findSaved, parseCsv, cleanIsbn, guessSeries, readImport, mergeImport, toCsv, needsCover, findCover };
    if (typeof window !== 'undefined') window.BookWormIO = api;
    if (typeof module !== 'undefined') module.exports = api;
})();

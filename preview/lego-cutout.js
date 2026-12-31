// LEGO pictures without their white background (window.LegoCutout).
// Rebrickable's set and minifigure pictures are JPEGs, so the white is part of the picture. This reads each one as it
// scrolls into view, clears the white that is joined to the picture's edges (white bricks inside the model stay), softens
// the outline, and shows the result. A picture with a real scene behind it is left as it is. If a picture can't be read
// (no internet, or the site refuses), the original is shown on white, as before.
//
// The page draws <img data-cutout="<url>"> and this fills it in; LegoCutout.attrs(url) writes the attributes.
// clearWhite(data, width, height) also loads in Node for testing.
(function (root) {
    const MAX_SIDE = 640;   // px; tiles are at most ~400 wide and 176 high
    const AT_ONCE = 6;      // pictures being fetched
    const KEEP = 400;       // finished pictures kept for this visit
    const WHITE = 247;      // every channel at least this = background (JPEG noise makes pure white vary a little)
    const EDGE_WHITE = 0.8; // share of the picture's border that must be white
    const NEAR_WHITE = 205; // a minifigure's backdrop at least this bright is cleared too
    const FLOOR = 0.15;     // shadows are looked for in the lowest part of a minifigure's picture only
    const LIGHT = 150;      // a shadow is at least this bright...
    const TINT = 30;        // ...with the channels at most this far apart...
    const STEP = 1.5;       // ...and changes at most this much from one pixel to the next
    const GAP = 150;        // px; smallest enclosed white patch that can be a gap in the model

    // Clears the background in RGBA pixels, in place. Returns false (and changes nothing) for a picture that isn't on
    // white. shadows: also clear the soft shadow at a minifigure's feet (set pictures have none).
    function clearWhite(px, w, h, shadows) {
        const n = w * h;
        const low = i => Math.min(px[i * 4], px[i * 4 + 1], px[i * 4 + 2]);
        const high = i => Math.max(px[i * 4], px[i * 4 + 1], px[i * 4 + 2]);
        const clear = i => px[i * 4 + 3] < 8;
        const bg = new Uint8Array(n); // 1 = background
        const stack = new Int32Array(n);
        let top = 0;
        const add = i => { bg[i] = 1; stack[top++] = i; };
        const spread = test => {
            while (top) {
                const i = stack[--top], x = i % w;
                if (x > 0 && !bg[i - 1] && test(i - 1, i)) add(i - 1);
                if (x < w - 1 && !bg[i + 1] && test(i + 1, i)) add(i + 1);
                if (i >= w && !bg[i - w] && test(i - w, i)) add(i - w);
                if (i < n - w && !bg[i + w] && test(i + w, i)) add(i + w);
            }
        };
        const rim = [];
        for (let x = 0; x < w; x++) rim.push(x, (h - 1) * w + x);
        for (let y = 1; y < h - 1; y++) rim.push(y * w, y * w + w - 1);

        // 1. White joined to the border.
        const isWhite = i => clear(i) || low(i) >= WHITE;
        const offWhite = rim.filter(isWhite).length < rim.length * EDGE_WHITE;
        if (offWhite) {
            // Not quite white: fine for a minifigure if nearly the whole border is a very light shade.
            const pale = i => clear(i) || (low(i) >= NEAR_WHITE && high(i) - low(i) <= TINT);
            if (!shadows || rim.filter(pale).length < rim.length * 0.95) return false;
        }
        rim.forEach(i => { if (!bg[i] && isWhite(i)) add(i); });
        spread(isWhite);

        // 2. The shadow on the floor: from the white on through light, nearly colourless pixels as long as the brightness
        // changes only gradually (on a slightly blurred copy). A brick's edge is a jump, so it stops there.
        // An off-white backdrop goes the same way, over the whole picture.
        if (shadows) {
            let bottom = h - 1, first = 0;
            const empty = y => { for (let x = 0; x < w; x++) if (!bg[y * w + x]) return false; return true; };
            while (bottom > 0 && empty(bottom)) bottom--;
            while (first < bottom && empty(first)) first++;
            const feet = Math.round(bottom - (bottom - first) * FLOOR), floor = offWhite ? 0 : feet;
            const soft = new Float32Array(n);
            for (let y = Math.max(0, floor - 1); y < h; y++) for (let x = 0; x < w; x++) {
                let sum = 0, count = 0;
                for (let yy = Math.max(0, y - 1); yy <= Math.min(h - 1, y + 1); yy++)
                    for (let xx = Math.max(0, x - 1); xx <= Math.min(w - 1, x + 1); xx++) { sum += low(yy * w + xx); count++; }
                soft[y * w + x] = sum / count;
            }
            const light = i => i >= floor * w && low(i) >= (i < feet * w ? NEAR_WHITE : LIGHT) && high(i) - low(i) <= TINT;
            for (let i = floor * w; i < n; i++) if (bg[i]) stack[top++] = i;
            rim.forEach(i => { if (!bg[i] && light(i)) add(i); });
            spread((i, from) => light(i) && Math.abs(soft[i] - soft[from]) <= STEP);
            // A white figure on an off-white backdrop can't be told apart: leave that picture as it is.
            if (offWhite) {
                let kept = 0, pale = 0;
                for (let i = 0; i < n; i++) if (!bg[i]) { kept++; if (low(i) >= LIGHT && high(i) - low(i) <= TINT) pale++; }
                if (pale > kept * 0.5) return false;
            }
        }

        // 3. Gaps the model encloses (between legs, behind rigging): patches of mostly pure white with a sharp, dark
        // edge. A white brick in bright light fades out instead, so it stays.
        const seen = bg.slice();
        for (let i = 0; i < n; i++) {
            if (seen[i] || low(i) < 254) continue;
            const patch = [i];
            let pure = 0, edge = 0, sharp = 0;
            seen[i] = 1;
            for (let k = 0; k < patch.length; k++) {
                const j = patch[k], x = j % w;
                if (low(j) === 255) pure++;
                for (const m of [x > 0 ? j - 1 : -1, x < w - 1 ? j + 1 : -1, j - w, j + w]) {
                    if (m < 0 || m >= n || seen[m]) continue;
                    if (low(m) >= 252) { seen[m] = 1; patch.push(m); continue; }
                    edge++;
                    const beyond = 2 * m - j;
                    if (low(m) < 225 || (beyond >= 0 && beyond < n && low(beyond) < 200)) sharp++;
                }
            }
            if (patch.length >= GAP && pure >= patch.length * 0.35 && sharp >= edge * 0.35) patch.forEach(j => { bg[j] = 1; });
        }

        // 4. Loose pale specks left on the background (noise, the rim of a shadow). Real parts have darker pixels in them.
        const done = bg.slice();
        for (let i = 0; i < n; i++) {
            if (done[i]) continue;
            const speck = [i];
            let pale = true;
            done[i] = 1;
            for (let k = 0; k < speck.length; k++) {
                const j = speck[k], x = j % w;
                if (low(j) < 205 || high(j) - low(j) > TINT) pale = false;
                for (const m of [x > 0 ? j - 1 : -1, x < w - 1 ? j + 1 : -1, j - w, j + w])
                    if (m >= 0 && m < n && !done[m]) { done[m] = 1; speck.push(m); }
            }
            if (pale && speck.length < n / 100) speck.forEach(j => { bg[j] = 1; });
        }

        // The outline is a mix of brick and white. Within two pixels of the background, work out how much is white and
        // take it out, so no pale rim is left on the dark page.
        let ring = bg;
        for (let step = 0; step < 2; step++) {
            const next = ring.slice();
            for (let i = 0; i < n; i++) {
                if (ring[i]) continue;
                const x = i % w;
                if (!((x > 0 && ring[i - 1]) || (x < w - 1 && ring[i + 1]) || (i >= w && ring[i - w]) || (i < n - w && ring[i + w]))) continue;
                next[i] = 1;
                const a = Math.min(1, (255 - low(i)) / (step ? 48 : 96));
                if (a >= 1) continue;
                for (let c = 0; c < 3; c++) px[i * 4 + c] = a ? Math.max(0, (px[i * 4 + c] - 255 * (1 - a)) / a) : 255;
                px[i * 4 + 3] = Math.round(px[i * 4 + 3] * a);
            }
            ring = next;
        }
        for (let i = 0; i < n; i++) if (bg[i]) px[i * 4 + 3] = 0;
        return true;
    }

    if (typeof module !== 'undefined' && module.exports) { module.exports = { clearWhite }; return; }

    const done = new Map(); // picture url -> url to show, oldest first
    const jobs = new Map(); // picture url -> promise
    let refused = 0;        // times in a row the site wouldn't let us read a picture

    async function cut(url) {
        const res = await fetch(url);
        if (!res.ok) { if (res.status === 403) refused++; throw new Error(`${res.status}`); }
        refused = 0;
        const bmp = await createImageBitmap(await res.blob());
        const scale = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(bmp.width * scale));
        canvas.height = Math.max(1, Math.round(bmp.height * scale));
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
        bmp.close();
        const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
        if (!clearWhite(image.data, canvas.width, canvas.height, /\/fig-/.test(url))) return url;
        ctx.putImageData(image, 0, 0);
        const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/webp', 0.9)); // Safari makes a PNG
        if (!blob) throw new Error('no picture');
        return URL.createObjectURL(blob);
    }

    function get(url) {
        if (!jobs.has(url)) jobs.set(url, cut(url).then(shown => {
            done.set(url, shown);
            if (done.size > KEEP) {
                const [old, oldShown] = done.entries().next().value;
                done.delete(old);
                if (oldShown !== old) URL.revokeObjectURL(oldShown);
            }
            return shown;
        }).finally(() => jobs.delete(url)));
        return jobs.get(url);
    }

    function show(img, src, onWhite) {
        if (onWhite) img.classList.add('bg-white');
        img.classList.remove('opacity-0');
        img.src = src;
    }

    async function fill(img) {
        const url = img.dataset.cutout;
        if (done.has(url)) return show(img, done.get(url));
        if (refused >= 3) return show(img, url, true);
        try { show(img, await get(url)); }
        catch (e) {
            if (e instanceof TypeError && navigator.onLine) refused++;
            show(img, url, true); // its own onerror takes over if this fails too
        }
    }

    // A few at a time, so scrolling stays smooth. Pictures that left the page while waiting are skipped.
    const waiting = [];
    let running = 0;
    function next() {
        while (running < AT_ONCE && waiting.length) {
            const img = waiting.shift();
            if (!img.isConnected) continue;
            running++;
            fill(img).finally(() => { running--; next(); });
        }
    }

    const seen = new IntersectionObserver(entries => entries.forEach(e => {
        if (!e.isIntersecting) return;
        seen.unobserve(e.target);
        waiting.push(e.target);
        next();
    }), { rootMargin: '400px' });
    const watched = new WeakSet();
    const look = () => document.querySelectorAll('img[data-cutout]:not([src])').forEach(img => {
        if (!watched.has(img)) { watched.add(img); seen.observe(img); }
    });
    new MutationObserver(look).observe(document.documentElement, { childList: true, subtree: true });
    look();

    const esc = s => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
    root.LegoCutout = {
        // Attributes and class for an <img>: the finished picture straight away if there is one, so redraws don't flicker.
        attrs(url, cls) {
            return done.has(url) ? `src="${esc(done.get(url))}" class="${cls}"`
                : `data-cutout="${esc(url)}" class="${cls} opacity-0 transition-opacity"`;
        }
    };
})(typeof window !== 'undefined' ? window : globalThis);

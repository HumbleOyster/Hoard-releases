// Reads a book's ISBN barcode (978 / 979) in a picture that is too blurry or too small for barcode-reader.js, which is
// what most PC webcams give: they can't focus close up, so bars run into each other, and further away each bar is
// hardly more than a pixel (window.BlurryIsbn; also loads in Node for testing).
//
// Instead of looking for the edges of bars, it draws what each possible number would look like through the same blur and
// takes the number that fits the picture best. It answers only when that number fits well, its check digit is right, and
// it fits clearly better than every other valid number.
//
//   BlurryIsbn.read(imageData, ms)        → '9780547928227', or '' when nothing is sure; stops looking after ms
//   BlurryIsbn.readAside(imageData, ms)   → a promise of the same, worked out beside the page so it doesn't stutter
(function (root) {
    function make() {
    const L = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011'];
    const R = L.map((s) => s.replace(/./g, (c) => (c === '0' ? '1' : '0')));
    const G = R.map((s) => [...s].reverse().join(''));
    // The first digit (9) isn't drawn: it is in which of these two alphabets the six left digits use.
    const LEFT = [L, G, G, L, G, L];
    const MODULES = 95, PER = 4;             // a barcode is 95 modules (narrow bars) wide; PER samples per module
    const QUIET = 4;                         // modules of white on each side that are compared too
    const N = (MODULES + 2 * QUIET) * PER;
    const BLURS = [0.45, 0.75, 1.05, 1.4];   // in modules
    const digitAt = (k) => (k < 6 ? 3 + 7 * k : 50 + 7 * (k - 6)); // first module of the k-th drawn digit
    const alphabet = (k) => (k < 6 ? LEFT[k] : R);

    // ---- What a barcode looks like through a blur ----
    const kernel = (sigma) => {
        const s = sigma * PER, r = Math.ceil(3 * s), k = [];
        let sum = 0;
        for (let i = -r; i <= r; i++) { const v = Math.exp(-i * i / (2 * s * s)); k.push(v); sum += v; }
        return { r, k: k.map((v) => v / sum) };
    };
    // modules: 0 / 1 (bar) per module, white outside → samples, blurred
    function blurred(modules, { r, k }) {
        const n = modules.length * PER, out = new Float32Array(n);
        for (let i = 0; i < n; i++) {
            let v = 0;
            for (let j = -r; j <= r; j++) { const q = i + j; if (q >= 0 && q < n && modules[Math.floor(q / PER)]) v += k[j + r]; }
            out[i] = v;
        }
        return out;
    }
    const put = (to, at, bits) => { for (let i = 0; i < bits.length; i++) to[at + i] = +bits[i]; };
    // Everything that is the same in every 978 barcode: the guards, and the 7 and 8 after the start.
    const guards = () => { const m = new Uint8Array(MODULES + 2 * QUIET); put(m, QUIET, '101'); put(m, QUIET + 45, '01010'); put(m, QUIET + 92, '101'); return m; };
    const HEAD = (QUIET + 3 + 14) * PER;     // samples: quiet zone, start guard, 7, 8
    const models = BLURS.map((sigma) => {
        const k = kernel(sigma);
        const base = blurred(guards(), k);
        // digits[k][d]: what digit d adds at place k (blurring is additive), from sample from[k]
        const digits = [], from = [], span = 13 * PER;
        for (let p = 0; p < 12; p++) {
            from.push((QUIET + digitAt(p) - 3) * PER);
            digits.push(alphabet(p).map((bits) => {
                const m = new Uint8Array(MODULES + 2 * QUIET); put(m, QUIET + digitAt(p), bits);
                return blurred(m, k).slice(from[p], from[p] + span);
            }));
        }
        const model = { base, digits, from, span };
        model.head = draw(model, [7, 8]).slice(0, HEAD);
        return model;
    });
    function draw(model, code) {
        const out = Float32Array.from(model.base);
        code.forEach((d, p) => { const a = model.digits[p][d], f = model.from[p]; for (let i = 0; i < a.length; i++) out[f + i] += a[i]; });
        return out;
    }

    // ---- Where in the picture ----
    function gray({ data, width, height }) {
        const g = new Float32Array(width * height);
        for (let i = 0, p = 0; i < g.length; i++, p += 4) g[i] = 0.3 * data[p] + 0.59 * data[p + 1] + 0.11 * data[p + 2];
        return g;
    }
    // Places full of edges that all run the same way, best first: [{x, y, angle}], angle = across the bars.
    function places(g, w, h, most) {
        const B = 12, cols = Math.floor(w / B), rows = Math.floor(h / B);
        const a = new Float32Array(cols * rows), b = new Float32Array(cols * rows), t = new Float32Array(cols * rows);
        for (let y = 1; y < rows * B - 1; y++) for (let x = 1; x < cols * B - 1; x++) {
            const i = y * w + x, dx = g[i + 1] - g[i - 1], dy = g[i + w] - g[i - w], c = Math.floor(y / B) * cols + Math.floor(x / B);
            a[c] += dx * dx - dy * dy; b[c] += 2 * dx * dy; t[c] += dx * dx + dy * dy;
        }
        const found = [], K = 2, score = new Float32Array(cols * rows), angle = new Float32Array(cols * rows);
        for (let y = K; y < rows - K; y++) for (let x = K; x < cols - K; x++) {
            let sa = 0, sb = 0, st = 0;
            for (let j = -K; j <= K; j++) for (let i = -K; i <= K; i++) {
                const c = (y + j) * cols + x + i, cap = Math.min(1, 60000 / (t[c] + 1)); // one hard edge mustn't outshine a grey barcode
                sa += a[c] * cap; sb += b[c] * cap; st += t[c] * cap;
            }
            const v = Math.hypot(sa, sb), c = y * cols + x;
            score[c] = v * v / (st + 1); angle[c] = Math.atan2(sb, sa) / 2;
        }
        while (found.length < most) {
            let best = -1;
            for (let c = 0; c < score.length; c++) if (score[c] > 0 && (best < 0 || score[c] > score[best])) best = c;
            if (best < 0) break;
            const bx = best % cols, by = Math.floor(best / cols);
            found.push({ x: (bx + 0.5) * B, y: (by + 0.5) * B, angle: angle[best] });
            for (let y = Math.max(0, by - 4); y <= Math.min(rows - 1, by + 4); y++) for (let x = Math.max(0, bx - 4); x <= Math.min(cols - 1, bx + 4); x++) score[y * cols + x] = 0;
        }
        return found;
    }
    // Brightness along a line across the bars, one sample per pixel, averaged over a few pixels along the bars.
    function line(g, w, h, x, y, angle, thick) {
        const cx = Math.cos(angle), cy = Math.sin(angle), out = [];
        const reach = Math.ceil(Math.hypot(w, h));
        for (let s = -reach; s <= reach; s++) {
            let sum = 0, n = 0;
            for (let q = -thick; q <= thick; q++) {
                const px = x + s * cx - q * cy, py = y + s * cy + q * cx, ix = Math.floor(px), iy = Math.floor(py);
                if (ix < 0 || iy < 0 || ix >= w - 1 || iy >= h - 1) continue;
                const fx = px - ix, fy = py - iy, i = iy * w + ix;
                sum += (g[i] * (1 - fx) + g[i + 1] * fx) * (1 - fy) + (g[i + w] * (1 - fx) + g[i + w + 1] * fx) * fy; n++;
            }
            if (n > thick) out.push(sum / n);
        }
        return Float32Array.from(out);
    }

    // ---- Reading one line ----
    // n samples from place x0 (pixels), step pixels apart, bent by bend (a page that curves or leans away)
    function sample(sig, x0, step, n, bend) {
        const out = new Float32Array(n), last = sig.length - 1;
        for (let i = 0; i < n; i++) {
            const u = i / N, x = x0 + (i + 0.5) * step + (bend || 0) * u * (1 - u);
            const k = Math.min(last - 1, Math.max(0, Math.floor(x - 0.5))), f = Math.min(1, Math.max(0, x - 0.5 - k));
            out[i] = sig[k] * (1 - f) + sig[k + 1] * f;
        }
        return out;
    }
    // How well b follows a (1 = the same but for brightness and contrast), over the samples in use
    function fit(a, b, from = 0, to = a.length) {
        const n = to - from; let sa = 0, sb = 0, aa = 0, bb = 0, ab = 0;
        for (let i = from; i < to; i++) { const x = a[i], y = b[i]; sa += x; sb += y; aa += x * x; bb += y * y; ab += x * y; }
        const va = aa - sa * sa / n, vb = bb - sb * sb / n, cov = ab - sa * sb / n;
        return { r: cov / Math.sqrt(va * vb + 1e-6), gain: cov / (va + 1e-6), mean: sb / n - cov / (va + 1e-6) * sa / n };
    }
    // Likely starts: {x0, m}: where the start of a 978 barcode fits, m = pixels per module.
    function starts(sig) {
        const half = 2, model = models[1].head, len = HEAD / half;     // every second sample is enough here
        const tpl = new Float32Array(len); let mean = 0;
        for (let i = 0; i < len; i++) { tpl[i] = (model[2 * i] + model[2 * i + 1]) / 2; mean += tpl[i] / len; }
        let tt = 0; for (let i = 0; i < len; i++) { tpl[i] -= mean; tt += tpl[i] * tpl[i]; }
        const out = [];
        for (let m = 0.95; m < 9 && m * (MODULES + 2) < sig.length; m *= 1.018) {
            const step = m * half / PER, n = Math.floor(sig.length / step), s = sample(sig, 0, step, n);
            const p1 = new Float64Array(n + 1), p2 = new Float64Array(n + 1);
            for (let i = 0; i < n; i++) { p1[i + 1] = p1[i] + s[i]; p2[i + 1] = p2[i] + s[i] * s[i]; }
            const lastStart = n - Math.floor((MODULES + QUIET) * PER / half);
            for (let i = 0; i <= lastStart; i++) {
                const sum = p1[i + len] - p1[i], v = p2[i + len] - p2[i] - sum * sum / len;
                if (v < len * 9) continue;                              // flat: nothing printed here
                let c = 0; for (let k = 0; k < len; k++) c += tpl[k] * s[i + k];
                if (c >= 0) continue;                                   // bars are dark
                const r = -c / Math.sqrt(tt * v);
                if (r > 0.72) out.push({ x0: i * step, m, r });
            }
        }
        out.sort((p, q) => q.r - p.r);
        const kept = [];
        for (const c of out) {
            if (kept.some((k) => Math.abs(k.x0 - c.x0) < k.m * 1.5 && Math.abs(k.m / c.m - 1) < 0.03)) continue;
            kept.push(c); if (kept.length >= 10) break;
        }
        return kept;
    }
    // The best and second best valid numbers for these samples (y = 0 white ... 1 bar), going digit by digit. A sample is
    // only touched by the two digits next to it, so nothing is missed by keeping the best way to each digit and check sum.
    function solve(model, y) {
        const rest = new Float32Array(N); for (let i = 0; i < N; i++) rest[i] = y[i] - model.base[i];
        const mid = (p) => (QUIET + digitAt(p)) * PER + 14;
        let ways = null;                                                // [digit * 10 + sum] → [{cost, code}] (best two)
        for (let p = 0; p < 12; p++) {
            const cur = model.digits[p], f = model.from[p], choices = p === 0 ? [7] : p === 1 ? [8, 9] : [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
            const next = Array.from({ length: 100 }, () => []);
            const lo = p === 0 ? 0 : mid(p - 1), hi = mid(p);
            const weight = (p % 2 === 0) ? 3 : 1;                       // the 9 in front counts once, the next digit 3 times
            for (const d of choices) for (let e = 0; e < 10; e++) {
                if (p === 0 ? e : !ways.some((w, i) => w.length && Math.floor(i / 10) === e)) continue;
                let cost = 0;
                const before = p ? model.digits[p - 1][e] : null, fb = p ? model.from[p - 1] : 0;
                for (let i = lo; i < hi; i++) {
                    let v = rest[i];
                    if (i >= f && i < f + model.span) v -= cur[d][i - f];
                    if (before && i >= fb && i < fb + model.span) v -= before[i - fb];
                    cost += v * v;
                }
                for (let s = 0; s < 10; s++) {
                    const from = p === 0 ? (s === 9 ? [{ cost: 0, code: [] }] : []) : ways[e * 10 + s];
                    const to = next[d * 10 + (s + weight * d) % 10];
                    for (const w of from) {
                        to.push({ cost: w.cost + cost, code: [...w.code, d] });
                        if (to.length > 2) { to.sort((a, b) => a.cost - b.cost); to.length = 2; }
                    }
                }
            }
            ways = next;
        }
        const ends = [];
        for (let d = 0; d < 10; d++) for (const w of ways[d * 10]) {
            let cost = w.cost;
            for (let i = mid(11); i < N; i++) { const j = i - model.from[11]; const v = rest[i] - (j < model.span ? model.digits[11][d][j] : 0); cost += v * v; }
            ends.push({ cost, code: w.code });
        }
        return ends.sort((a, b) => a.cost - b.cost).slice(0, 2);
    }
    // Moves, stretches and bends the grid a little at a time while the drawn number fits better.
    function settle(sig, want, at, rounds) {
        let best = fit(want, sample(sig, at.x0, at.m / PER, N, at.bend)).r;           // bars dark: the closer to -1 the better
        let dx = at.m * 0.4, dm = at.m * 0.004, db = at.m * 1;
        for (let k = 0; k < rounds; k++) {
            let moved = false;
            for (const [a, b, c] of [[dx, 0, 0], [-dx, 0, 0], [0, dm, 0], [0, -dm, 0], [-50 * dm, dm, 0], [50 * dm, -dm, 0], [0, 0, db], [0, 0, -db]]) {
                const t = { x0: at.x0 + a, m: at.m + b, bend: at.bend + c };
                const r = fit(want, sample(sig, t.x0, t.m / PER, N, t.bend)).r;
                if (r < best) { best = r; at = t; moved = true; }
            }
            if (!moved) { dx /= 2; dm /= 2; db /= 2; }
        }
        return { ...at, r: best };
    }
    const tail = (QUIET + 92) * PER, middle = [(QUIET + 45) * PER, (QUIET + 50) * PER];
    function readLine(sig, end) {
        let best = null;
        for (const c of starts(sig)) {
            if (Date.now() > end) break;
            // The start alone gives the width to about 2%; the end guard and the white after it pin it down.
            const known = models[1].base, tries = [];
            for (let k = -8; k <= 8; k++) for (const shift of [-0.3, 0, 0.3]) {
                const m = c.m * (1 + k * 0.004), x0 = c.x0 + shift * c.m;
                if (x0 + m * (MODULES + QUIET) > sig.length + m) continue;
                const s = sample(sig, x0, m / PER, N, 0), h = fit(models[1].head, s, 0, HEAD);
                if (h.gain >= 0) continue;
                let off = 0;
                for (const [a, b] of [middle, [tail, N]]) for (let i = a; i < b; i++) { const v = (s[i] - h.mean) / h.gain - known[i]; off += v * v; }
                tries.push({ x0, m, bend: 0, s, h, off });
            }
            tries.sort((a, b) => a.off - b.off);
            for (const t of tries.slice(0, 2)) for (const model of models) {
                const h = fit(model.head, t.s, 0, HEAD);
                if (h.gain >= 0) continue;
                let at = { x0: t.x0, m: t.m, bend: 0 }, s = t.s, gain = h.gain, mean = h.mean, ends = null, f = null;
                for (let round = 0; round < 3; round++) {
                    ends = solve(model, s.map((v) => (v - mean) / gain));
                    if (!ends.length) break;
                    const want = draw(model, ends[0].code);
                    if (round < 2) at = settle(sig, want, at, 8);
                    s = sample(sig, at.x0, at.m / PER, N, at.bend);
                    f = fit(want, s); gain = f.gain; mean = f.mean;
                    if (f.gain >= 0 || (round === 0 && f.r > -0.8)) { ends = []; break; }
                }
                if (!ends || !ends.length) continue;
                const result = { code: `9${ends[0].code.join('')}`, fit: -f.r, lead: ends.length > 1 ? ends[1].cost / ends[0].cost : 9, m: at.m };
                if (!best || result.fit > best.fit) best = result;
            }
            if (best && best.fit > 0.985 && best.lead > 1.5) break;
        }
        return best;
    }

    // Every line's answer, for testing; read() picks from them.
    function lines(image, enough, ms = Infinity) {
        const { width: w, height: h } = image, g = gray(image), out = [], end = Date.now() + ms;
        for (const p of places(g, w, h, 3)) for (const off of [0, -14, 14]) {
            const sig = line(g, w, h, p.x - off * Math.sin(p.angle), p.y + off * Math.cos(p.angle), p.angle, 4);
            if (sig.length < 100) continue;
            for (const s of [sig, Float32Array.from(sig).reverse()]) { // reversed: the book is upside down
                const r = readLine(s, end);
                if (r) { out.push(r); if (enough && enough(out)) return out; }
                if (Date.now() > end) return out;
            }
        }
        return out;
    }
    const sure = (r) => r.fit > 0.95 && r.lead > 1.25;
    function read(image, ms) {
        const all = lines(image, (o) => sure(o[o.length - 1]), ms);
        const last = all[all.length - 1];
        return last && sure(last) ? last.code : '';
    }
    return { read, lines };
    }

    // The worker is made from the text of make(), because a page opened from a file can't load a worker file.
    let worker = null, id = 0;
    const waiting = new Map();
    function readAside(image, ms) {
        try {
            if (!worker) {
                const code = `const reader = (${make})(); onmessage = (e) => { let code = ''; try { code = reader.read(e.data.image, e.data.ms); } catch (x) { console.warn(x); } postMessage({ id: e.data.id, code }); };`;
                worker = new Worker(URL.createObjectURL(new Blob([code], { type: 'text/javascript' })));
                worker.onmessage = (e) => { const done = waiting.get(e.data.id); waiting.delete(e.data.id); if (done) done(e.data.code); };
                worker.onerror = () => { waiting.forEach((done) => done('')); waiting.clear(); };
            }
            return new Promise((done) => { waiting.set(++id, done); worker.postMessage({ id, image, ms }); });
        } catch (e) { console.warn('No worker for the blurry barcode reader', e); return Promise.resolve(''); }
    }
    if (typeof module !== 'undefined' && module.exports) module.exports = make();
    else root.BlurryIsbn = { ...make(), readAside };
})(typeof window !== 'undefined' ? window : globalThis);

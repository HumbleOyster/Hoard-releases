// Book Worm: a row of books that scrolls left and right (window.BookShelf, 1.9.81), used by Top 10 by Genre.
//
// Books in the middle lie flat, cover up. A book that reaches either end of the row turns over like a page until its back
// cover shows, and one that comes in turns face up. While the row moves, the other books lean along with it. It's the
// browser's own scrolling, so a finger, a touchpad, Shift + mouse wheel, the arrow buttons and the keyboard all work.
// People who asked their device for less motion get a plain row.
//
//   BookShelf.html([{ cover, label, under, attrs }])   cover: picture URL; label: title for the back cover and screen readers;
//                                                      under: HTML below the book; attrs: for the cover's button
//   BookShelf.wire(root)                               makes every row in root work (call it after putting the HTML on the page)
(function () {
    const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const still = window.matchMedia('(prefers-reduced-motion: reduce)');
    const BACKS = ['#3730a3', '#7c2d12', '#14532d', '#831843', '#1e3a8a', '#713f12', '#4c1d95', '#134e4a', '#7f1d1d', '#334155'];

    const style = document.createElement('style');
    style.textContent = `
    .shelf-row { --book: 8rem; --edge: 2.75rem; position: relative; display: flex; gap: 1rem; overflow-x: auto; overflow-y: hidden; padding: 0.75rem var(--edge) 0.25rem;
        scroll-padding-inline: var(--edge); scroll-snap-type: x proximity; overscroll-behavior-x: contain; scrollbar-width: none; -webkit-overflow-scrolling: touch; }
    .shelf-row::-webkit-scrollbar { display: none; }
    .shelf-item { flex: 0 0 var(--book); width: var(--book); scroll-snap-align: start; }
    .shelf-book { display: block; position: relative; width: 100%; aspect-ratio: 2 / 3; transform-style: preserve-3d; -webkit-transform-style: preserve-3d; will-change: transform; }
    .shelf-face { position: absolute; inset: 0; overflow: hidden; border-radius: 2px 6px 6px 2px; backface-visibility: hidden; -webkit-backface-visibility: hidden; box-shadow: 0 6px 14px rgba(0, 0, 0, 0.45); }
    .shelf-face img { width: 100%; height: 100%; object-fit: cover; background: #1e293b; }
    .shelf-face::after { content: ''; position: absolute; inset: 0 auto 0 0; width: 9%; background: linear-gradient(90deg, rgba(255,255,255,0.22), rgba(0,0,0,0.28) 70%, transparent); }
    .shelf-back { transform: rotateY(180deg); display: flex; align-items: center; justify-content: center; padding: 0.75rem; text-align: center; font-size: 0.7rem; line-height: 1.3; font-weight: 600; color: rgba(255,255,255,0.85); border-radius: 6px 2px 2px 6px; }
    .shelf-back::after { inset: 0 0 0 auto; transform: scaleX(-1); }
    @media (max-width: 767px) { .shelf-row { --book: 7.5rem; --edge: 2.25rem; gap: 0.75rem; } }`;
    document.head.appendChild(style);

    function html(books) {
        return `<div data-shelf>
            <div class="shelf-row" data-shelf-row>${books.map((b, i) => `
                <div class="shelf-item">
                    <button type="button" class="shelf-book" aria-label="${esc(b.label)}: details" ${b.attrs || ''}>
                        <span class="shelf-face"><img src="${esc(b.cover)}" alt="" draggable="false"></span>
                        <span class="shelf-face shelf-back" aria-hidden="true" style="background:${BACKS[i % BACKS.length]}">${esc(b.label)}</span>
                    </button>
                    <div data-shelf-under>${b.under || ''}</div>
                </div>`).join('')}
            </div>
        </div>`;
    }

    function wireRow(shelf) {
        const row = shelf.querySelector('[data-shelf-row]');
        const [back, on] = ['back', 'on'].map((d) => shelf.parentElement.querySelector(`[data-shelf-go="${d}"]`));
        const items = [...row.children].map((el) => ({ book: el.querySelector('.shelf-book'), under: el.querySelector('[data-shelf-under]'), el, left: 0, width: 0, shown: null }));
        let edge = 0, view = 0, last = 0, speed = 0, frame = 0;

        function measure() {
            edge = parseFloat(getComputedStyle(row).paddingLeft) || 0;
            view = row.clientWidth;
            items.forEach((it) => { it.left = it.el.offsetLeft; it.width = it.el.offsetWidth; });
            last = row.scrollLeft;
            draw();
        }
        function draw() {
            frame = 0;
            if (!view) return;   // the page's other view is showing
            const at = row.scrollLeft;
            speed = speed * 0.8 + (at - last) * 0.2;
            last = at;
            if (Math.abs(speed) < 0.05) speed = 0;
            const lean = still.matches ? 0 : Math.max(-32, Math.min(32, speed * 2.2));
            items.forEach((it) => {
                // How far the book is past the end of the row, in book widths: -1 gone on the left, 0 all in, 1 not in yet.
                const left = it.left - at - edge, right = left + it.width - (view - 2 * edge);
                let out = left < 0 ? left / it.width : right > 0 ? right / it.width : 0;
                if (Math.abs(out) < 0.02) out = 0;
                const turn = still.matches ? 0 : Math.max(-180, Math.min(180, out * 220 - lean * (1 - Math.min(1, Math.abs(out)))));
                const angle = Math.round(turn * 10) / 10;
                if (angle === it.shown) return;
                it.shown = angle;
                it.book.style.transform = angle ? `perspective(700px) rotateY(${angle}deg)` : '';
                it.under.style.opacity = Math.max(0, 1 - Math.abs(out) * 2);
            });
            if (back) back.disabled = at <= 2;
            if (on) on.disabled = at >= row.scrollWidth - view - 2;
            if (speed) next();
        }
        const next = () => { if (!frame) frame = requestAnimationFrame(draw); };
        const go = (way) => {
            const step = items.length > 1 ? items[1].left - items[0].left : view;
            row.scrollBy({ left: way * step * Math.max(1, Math.floor((view - 2 * edge) / step)), behavior: still.matches ? 'auto' : 'smooth' });
        };
        row.addEventListener('scroll', next, { passive: true });
        if (back) back.onclick = () => go(-1);
        if (on) on.onclick = () => go(1);
        new ResizeObserver(measure).observe(row);
        measure();
    }

    window.BookShelf = { html, wire: (root) => root.querySelectorAll('[data-shelf]').forEach(wireRow) };
})();

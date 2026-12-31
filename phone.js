// Phone layout, shared by every page (window.HoardPhone). It only switches on when the screen is phone sized
// (see QUERY); the desktop app's window can't get that small, so nothing changes on the PC.
//
//  - The page's sidebar becomes a menu that slides in from the left. Sidebars are found by <aside data-sidebar>,
//    <aside data-phone-menu> (Card Vault's game pages draw their own) and #homeSidebar.
//  - A bar at the bottom of the screen has Home, Menu, Search (Card Vault's game pages) and Guide.
//  - Tighter spacing, text boxes big enough that iPhones don't zoom in on them, and room for the notch.
//
// HoardPhone.on() says whether the phone layout is showing. 'hoard:phone' fires on window when that changes
// (the phone is turned, a browser window is resized), so pages that draw a shrunk sidebar can redraw it.
(function () {
    const QUERY = '(max-width: 767px), (max-height: 500px) and (pointer: coarse)';
    const MENUS = 'aside[data-sidebar], aside[data-phone-menu], #homeSidebar';
    const media = window.matchMedia(QUERY);
    const root = document.documentElement;
    const on = () => media.matches;

    const css = `
    .hoard-phone-bar { display: none; }
    html.hoard-phone { -webkit-text-size-adjust: 100%; --phone-bar: calc(3.5rem + env(safe-area-inset-bottom)); }
    html.hoard-phone body { padding-top: env(safe-area-inset-top); padding-bottom: calc(var(--phone-bar) + 0.5rem); overflow-x: clip; }
    html.hoard-phone body::before { content: ''; position: fixed; inset: 0 0 auto 0; height: env(safe-area-inset-top); background: #020617; z-index: 70; }
    html.hoard-phone .sticky.top-0 { top: env(safe-area-inset-top); }

    html.hoard-phone .hoard-phone-bar { display: flex; position: fixed; inset: auto 0 0 0; z-index: 45; height: var(--phone-bar);
        padding: 0 max(0.5rem, env(safe-area-inset-right)) env(safe-area-inset-bottom) max(0.5rem, env(safe-area-inset-left));
        background: rgba(2, 6, 23, 0.96); border-top: 1px solid #334155; }
    .hoard-phone-bar button { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 0.15rem;
        font-size: 0.7rem; font-weight: 600; color: #cbd5e1; background: none; border: 0; }
    .hoard-phone-bar button:active { color: #fff; }
    .hoard-phone-bar button[hidden] { display: none; }
    .hoard-phone-bar svg { width: 1.4rem; height: 1.4rem; }

    html.hoard-phone .hoard-phone-menu { position: fixed !important; inset: 0 auto 0 0 !important; width: min(86vw, 21rem) !important; min-width: 0 !important;
        max-width: none !important; height: 100dvh !important; min-height: 0 !important; overflow-y: auto; overscroll-behavior: contain; z-index: 60;
        padding: calc(env(safe-area-inset-top) + 1rem) 1.25rem calc(var(--phone-bar) + 1rem) max(1.25rem, env(safe-area-inset-left)) !important;
        background: #0f172a !important; backdrop-filter: none !important; visibility: hidden; transform: translateX(-102%); }
    /* Only once the page is up, or the menu would be seen sliding away every time a page opens. */
    html.hoard-phone.hoard-phone-ready .hoard-phone-menu { transition: transform 0.2s ease-out, visibility 0.2s; }
    /* Opening shows it at once: Search puts the cursor in a box in the menu, which can't take it while still hidden. */
    html.hoard-phone.hoard-phone-ready.hoard-phone-menu-open .hoard-phone-menu { transition: transform 0.2s ease-out; }
    html.hoard-phone.hoard-phone-menu-open .hoard-phone-menu { visibility: visible; transform: none; box-shadow: 0 0 0 200vmax rgba(0, 0, 0, 0.65); }
    html.hoard-phone.hoard-phone-menu-open, html.hoard-phone.hoard-phone-menu-open body { overflow: hidden; }
    html.hoard-phone #homeSidebar > [data-sidebar-scroll] { padding: 0; overflow: visible; }
    html.hoard-phone .hoard-collapse, html.hoard-phone .hoard-phone-menu [data-shrink], html.hoard-phone .hoard-phone-menu > .hoard-strip { display: none !important; }

    html.hoard-phone main, html.hoard-phone header { padding-left: max(1rem, env(safe-area-inset-left)); padding-right: max(1rem, env(safe-area-inset-right)); }
    html.hoard-phone main { padding-bottom: 1.5rem; }
    html.hoard-phone .flex-1:not([class*="min-w-"]) { min-width: 0; }
    /* Buttons a mouse finds by hovering (+ Order, Wish on card tiles) always show: a finger can't hover. */
    html.hoard-phone button.opacity-0 { opacity: 1; }
    /* Card Vault's page banner: back button and Filters on one line, title under them. */
    html.hoard-phone [data-banner] { flex-wrap: wrap; gap: 0.5rem 0.75rem; margin-bottom: 0; }
    html.hoard-phone [data-banner] > [data-banner-title] { flex: 1 1 10rem; }
    html.hoard-phone [data-banner="back"] > [data-banner-icon] { display: none; }
    html.hoard-phone [data-banner="back"] > [data-banner-title] { flex-basis: 100%; order: 3; }
    /* Card Vault's cards-per-row buttons: next to a set's name, or left of Filters. */
    html.hoard-phone [data-banner=""] > [data-banner-title] { flex-basis: 14rem; }
    html.hoard-phone [data-banner="back"] > [data-cards-per-row] { order: 4; }
    html.hoard-phone [data-banner="back"]:has(> [data-cards-per-row]) > [data-banner-title] { flex: 1 1 8rem; }
    html.hoard-phone header.pt-12 { padding-top: 1.25rem; padding-bottom: 1rem; }
    html.hoard-phone header.pt-12 [data-banner-icon] { width: 3.5rem; height: 3.5rem; }
    html.hoard-phone #view-home > header { padding-top: 1.5rem; padding-bottom: 1.25rem; }
    html.hoard-phone #view-home > header .mb-6 { margin-bottom: 0.75rem; }
    html.hoard-phone [data-phone-hide] { display: none; }
    /* The big tiles on the home page and Card Vault's first page: two small ones side by side, so they fit without much scrolling. */
    html.hoard-phone [data-big-tiles] { grid-template-columns: repeat(2, minmax(0, 1fr)) !important; gap: 0.75rem; }
    @media (orientation: landscape) { html.hoard-phone [data-big-tiles] { grid-template-columns: repeat(4, minmax(0, 1fr)) !important; } }
    html.hoard-phone [data-big-tiles] > * > div { height: 100%; min-height: 0; border-radius: 1rem; }
    html.hoard-phone [data-big-tiles] > * > div > .flex-col { padding: 0.75rem; }
    html.hoard-phone [data-big-tiles] > * > div > .flex-col > :first-child { width: 2.25rem; height: 2.25rem; margin-bottom: 0.5rem; border-radius: 0.65rem; animation: none; }
    html.hoard-phone [data-big-tiles] > * > div > .flex-col > :first-child svg { width: 1.25rem; height: 1.25rem; }
    html.hoard-phone [data-big-tiles] h2, html.hoard-phone [data-big-tiles] h3 { font-size: 1rem; line-height: 1.25; margin-bottom: 0.35rem; }
    html.hoard-phone [data-big-tiles] p { display: none; }
    html.hoard-phone [data-big-tiles] .mt-auto, html.hoard-phone [data-big-tiles] .mt-auto > div:not(.w-2) { padding: 0; background: none; border: 0; gap: 0.35rem; }
    html.hoard-phone [data-big-tiles] .mt-auto span { font-size: 0.75rem; line-height: 1.2; }
    /* Front and back of a card: one above the other instead of side by side. */
    html.hoard-phone [data-card-sides] { flex-direction: column; align-items: center; gap: 0.5rem; }
    html.hoard-phone [data-card-sides] img { max-height: 33vh !important; max-width: 70vw !important; }
    html.hoard-phone .text-6xl { font-size: 2.5rem; line-height: 1.1; }
    html.hoard-phone .text-5xl { font-size: 2rem; line-height: 1.15; }
    html.hoard-phone .text-4xl { font-size: 1.7rem; line-height: 1.2; }
    html.hoard-phone .text-3xl { font-size: 1.45rem; line-height: 1.25; }
    html.hoard-phone h1, html.hoard-phone h2, html.hoard-phone h3, html.hoard-phone p { overflow-wrap: anywhere; }
    html.hoard-phone input:not([type=checkbox]):not([type=radio]):not([type=range]), html.hoard-phone select, html.hoard-phone textarea { font-size: 16px; max-width: 100%; }
    html.hoard-phone button, html.hoard-phone a, html.hoard-phone summary { touch-action: manipulation; }`;

    const icon = (d) => `<svg fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;
    let bar = null;

    function menu() {
        return [...document.querySelectorAll(MENUS)].find((el) => !el.classList.contains('hidden')) || null;
    }
    function openMenu() { if (on() && menu()) root.classList.add('hoard-phone-menu-open'); }
    function closeMenu() { root.classList.remove('hoard-phone-menu-open'); }
    function isOpen() { return root.classList.contains('hoard-phone-menu-open'); }

    function addBar() {
        bar = document.createElement('nav');
        bar.className = 'hoard-phone-bar';
        bar.setAttribute('aria-label', 'Hoard');
        bar.innerHTML = `
            <button type="button" data-act="home">${icon('M3 11l9-8 9 8M5 10v10h5v-6h4v6h5V10')}Home</button>
            <button type="button" data-act="menu">${icon('M4 6h16M4 12h16M4 18h16')}Menu</button>
            <button type="button" data-act="search">${icon('M21 21l-5-5M17 10.5a6.5 6.5 0 11-13 0 6.5 6.5 0 0113 0z')}Search</button>
            <button type="button" data-act="guide">${icon('M12 17h.01M9.2 9a3 3 0 015.8 1c0 2-3 2.5-3 4M21 12a9 9 0 11-18 0 9 9 0 0118 0z')}Guide</button>`;
        bar.onclick = (e) => {
            const act = e.target.closest('[data-act]')?.dataset.act;
            if (!act) return;
            const wasOpen = isOpen();
            closeMenu();
            if (act === 'home') {
                // The home page shows its own Collections view; every other page goes there.
                if (typeof window.showHomeView === 'function') window.showHomeView('home');
                else window.location.href = 'index (1).html';
            } else if (act === 'menu') { if (!wasOpen) openMenu(); }
            else if (act === 'search') { openMenu(); if (typeof window.openSideSearch === 'function') window.openSideSearch(); }
            else if (act === 'guide' && typeof window.openGuide === 'function') window.openGuide();
        };
        document.body.appendChild(bar);
    }

    // The Account page, sign-in box and guide were written for the PC: on a phone, "this PC" is this phone.
    function phoneWords() {
        document.querySelectorAll('#view-account, #authScreen, #sharedScreen, #user-guide').forEach((box) => {
            const walk = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
            while (walk.nextNode()) {
                const t = walk.currentNode;
                if (/\bthis PC\b/.test(t.data)) t.data = t.data.replace(/\bthis PC\b/g, 'this phone');
            }
        });
    }

    // Pages redraw their sidebar, so this runs again after every change to the page.
    function refresh() {
        document.querySelectorAll(MENUS).forEach((el) => { if (!el.classList.contains('hoard-phone-menu')) el.classList.add('hoard-phone-menu'); });
        const m = menu();
        const show = (act, yes) => { const b = bar.querySelector(`[data-act=${act}]`); if (b.hidden === !!yes) b.hidden = !yes; };
        show('menu', m);
        show('home', m);
        show('search', document.getElementById('side-search'));
        if (!m) closeMenu();
        if (on()) phoneWords();
    }

    function apply() {
        const now = on();
        root.classList.toggle('hoard-phone', now);
        if (!now) closeMenu();
    }

    function start() {
        // Lets the page run under the notch; the rules above keep its content clear of it.
        const vp = document.querySelector('meta[name=viewport]');
        if (vp && !/viewport-fit/.test(vp.content)) vp.content += ', viewport-fit=cover';
        addBar();
        refresh();
        requestAnimationFrame(() => requestAnimationFrame(() => root.classList.add('hoard-phone-ready')));
        new MutationObserver(refresh).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
        // A tap outside the menu closes it and does nothing else.
        document.addEventListener('click', (e) => {
            if (!isOpen() || e.target.closest('.hoard-phone-bar')) return;
            if (!e.target.closest('.hoard-phone-menu')) { e.preventDefault(); e.stopPropagation(); closeMenu(); }
        }, true);
        // Picking something in the menu closes it (ticking a box or typing in it doesn't).
        document.addEventListener('click', (e) => {
            const hit = isOpen() && e.target.closest && e.target.closest('button, a');
            if (hit && e.composedPath().some((el) => el.classList && el.classList.contains('hoard-phone-menu'))) closeMenu();
        });
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && isOpen()) closeMenu();
            if (e.key === 'Enter' && isOpen() && e.target.matches('.hoard-phone-menu input')) { closeMenu(); e.target.blur(); }
        }, true);
    }

    // Cards have no column headings to tap, so a list that is a table on the PC gets this row on a phone: what to sort
    // by, and which way round. columns is [[key, label]]; fn is the name of the page's sort function, which sorts by a
    // new key or, given the current one again, turns the order round.
    function sortBar(columns, key, dir, fn) {
        return `<div class="flex gap-2 mb-3">
            <label class="flex-1 min-w-0 flex items-center gap-2 text-sm text-slate-400">Sort by
                <select onchange="${fn}(this.value)" class="flex-1 min-w-0 px-3 py-2 rounded-lg bg-slate-800 border border-slate-600 text-white">${columns.map(([k, label]) => `<option value="${k}"${k === key ? ' selected' : ''}>${label}</option>`).join('')}</select>
            </label>
            <button type="button" onclick="${fn}('${key}')" aria-label="${dir === 'asc' ? 'Lowest first. Tap for highest first' : 'Highest first. Tap for lowest first'}" class="shrink-0 w-12 rounded-lg bg-slate-800 border border-slate-600 text-lg">${dir === 'asc' ? '↑' : '↓'}</button>
        </div>`;
    }

    // Takes a picture with the phone's own camera app: fn gets the photo as a File, or isn't called when it's cancelled.
    // An iPhone asks to allow the camera again and again for a camera inside a web page, but never for its own camera
    // app. False on a PC, where the page shows the webcam itself. Call it straight from the tap.
    function takePhoto(fn) {
        const mobile = /iPhone|iPad|iPod|Android/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
        if (!mobile) return false;
        document.getElementById('hoard-take-photo')?.remove();
        const input = document.createElement('input');
        input.id = 'hoard-take-photo';
        input.type = 'file';
        input.accept = 'image/*';
        input.setAttribute('capture', 'environment');
        input.style.display = 'none';
        input.onchange = () => { const file = input.files[0]; input.remove(); if (file) fn(file); };
        document.body.appendChild(input);
        input.click();
        return true;
    }

    const style = document.createElement('style');
    style.id = 'hoard-phone-style';
    style.textContent = css;
    document.head.appendChild(style);
    apply();
    media.addEventListener('change', () => { apply(); window.dispatchEvent(new Event('hoard:phone')); });
    window.HoardPhone = { on, openMenu, closeMenu, sortBar, takePhoto };
    if (document.body && document.readyState !== 'loading') start();
    else document.addEventListener('DOMContentLoaded', start);
})();

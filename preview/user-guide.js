// User guide pop-up shared by every page (Bob's call): each page's sidebar (or top bar) ends with a
// "User guide" button that explains how to use that page. Each page keeps its own guide text and
// calls HoardGuide.open(...). KEEP THE TEXT UP TO DATE: any change to how a page works must update
// that page's guide in the same PR.
//
//   HoardGuide.open({
//       label: 'Card Vault · Magic',                 // small line above the title (optional)
//       title: 'A set\'s cards', html: '<p>...</p>',  // the part you're on, shown open
//       sections: [{ title, html }, ...],            // shown collapsed below (optional)
//       others: [{ title, html }, ...],              // under an "Other pages" heading (optional)
//       noSupport: true,                             // leave out the closing "Need more help? Support..." line
//   });
//   HoardGuide.buttonHtml()  -> the sidebar button (calls openGuide(), which each page defines),
//                               followed by the Support button (HoardGuide.openSupport() -> support.html)
(function () {
    const STYLE_ID = 'hoard-guide-style';

    function addStyle() {
        if (document.getElementById(STYLE_ID)) return;
        const st = document.createElement('style');
        st.id = STYLE_ID;
        st.textContent = '.guide-body ul { list-style: disc; padding-left: 1.25rem; } .guide-body li { margin: 0.25rem 0; } .guide-body p { margin: 0.4rem 0; }';
        document.head.appendChild(st);
    }

    function esc(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    }

    function section(sec) {
        return `<details class="border-t border-slate-700 py-3">
            <summary class="cursor-pointer font-bold text-amber-300">${esc(sec.title)}</summary>
            <div class="guide-body mt-2 text-sm text-slate-300">${sec.html}</div></details>`;
    }

    function close() {
        const box = document.getElementById('user-guide');
        if (box) box.remove();
    }

    function open(g) {
        close();
        addStyle();
        const box = document.createElement('div');
        box.id = 'user-guide';
        box.className = 'fixed inset-0 z-[100] bg-black/70 flex items-start justify-center p-6 overflow-y-auto';
        box.onclick = (e) => { if (e.target === box) close(); };
        const others = g.others || [];
        box.innerHTML = `
            <div class="relative w-full max-w-3xl bg-slate-900 border border-slate-600 rounded-2xl shadow-2xl p-6 my-8 text-left">
                <button type="button" aria-label="Close" class="guide-close absolute top-4 right-4 w-9 h-9 rounded-full bg-slate-800 hover:bg-slate-700 text-white text-xl leading-none">&times;</button>
                <p class="text-xs uppercase tracking-wide text-slate-400">User guide${g.label ? ' · ' + esc(g.label) : ''}</p>
                <h2 class="text-2xl font-bold text-white mb-1 pr-10">${esc(g.title)}</h2>
                <div class="guide-body text-sm text-slate-300 mb-4">${g.html}</div>
                ${(g.sections || []).map(section).join('')}
                ${others.length ? `<p class="border-t border-slate-700 pt-4 mt-2 text-xs uppercase tracking-wide text-slate-400">Other pages</p>${others.map(section).join('')}` : ''}
                <p class="border-t border-slate-700 pt-4 mt-2 text-sm text-slate-400">${window.HoardPhone && HoardPhone.on()
                    ? 'On a phone, this page\'s sidebar is the <b>Menu</b> button at the bottom of the screen; tap outside the menu to close it. <b>Home</b> goes to your collections, <b>Guide</b> opens this guide, and in a card game <b>Search</b> opens the menu with the search box ready to type in. Where the guide says "click", tap; tables wider than the screen slide sideways.'
                    : 'The <b>«</b> button at the top of the sidebar shrinks it to a thin strip of icons (back, User guide, Support), leaving more room for the page; <b>»</b> opens it again. Hoard remembers your choice for each page. Every page stretches to fill the window, so a wider window shows more at once.'}</p>
                ${g.noSupport ? '' : `<p class="pt-2 text-sm text-slate-400">Need more help? The <b>Support</b> button under User guide opens an <b>FAQ</b>, <b>Patch Notes</b> (what changed in each version) and <b>Request a Mod</b>, where you can ask for changes to Hoard and vote on other people's requests.</p>`}
            </div>`;
        box.querySelector('.guide-close').onclick = close;
        document.body.appendChild(box);
    }

    // The User guide button, with the Support button right below it (Bob's call, 1.9.13).
    function buttonHtml(extraClass) {
        return `<button type="button" onclick="openGuide()" class="${extraClass || 'mt-6'} w-full flex items-center gap-3 px-4 py-3 rounded-lg border border-slate-700/70 text-slate-300 hover:text-white hover:bg-slate-800/60 transition-colors">
            <span class="w-5 h-5 flex items-center justify-center rounded-full border border-current text-xs font-bold">?</span>
            <span class="font-medium">User guide</span></button>` + supportButtonHtml();
    }

    // Support (FAQ, Patch Notes and Request a Mod) lives on support.html; ?from= brings the user back to this page.
    function supportButtonHtml(extraClass) {
        return `<button type="button" onclick="HoardGuide.openSupport()" class="${extraClass || 'mt-2'} w-full flex items-center gap-3 px-4 py-3 rounded-lg border border-slate-700/70 text-slate-300 hover:text-white hover:bg-slate-800/60 transition-colors">
            <span class="w-5 h-5 flex items-center justify-center rounded-full border border-current text-[10px] font-bold">✉</span>
            <span class="font-medium">Support</span></button>`;
    }

    function openSupport(view) {
        let here = '';
        try { here = decodeURIComponent(window.location.pathname.split('/').pop() || ''); } catch { here = ''; }
        const from = here && here !== 'support.html' ? here + window.location.search : '';
        window.location.href = 'support.html' + (from ? '?from=' + encodeURIComponent(from) : '') + (view ? '#' + view : '');
    }

    // Esc closes the guide first; pages' own Esc handlers see nothing while it is open.
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && document.getElementById('user-guide')) { e.stopImmediatePropagation(); close(); }
    }, true);

    window.HoardGuide = { open, close, buttonHtml, supportButtonHtml, openSupport };

    // ---- Collapsible sidebar (Bob's call, 1.9.15) for every page that marks its sidebar <aside data-sidebar>.
    // Card Vault and the home page draw their own; the rest get it here. A « button in the sidebar's top-right
    // corner shrinks it to a thin strip (», back, ?, ✉), and » opens it again. Works for sidebars a page redraws
    // (a MutationObserver re-adds the buttons). The choice is saved per user and per page in collectorAppData:
    // users[id].sidebarsCollapsed = { '<page file>': true } (guest: guest.sidebarsCollapsed).
    // The back arrow in the strip calls window.hoardSidebarBack() when a page defines it, else goes home.
    const SIDEBAR_STYLE_ID = 'hoard-sidebar-style';
    function pageKey() {
        try { return decodeURIComponent(window.location.pathname.split('/').pop() || 'page'); } catch { return 'page'; }
    }
    function sidebarStore() {
        const CS = window.CollectorStore;
        if (!CS) return null;
        const app = CS.loadApp();
        const id = CS.getCurrentUserId(app);
        const rec = id === 'guest' ? (app.guest = app.guest && typeof app.guest === 'object' ? app.guest : {}) : app.users[id];
        return rec ? { app, rec, save: () => CS.saveApp(app) } : null;
    }
    function isCollapsed() {
        const st = sidebarStore();
        return !!(st && st.rec.sidebarsCollapsed && st.rec.sidebarsCollapsed[pageKey()]);
    }
    function applyCollapsed(on) {
        document.documentElement.classList.toggle('hoard-sidebar-collapsed', !!on);
    }
    function setCollapsed(on) {
        const st = sidebarStore();
        if (st) {
            st.rec.sidebarsCollapsed = Object.assign({}, st.rec.sidebarsCollapsed, { [pageKey()]: !!on });
            if (!on) delete st.rec.sidebarsCollapsed[pageKey()];
            try { st.save(); } catch (e) { /* storage full: still collapse for this visit */ }
        }
        applyCollapsed(on);
    }
    function back() {
        if (typeof window.hoardSidebarBack === 'function') window.hoardSidebarBack();
        else window.location.href = 'index (1).html';
    }
    const stripBtn = 'w-8 h-8 flex items-center justify-center rounded-lg text-slate-400 hover:text-white hover:bg-slate-700 cursor-pointer bg-transparent border-0';
    function decorate(aside) {
        if (aside.querySelector(':scope > .hoard-strip')) return;
        aside.classList.add('hoard-sidebar');
        const toggle = document.createElement('button');
        toggle.type = 'button';
        toggle.className = 'hoard-collapse ' + stripBtn;
        toggle.title = 'Shrink the sidebar';
        toggle.setAttribute('aria-label', 'Shrink the sidebar');
        toggle.textContent = '«';
        toggle.onclick = () => setCollapsed(true);
        const strip = document.createElement('div');
        strip.className = 'hoard-strip';
        strip.innerHTML = `<button type="button" title="Open the sidebar" aria-label="Open the sidebar" class="${stripBtn}" data-act="open">»</button>
            <button type="button" title="Back" aria-label="Back" class="${stripBtn}" data-act="back">←</button>
            ${aside.querySelector('#side-search') ? `<button type="button" title="Search" aria-label="Search" class="${stripBtn}" data-act="search"><svg class="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" /></svg></button>` : ''}
            <button type="button" title="User guide" aria-label="User guide" class="${stripBtn} font-bold" data-act="guide">?</button>
            ${pageKey() === 'support.html' ? '' : `<button type="button" title="Support" aria-label="Support" class="${stripBtn}" data-act="support">✉</button>`}`;
        strip.onclick = (e) => {
            const act = e.target.closest('[data-act]')?.dataset.act;
            if (act === 'open') setCollapsed(false);
            else if (act === 'back') back();
            else if (act === 'search' && typeof window.openSideSearch === 'function') window.openSideSearch();
            else if (act === 'guide' && typeof window.openGuide === 'function') window.openGuide();
            else if (act === 'support') openSupport();
        };
        aside.prepend(toggle);
        aside.prepend(strip);
    }
    function addSidebarStyle() {
        if (document.getElementById(SIDEBAR_STYLE_ID)) return;
        const st = document.createElement('style');
        st.id = SIDEBAR_STYLE_ID;
        st.textContent = `
            aside.hoard-sidebar { position: relative; flex-shrink: 0; }
            aside.hoard-sidebar > .hoard-collapse { position: absolute; top: 0.75rem; right: 0.75rem; z-index: 5; }
            aside.hoard-sidebar > .hoard-strip { display: none; }
            html.hoard-sidebar-collapsed:not(.hoard-phone) aside.hoard-sidebar { width: 3.5rem !important; min-width: 3.5rem !important; max-width: 3.5rem !important; padding: 0.75rem 0.5rem !important; }
            html.hoard-sidebar-collapsed:not(.hoard-phone) aside.hoard-sidebar > :not(.hoard-strip) { display: none !important; }
            html.hoard-sidebar-collapsed:not(.hoard-phone) aside.hoard-sidebar > .hoard-strip { display: flex; flex-direction: column; align-items: center; gap: 0.75rem; position: sticky; top: 1.5rem; }`;
        document.head.appendChild(st);
    }
    function initSidebars() {
        addSidebarStyle();
        applyCollapsed(isCollapsed());
        const scan = () => document.querySelectorAll('aside[data-sidebar]').forEach(decorate);
        scan();
        new MutationObserver(scan).observe(document.body, { childList: true, subtree: true });
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initSidebars);
    else initSidebars();
    window.HoardSidebar = { setCollapsed, isCollapsed };
})();

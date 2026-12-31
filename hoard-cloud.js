// Online accounts for Hoard (window.HoardCloud): sign up / sign in with Supabase, upload or
// download a local user's collections (phase 1), and share collections read-only with other
// online accounts by email (phase 2), and Support > Request a Mod (requests, comments, votes). Talks to Supabase's REST endpoints with fetch,
// so there is no library to bundle. Also loads in Node for testing (module.exports).
//
// Supabase project (set up by Bob; tables and row rules from docs/supabase-setup.sql):
//   auth:  /auth/v1/signup, /auth/v1/token?grant_type=password|refresh_token, /auth/v1/logout
//   data:  /rest/v1/collections  (user_id, key, data jsonb, updated_at), one row per collection
//          /rest/v1/shares (owner_id, viewer_id, key), /rest/v1/profiles (id, display_name, email),
//          /rest/v1/rpc/find_user_by_email, /rest/v1/rpc/sign_in_email (docs/supabase-name-sign-in.sql)
// Opening a collection a friend shared stores ONE read-only copy as a stand-in local user,
// users['cloud:<their id>'] = { cloudCopy: true, displayName, email, sharedCollections: {[viewer]: [key]},
// collections: {[key]: data}, fetchedAt }, so the pages' existing ?sharedFrom= view works unchanged.
// Opening another one replaces it; it is never uploaded and never shown as a profile.
// The publishable key is meant to be public; row-level security keeps each account's rows private.
// The secret (service_role) key must never be put in this app or the repo.
//
// The link between a local Hoard user and an online account is saved on the local user as
//   users[id].cloud = { userId, email, accessToken, refreshToken, expiresAt, lastUpload, lastDownload }
// inside the one `collectorAppData` key. Local data is never changed by signing in or out.
//
// Automatic sync (phase 3, 1.9.26): every page loads this file, and a few seconds after a collection is
// saved (CollectorStore fires 'hoard:saved') the changed collections are uploaded. users[id].cloud.sync =
// { [key]: { at: online updated_at, hash: fingerprint of the data both sides had } } remembers the last
// point where this PC and the online copy agreed, so each side's changes can be told apart:
//   only this PC changed -> upload (an update that only goes through if the online row is still `at`);
//   only online changed  -> download, on pages that can show it (see HOARD_SYNC_DOWNLOADS below), so no open
//                           page holds an old copy in memory and saves it back;
//   both changed         -> nothing is overwritten: the collection is listed as a conflict on the Account
//                           page, where Bob picks which copy to keep.
// A backup file of both copies is written before a download replaces anything on this PC, and once a
// day before uploads. Failed syncs (no internet) are retried every minute; nothing is lost meanwhile,
// because a change is spotted by comparing fingerprints, not by remembering that a save happened.
// users[id].cloud.syncStatus = { state: 'ok'|'working'|'offline'|'conflict'|'error', at, message, conflicts }.
(function (root) {
    const CONFIG = {
        url: 'https://dlegenzwqmtpjrqatoea.supabase.co',
        key: 'sb_publishable_yPl0r61w326RlgyWY9Nu8A_zlFd9GrS'
    };

    const COLLECTION_KEYS = ['card-vault', 'lego', 'blokees', 'book-worm', 'boom-sticks', 'storage', 'milwaukee', 'vehicles'];

    class CloudError extends Error {
        constructor(message, code) {
            super(message);
            this.code = code || 'error';
        }
    }

    const OFFLINE_MESSAGE = "Can't reach the online service. Check the internet connection. " +
        'If it still fails, the Supabase project may be asleep (it sleeps after a week unused): ' +
        'sign in at supabase.com and click Restore project.';

    function friendlyAuthMessage(status, body) {
        const raw = String(body?.msg || body?.message || body?.error_description || body?.error || '').toLowerCase();
        const code = String(body?.error_code || body?.code || '');
        if (code === 'invalid_credentials' || raw.includes('invalid login')) return 'That email and password don\'t match an online account.';
        if (code === 'user_already_exists' || code === 'email_exists' || raw.includes('already registered')) return 'There is already an online account with this email. Use Sign in instead.';
        if (code === 'weak_password' || raw.includes('password should')) return 'That password is too short or too simple. Use at least 6 characters.';
        if (code === 'same_password') return 'That is already your online password. Pick a different one.';
        if (code === 'otp_expired') return 'That code is wrong or too old. Check it, or send a new one.';
        if (code === 'email_address_not_authorized') return 'Reset emails aren\'t switched on yet. Ask Bob.';
        if (code === 'email_not_confirmed' || raw.includes('not confirmed')) return 'This account\'s email hasn\'t been confirmed yet. Click the link in the email Supabase sent, then sign in.';
        if (code === 'email_address_invalid' || raw.includes('invalid format') || raw.includes('email address')) return 'That email address isn\'t accepted. Check it for typos.';
        if (code === 'over_request_rate_limit' || code === 'over_email_send_rate_limit' || status === 429) return 'Too many tries in a short time. Wait a minute and try again.';
        if (code === 'signup_disabled') return 'New online accounts are switched off in the Supabase project.';
        return `The online service said: ${body?.msg || body?.message || body?.error_description || `error ${status}`}`;
    }

    async function call(path, { method = 'GET', token = null, body, headers = {}, fetchImpl } = {}) {
        const f = fetchImpl || root.fetch;
        const h = { apikey: CONFIG.key, ...headers };
        if (token) h.Authorization = `Bearer ${token}`;
        if (body !== undefined) h['Content-Type'] = 'application/json';
        let res;
        try {
            res = await f(CONFIG.url + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
        } catch (err) {
            throw new CloudError(OFFLINE_MESSAGE, 'offline');
        }
        const text = await res.text();
        let json = null;
        try { json = text ? JSON.parse(text) : null; } catch { json = null; }
        if (!res.ok) {
            if (res.status >= 500 && path === '/auth/v1/recover') throw new CloudError('The email couldn\'t be sent. Try again in a few minutes; if it keeps failing, tell Bob.', 'email');
            if (res.status >= 500 || res.status === 0) throw new CloudError(OFFLINE_MESSAGE, 'offline');
            if (path.startsWith('/auth/')) {
                const err = new CloudError(friendlyAuthMessage(res.status, json), 'auth');
                err.authCode = json?.error_code || json?.code || null;
                throw err;
            }
            if (res.status === 401) throw new CloudError('Your online sign-in has run out. Sign in to your online account again.', 'expired');
            if (res.status === 403) throw new CloudError(`The online service didn't allow this (${json?.message || 'permission denied'}). The Supabase setup script may need running again.`, 'denied');
            const err = new CloudError(`The online service said: ${json?.message || `error ${res.status}`}`, 'error');
            err.status = res.status;
            err.dbCode = json?.code || null;
            throw err;
        }
        return json;
    }

    // ---- Accounts ----

    function sessionFrom(json) {
        if (!json?.access_token) return null;
        return {
            userId: json.user?.id,
            email: (json.user?.email || '').toLowerCase(),
            displayName: json.user?.user_metadata?.display_name || '',
            accessToken: json.access_token,
            refreshToken: json.refresh_token,
            expiresAt: Date.now() + (Number(json.expires_in) || 3600) * 1000
        };
    }

    async function signUp(email, password, displayName, opts = {}) {
        const json = await call('/auth/v1/signup', {
            method: 'POST', fetchImpl: opts.fetchImpl,
            body: { email: String(email).trim().toLowerCase(), password, data: { display_name: displayName || '' } }
        });
        const session = sessionFrom(json);
        if (!session) {
            throw new CloudError('The account was made, but Supabase wants the email confirmed first. ' +
                'Click the link in the email it sent, then come back and use Sign in. ' +
                '(Turning off "Confirm email" in Supabase skips this step.)', 'confirm');
        }
        return session;
    }

    async function signIn(email, password, opts = {}) {
        const json = await call('/auth/v1/token?grant_type=password', {
            method: 'POST', fetchImpl: opts.fetchImpl,
            body: { email: String(email).trim().toLowerCase(), password }
        });
        return sessionFrom(json);
    }

    // Sign in with an email or a display name. Supabase only knows emails, so a name goes to sign_in_email()
    // (docs/supabase-name-sign-in.sql) first, which gives the email back only when the password is right.
    async function signInAs(identifier, password, opts = {}) {
        const who = String(identifier).trim();
        if (who.includes('@')) return signIn(who, password, opts);
        let answer;
        try {
            answer = await call('/rest/v1/rpc/sign_in_email', {
                method: 'POST', fetchImpl: opts.fetchImpl, body: { login_name: who, login_password: password }
            });
        } catch (err) {
            // The script hasn't been run in Supabase yet.
            if (err.status === 404) throw new CloudError('Signing in with a display name isn\'t switched on yet. Use your email instead.', 'setup');
            throw err;
        }
        if (answer?.email) return signIn(answer.email, password, opts);
        if (answer?.error === 'wait') throw new CloudError('Too many wrong tries for this name. Wait 15 minutes, or sign in with your email.', 'wait');
        if (answer?.error === 'several') throw new CloudError('More than one account has this name and password. Sign in with your email instead.', 'several');
        throw new CloudError('That name and password don\'t match an online account.', 'auth');
    }

    // Changes the online password. Signing in with the current one first proves it's really you; Supabase then signs
    // the account out on its other devices. Saves the fresh sign-in on the local user.
    async function changePassword(localUserId, current, next, opts = {}) {
        const link = getLink(localUserId);
        if (!link?.refreshToken) throw new CloudError('Sign in to your online account first.', 'expired');
        const session = await signIn(link.email, current, opts);
        if (session.userId !== link.userId) throw new CloudError('This is a different online account.', 'error');
        saveLink(localUserId, session);
        if (next !== current) {
            await call('/auth/v1/user', {
                method: 'PUT', token: session.accessToken, fetchImpl: opts.fetchImpl, body: { password: next, current_password: current }
            });
        }
    }

    // Forgot password: emails a code (Supabase > Auth > Emails, sent through Hoard's own Gmail), typed into Hoard with a
    // new password. A code instead of a link, so it works the same in the Windows app and on a phone.
    // Supabase answers the same whether or not the account exists.
    async function sendResetCode(email, opts = {}) {
        await call('/auth/v1/recover', { method: 'POST', fetchImpl: opts.fetchImpl, body: { email: String(email).trim().toLowerCase() } });
    }

    // The code signs you in, once; the session is then used to set the new password.
    async function checkResetCode(email, code, opts = {}) {
        const session = sessionFrom(await call('/auth/v1/verify', {
            method: 'POST', fetchImpl: opts.fetchImpl,
            body: { type: 'recovery', email: String(email).trim().toLowerCase(), token: String(code).replace(/\s/g, '') }
        }));
        if (!session) throw new CloudError('That code is wrong or too old. Send a new one.', 'auth');
        return session;
    }

    async function setNewPassword(session, password, opts = {}) {
        try {
            await call('/auth/v1/user', { method: 'PUT', token: session.accessToken, fetchImpl: opts.fetchImpl, body: { password } });
        } catch (err) {
            if (err.authCode !== 'same_password') throw err; // It already is the password, so there's nothing to change.
        }
    }

    // The display name on the online account: what friends see, and what you can sign in with.
    async function onlineName(localUserId, opts = {}) {
        const { token, uid } = await me(localUserId, opts);
        const rows = await call(`/rest/v1/profiles?select=display_name&id=eq.${encodeURIComponent(uid)}`, { token, fetchImpl: opts.fetchImpl });
        return rows?.[0]?.display_name || '';
    }

    async function setOnlineName(localUserId, name, opts = {}) {
        const { token, uid } = await me(localUserId, opts);
        await call(`/rest/v1/profiles?id=eq.${encodeURIComponent(uid)}`, {
            method: 'PATCH', token, fetchImpl: opts.fetchImpl, body: { display_name: name }, headers: { Prefer: 'return=minimal' }
        });
        await call('/auth/v1/user', { method: 'PUT', token, fetchImpl: opts.fetchImpl, body: { data: { display_name: name } } });
    }

    async function refresh(refreshToken, opts = {}) {
        const json = await call('/auth/v1/token?grant_type=refresh_token', {
            method: 'POST', fetchImpl: opts.fetchImpl, body: { refresh_token: refreshToken }
        });
        return sessionFrom(json);
    }

    async function signOut(accessToken, opts = {}) {
        try {
            await call('/auth/v1/logout', { method: 'POST', token: accessToken, fetchImpl: opts.fetchImpl });
        } catch {
            // Signing out on this PC works even when the service can't be reached.
        }
    }

    // ---- The link saved on the local user (inside collectorAppData) ----

    function store() {
        return root.CollectorStore;
    }

    function getLink(localUserId) {
        const user = store().loadApp().users[localUserId];
        return user && user.cloud && user.cloud.userId ? { ...user.cloud } : null;
    }

    function saveLink(localUserId, patch) {
        const app = store().loadApp();
        const user = app.users[localUserId];
        if (!user) throw new CloudError('This local user no longer exists.', 'error');
        user.cloud = patch === null ? undefined : { ...(user.cloud || {}), ...patch };
        if (patch === null) delete user.cloud;
        store().saveApp(app);
        return user.cloud || null;
    }

    // A fresh access token for the linked account, renewing it when it is about to run out.
    async function accessToken(localUserId, opts = {}) {
        const link = getLink(localUserId);
        if (!link?.refreshToken) throw new CloudError('Sign in to your online account first.', 'expired');
        if (link.accessToken && link.expiresAt - Date.now() > 60 * 1000) return link.accessToken;
        let session;
        try {
            session = await refresh(link.refreshToken, opts);
        } catch (err) {
            if (err.code === 'auth') {
                saveLink(localUserId, { accessToken: null, refreshToken: null });
                throw new CloudError('Your online sign-in has run out. Sign in to your online account again.', 'expired');
            }
            throw err;
        }
        saveLink(localUserId, session);
        return session.accessToken;
    }

    // ---- Collections online ----

    async function listOnline(localUserId, opts = {}) {
        const token = await accessToken(localUserId, opts);
        const link = getLink(localUserId);
        const rows = await call(`/rest/v1/collections?select=key,data,updated_at&user_id=eq.${encodeURIComponent(link.userId)}`, { token, fetchImpl: opts.fetchImpl });
        const out = {};
        (rows || []).forEach(r => { if (COLLECTION_KEYS.includes(r.key)) out[r.key] = { data: r.data, updatedAt: r.updated_at }; });
        return out;
    }

    // Same content, whatever the key order (the database stores objects with its own key order).
    function stableStringify(value) {
        if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
        if (value && typeof value === 'object') {
            return `{${Object.keys(value).sort().filter(k => value[k] !== undefined).map(k => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
        }
        return JSON.stringify(value === undefined ? null : value);
    }

    function sameData(a, b) {
        return stableStringify(JSON.parse(JSON.stringify(a ?? null))) === stableStringify(b ?? null);
    }

    // Uploads every collection the local user has, then reads them back and checks they match.
    async function uploadAll(localUserId, collections, opts = {}) {
        const keys = COLLECTION_KEYS.filter(k => collections && collections[k] !== undefined);
        if (!keys.length) throw new CloudError('There is nothing on this PC to upload yet.', 'empty');
        const token = await accessToken(localUserId, opts);
        const link = getLink(localUserId);
        const rows = keys.map(key => ({ user_id: link.userId, key, data: collections[key] }));
        await call('/rest/v1/collections?on_conflict=user_id,key', {
            method: 'POST', token, body: rows, fetchImpl: opts.fetchImpl,
            headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }
        });
        const online = await listOnline(localUserId, opts);
        const mismatched = keys.filter(k => !online[k] || !sameData(collections[k], online[k].data));
        if (mismatched.length) {
            throw new CloudError(`The upload didn't check out for ${mismatched.map(label).join(', ')}. Nothing on this PC was changed; try again.`, 'verify');
        }
        saveLink(localUserId, { lastUpload: new Date().toISOString() });
        return { keys, online };
    }

    // ---- Plain-language counts, for the side-by-side summary ----

    function label(key) {
        return store()?.COLLECTIONS?.[key]?.label || key;
    }

    function plural(n, one, many) {
        return `${Number(n).toLocaleString()} ${n === 1 ? one : many}`;
    }

    function describe(key, data) {
        if (!data || typeof data !== 'object') return 'nothing';
        const obj = v => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
        const arr = v => (Array.isArray(v) ? v : []);
        switch (key) {
            case 'card-vault': {
                let cards = 0, copies = 0;
                Object.values(obj(data.counts)).forEach(c => {
                    const n = (Number(c?.standard) || 0) + (Number(c?.foil) || 0);
                    if (n > 0) { cards += 1; copies += n; }
                });
                const decks = arr(data.mtgDecks).length;
                return `${plural(cards, 'card', 'cards')} (${plural(copies, 'copy', 'copies')})${decks ? `, ${plural(decks, 'deck', 'decks')}` : ''}`;
            }
            case 'lego': {
                const sets = Object.values(obj(data.collection)).filter(s => (Number(s?.quantity) || 0) > 0 || s?.built || s?.boxed).length;
                const wish = Object.keys(obj(data.wishlist)).length;
                return `${plural(sets, 'set', 'sets')}${wish ? `, ${wish.toLocaleString()} on wish list` : ''}`;
            }
            case 'blokees': {
                const figs = Object.values(obj(data.collection)).filter(n => (Number(n) || 0) > 0).length;
                return plural(figs, 'figure', 'figures');
            }
            case 'book-worm': {
                const comics = arr(data.books).filter(b => b && b.kind === 'comic').length;
                const books = arr(data.books).length - comics;
                const wish = arr(data.wishlist).length;
                return `${plural(books, 'book', 'books')}${comics ? `, ${plural(comics, 'comic issue', 'comic issues')}` : ''}${wish ? `, ${wish.toLocaleString()} on wish list` : ''}`;
            }
            case 'boom-sticks':
                return plural(arr(data.records).length, 'item', 'items');
            case 'storage':
                return plural(arr(data.containers).length, 'container', 'containers');
            case 'milwaukee': {
                const wish = Object.keys(obj(data.wishlist)).length;
                return `${plural(Object.values(obj(data.owned)).reduce((n, l) => n + arr(l).length, 0), 'tool', 'tools')}${wish ? `, ${wish.toLocaleString()} on wish list` : ''}`;
            }
            case 'vehicles': {
                const vs = arr(data.vehicles);
                const recs = vs.reduce((n, v) => n + arr(v && v.maintenance).length, 0);
                return `${plural(vs.length, 'vehicle', 'vehicles')}${recs ? `, ${recs.toLocaleString()} maintenance records` : ''}`;
            }
            default:
                return 'saved';
        }
    }

    function isEmpty(key, data) {
        return /^0 /.test(describe(key, data)) || describe(key, data) === 'nothing';
    }

    // ---- Backup file before anything is uploaded or replaced ----
    // Desktop app: Documents\Hoard Backups\<name>.json (through desktop/preload.js).
    // Browser: the same file is downloaded.
    async function saveBackup(reason, payload) {
        const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
        const fileName = `hoard-backup-${stamp}-${reason}.json`;
        const text = JSON.stringify({ savedAt: new Date().toISOString(), reason, ...payload }, null, 1);
        if (root.hoardDesktop?.saveBackup) {
            const where = await root.hoardDesktop.saveBackup(fileName, text);
            if (!where) throw new CloudError('Could not write the backup file, so nothing was changed.', 'backup');
            return where;
        }
        const blob = new Blob([text], { type: 'application/json' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = fileName;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 10000);
        return `your Downloads folder (${fileName})`;
    }


    // ---- Sharing (phase 2) ----

    async function me(localUserId, opts) {
        const token = await accessToken(localUserId, opts);
        return { token, uid: getLink(localUserId).userId };
    }

    async function profiles(ids, token, opts = {}) {
        const list = [...new Set(ids)].filter(Boolean);
        if (!list.length) return {};
        const rows = await call(`/rest/v1/profiles?select=id,display_name,email&id=in.(${list.map(encodeURIComponent).join(',')})`, { token, fetchImpl: opts.fetchImpl });
        return Object.fromEntries((rows || []).map(r => [r.id, { name: r.display_name || r.email || 'Someone', email: r.email || '' }]));
    }

    async function findUser(localUserId, email, opts = {}) {
        const { token, uid } = await me(localUserId, opts);
        const rows = await call('/rest/v1/rpc/find_user_by_email', { method: 'POST', token, body: { lookup_email: String(email).trim().toLowerCase() }, fetchImpl: opts.fetchImpl });
        const found = Array.isArray(rows) ? rows[0] : rows;
        if (!found?.id) throw new CloudError(`Nobody has an online Hoard account with ${String(email).trim()} yet. Ask them to make one (home page, Account, Online account), then try again.`, 'notfound');
        if (found.id === uid) throw new CloudError("That's your own email.", 'self');
        return { id: found.id, name: found.display_name || String(email).trim() };
    }

    // [{ viewerId, name, email, keys: [] }] for everyone I share with.
    async function listMyShares(localUserId, opts = {}) {
        const { token, uid } = await me(localUserId, opts);
        const rows = await call(`/rest/v1/shares?select=viewer_id,key&owner_id=eq.${encodeURIComponent(uid)}`, { token, fetchImpl: opts.fetchImpl });
        const byViewer = {};
        (rows || []).forEach(r => { (byViewer[r.viewer_id] = byViewer[r.viewer_id] || []).push(r.key); });
        const names = await profiles(Object.keys(byViewer), token, opts);
        return Object.entries(byViewer).map(([viewerId, keys]) => ({ viewerId, name: names[viewerId]?.name || 'Someone', email: names[viewerId]?.email || '', keys: COLLECTION_KEYS.filter(k => keys.includes(k)) }));
    }

    // Replaces what one person can see of mine with exactly `keys` (empty = stop sharing with them).
    async function setShares(localUserId, viewerId, keys, opts = {}) {
        const { token, uid } = await me(localUserId, opts);
        const wanted = COLLECTION_KEYS.filter(k => keys.includes(k));
        const q = `owner_id=eq.${encodeURIComponent(uid)}&viewer_id=eq.${encodeURIComponent(viewerId)}`;
        const drop = COLLECTION_KEYS.filter(k => !wanted.includes(k));
        if (drop.length) {
            await call(`/rest/v1/shares?${q}&key=in.(${drop.join(',')})`, { method: 'DELETE', token, fetchImpl: opts.fetchImpl, headers: { Prefer: 'return=minimal' } });
        }
        if (wanted.length) {
            await call('/rest/v1/shares?on_conflict=owner_id,viewer_id,key', {
                method: 'POST', token, fetchImpl: opts.fetchImpl, body: wanted.map(key => ({ owner_id: uid, viewer_id: viewerId, key })),
                headers: { Prefer: 'resolution=ignore-duplicates,return=minimal' }
            });
        }
        return wanted;
    }

    // [{ ownerId, name, email, keys: [{ key, updatedAt }] }] for everyone sharing with me.
    async function listSharedWithMe(localUserId, opts = {}) {
        const { token, uid } = await me(localUserId, opts);
        const rows = await call(`/rest/v1/shares?select=owner_id,key&viewer_id=eq.${encodeURIComponent(uid)}`, { token, fetchImpl: opts.fetchImpl });
        const byOwner = {};
        (rows || []).forEach(r => { (byOwner[r.owner_id] = byOwner[r.owner_id] || []).push(r.key); });
        const owners = Object.keys(byOwner);
        if (!owners.length) return [];
        const names = await profiles(owners, token, opts);
        const saved = await call(`/rest/v1/collections?select=user_id,key,updated_at&user_id=in.(${owners.map(encodeURIComponent).join(',')})`, { token, fetchImpl: opts.fetchImpl });
        const when = {};
        (saved || []).forEach(r => { when[`${r.user_id}|${r.key}`] = r.updated_at; });
        return owners.map(ownerId => ({
            ownerId, name: names[ownerId]?.name || 'Someone', email: names[ownerId]?.email || '',
            keys: COLLECTION_KEYS.filter(k => byOwner[ownerId].includes(k)).map(key => ({ key, updatedAt: when[`${ownerId}|${key}`] || null }))
        }));
    }

    // Downloads one shared collection and keeps it as the single read-only stand-in user.
    // Returns the id to open the page with (?sharedFrom=<id>).
    async function openShared(localUserId, ownerId, ownerName, key, opts = {}) {
        const { token } = await me(localUserId, opts);
        const rows = await call(`/rest/v1/collections?select=data,updated_at&user_id=eq.${encodeURIComponent(ownerId)}&key=eq.${encodeURIComponent(key)}`, { token, fetchImpl: opts.fetchImpl });
        const row = rows && rows[0];
        if (!row) throw new CloudError(`${ownerName} hasn't uploaded their ${label(key)} yet, or stopped sharing it.`, 'missing');
        const id = `cloud:${ownerId}`;
        const app = store().loadApp();
        Object.keys(app.users).forEach(k => { if (app.users[k]?.cloudCopy) delete app.users[k]; });
        app.users[id] = {
            cloudCopy: true, displayName: ownerName, email: '', password: null,
            sharedCollections: { [localUserId]: [key] },
            collections: { [key]: row.data }, savedAt: row.updated_at, fetchedAt: new Date().toISOString()
        };
        try {
            store().saveApp(app);
        } catch (err) {
            throw new CloudError("There isn't enough room on this PC to open that shared collection.", 'full');
        }
        return id;
    }

    function isCloudCopy(user) {
        return !!(user && user.cloudCopy);
    }

    // ---- Support > Request a Mod (tables from docs/supabase-mod-requests.sql) ----
    // Every signed-in account reads every request; the database fills in names and owner flags,
    // and only an app owner (app_owners table) can change a request's status.

    const MOD_STATUSES = ['open', 'accepted', 'rejected', 'done'];

    function modTablesMissing(err) {
        const msg = String(err?.message || '');
        if (/mod_requests|mod_comments|mod_votes|is_hoard_owner|schema cache|does not exist/i.test(msg)) {
            return new CloudError('Request a Mod isn\'t set up online yet. Bob needs to run docs/supabase-mod-requests.sql in Supabase once.', 'setup');
        }
        return err;
    }

    async function modCall(path, opts) {
        try {
            return await call(path, opts);
        } catch (err) {
            throw modTablesMissing(err);
        }
    }

    async function isAppOwner(localUserId, opts = {}) {
        const { token, uid } = await me(localUserId, opts);
        const res = await modCall('/rest/v1/rpc/is_hoard_owner', { method: 'POST', token, body: { uid }, fetchImpl: opts.fetchImpl });
        return res === true;
    }

    // Requests with their score, my vote and comment count:
    // [{ id, title, body, section, status, statusBy, statusAt, authorId, authorName, mine, createdAt, updatedAt, up, down, score, myVote, comments }]
    async function listModRequests(localUserId, opts = {}) {
        const { token, uid } = await me(localUserId, opts);
        const f = opts.fetchImpl;
        const [rows, votes, comments] = await Promise.all([
            modCall('/rest/v1/mod_requests?select=*&order=created_at.desc&limit=1000', { token, fetchImpl: f }),
            modCall('/rest/v1/mod_votes?select=request_id,user_id,vote&limit=50000', { token, fetchImpl: f }),
            modCall('/rest/v1/mod_comments?select=request_id&limit=50000', { token, fetchImpl: f })
        ]);
        const tally = {};
        (votes || []).forEach(v => {
            const t = tally[v.request_id] || (tally[v.request_id] = { up: 0, down: 0, mine: 0 });
            if (v.vote > 0) t.up += 1; else t.down += 1;
            if (v.user_id === uid) t.mine = v.vote;
        });
        const talk = {};
        (comments || []).forEach(c => { talk[c.request_id] = (talk[c.request_id] || 0) + 1; });
        return (rows || []).map(r => {
            const t = tally[r.id] || { up: 0, down: 0, mine: 0 };
            return {
                id: r.id, title: r.title, body: r.body || '', section: r.section || 'other',
                status: r.status, statusBy: r.status_by || '', statusAt: r.status_at || null,
                authorId: r.author_id, authorName: r.author_name || 'Someone', mine: r.author_id === uid,
                createdAt: r.created_at, updatedAt: r.updated_at,
                up: t.up, down: t.down, score: t.up - t.down, myVote: t.mine, comments: talk[r.id] || 0
            };
        });
    }

    async function createModRequest(localUserId, { title, body, section }, opts = {}) {
        const t = String(title || '').trim();
        if (!t) throw new CloudError('Give the request a short title.', 'input');
        const { token } = await me(localUserId, opts);
        const rows = await modCall('/rest/v1/mod_requests', {
            method: 'POST', token, fetchImpl: opts.fetchImpl, headers: { Prefer: 'return=representation' },
            body: { title: t.slice(0, 200), body: String(body || '').trim().slice(0, 5000), section: section || 'other' }
        });
        return rows && rows[0];
    }

    async function editModRequest(localUserId, id, { title, body, section }, opts = {}) {
        const t = String(title || '').trim();
        if (!t) throw new CloudError('Give the request a short title.', 'input');
        const { token } = await me(localUserId, opts);
        await modCall(`/rest/v1/mod_requests?id=eq.${Number(id)}`, {
            method: 'PATCH', token, fetchImpl: opts.fetchImpl, headers: { Prefer: 'return=minimal' },
            body: { title: t.slice(0, 200), body: String(body || '').trim().slice(0, 5000), section: section || 'other' }
        });
    }

    async function deleteModRequest(localUserId, id, opts = {}) {
        const { token } = await me(localUserId, opts);
        await modCall(`/rest/v1/mod_requests?id=eq.${Number(id)}`, { method: 'DELETE', token, fetchImpl: opts.fetchImpl, headers: { Prefer: 'return=minimal' } });
    }

    // Owner only (the database ignores it for anyone else, so it is read back to check).
    async function setModStatus(localUserId, id, status, opts = {}) {
        if (!MOD_STATUSES.includes(status)) throw new CloudError('Unknown status.', 'input');
        const { token } = await me(localUserId, opts);
        const rows = await modCall(`/rest/v1/mod_requests?id=eq.${Number(id)}`, {
            method: 'PATCH', token, fetchImpl: opts.fetchImpl, headers: { Prefer: 'return=representation' }, body: { status }
        });
        const row = rows && rows[0];
        if (!row || row.status !== status) throw new CloudError('Only the app owner can accept or reject requests.', 'denied');
        return row;
    }

    // vote: 1 (up), -1 (down) or 0 (take my vote back).
    async function voteModRequest(localUserId, id, vote, opts = {}) {
        const { token, uid } = await me(localUserId, opts);
        const rid = Number(id);
        if (!vote) {
            await modCall(`/rest/v1/mod_votes?request_id=eq.${rid}&user_id=eq.${encodeURIComponent(uid)}`, { method: 'DELETE', token, fetchImpl: opts.fetchImpl, headers: { Prefer: 'return=minimal' } });
            return 0;
        }
        await modCall('/rest/v1/mod_votes?on_conflict=request_id,user_id', {
            method: 'POST', token, fetchImpl: opts.fetchImpl, headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
            body: { request_id: rid, user_id: uid, vote: vote > 0 ? 1 : -1 }
        });
        return vote > 0 ? 1 : -1;
    }

    // [{ id, body, kind, isOwner, authorName, mine, createdAt }], oldest first.
    async function listModComments(localUserId, requestId, opts = {}) {
        const { token, uid } = await me(localUserId, opts);
        const rows = await modCall(`/rest/v1/mod_comments?select=*&request_id=eq.${Number(requestId)}&order=created_at.asc`, { token, fetchImpl: opts.fetchImpl });
        return (rows || []).map(c => ({ id: c.id, body: c.body, kind: c.kind, isOwner: !!c.is_owner, authorName: c.author_name || 'Someone', mine: c.author_id === uid, createdAt: c.created_at }));
    }

    async function addModComment(localUserId, requestId, body, kind, opts = {}) {
        const text = String(body || '').trim();
        if (!text) throw new CloudError('Type a comment first.', 'input');
        const { token } = await me(localUserId, opts);
        await modCall('/rest/v1/mod_comments', {
            method: 'POST', token, fetchImpl: opts.fetchImpl, headers: { Prefer: 'return=minimal' },
            body: { request_id: Number(requestId), body: text.slice(0, 3000), kind: kind === 'question' ? 'question' : 'comment' }
        });
    }

    async function deleteModComment(localUserId, commentId, opts = {}) {
        const { token } = await me(localUserId, opts);
        await modCall(`/rest/v1/mod_comments?id=eq.${Number(commentId)}`, { method: 'DELETE', token, fetchImpl: opts.fetchImpl, headers: { Prefer: 'return=minimal' } });
    }

    // ---- Automatic sync (phase 3) ----

    // FNV-1a over the key-order-independent JSON: a short fingerprint of a collection's content.
    function fingerprint(data) {
        const text = stableStringify(JSON.parse(JSON.stringify(data ?? null)));
        let h = 0x811c9dc5;
        for (let i = 0; i < text.length; i++) {
            h ^= text.charCodeAt(i);
            h = Math.imul(h, 0x01000193);
        }
        return `${text.length.toString(36)}-${(h >>> 0).toString(36)}`;
    }

    function localCollections(localUserId) {
        const user = store().loadApp().users[localUserId];
        return (user && user.collections && typeof user.collections === 'object') ? user.collections : {};
    }

    // Records that this PC and the online copy agree for these collections (after a manual upload or
    // download, or a sign-in that brought collections down). `online` is listOnline's result.
    function markSynced(localUserId, online) {
        const link = getLink(localUserId);
        if (!link) return;
        const local = localCollections(localUserId);
        const sync = { ...(link.sync || {}) };
        Object.entries(online || {}).forEach(([key, row]) => {
            if (row && local[key] !== undefined && sameData(local[key], row.data)) sync[key] = { at: row.updatedAt, hash: fingerprint(local[key]) };
        });
        const status = link.syncStatus || {};
        const conflicts = (status.conflicts || []).filter(k => !(sync[k] && online?.[k]));
        saveLink(localUserId, { sync, syncStatus: { ...status, conflicts, state: conflicts.length ? 'conflict' : status.state === 'conflict' ? 'ok' : status.state } });
    }

    function setStatus(localUserId, patch) {
        const link = getLink(localUserId);
        if (!link) return null;
        const syncStatus = { ...(link.syncStatus || {}), ...patch, at: new Date().toISOString() };
        saveLink(localUserId, { syncStatus });
        return syncStatus;
    }

    function syncStatus(localUserId) {
        const link = getLink(localUserId);
        if (!link || !link.refreshToken) return null;
        return link.syncStatus || { state: 'unknown', conflicts: [] };
    }

    // Collections changed on this PC since they last matched the online copy (no network needed).
    function pendingKeys(localUserId) {
        const link = getLink(localUserId);
        if (!link || !link.refreshToken) return [];
        const local = localCollections(localUserId);
        return COLLECTION_KEYS.filter(k => local[k] !== undefined && (!link.sync?.[k] || link.sync[k].hash !== fingerprint(local[k])));
    }

    async function fetchRows(localUserId, keys, opts) {
        if (!keys.length) return {};
        const token = await accessToken(localUserId, opts);
        const link = getLink(localUserId);
        const rows = await call(`/rest/v1/collections?select=key,data,updated_at&user_id=eq.${encodeURIComponent(link.userId)}&key=in.(${keys.map(encodeURIComponent).join(',')})`, { token, fetchImpl: opts.fetchImpl });
        const out = {};
        (rows || []).forEach(r => { out[r.key] = { data: r.data, updatedAt: r.updated_at }; });
        return out;
    }

    // Uploads one collection only if the online copy hasn't changed since `expectedAt` (null = there
    // should be no online row yet). Returns the new row, or null if someone else changed it first.
    async function guardedUpload(localUserId, key, data, expectedAt, opts) {
        const token = await accessToken(localUserId, opts);
        const link = getLink(localUserId);
        const uid = encodeURIComponent(link.userId);
        let rows;
        if (expectedAt) {
            rows = await call(`/rest/v1/collections?user_id=eq.${uid}&key=eq.${encodeURIComponent(key)}&updated_at=eq.${encodeURIComponent(expectedAt)}&select=key,data,updated_at`, {
                method: 'PATCH', token, body: { data }, fetchImpl: opts.fetchImpl, headers: { Prefer: 'return=representation' }
            });
        } else {
            try {
                rows = await call('/rest/v1/collections?select=key,data,updated_at', {
                    method: 'POST', token, body: [{ user_id: link.userId, key, data }], fetchImpl: opts.fetchImpl, headers: { Prefer: 'return=representation' }
                });
            } catch (err) {
                if (err.status === 409 || err.dbCode === '23505') return null;
                throw err;
            }
        }
        const row = (rows || [])[0];
        if (!row) return null;
        if (!sameData(data, row.data)) throw new CloudError(`The upload of ${label(key)} didn't check out. It will be tried again.`, 'verify');
        return { data: row.data, updatedAt: row.updated_at };
    }

    // One sync pass for a local user. opts.downloads: also bring down collections changed online (true = all,
    // or a list of keys). opts.ready(): asked right before the page's data would change; false = not now, the
    // download waits for a later pass. opts.auto: a pass the timer started (told to 'hoard:synced' listeners).
    // Returns the new syncStatus.
    async function syncNow(localUserId, opts = {}) {
        const user = store().loadApp().users[localUserId];
        const link = getLink(localUserId);
        if (!user || user.cloudCopy || !link || !link.refreshToken) return null;
        setStatus(localUserId, { state: 'working' });
        try {
            const token = await accessToken(localUserId, opts);
            const list = await call(`/rest/v1/collections?select=key,updated_at&user_id=eq.${encodeURIComponent(link.userId)}`, { token, fetchImpl: opts.fetchImpl });
            const onlineAt = {};
            (list || []).forEach(r => { if (COLLECTION_KEYS.includes(r.key)) onlineAt[r.key] = r.updated_at; });
            const local = localCollections(localUserId);
            const base = { ...(getLink(localUserId).sync || {}) };
            const lastManual = Math.max(Date.parse(link.lastUpload || 0) || 0, Date.parse(link.lastDownload || 0) || 0);

            const uploads = [], downloads = [], check = [];
            COLLECTION_KEYS.forEach(key => {
                const hasLocal = local[key] !== undefined, at = onlineAt[key];
                const b = base[key];
                if (!hasLocal && !at) return;
                if (!b) { check.push(key); return; }
                const localChanged = hasLocal && b.hash !== fingerprint(local[key]);
                const onlineChanged = !!at && at !== b.at;
                if (localChanged && !onlineChanged) uploads.push(key);
                else if (onlineChanged && !localChanged) downloads.push(key);
                else if (localChanged && onlineChanged) check.push(key);
                else if (!at && hasLocal) uploads.push(key);
            });

            // Never matched before, or both sides changed: look at the content.
            const conflicts = [];
            const fetched = await fetchRows(localUserId, check.filter(k => onlineAt[k]), opts);
            check.forEach(key => {
                const l = local[key], o = fetched[key];
                if (!o) { uploads.push(key); return; }
                if (l === undefined) { downloads.push(key); return; }
                if (sameData(l, o.data)) { base[key] = { at: o.updatedAt, hash: fingerprint(l) }; return; }
                // First automatic sync: an online copy that is no newer than this PC's last manual
                // upload or download hasn't been changed elsewhere, so this PC's changes win.
                if (!base[key] && lastManual && Date.parse(o.updatedAt) <= lastManual + 60 * 1000) {
                    base[key] = { at: o.updatedAt, hash: '' };
                    uploads.push(key);
                    return;
                }
                conflicts.push(key);
            });
            saveLink(localUserId, { sync: base });

            const ready = () => !opts.ready || opts.ready();
            const allowed = opts.downloads === true ? downloads : downloads.filter(k => (opts.downloads || []).includes(k));
            const canDownload = ready() ? allowed : [];
            if (uploads.length || canDownload.length) {
                const today = new Date().toISOString().slice(0, 10);
                // The first backup of the day holds everything; after that, just what is about to be replaced.
                const daily = getLink(localUserId).lastAutoBackup !== today;
                if (canDownload.length || daily) {
                    const online = await fetchRows(localUserId, daily ? Object.keys(onlineAt) : canDownload, opts);
                    const here = localCollections(localUserId);
                    await saveBackup(canDownload.length ? 'before-auto-download' : 'auto-sync', {
                        user: { displayName: user.displayName, email: user.email },
                        thisPc: daily ? here : Object.fromEntries(canDownload.map(k => [k, here[k]])),
                        online: Object.fromEntries(Object.entries(online).map(([k, v]) => [k, v.data]))
                    });
                    saveLink(localUserId, { lastAutoBackup: today });
                    canDownload.forEach(k => { if (online[k]) fetched[k] = online[k]; });
                }
            }

            const uploaded = [];
            for (const key of uploads) {
                const data = localCollections(localUserId)[key];
                const row = await guardedUpload(localUserId, key, data, onlineAt[key] ? base[key]?.at || null : null, opts);
                if (!row) { conflicts.push(key); continue; }
                base[key] = { at: row.updatedAt, hash: fingerprint(data) };
                saveLink(localUserId, { sync: base, lastUpload: new Date().toISOString() });
                uploaded.push(key);
            }

            const downloaded = [];
            if (canDownload.length) {
                const rows = { ...fetchRowsCache(fetched, canDownload) };
                const missing = canDownload.filter(k => !rows[k]);
                Object.assign(rows, await fetchRows(localUserId, missing, opts));
                const app = store().loadApp();
                const u = app.users[localUserId];
                if (!u.collections || typeof u.collections !== 'object') u.collections = {};
                // From here to the 'hoard:synced' event nothing waits, so the page shows the new data before anyone can type.
                if (ready()) canDownload.forEach(key => {
                    const row = rows[key];
                    if (!row) return;
                    // Changed on this PC while we were downloading: leave it for the next pass.
                    if (u.collections[key] !== undefined && base[key] && fingerprint(u.collections[key]) !== base[key].hash) return;
                    u.collections[key] = row.data;
                    base[key] = { at: row.updatedAt, hash: fingerprint(row.data) };
                    downloaded.push(key);
                });
                if (downloaded.length) {
                    u.cloud = { ...(u.cloud || {}), sync: base, lastDownload: new Date().toISOString() };
                    store().saveApp(app);
                }
            }

            const waiting = downloads.filter(k => !downloaded.includes(k));
            const state = conflicts.length ? 'conflict' : 'ok';
            const status = setStatus(localUserId, { state, message: '', conflicts, waiting, lastSync: new Date().toISOString(), uploaded, downloaded });
            if (root.dispatchEvent && typeof CustomEvent !== 'undefined') root.dispatchEvent(new CustomEvent('hoard:synced', { detail: { userId: localUserId, auto: !!opts.auto, uploaded, downloaded, conflicts } }));
            return status;
        } catch (err) {
            const state = err.code === 'offline' ? 'offline' : err.code === 'expired' ? 'expired' : 'error';
            const status = setStatus(localUserId, { state, message: err.message || String(err) });
            if (root.dispatchEvent && typeof CustomEvent !== 'undefined') root.dispatchEvent(new CustomEvent('hoard:synced', { detail: { userId: localUserId, auto: !!opts.auto, error: err } }));
            return status;
        }
    }

    function fetchRowsCache(fetched, keys) {
        return Object.fromEntries(keys.filter(k => fetched[k]).map(k => [k, fetched[k]]));
    }

    // Keep one collection's copy from this PC or from online, for a collection changed on both sides.
    async function resolveConflict(localUserId, key, keep, opts = {}) {
        const user = store().loadApp().users[localUserId];
        const online = (await fetchRows(localUserId, [key], opts))[key] || null;
        await saveBackup(`before-keeping-${keep === 'online' ? 'online' : 'this-pc'}-${key}`, {
            user: { displayName: user.displayName, email: user.email },
            thisPc: { [key]: localCollections(localUserId)[key] },
            online: online ? { [key]: online.data } : {}
        });
        const sync = { ...(getLink(localUserId).sync || {}) };
        if (keep === 'online') {
            if (!online) throw new CloudError(`There is no online copy of ${label(key)}.`, 'empty');
            const app = store().loadApp();
            const u = app.users[localUserId];
            if (!u.collections || typeof u.collections !== 'object') u.collections = {};
            u.collections[key] = online.data;
            sync[key] = { at: online.updatedAt, hash: fingerprint(online.data) };
            u.cloud = { ...(u.cloud || {}), sync, lastDownload: new Date().toISOString() };
            store().saveApp(app);
        } else {
            const data = localCollections(localUserId)[key];
            const row = await guardedUpload(localUserId, key, data, online ? online.updatedAt : null, opts);
            if (!row) throw new CloudError(`${label(key)} changed online again just now. Try once more.`, 'conflict');
            sync[key] = { at: row.updatedAt, hash: fingerprint(data) };
            saveLink(localUserId, { sync, lastUpload: new Date().toISOString() });
        }
        const status = getLink(localUserId).syncStatus || {};
        const conflicts = (status.conflicts || []).filter(k => k !== key);
        setStatus(localUserId, { conflicts, state: conflicts.length ? 'conflict' : 'ok' });
    }

    // Runs sync on its own: a few seconds after the page opens and after each save, when you come back to Hoard
    // from something else, when the internet comes back, and regularly in between. Started below on every page
    // that loads this file. A page that can show changes made on another device sets window.HOARD_SYNC_DOWNLOADS:
    // true (home page: everything) or { keys, ready } (its own collection, when ready() says nothing is half typed;
    // it must redraw on 'hoard:synced'). While such a page is on screen it checks every minute (Bob's call, 1.9.74).
    const MINUTE = 60 * 1000;
    const auto = { timer: null, running: false, again: false, started: false, lastRun: 0 };

    function nextDelay(status) {
        if (status && ['offline', 'error'].includes(status.state)) return MINUTE;
        // A conflict is compared in full on every pass, and waits for the user anyway.
        if (status && status.state === 'conflict') return 5 * MINUTE;
        return root.HOARD_SYNC_DOWNLOADS && !root.document.hidden ? MINUTE : 5 * MINUTE;
    }

    function cameBack() {
        if (!root.document.hidden && Date.now() - auto.lastRun > 15 * 1000) scheduleSync(500);
    }

    function currentUserId() {
        try { return store()?.getCurrentUserId(); } catch { return null; }
    }

    function scheduleSync(delay) {
        if (auto.timer) clearTimeout(auto.timer);
        auto.timer = setTimeout(runAuto, delay);
    }

    async function runAuto() {
        auto.timer = null;
        if (auto.running) { auto.again = true; return; }
        const id = currentUserId();
        if (!id || id === 'guest' || !getLink(id)?.refreshToken || !autoSyncOn(id)) { scheduleSync(5 * 60 * 1000); return; }
        auto.running = true;
        auto.lastRun = Date.now();
        const page = root.HOARD_SYNC_DOWNLOADS;
        let status = null;
        try {
            status = await syncNow(id, { auto: true, downloads: page && page.keys ? page.keys : !!page, ready: page && page.ready });
        } finally {
            auto.running = false;
        }
        if (auto.again) { auto.again = false; scheduleSync(1000); return; }
        scheduleSync(nextDelay(status));
    }

    // Bob's call (1.9.26): automatic sync can be switched off on the Account page; it is on unless
    // users[id].cloud.autoSync is false. Sync now still works by hand while it's off.
    function autoSyncOn(localUserId) {
        return getLink(localUserId)?.autoSync !== false;
    }

    function setAutoSync(localUserId, on) {
        saveLink(localUserId, { autoSync: !!on });
        if (on) scheduleSync(1000);
    }

    function startAutoSync() {
        if (auto.started || !root.document || !root.addEventListener) return;
        auto.started = true;
        root.addEventListener('hoard:saved', () => scheduleSync(4000));
        root.addEventListener('online', () => scheduleSync(2000));
        root.addEventListener('focus', cameBack);
        root.document.addEventListener('visibilitychange', cameBack);
        scheduleSync(2500);
    }

    if (typeof window !== 'undefined' && root === window && root.document) startAutoSync();

    const api = {
        CONFIG, COLLECTION_KEYS, CloudError,
        signUp, signIn, signInAs, changePassword, sendResetCode, checkResetCode, setNewPassword, onlineName, setOnlineName, refresh, signOut,
        getLink, saveLink, accessToken,
        listOnline, uploadAll, sameData, stableStringify,
        describe, isEmpty, label, saveBackup,
        fingerprint, markSynced, syncNow, autoSyncOn, setAutoSync, syncStatus, pendingKeys, resolveConflict, scheduleSync,
        findUser, listMyShares, setShares, listSharedWithMe, openShared, isCloudCopy,
        MOD_STATUSES, isAppOwner, listModRequests, createModRequest, editModRequest, deleteModRequest,
        setModStatus, voteModRequest, listModComments, addModComment, deleteModComment
    };
    root.HoardCloud = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);

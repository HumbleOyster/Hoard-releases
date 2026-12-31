// Your own pictures of a card's front and back (Card Vault, Dungeon Crawler Carl since 1.9.24).
// No website has pictures of these cards, so the owner adds them: a file, or the PC's camera.
// Pictures are Blobs in IndexedDB ('hoard-card-photos', store 'photos'), keyed
// "<user id>|<card id>|front" / "|back", never in collectorAppData (localStorage is only ~5 MB).
// They stay on this PC: online upload and backups don't carry them (like Vehicles' pictures).
(function () {
  const DB = 'hoard-card-photos', STORE = 'photos';
  let dbp = null;
  const urls = new Map();          // key -> object URL
  let loadedFor = null;            // user id whose keys are in `urls`
  let loading = null;

  function db() {
    if (!dbp) dbp = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return dbp;
  }
  async function run(mode, fn) {
    const d = await db();
    return new Promise((resolve, reject) => {
      const tx = d.transaction(STORE, mode);
      const r = fn(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(r && r.result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('Could not save the picture.'));
    });
  }
  const key = (user, cardId, side) => `${user}|${cardId}|${side}`;

  // Reads every picture of one user once and keeps an object URL for each.
  function load(user) {
    if (loadedFor === user) return loading || Promise.resolve();
    loadedFor = user;
    urls.forEach(u => URL.revokeObjectURL(u));
    urls.clear();
    loading = (async () => {
      const prefix = user + '|';
      const range = IDBKeyRange.bound(prefix, prefix + '\uffff');
      const d = await db();
      await new Promise((resolve, reject) => {
        const tx = d.transaction(STORE, 'readonly');
        const req = tx.objectStore(STORE).openCursor(range);
        req.onsuccess = () => {
          const c = req.result;
          if (!c) return;
          urls.set(c.key, URL.createObjectURL(c.value));
          c.continue();
        };
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
      });
    })().catch(e => console.warn('Could not read card pictures', e)).finally(() => { loading = null; });
    return loading;
  }

  function get(user, cardId) {
    return { front: urls.get(key(user, cardId, 'front')) || null, back: urls.get(key(user, cardId, 'back')) || null };
  }

  // Pictures are shrunk (longest side 1400 px, JPEG) so a phone photo doesn't take 5 MB.
  function shrink(src, maxSide = 1400, quality = 0.85) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      const url = typeof src === 'string' ? src : URL.createObjectURL(src);
      img.onload = () => {
        const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
        const cv = document.createElement('canvas');
        cv.width = Math.round(img.width * scale); cv.height = Math.round(img.height * scale);
        const ctx = cv.getContext('2d');
        ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cv.width, cv.height);
        ctx.drawImage(img, 0, 0, cv.width, cv.height);
        if (typeof src !== 'string') URL.revokeObjectURL(url);
        cv.toBlob(b => b ? resolve(b) : reject(new Error('That picture could not be read.')), 'image/jpeg', quality);
      };
      img.onerror = () => reject(new Error('That picture could not be read.'));
      img.src = url;
    });
  }

  async function set(user, cardId, side, fileOrDataUrl) {
    const blob = await shrink(fileOrDataUrl);
    const k = key(user, cardId, side);
    await run('readwrite', s => s.put(blob, k));
    if (urls.has(k)) URL.revokeObjectURL(urls.get(k));
    urls.set(k, URL.createObjectURL(blob));
  }

  async function remove(user, cardId, side) {
    const k = key(user, cardId, side);
    await run('readwrite', s => s.delete(k));
    if (urls.has(k)) { URL.revokeObjectURL(urls.get(k)); urls.delete(k); }
  }

  // Lets the user pick a picture file; resolves with the File, or null.
  function pickFile() {
    return new Promise(resolve => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = 'image/*';
      input.onchange = () => resolve(input.files && input.files[0] || null);
      input.click();
    });
  }

  // Webcam on a PC, the back camera on a phone or tablet. Resolves with a JPEG data URL, or null.
  function camera(title, hint) {
    return new Promise(resolve => {
      let stream = null;
      const box = document.createElement('div');
      box.className = 'fixed inset-0 z-[80] bg-black/85 p-4 flex items-center justify-center';
      box.innerHTML = `
        <div class="w-full max-w-2xl rounded-2xl bg-slate-900 border border-slate-700 p-4 text-white">
          <div class="flex items-center justify-between mb-3"><h3 class="text-xl font-bold"></h3><button data-act="close" class="text-2xl leading-none">✕</button></div>
          <video autoplay playsinline class="w-full rounded-xl bg-black max-h-[65vh]"></video>
          <p class="text-sm text-slate-400 mt-2">Starting the camera…</p>
          <div class="flex justify-end gap-2 mt-3">
            <button data-act="close" class="px-4 py-2 rounded-lg bg-slate-700 hover:bg-slate-600">Cancel</button>
            <button data-act="snap" class="px-4 py-2 rounded-lg bg-lime-600 hover:bg-lime-500 font-semibold">📸 Take picture</button>
          </div>
        </div>`;
      box.querySelector('h3').textContent = title || 'Take a picture';
      const video = box.querySelector('video'), msg = box.querySelector('p');
      const finish = val => {
        if (stream) stream.getTracks().forEach(t => t.stop());
        document.removeEventListener('keydown', onKey, true);
        box.remove();
        resolve(val);
      };
      const onKey = e => {
        if (['Escape', 'ArrowLeft', 'ArrowRight'].includes(e.key)) e.stopPropagation();
        if (e.key === 'Escape') finish(null);
      };
      document.addEventListener('keydown', onKey, true);
      box.addEventListener('click', e => {
        e.stopPropagation();
        const act = e.target.closest('[data-act]')?.dataset.act;
        if (act === 'close') finish(null);
        if (act === 'snap') {
          if (!stream || !video.videoWidth) return;
          const cv = document.createElement('canvas');
          cv.width = video.videoWidth; cv.height = video.videoHeight;
          cv.getContext('2d').drawImage(video, 0, 0);
          finish(cv.toDataURL('image/jpeg', 0.92));
        }
      });
      document.body.appendChild(box);
      navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false })
        .then(s => { stream = s; video.srcObject = s; msg.textContent = hint || 'Hold the card flat in front of the camera, then click Take picture.'; })
        .catch(() => { msg.textContent = 'No camera was found (or another app is using it). Use a photo or scan instead.'; });
    });
  }

  window.CardPhotos = { load, get, set, remove, pickFile, camera, shrink };
})();

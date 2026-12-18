// 本地历史（IndexedDB）：popup 与 service worker 共用，只保留最近 20 张。
// 记录里可能带 source：visible / fullpage / element，用于界面标注与文件命名。
const PageOpsHistory = (() => {
  const DB_NAME = 'pageops-screenshot';
  const STORE = 'captures';
  const LIMIT = 20;

  function openDb() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE)) {
          const store = db.createObjectStore(STORE, { keyPath: 'id', autoIncrement: true });
          store.createIndex('ts', 'ts');
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  // 只保留最近 LIMIT 条：按 ts 索引删除最旧的记录
  function trim(db) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      const store = tx.objectStore(STORE);
      const request = store.index('ts').openKeyCursor(null, 'next');
      const keys = [];

      request.onsuccess = () => {
        const cursor = request.result;
        if (cursor) {
          keys.push(cursor.primaryKey);
          cursor.continue();
          return;
        }
        const extra = keys.length - LIMIT;
        for (let i = 0; i < extra; i += 1) store.delete(keys[i]);
        resolve();
      };
      request.onerror = () => reject(request.error);
    });
  }

  async function add(capture) {
    const db = await openDb();
    const id = await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      const request = tx.objectStore(STORE).add({
        dataUrl: capture.dataUrl,
        width: capture.width,
        height: capture.height,
        viewport: capture.viewport,
        dpr: capture.dpr,
        url: capture.url,
        title: capture.title,
        source: capture.source || 'visible',
        truncated: !!capture.truncated,
        ts: capture.ts || Date.now(),
      });
      request.onsuccess = () => resolve(request.result);
      tx.onerror = () => reject(tx.error);
    });
    await trim(db);
    db.close();
    return id;
  }

  async function get(id) {
    const db = await openDb();
    const item = await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readonly');
      const request = tx.objectStore(STORE).get(id);
      request.onsuccess = () => resolve(request.result || null);
      request.onerror = () => reject(request.error);
    });
    db.close();
    return item;
  }

  async function list(limit = LIMIT) {
    const db = await openDb();
    const items = await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readonly');
      const request = tx.objectStore(STORE).index('ts').openCursor(null, 'prev');
      const out = [];
      request.onsuccess = () => {
        const cursor = request.result;
        if (cursor && out.length < limit) {
          out.push(cursor.value);
          cursor.continue();
          return;
        }
        resolve(out);
      };
      request.onerror = () => reject(request.error);
    });
    db.close();
    return items;
  }

  async function remove(id) {
    const db = await openDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).delete(id);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  }

  async function clear() {
    const db = await openDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).clear();
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  }

  return { LIMIT, add, get, list, remove, clear };
})();

const LIMIT = 64 * 1024 * 1024;
const STORE = 'objects';
const META = 'metadata';
type Entry = { key: string; size: number; used: number };
let lastUse = 0;

function touch(now = Date.now() * 1000) {
  // Several IndexedDB transactions may land in the same wall-clock millisecond.
  lastUse = Math.max(now, lastUse + 1);
  return lastUse;
}

function open(): Promise<IDBDatabase | undefined> {
  if (!globalThis.indexedDB) return Promise.resolve(undefined);
  return new Promise((resolve) => {
    const req = indexedDB.open('trade-training-market-data', 2);
    req.onupgradeneeded = () => {
      // A cache can be rebuilt. Clear the old layout that stored metadata and
      // payload together, requiring payload reads during LRU eviction.
      if (req.result.objectStoreNames.contains(STORE)) req.result.deleteObjectStore(STORE);
      req.result.createObjectStore(STORE);
      req.result.createObjectStore(META, { keyPath: 'key' });
    };
    req.onsuccess = () => {
      req.result.onversionchange = () => req.result.close();
      resolve(req.result);
    };
    req.onerror = req.onblocked = () => resolve(undefined);
  });
}

export class ObjectCache {
  private readonly db = open();
  private readonly memory = new Map<string, ArrayBuffer>();
  private size = 0;
  constructor(private readonly limit = LIMIT) {}

  private remember(key: string, data: ArrayBuffer) {
    if (data.byteLength > this.limit) return;
    this.size -= this.memory.get(key)?.byteLength ?? 0;
    this.memory.delete(key);
    this.memory.set(key, data);
    this.size += data.byteLength;
    for (const [old, value] of this.memory) {
      if (this.size <= Math.min(this.limit, 12 * 1024 * 1024)) break;
      this.memory.delete(old);
      this.size -= value.byteLength;
    }
  }

  async get(key: string): Promise<ArrayBuffer | undefined> {
    const cached = this.memory.get(key);
    if (cached) this.remember(key, cached);
    const db = await this.db;
    if (!db) return cached;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction([META, STORE], 'readwrite');
        const store = tx.objectStore(STORE),
          meta = tx.objectStore(META);
        if (cached) {
          const req = meta.get(key);
          req.onsuccess = () => {
            if (req.result) meta.put({ ...req.result, used: touch() });
          };
          resolve(cached);
          return;
        }
        const req = store.get(key);
        req.onsuccess = () => {
          const data = req.result as ArrayBuffer | undefined;
          if (data) {
            meta.put({ key, size: data.byteLength, used: touch() } satisfies Entry);
            this.remember(key, data);
          }
          resolve(data);
        };
        req.onerror = () => resolve(cached);
      } catch {
        resolve(cached);
      }
    });
  }

  async set(key: string, data: ArrayBuffer) {
    if (data.byteLength > this.limit) return;
    this.remember(key, data);
    const db = await this.db;
    if (!db) return;
    await new Promise<void>((resolve) => {
      try {
        const transaction = db.transaction([META, STORE], 'readwrite');
        const store = transaction.objectStore(STORE);
        const meta = transaction.objectStore(META);
        store.put(data, key);
        meta.put({ key, size: data.byteLength, used: touch() } satisfies Entry);
        const request = meta.getAll();
        request.onsuccess = () => {
          const entries = request.result as Entry[];
          let total = entries.reduce((sum, item) => sum + item.size, 0);
          for (const item of entries.sort((a, b) => a.used - b.used)) {
            if (total <= this.limit) break;
            if (item.key !== key) {
              store.delete(item.key);
              meta.delete(item.key);
              total -= item.size;
            }
          }
        };
        transaction.oncomplete = transaction.onerror = transaction.onabort = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  async delete(key: string) {
    this.size -= this.memory.get(key)?.byteLength ?? 0;
    this.memory.delete(key);
    const db = await this.db;
    if (!db) return;
    try {
      const tx = db.transaction([META, STORE], 'readwrite');
      tx.objectStore(STORE).delete(key);
      tx.objectStore(META).delete(key);
    } catch {
      /* cache optional */
    }
  }
}

export const objectCache = new ObjectCache();
type Flight<T> = { controller: AbortController; promise: Promise<T>; readers: number };

export class RequestPool<T> {
  private readonly flights = new Map<string, Flight<T>>();

  request(key: string, load: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (signal?.aborted) return Promise.reject(signal.reason);
    let flight = this.flights.get(key);
    if (!flight) {
      const controller = new AbortController();
      const promise = Promise.resolve().then(() => load(controller.signal));
      const made = { controller, promise, readers: 0 };
      this.flights.set(key, made);
      const cleanup = () => {
        if (this.flights.get(key) === made) this.flights.delete(key);
      };
      void promise.then(cleanup, cleanup);
      flight = made;
    }
    const active = flight;
    active.readers++;
    return new Promise((resolve, reject) => {
      function finish() {
        signal?.removeEventListener('abort', abort);
        active.readers--;
      }
      const abort = () => {
        finish();
        if (!active.readers && this.flights.get(key) === active) {
          this.flights.delete(key);
          active.controller.abort(signal?.reason);
        }
        reject(signal?.reason);
      };
      signal?.addEventListener('abort', abort, { once: true });
      active.promise.then(
        (value) => {
          if (!signal?.aborted) {
            finish();
            resolve(value);
          }
        },
        (error) => {
          if (!signal?.aborted) {
            finish();
            reject(error);
          }
        },
      );
    });
  }
}

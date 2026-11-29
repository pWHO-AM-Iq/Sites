const options = new URLSearchParams(globalThis.location?.search);
export const profileSource =
  options.get('provider') === 'fixture' ||
  (options.get('provider') !== 'local' && options.get('profile') === 'fixture')
    ? 'fixture'
    : 'histdata';
const DB_NAME = 'trade-training-profile-' + profileSource;
const PROFILE_STORE = 'profiles';
const PROFILE_KEY = 'local';

let database: Promise<IDBDatabase> | undefined;
function open(): Promise<IDBDatabase> {
  if (database) return database;
  database = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(PROFILE_STORE);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('Profile database upgrade blocked'));
    request.onsuccess = () => {
      const connection = request.result;
      connection.onversionchange = () => {
        connection.close();
        database = undefined;
      };
      resolve(connection);
    };
  }).catch((error: unknown) => {
    database = undefined;
    throw error;
  });
  return database;
}

export async function readProfile(): Promise<unknown> {
  const connection = await open();
  return new Promise((resolve, reject) => {
    const transaction = connection.transaction(PROFILE_STORE);
    const request = transaction.objectStore(PROFILE_STORE).get(PROFILE_KEY);
    transaction.oncomplete = () => resolve(request.result);
    transaction.onabort = () => reject(transaction.error);
  });
}

export async function updateProfile(transform: (previous: unknown) => unknown): Promise<unknown> {
  const connection = await open();
  return new Promise((resolve, reject) => {
    const transaction = connection.transaction(PROFILE_STORE, 'readwrite');
    const store = transaction.objectStore(PROFILE_STORE);
    const request = store.get(PROFILE_KEY);
    let profile: unknown;
    let failure: unknown;
    request.onsuccess = () => {
      try {
        profile = transform(request.result);
        store.put(profile, PROFILE_KEY);
      } catch (error) {
        failure = error;
        transaction.abort();
      }
    };
    transaction.oncomplete = () => resolve(profile);
    transaction.onabort = () => reject(failure ?? transaction.error);
  });
}

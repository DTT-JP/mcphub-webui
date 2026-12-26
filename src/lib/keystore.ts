import type { KeyProfile, ThemePreference } from '../types/mcphub';

const DB_NAME = 'mcphub-web-keystore';
const DB_VERSION = 1;
const STORE_PROFILES = 'profiles';

const PREF_THEME_KEY = 'mcphub.theme';
const PREF_LAST_PROFILE_KEY = 'mcphub.lastProfileId';
const PREF_AUTOLOCK_KEY = 'mcphub.autoLockSec';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_PROFILES)) {
        db.createObjectStore(STORE_PROFILES, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB を開けませんでした。'));
  });
}

export async function listKeyProfiles(): Promise<KeyProfile[]> {
  try {
    const db = await openDb();
    return await new Promise<KeyProfile[]>((resolve, reject) => {
      const tx = db.transaction(STORE_PROFILES, 'readonly');
      const store = tx.objectStore(STORE_PROFILES);
      const req = store.getAll();
      req.onsuccess = () => {
        const rows = (req.result as KeyProfile[]) ?? [];
        rows.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        resolve(rows);
      };
      req.onerror = () => reject(req.error ?? new Error('鍵プロファイル一覧の取得に失敗しました。'));
      tx.oncomplete = () => db.close();
    });
  } catch {
    return [];
  }
}

export async function saveKeyProfile(profile: KeyProfile): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_PROFILES, 'readwrite');
    tx.objectStore(STORE_PROFILES).put(profile);
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error ?? new Error('鍵プロファイルの保存に失敗しました。'));
    };
  });
}

export async function deleteKeyProfile(id: string): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_PROFILES, 'readwrite');
    tx.objectStore(STORE_PROFILES).delete(id);
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error ?? new Error('鍵プロファイルの削除に失敗しました。'));
    };
  });
}

export function getThemePreference(): ThemePreference {
  try {
    const v = localStorage.getItem(PREF_THEME_KEY);
    if (v === 'light' || v === 'dark' || v === 'system') return v;
  } catch {
    // ignore storage errors
  }
  return 'system';
}

export function setThemePreference(pref: ThemePreference): void {
  try {
    localStorage.setItem(PREF_THEME_KEY, pref);
  } catch {
    // ignore
  }
}

export function getLastProfileId(): string | null {
  try {
    return localStorage.getItem(PREF_LAST_PROFILE_KEY);
  } catch {
    return null;
  }
}

export function setLastProfileId(id: string | null): void {
  try {
    if (id) localStorage.setItem(PREF_LAST_PROFILE_KEY, id);
    else localStorage.removeItem(PREF_LAST_PROFILE_KEY);
  } catch {
    // ignore
  }
}

export function getAutoLockSec(): number {
  try {
    const raw = Number(localStorage.getItem(PREF_AUTOLOCK_KEY));
    if (Number.isFinite(raw) && raw >= 60 && raw <= 3600) return Math.floor(raw);
  } catch {
    // ignore
  }
  return 900; // 15 min default
}

export function setAutoLockSec(sec: number): void {
  try {
    localStorage.setItem(PREF_AUTOLOCK_KEY, String(Math.floor(sec)));
  } catch {
    // ignore
  }
}

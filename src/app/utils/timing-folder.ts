/**
 * Access to the local folder (normally `public/samples`) where the tabs' timing JSON files are
 * saved, through the File System Access API. The chosen folder handle is kept in IndexedDB.
 */

interface BrowserFileSystemHandle {
  kind: 'file' | 'directory';
  queryPermission?(options?: { mode?: 'read' | 'readwrite' }): Promise<PermissionState>;
  requestPermission?(options?: { mode?: 'read' | 'readwrite' }): Promise<PermissionState>;
}

export interface BrowserDirectoryHandle extends BrowserFileSystemHandle {
  kind: 'directory';
  getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<BrowserDirectoryHandle>;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<BrowserFileHandle>;
}

export interface BrowserFileHandle extends BrowserFileSystemHandle {
  kind: 'file';
  getFile(): Promise<File>;
  createWritable(): Promise<{
    write(data: string | Blob): Promise<void>;
    close(): Promise<void>;
  }>;
}

declare global {
  interface Window {
    showDirectoryPicker?: (options?: {
      mode?: 'read' | 'readwrite';
      startIn?: 'desktop' | 'documents' | 'downloads' | 'public-samples';
    }) => Promise<BrowserDirectoryHandle>;
  }
}

const TIMING_FOLDER_DB = 'pocket-timing-folder';
const TIMING_FOLDER_STORE = 'handles';

export async function getSavedTimingDirectory(): Promise<BrowserDirectoryHandle | null> {
  const db = await openTimingFolderDb();
  return new Promise((resolve, reject) => {
    const request = db
      .transaction(TIMING_FOLDER_STORE, 'readonly')
      .objectStore(TIMING_FOLDER_STORE)
      .get('directory');
    request.onerror = () => reject(request.error);
    request.onsuccess = () =>
      resolve((request.result as BrowserDirectoryHandle | undefined) ?? null);
  });
}

export async function saveTimingDirectory(directory: BrowserDirectoryHandle): Promise<void> {
  const db = await openTimingFolderDb();
  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(TIMING_FOLDER_STORE, 'readwrite');
    transaction.objectStore(TIMING_FOLDER_STORE).put(directory, 'directory');
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
  });
}

export async function writeTimingFile(
  directory: BrowserDirectoryHandle,
  name: string,
  json: string,
): Promise<void> {
  const handle = await directory.getFileHandle(name, { create: true });
  const writable = await handle.createWritable();
  await writable.write(json);
  await writable.close();
}

export function downloadTimingFile(name: string, json: string): void {
  const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}

function openTimingFolderDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(TIMING_FOLDER_DB, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(TIMING_FOLDER_STORE)) {
        db.createObjectStore(TIMING_FOLDER_STORE);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

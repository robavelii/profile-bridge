import type {
  BookmarkSyncItem,
  BookmarkSyncState,
  BookmarkTombstone,
} from '@profile-bridge/shared';
import { PERMANENT_FOLDER_SYNC_IDS, ROOT_SYNC_ID } from '@profile-bridge/shared';
import { getBookmarkMaps, saveBookmarkMaps } from './storage.js';

/** Stable sync IDs for Chrome built-in bookmark folders. */
const PERMANENT_LOCAL_FOLDER_IDS: Record<string, string> = {
  '1': 'pb-bookmarks-bar',
  '2': 'pb-other',
  '3': 'pb-mobile',
};

async function bookmarkCall<T>(operation: (callback: (result: T) => void) => void): Promise<T> {
  return new Promise((resolve, reject) => {
    operation((result) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      resolve(result);
    });
  });
}

async function moveBookmark(
  localId: string,
  destination: chrome.bookmarks.BookmarkDestinationArg,
): Promise<void> {
  await bookmarkCall<chrome.bookmarks.BookmarkTreeNode>((callback) => {
    chrome.bookmarks.move(localId, destination, callback);
  });
}

function generateSyncId(): string {
  return crypto.randomUUID();
}

function getPermanentSyncId(node: chrome.bookmarks.BookmarkTreeNode): string | null {
  return PERMANENT_LOCAL_FOLDER_IDS[node.id] ?? null;
}

async function getChromeRootId(): Promise<string> {
  const tree = await chrome.bookmarks.getTree();
  return tree[0]?.id ?? '0';
}

function normalizeParentSyncId(parentSyncId: string | null): string | null {
  if (parentSyncId === ROOT_SYNC_ID) return null;
  return parentSyncId;
}

function itemContentEqual(a: BookmarkSyncItem, b: BookmarkSyncItem): boolean {
  return (
    a.title === b.title &&
    a.url === b.url &&
    normalizeParentSyncId(a.parentSyncId) === normalizeParentSyncId(b.parentSyncId) &&
    a.index === b.index
  );
}

function findPreviousItem(
  syncId: string,
  previous?: BookmarkSyncState,
): BookmarkSyncItem | undefined {
  return previous?.items.find((item) => item.syncId === syncId);
}

function findSyncIdByUrl(
  url: string,
  parentSyncId: string | null,
  previous?: BookmarkSyncState,
): string | undefined {
  const normalizedParent = parentSyncId === ROOT_SYNC_ID ? null : parentSyncId;
  return previous?.items.find(
    (item) =>
      item.url === url &&
      normalizeParentSyncId(item.parentSyncId) === normalizedParent,
  )?.syncId;
}

function findSyncIdByFolder(
  title: string,
  parentSyncId: string | null,
  previous?: BookmarkSyncState,
): string | undefined {
  const normalizedParent = parentSyncId === ROOT_SYNC_ID ? null : parentSyncId;
  return previous?.items.find(
    (item) =>
      !item.url &&
      item.title === title &&
      normalizeParentSyncId(item.parentSyncId) === normalizedParent,
  )?.syncId;
}

function isValidBookmarkUrl(url: string | undefined): url is string {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function isPermanentFolderSyncId(syncId: string): boolean {
  return PERMANENT_FOLDER_SYNC_IDS.has(syncId);
}

function getPermanentLocalId(syncId: string): string | undefined {
  if (syncId === 'pb-bookmarks-bar') return '1';
  if (syncId === 'pb-other') return '2';
  if (syncId === 'pb-mobile') return '3';
  return undefined;
}

function resolveSyncId(
  node: chrome.bookmarks.BookmarkTreeNode,
  parentSyncId: string | null,
  localToSync: Record<string, string>,
  previous?: BookmarkSyncState,
): string {
  const permanentId = getPermanentSyncId(node);
  if (permanentId) {
    return permanentId;
  }

  const existingLocal = localToSync[node.id];
  if (existingLocal) {
    return existingLocal;
  }

  if (node.url) {
    const byUrl = findSyncIdByUrl(node.url, parentSyncId, previous);
    if (byUrl) return byUrl;
  } else {
    const byFolder = findSyncIdByFolder(node.title, parentSyncId, previous);
    if (byFolder) return byFolder;
  }

  return generateSyncId();
}

export async function captureBookmarkState(
  deviceId: string,
  previous?: BookmarkSyncState,
): Promise<BookmarkSyncState> {
  const tree = await chrome.bookmarks.getTree();
  const { localToSync, syncToLocal } = await getBookmarkMaps();
  const items: BookmarkSyncItem[] = [];
  const now = new Date().toISOString();

  const rootNode = tree[0];
  if (!rootNode) return { items: [], tombstones: [] };

  async function walk(
    nodes: chrome.bookmarks.BookmarkTreeNode[],
    parentSyncId: string | null,
  ): Promise<void> {
    for (let index = 0; index < nodes.length; index++) {
      const node = nodes[index]!;
      if (node.id === '0') continue;

      const permanentId = getPermanentSyncId(node);
      const syncId = permanentId ?? resolveSyncId(node, parentSyncId, localToSync, previous);
      localToSync[node.id] = syncId;
      syncToLocal[syncId] = node.id;

      if (permanentId) {
        if (node.children) {
          await walk(node.children, syncId);
        }
        continue;
      }

      const candidate: BookmarkSyncItem = {
        syncId,
        parentSyncId,
        title: node.title,
        url: isValidBookmarkUrl(node.url) ? node.url : undefined,
        index,
        updatedAt: now,
        updatedByDeviceId: deviceId,
      };

      const prevItem = findPreviousItem(syncId, previous);
      if (prevItem && itemContentEqual(candidate, prevItem)) {
        candidate.updatedAt = prevItem.updatedAt;
        candidate.updatedByDeviceId = prevItem.updatedByDeviceId;
      }

      items.push(candidate);

      if (node.children) {
        await walk(node.children, syncId);
      }
    }
  }

  if (rootNode.children) {
    await walk(rootNode.children, ROOT_SYNC_ID);
  }

  await saveBookmarkMaps(localToSync, syncToLocal);

  const stored = await chrome.storage.local.get('bookmarkTombstones');
  const tombstones: BookmarkTombstone[] = stored.bookmarkTombstones ?? [];

  return { items, tombstones };
}

export async function applyBookmarkState(state: BookmarkSyncState): Promise<void> {
  const { localToSync, syncToLocal } = await getBookmarkMaps();
  const rootId = await getChromeRootId();
  const tombstoneIds = new Set(state.tombstones.map((t) => t.syncId));

  const itemsByParent = new Map<string | null, BookmarkSyncItem[]>();
  for (const item of state.items) {
    if (tombstoneIds.has(item.syncId)) continue;
    const parent =
      item.parentSyncId === ROOT_SYNC_ID || item.parentSyncId === null
        ? ROOT_SYNC_ID
        : item.parentSyncId;
    const list = itemsByParent.get(parent) ?? [];
    list.push(item);
    itemsByParent.set(parent, list);
  }

  for (const [, list] of itemsByParent) {
    list.sort((a, b) => a.index - b.index);
  }

  async function ensureFolder(item: BookmarkSyncItem, parentLocalId: string): Promise<string> {
    const permanentLocalId = getPermanentLocalId(item.syncId);

    if (permanentLocalId) {
      try {
        const existing = await chrome.bookmarks.get(permanentLocalId);
        if (existing[0]) {
          localToSync[permanentLocalId] = item.syncId;
          syncToLocal[item.syncId] = permanentLocalId;
          return permanentLocalId;
        }
      } catch {
        /* fall through */
      }
    }

    let localId = syncToLocal[item.syncId];
    if (localId) {
      try {
        const existing = await chrome.bookmarks.get(localId);
        if (existing[0] && existing[0].title !== item.title) {
          await chrome.bookmarks.update(localId, { title: item.title });
        }
        return localId;
      } catch {
        delete syncToLocal[item.syncId];
        delete localToSync[localId];
      }
    }

    const created = await chrome.bookmarks.create({
      parentId: parentLocalId,
      title: item.title,
    });
    localToSync[created.id] = item.syncId;
    syncToLocal[item.syncId] = created.id;
    return created.id;
  }

  async function ensureBookmark(item: BookmarkSyncItem, parentLocalId: string): Promise<string> {
    if (!isValidBookmarkUrl(item.url)) {
      throw new Error(`Invalid bookmark URL for "${item.title}"`);
    }

    let localId = syncToLocal[item.syncId];
    if (localId) {
      try {
        const existing = await chrome.bookmarks.get(localId);
        const node = existing[0];
        if (node) {
          const updates: chrome.bookmarks.BookmarkChangesArg = {};
          if (node.title !== item.title) updates.title = item.title;
          if (item.url && node.url !== item.url) updates.url = item.url;
          if (Object.keys(updates).length > 0) {
            await chrome.bookmarks.update(localId, updates);
          }
          return localId;
        }
      } catch {
        delete syncToLocal[item.syncId];
      }
    }

    if (item.url) {
      const siblings = await chrome.bookmarks.getChildren(parentLocalId);
      const match = siblings.find((sibling) => sibling.url === item.url);
      if (match) {
        localToSync[match.id] = item.syncId;
        syncToLocal[item.syncId] = match.id;
        return match.id;
      }
    }

    const created = await chrome.bookmarks.create({
      parentId: parentLocalId,
      title: item.title,
      url: item.url,
    });
    localToSync[created.id] = item.syncId;
    syncToLocal[item.syncId] = created.id;
    return created.id;
  }

  async function applyOrdering(
    parentSyncId: string | null,
    parentLocalId: string,
  ): Promise<void> {
    const children = itemsByParent.get(parentSyncId ?? ROOT_SYNC_ID) ?? [];
    for (let index = 0; index < children.length; index++) {
      const item = children[index]!;
      if (isPermanentFolderSyncId(item.syncId)) continue;
      const localId = syncToLocal[item.syncId];
      if (!localId) continue;
      try {
        const node = (await chrome.bookmarks.get(localId))[0];
        if (node && (node.parentId !== parentLocalId || node.index !== index)) {
          await moveBookmark(localId, { parentId: parentLocalId, index });
        }
      } catch {
        /* node may have been removed */
      }
    }
  }

  async function applyLevel(parentSyncId: string | null, parentLocalId: string): Promise<void> {
    const key = parentSyncId ?? ROOT_SYNC_ID;
    const children = itemsByParent.get(key) ?? [];
    for (const item of children) {
      if (isPermanentFolderSyncId(item.syncId)) {
        const permanentLocalId = getPermanentLocalId(item.syncId);
        if (permanentLocalId) {
          localToSync[permanentLocalId] = item.syncId;
          syncToLocal[item.syncId] = permanentLocalId;
          await applyLevel(item.syncId, permanentLocalId);
        }
        continue;
      }

      const localId = isValidBookmarkUrl(item.url)
        ? await ensureBookmark(item, parentLocalId)
        : await ensureFolder(item, parentLocalId);

      const current = await chrome.bookmarks.get(localId);
      const node = current[0];
      if (node && node.parentId !== parentLocalId) {
        await moveBookmark(localId, { parentId: parentLocalId });
      }
      if (!item.url) {
        await applyLevel(item.syncId, localId);
      }
    }
    await applyOrdering(parentSyncId, parentLocalId);
  }

  await applyLevel(ROOT_SYNC_ID, rootId);

  for (const tomb of state.tombstones) {
    if (PERMANENT_FOLDER_SYNC_IDS.has(tomb.syncId)) continue;
    const localId = syncToLocal[tomb.syncId];
    if (localId) {
      try {
        await chrome.bookmarks.removeTree(localId);
      } catch {
        try {
          await chrome.bookmarks.remove(localId);
        } catch {
          /* already gone */
        }
      }
      delete syncToLocal[tomb.syncId];
      delete localToSync[localId];
    }
  }

  await saveBookmarkMaps(localToSync, syncToLocal);
  await chrome.storage.local.set({ bookmarkTombstones: state.tombstones });
}

export async function recordBookmarkDeletion(syncId: string, deviceId: string): Promise<void> {
  if (PERMANENT_FOLDER_SYNC_IDS.has(syncId)) return;
  const stored = await chrome.storage.local.get('bookmarkTombstones');
  const tombstones: BookmarkTombstone[] = stored.bookmarkTombstones ?? [];
  if (tombstones.some((t) => t.syncId === syncId)) return;
  tombstones.push({
    syncId,
    deletedAt: new Date().toISOString(),
    deletedByDeviceId: deviceId,
  });
  await chrome.storage.local.set({ bookmarkTombstones: tombstones });
}

export async function getSyncIdForLocalId(localId: string): Promise<string | undefined> {
  const { localToSync } = await getBookmarkMaps();
  return localToSync[localId];
}

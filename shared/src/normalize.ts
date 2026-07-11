import type {
  BookmarkSyncItem,
  ExtensionSyncItem,
  ExtensionSyncState,
  SettingsSyncState,
  SyncPayload,
} from './types.js';

export const ROOT_SYNC_ID = '__root__';

export const PERMANENT_FOLDER_SYNC_IDS = new Set([
  'pb-bookmarks-bar',
  'pb-other',
  'pb-mobile',
]);

export function normalizeParentSyncId(parentSyncId: string | null | undefined): string | null {
  if (parentSyncId === ROOT_SYNC_ID || parentSyncId == null) return null;
  return parentSyncId;
}

export function normalizeBookmarkItem(item: BookmarkSyncItem): BookmarkSyncItem {
  const parentSyncId = normalizeParentSyncId(item.parentSyncId);
  return {
    ...item,
    parentSyncId: parentSyncId === null ? ROOT_SYNC_ID : parentSyncId,
  };
}

export function normalizeExtensionItem(
  item: ExtensionSyncItem,
  fallbackAt: string,
  fallbackDeviceId: string,
): ExtensionSyncItem {
  return {
    ...item,
    updatedAt: item.updatedAt || fallbackAt,
    updatedByDeviceId: item.updatedByDeviceId || fallbackDeviceId,
  };
}

export function normalizeExtensionState(state: ExtensionSyncState): ExtensionSyncState {
  const fallbackAt = state.updatedAt ?? new Date(0).toISOString();
  const fallbackDeviceId = state.updatedByDeviceId ?? 'unknown';
  const extensions = state.extensions.map((item) =>
    normalizeExtensionItem(item, fallbackAt, fallbackDeviceId),
  );
  return {
    ...state,
    extensions,
    updatedAt: fallbackAt,
    updatedByDeviceId: fallbackDeviceId,
  };
}

export function normalizeSettingsState(state: SettingsSyncState): SettingsSyncState {
  return {
    ...state,
    updatedAt: state.updatedAt ?? new Date(0).toISOString(),
    updatedByDeviceId: state.updatedByDeviceId ?? 'unknown',
    fieldMeta: state.fieldMeta ?? {},
  };
}

export function normalizeSyncPayload(payload: SyncPayload): SyncPayload {
  const normalized: SyncPayload = { ...payload, schemaVersion: payload.schemaVersion };

  if (payload.bookmarks) {
    normalized.bookmarks = {
      items: payload.bookmarks.items.map(normalizeBookmarkItem),
      tombstones: payload.bookmarks.tombstones.filter(
        (tombstone) => !PERMANENT_FOLDER_SYNC_IDS.has(tombstone.syncId),
      ),
    };
  }

  if (payload.extensions) {
    normalized.extensions = normalizeExtensionState(payload.extensions);
  }

  if (payload.settings) {
    normalized.settings = normalizeSettingsState(payload.settings);
  }

  return normalized;
}

/**
 * Compare sync payloads by user-visible content only.
 * Ignores timestamps / device IDs so idle syncs do not keep uploading.
 */
export function payloadsSemanticallyEqual(a: SyncPayload, b: SyncPayload): boolean {
  return stableContentFingerprint(a) === stableContentFingerprint(b);
}

function stableContentFingerprint(payload: SyncPayload): string {
  const bookmarks = (payload.bookmarks?.items ?? [])
    .filter((item) => !PERMANENT_FOLDER_SYNC_IDS.has(item.syncId))
    .map((item) => ({
      syncId: item.syncId,
      parentSyncId: normalizeParentSyncId(item.parentSyncId) ?? ROOT_SYNC_ID,
      title: item.title,
      url: item.url ?? null,
      index: item.index,
    }))
    .sort((x, y) => x.syncId.localeCompare(y.syncId));

  const tombstones = (payload.bookmarks?.tombstones ?? [])
    .filter((t) => !PERMANENT_FOLDER_SYNC_IDS.has(t.syncId))
    .map((t) => t.syncId)
    .sort();

  const extensions = (payload.extensions?.extensions ?? [])
    .map((item) => ({
      id: item.id,
      enabled: item.enabled,
      name: item.name,
      version: item.version,
    }))
    .sort((x, y) => x.id.localeCompare(y.id));

  const settings = payload.settings
    ? {
        privacy: payload.settings.privacy,
        fontSettings: payload.settings.fontSettings,
        contentSettings: payload.settings.contentSettings,
      }
    : null;

  return JSON.stringify({ bookmarks, tombstones, extensions, settings });
}

import {
  DEFAULT_SYNC_ENABLED,
  type ConflictEntry,
  type LocalConfig,
  type SyncCategory,
  type SyncPayload,
  type WorkspaceSyncState,
  SYNC_SCHEMA_VERSION,
} from '@profile-bridge/shared';

const CONFIG_KEY = 'config';
const PASSPHRASE_KEY = 'passphraseSet';
const LAST_SNAPSHOT_KEY = 'lastSnapshot';
const CONFLICTS_KEY = 'conflicts';
const BOOKMARK_MAP_KEY = 'bookmarkIdMap';
const SYNC_ID_MAP_KEY = 'syncIdToLocalMap';
const WORKSPACE_STATE_KEY = 'workspaceSyncState';

export async function getConfig(): Promise<LocalConfig> {
  const result = await chrome.storage.local.get(CONFIG_KEY);
  const config = result[CONFIG_KEY] as LocalConfig | undefined;
  return {
    serverUrl: config?.serverUrl ?? 'http://localhost:3847',
    deviceToken: config?.deviceToken,
    deviceId: config?.deviceId,
    groupId: config?.groupId,
    deviceLabel: config?.deviceLabel,
    passphraseSalt: config?.passphraseSalt,
    passphraseVerifier: config?.passphraseVerifier,
    syncEnabled: { ...DEFAULT_SYNC_ENABLED, ...(config?.syncEnabled ?? {}) },
    lastSyncedVersion: config?.lastSyncedVersion,
    lastSyncedAt: config?.lastSyncedAt,
    lastSyncError: config?.lastSyncError,
  };
}

export async function saveConfig(partial: Partial<LocalConfig>): Promise<LocalConfig> {
  const current = await getConfig();
  const updated = { ...current, ...partial };
  await chrome.storage.local.set({ [CONFIG_KEY]: updated });
  return updated;
}

export async function isPassphraseSet(): Promise<boolean> {
  const result = await chrome.storage.local.get(PASSPHRASE_KEY);
  return !!result[PASSPHRASE_KEY];
}

export async function setPassphraseSet(value: boolean): Promise<void> {
  await chrome.storage.local.set({ [PASSPHRASE_KEY]: value });
}

export async function getLastSnapshot(): Promise<SyncPayload | null> {
  const result = await chrome.storage.local.get(LAST_SNAPSHOT_KEY);
  return (result[LAST_SNAPSHOT_KEY] as SyncPayload) ?? null;
}

export async function saveLastSnapshot(payload: SyncPayload): Promise<void> {
  await chrome.storage.local.set({ [LAST_SNAPSHOT_KEY]: payload });
}

export async function getConflicts(): Promise<ConflictEntry[]> {
  const result = await chrome.storage.local.get(CONFLICTS_KEY);
  return (result[CONFLICTS_KEY] as ConflictEntry[]) ?? [];
}

export async function appendConflicts(entries: ConflictEntry[]): Promise<void> {
  if (entries.length === 0) return;
  const existing = await getConflicts();
  const merged = [...entries, ...existing].slice(0, 100);
  await chrome.storage.local.set({ [CONFLICTS_KEY]: merged });
}

export async function getBookmarkMaps(): Promise<{
  localToSync: Record<string, string>;
  syncToLocal: Record<string, string>;
}> {
  const result = await chrome.storage.local.get([BOOKMARK_MAP_KEY, SYNC_ID_MAP_KEY]);
  return {
    localToSync: (result[BOOKMARK_MAP_KEY] as Record<string, string>) ?? {},
    syncToLocal: (result[SYNC_ID_MAP_KEY] as Record<string, string>) ?? {},
  };
}

export async function saveBookmarkMaps(
  localToSync: Record<string, string>,
  syncToLocal: Record<string, string>,
): Promise<void> {
  await chrome.storage.local.set({
    [BOOKMARK_MAP_KEY]: localToSync,
    [SYNC_ID_MAP_KEY]: syncToLocal,
  });
}

export async function getWorkspaceSyncState(): Promise<WorkspaceSyncState> {
  const result = await chrome.storage.local.get(WORKSPACE_STATE_KEY);
  const state = result[WORKSPACE_STATE_KEY] as WorkspaceSyncState | undefined;
  return state ?? { workspaces: [], tombstones: [] };
}

export async function saveWorkspaceSyncState(state: WorkspaceSyncState): Promise<void> {
  await chrome.storage.local.set({ [WORKSPACE_STATE_KEY]: state });
}

export function emptyPayload(): SyncPayload {
  return { schemaVersion: SYNC_SCHEMA_VERSION };
}

export type SyncStatus = 'idle' | 'syncing' | 'error' | 'paired' | 'unpaired';

export interface StatusInfo {
  status: SyncStatus;
  message?: string;
  lastSyncedAt?: string;
  lastSyncedVersion?: number;
  lastSyncError?: string;
  syncEnabled: Record<SyncCategory, boolean>;
  isPaired: boolean;
  isPassphraseSet: boolean;
}

export async function getStatusInfo(): Promise<StatusInfo> {
  const config = await getConfig();
  const passphraseSet = await isPassphraseSet();
  const isPaired = !!(config.deviceToken && config.groupId);
  let status: SyncStatus = 'unpaired';
  if (isPaired) {
    if (config.lastSyncError) {
      status = 'error';
    } else if (passphraseSet) {
      status = 'idle';
    } else {
      status = 'paired';
    }
  }
  return {
    status,
    lastSyncedAt: config.lastSyncedAt,
    lastSyncedVersion: config.lastSyncedVersion,
    lastSyncError: config.lastSyncError,
    syncEnabled: config.syncEnabled,
    isPaired,
    isPassphraseSet: passphraseSet,
  };
}

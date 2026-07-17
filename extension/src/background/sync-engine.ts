import {
  mergeBookmarkStates,
  mergeExtensionStates,
  mergeSettingsStates,
  mergeThemeStates,
  mergeWorkspaceStates,
  normalizeSyncPayload,
  payloadsSemanticallyEqual,
  SYNC_SCHEMA_VERSION,
  type SyncPayload,
} from '@profile-bridge/shared';
import { ApiClient, ApiError } from '../lib/api.js';
import { encryptPayload, decryptPayload } from '../lib/crypto.js';
import {
  getConfig,
  saveConfig,
  getLastSnapshot,
  saveLastSnapshot,
  appendConflicts,
  emptyPayload,
  isPassphraseSet,
} from '../lib/storage.js';
import { captureBookmarkState, applyBookmarkState, recordBookmarkDeletion, getSyncIdForLocalId } from '../lib/bookmarks.js';
import { captureExtensionState, applyExtensionState, captureThemeState } from '../lib/extensions.js';
import { captureSettingsState, applySettingsState } from '../lib/settings.js';
import { captureWorkspaceState, applyMergedWorkspaceState } from '../lib/workspaces.js';
import { resolveGroupSalt } from '../lib/group-salt.js';

const PASSPHRASE_SESSION_KEY = 'sessionPassphrase';
const MAX_CONFLICT_RETRIES = 12;
let syncInProgress = false;
let syncPending = false;
let applyingRemoteState = false;
let debounceTimer: ReturnType<typeof setTimeout> | null = null;
let sseUnsubscribe: (() => void) | null = null;

export interface SyncLogEntry {
  at: string;
  ok: boolean;
  version?: number;
  bookmarkItems?: number;
  extensionItems?: number;
  settingsFields?: number;
  workspaceItems?: number;
  themeId?: string;
  conflicts?: number;
  extensionApplyErrors?: number;
  error?: string;
}

async function getPassphrase(): Promise<string | null> {
  const result = await chrome.storage.session.get(PASSPHRASE_SESSION_KEY);
  return (result[PASSPHRASE_SESSION_KEY] as string) ?? null;
}

export async function isSessionUnlocked(): Promise<boolean> {
  return !!(await getPassphrase());
}

export function isApplyingRemoteState(): boolean {
  return applyingRemoteState;
}

export async function setSessionPassphrase(passphrase: string): Promise<void> {
  await chrome.storage.session.set({ [PASSPHRASE_SESSION_KEY]: passphrase });
}

export async function clearSessionPassphrase(): Promise<void> {
  await chrome.storage.session.remove(PASSPHRASE_SESSION_KEY);
}

function getClient(config: Awaited<ReturnType<typeof getConfig>>): ApiClient {
  return new ApiClient(config.serverUrl, config.deviceToken);
}

function conflictBackoffMs(attempt: number): number {
  const base = 200 * 2 ** attempt;
  const jitter = Math.floor(Math.random() * 150);
  return Math.min(base + jitter, 5000);
}

async function buildLocalPayload(
  deviceId: string,
  config: Awaited<ReturnType<typeof getConfig>>,
  previous: SyncPayload,
): Promise<SyncPayload> {
  const payload: SyncPayload = { schemaVersion: SYNC_SCHEMA_VERSION };

  if (config.syncEnabled.bookmarks) {
    payload.bookmarks = await captureBookmarkState(deviceId, previous.bookmarks);
  }
  if (config.syncEnabled.extensions) {
    payload.extensions = await captureExtensionState(deviceId, previous.extensions);
  }
  if (config.syncEnabled.settings) {
    payload.settings = await captureSettingsState(deviceId, previous.settings);
  }
  if (config.syncEnabled.workspaces) {
    payload.workspaces = await captureWorkspaceState(deviceId, previous.workspaces);
  }
  if (config.syncEnabled.themes) {
    payload.theme = await captureThemeState(deviceId, previous.theme);
  }

  return payload;
}

async function applyPayload(
  payload: SyncPayload,
  config: Awaited<ReturnType<typeof getConfig>>,
): Promise<{ extensionApplyErrors: string[]; applyErrors: string[] }> {
  applyingRemoteState = true;
  const applyErrors: string[] = [];
  let extensionApplyErrors: string[] = [];

  try {
    if (config.syncEnabled.bookmarks && payload.bookmarks) {
      try {
        await applyBookmarkState(payload.bookmarks);
      } catch (err) {
        applyErrors.push(`Bookmarks: ${err instanceof Error ? err.message : 'apply failed'}`);
      }
    }
    if (config.syncEnabled.settings && payload.settings) {
      try {
        await applySettingsState(payload.settings);
      } catch (err) {
        applyErrors.push(`Settings: ${err instanceof Error ? err.message : 'apply failed'}`);
      }
    }
    if (config.syncEnabled.extensions && payload.extensions) {
      try {
        extensionApplyErrors = await applyExtensionState(payload.extensions);
      } catch (err) {
        applyErrors.push(`Extensions: ${err instanceof Error ? err.message : 'apply failed'}`);
      }
    }
  } finally {
    applyingRemoteState = false;
  }

  return { extensionApplyErrors, applyErrors };
}

function mergePayloads(
  base: SyncPayload,
  local: SyncPayload,
  remote: SyncPayload,
  deviceId: string,
): { merged: SyncPayload; conflicts: import('@profile-bridge/shared').ConflictEntry[] } {
  const merged: SyncPayload = { schemaVersion: SYNC_SCHEMA_VERSION };
  const allConflicts: import('@profile-bridge/shared').ConflictEntry[] = [];

  if (local.bookmarks || remote.bookmarks) {
    const result = mergeBookmarkStates(
      base.bookmarks,
      local.bookmarks ?? { items: [], tombstones: [] },
      remote.bookmarks ?? { items: [], tombstones: [] },
      deviceId,
    );
    merged.bookmarks = result.merged;
    allConflicts.push(...result.conflicts);
  }

  if (local.extensions || remote.extensions) {
    merged.extensions = mergeExtensionStates(
      local.extensions ?? { extensions: [], updatedAt: new Date(0).toISOString(), updatedByDeviceId: deviceId },
      remote.extensions ?? { extensions: [], updatedAt: new Date(0).toISOString(), updatedByDeviceId: deviceId },
    );
  }

  if (local.settings || remote.settings) {
    merged.settings = mergeSettingsStates(
      local.settings ?? {
        privacy: {},
        fontSettings: {},
        accessibilityFeatures: {},
        contentSettings: [],
        updatedAt: new Date(0).toISOString(),
        updatedByDeviceId: deviceId,
      },
      remote.settings ?? {
        privacy: {},
        fontSettings: {},
        accessibilityFeatures: {},
        contentSettings: [],
        updatedAt: new Date(0).toISOString(),
        updatedByDeviceId: deviceId,
      },
    );
  }

  if (local.workspaces || remote.workspaces) {
    merged.workspaces = mergeWorkspaceStates(
      local.workspaces ?? { workspaces: [], tombstones: [] },
      remote.workspaces ?? { workspaces: [], tombstones: [] },
    );
  }

  if (local.theme || remote.theme) {
    merged.theme = mergeThemeStates(local.theme, remote.theme);
  }

  return { merged, conflicts: allConflicts };
}

async function logSyncResult(entry: SyncLogEntry): Promise<void> {
  console.log('[profile-bridge] sync', entry);
  const stored = await chrome.storage.local.get('syncLog');
  const log = (stored.syncLog as SyncLogEntry[]) ?? [];
  log.unshift(entry);
  await chrome.storage.local.set({ syncLog: log.slice(0, 20) });
}

async function performSyncAttempt(
  config: Awaited<ReturnType<typeof getConfig>>,
  passphrase: string,
  attempt: number,
): Promise<{ ok: boolean; error?: string; retry?: boolean }> {
  const client = getClient(config);
  const salt = await resolveGroupSalt(client);
  const baseSnapshot = normalizeSyncPayload((await getLastSnapshot()) ?? emptyPayload());
  const localPayload = normalizeSyncPayload(
    await buildLocalPayload(config.deviceId!, config, baseSnapshot),
  );

  const remoteResponse = await client.getState();
  let remotePayload: SyncPayload = emptyPayload();
  let expectedVersion = 0;

  if (remoteResponse.state?.ciphertext) {
    expectedVersion = remoteResponse.state.version;
    try {
      const decrypted = await decryptPayload(
        passphrase,
        salt,
        remoteResponse.state.ciphertext,
        remoteResponse.state.iv,
      );
      remotePayload = normalizeSyncPayload(JSON.parse(decrypted) as SyncPayload);
    } catch {
      const error = 'Could not decrypt remote data — use the same passphrase on both profiles';
      await saveConfig({ lastSyncError: error });
      await logSyncResult({ at: new Date().toISOString(), ok: false, error });
      return { ok: false, error };
    }
  }

  const { merged, conflicts } = mergePayloads(baseSnapshot, localPayload, remotePayload, config.deviceId!);
  const normalizedMerged = normalizeSyncPayload(merged);
  const needsUpload =
    expectedVersion === 0 || !payloadsSemanticallyEqual(normalizedMerged, remotePayload);
  const needsApply = !payloadsSemanticallyEqual(normalizedMerged, localPayload);

  let version = expectedVersion;
  let updatedAt = remoteResponse.state?.updatedAt ?? new Date().toISOString();

  if (needsUpload) {
    const plaintext = JSON.stringify(normalizedMerged);
    const { ciphertext, iv } = await encryptPayload(passphrase, salt, plaintext);
    try {
      const result = await client.putState({ expectedVersion, ciphertext, iv });
      version = result.version;
      updatedAt = result.updatedAt;
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && attempt < MAX_CONFLICT_RETRIES) {
        await new Promise((resolve) => setTimeout(resolve, conflictBackoffMs(attempt)));
        return { ok: false, retry: true };
      }
      if (err instanceof ApiError && err.status === 409) {
        return {
          ok: false,
          error: 'Sync busy — another profile updated at the same time. Click Sync now to retry.',
        };
      }
      throw err;
    }
  }

  let extensionApplyErrors: string[] = [];
  let applyErrors: string[] = [];
  if (needsApply) {
    ({ extensionApplyErrors, applyErrors } = await applyPayload(normalizedMerged, config));
  }

  if (normalizedMerged.workspaces) {
    await applyMergedWorkspaceState(normalizedMerged.workspaces);
  }

  if (conflicts.length > 0) {
    await appendConflicts(conflicts);
  }

  await saveConfig({
    lastSyncedVersion: version,
    lastSyncedAt: updatedAt,
    lastSyncError: applyErrors.length > 0 ? applyErrors.join('; ') : undefined,
  });
  await saveLastSnapshot(normalizedMerged);

  await logSyncResult({
    at: new Date().toISOString(),
    ok: true,
    version,
    bookmarkItems: normalizedMerged.bookmarks?.items.length,
    extensionItems: normalizedMerged.extensions?.extensions.length,
    settingsFields: normalizedMerged.settings?.fieldMeta
      ? Object.keys(normalizedMerged.settings.fieldMeta).length
      : undefined,
    workspaceItems: normalizedMerged.workspaces?.workspaces.length,
    themeId: normalizedMerged.theme?.themeId,
    conflicts: conflicts.length,
    extensionApplyErrors: extensionApplyErrors.length,
    error: applyErrors.length > 0
      ? applyErrors.join('; ')
      : needsUpload
        ? undefined
        : 'noop (already in sync)',
  });

  if (extensionApplyErrors.length > 0) {
    console.warn('[profile-bridge] extension enable/disable warnings:', extensionApplyErrors);
  }

  return { ok: true };
}

export async function runSync(force = false): Promise<{ ok: boolean; error?: string }> {
  if (syncInProgress) {
    syncPending = true;
    if (!force) return { ok: true };
  }

  syncInProgress = true;

  try {
    do {
      syncPending = false;

      const config = await getConfig();
      if (!config.deviceToken || !config.deviceId) {
        const error = 'Not paired — create or join a sync group first';
        await saveConfig({ lastSyncError: error });
        await logSyncResult({ at: new Date().toISOString(), ok: false, error });
        return { ok: false, error };
      }

      const passphrase = await getPassphrase();
      if (!passphrase) {
        const error = 'Passphrase not unlocked — enter it in the popup or options page';
        await saveConfig({ lastSyncError: error });
        await logSyncResult({ at: new Date().toISOString(), ok: false, error });
        return { ok: false, error };
      }

      for (let attempt = 0; attempt <= MAX_CONFLICT_RETRIES; attempt++) {
        const result = await performSyncAttempt(config, passphrase, attempt);
        if (result.ok) {
          return { ok: true };
        }
        if (!result.retry) {
          const error = result.error ?? 'Sync failed';
          await saveConfig({ lastSyncError: error });
          await logSyncResult({ at: new Date().toISOString(), ok: false, error });
          return { ok: false, error };
        }
      }

      const error = 'Sync busy — another profile updated at the same time. Click Sync now to retry.';
      await saveConfig({ lastSyncError: error });
      await logSyncResult({ at: new Date().toISOString(), ok: false, error });
      return { ok: false, error };
    } while (syncPending);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Sync failed';
    console.error('[profile-bridge] sync error:', message);
    await saveConfig({ lastSyncError: message });
    await logSyncResult({ at: new Date().toISOString(), ok: false, error: message });
    return { ok: false, error: message };
  } finally {
    syncInProgress = false;
  }
}

export async function scheduleSync(): Promise<void> {
  if (applyingRemoteState || !(await isSessionUnlocked())) return;
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    runSync().catch(console.error);
  }, 4000);
}

export async function setupEventSource(): Promise<void> {
  if (sseUnsubscribe) {
    sseUnsubscribe();
    sseUnsubscribe = null;
  }

  const config = await getConfig();
  if (!config.deviceToken || !(await isSessionUnlocked())) return;

  const client = getClient(config);
  sseUnsubscribe = client.subscribeEvents((event) => {
    if (event.type !== 'state_changed') return;
    getConfig().then((current) => {
      if (event.updatedByDeviceId === current.deviceId) return;
      scheduleSync().catch(console.error);
    }).catch(console.error);
  });
}

export async function restoreSnapshot(version: number, passphrase: string): Promise<{ ok: boolean; error?: string }> {
  try {
    const config = await getConfig();
    if (!config.deviceToken || !config.passphraseSalt) {
      return { ok: false, error: 'Not configured' };
    }

    const client = getClient(config);
    const response = await client.getState();
    const snapshot = response.snapshots.find((s) => s.version === version) ?? response.state;
    if (!snapshot || snapshot.version !== version) {
      return { ok: false, error: 'Snapshot not found' };
    }

    const decrypted = await decryptPayload(
      passphrase,
      config.passphraseSalt,
      snapshot.ciphertext,
      snapshot.iv,
    );
    const payload = normalizeSyncPayload(JSON.parse(decrypted) as SyncPayload);
    await applyPayload(payload, config);
    await saveLastSnapshot(payload);

    const { ciphertext, iv } = await encryptPayload(
      passphrase,
      config.passphraseSalt,
      JSON.stringify(payload),
    );
    const result = await client.putState({
      expectedVersion: response.state?.version ?? 0,
      ciphertext,
      iv,
    });
    await saveConfig({ lastSyncedVersion: result.version, lastSyncedAt: result.updatedAt });
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Restore failed' };
  }
}

export async function initializeSyncEngine(): Promise<void> {
  const config = await getConfig();
  const paired = !!(config.deviceToken && config.groupId);
  const passphraseReady = await isPassphraseSet();
  const unlocked = await isSessionUnlocked();

  await chrome.alarms.clear('profile-bridge-sync');

  if (paired && passphraseReady && unlocked) {
    await setupEventSource();
    chrome.alarms.create('profile-bridge-sync', { periodInMinutes: 5 });
    scheduleSync().catch(console.error);
  }
}

export async function handleBookmarkRemoved(id: string, config: Awaited<ReturnType<typeof getConfig>>): Promise<void> {
  if (!config.deviceId) return;
  const syncId = await getSyncIdForLocalId(id);
  if (syncId) {
    await recordBookmarkDeletion(syncId, config.deviceId);
    scheduleSync().catch(console.error);
  }
}

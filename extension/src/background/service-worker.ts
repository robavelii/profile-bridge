import {
  runSync,
  scheduleSync,
  initializeSyncEngine,
  handleBookmarkRemoved,
  setSessionPassphrase,
  clearSessionPassphrase,
  restoreSnapshot,
  isSessionUnlocked,
  isApplyingRemoteState,
} from './sync-engine.js';
import { getConfig, saveConfig, getStatusInfo, getConflicts, setPassphraseSet } from '../lib/storage.js';
import { ApiClient } from '../lib/api.js';
import {
  createPassphraseVerifier,
  decryptPayload,
  verifyPassphrase,
} from '../lib/crypto.js';
import { resolveGroupSalt } from '../lib/group-salt.js';
import { captureExtensionState, diffExtensions, captureThemeState, diffTheme } from '../lib/extensions.js';
import {
  saveWorkspace,
  listWorkspaces,
  restoreWorkspace,
  deleteWorkspace,
} from '../lib/workspaces.js';
import type { LocalConfig, SyncCategory } from '@profile-bridge/shared';

chrome.runtime.onInstalled.addListener(() => {
  initializeSyncEngine().catch(console.error);
});

chrome.runtime.onStartup.addListener(() => {
  initializeSyncEngine().catch(console.error);
});

initializeSyncEngine().catch(console.error);

chrome.bookmarks.onCreated.addListener(() => {
  if (isApplyingRemoteState()) return;
  scheduleSync().catch(console.error);
});
chrome.bookmarks.onChanged.addListener(() => {
  if (isApplyingRemoteState()) return;
  scheduleSync().catch(console.error);
});
chrome.bookmarks.onMoved.addListener(() => {
  if (isApplyingRemoteState()) return;
  scheduleSync().catch(console.error);
});
chrome.bookmarks.onRemoved.addListener((id) => {
  if (isApplyingRemoteState()) return;
  getConfig().then((config) => handleBookmarkRemoved(id, config)).catch(console.error);
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'profile-bridge-sync') {
    runSync().catch(console.error);
  }
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  handleMessage(message).then(sendResponse).catch((err) => {
    sendResponse({ ok: false, error: err instanceof Error ? err.message : 'Unknown error' });
  });
  return true;
});

async function verifyPassphraseForSession(passphrase: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const config = await getConfig();
  const client = new ApiClient(config.serverUrl, config.deviceToken);
  const salt = await resolveGroupSalt(client);
  const updated = await getConfig();

  if (updated.passphraseVerifier) {
    const valid = await verifyPassphrase(
      passphrase,
      salt,
      updated.passphraseVerifier.ciphertext,
      updated.passphraseVerifier.iv,
    );
    if (!valid) {
      return { ok: false, error: 'Incorrect passphrase' };
    }
    return { ok: true };
  }

  const state = await client.getState();
  if (state.state?.ciphertext) {
    try {
      await decryptPayload(
        passphrase,
        salt,
        state.state.ciphertext,
        state.state.iv,
      );
      return { ok: true };
    } catch {
      return { ok: false, error: 'Incorrect passphrase — could not decrypt remote sync data' };
    }
  }

  return { ok: true };
}

async function getPassphraseFromEngine(): Promise<string | null> {
  const unlocked = await isSessionUnlocked();
  if (!unlocked) return null;
  const result = await chrome.storage.session.get('sessionPassphrase');
  return (result.sessionPassphrase as string) ?? null;
}

async function loadExtensionDiff(config: LocalConfig, passphrase: string) {
  const local = await captureExtensionState(config.deviceId!);
  const client = new ApiClient(config.serverUrl, config.deviceToken);
  const state = await client.getState();
  if (!state.state) {
    return diffExtensions(local, { extensions: [], updatedAt: '', updatedByDeviceId: '' });
  }
  const salt = config.passphraseSalt ?? (await resolveGroupSalt(client));
  const decrypted = await decryptPayload(
    passphrase,
    salt,
    state.state.ciphertext,
    state.state.iv,
  );
  const remote = JSON.parse(decrypted) as { extensions?: import('@profile-bridge/shared').ExtensionSyncState };
  if (!remote.extensions) {
    return diffExtensions(local, { extensions: [], updatedAt: '', updatedByDeviceId: '' });
  }
  return diffExtensions(local, remote.extensions);
}

async function loadThemeDiff(config: LocalConfig, passphrase: string) {
  const local = await captureThemeState(config.deviceId!);
  const client = new ApiClient(config.serverUrl, config.deviceToken);
  const state = await client.getState();
  if (!state.state) {
    return diffTheme(local, undefined);
  }
  const salt = config.passphraseSalt ?? (await resolveGroupSalt(client));
  const decrypted = await decryptPayload(
    passphrase,
    salt,
    state.state.ciphertext,
    state.state.iv,
  );
  const remote = JSON.parse(decrypted) as { theme?: import('@profile-bridge/shared').ThemeSyncState };
  return diffTheme(local, remote.theme);
}

async function handleMessage(message: { type: string; [key: string]: unknown }): Promise<unknown> {
  switch (message.type) {
    case 'GET_STATUS': {
      const info = await getStatusInfo();
      return { ...info, isUnlocked: await isSessionUnlocked() };
    }

    case 'GET_CONFLICTS':
      return getConflicts();

    case 'SYNC_NOW':
      return runSync(true);

    case 'SET_PASSPHRASE': {
      const passphrase = message.passphrase as string;
      const config = await getConfig();
      const client = new ApiClient(config.serverUrl, config.deviceToken);
      const salt = await resolveGroupSalt(client);
      const verifier = await createPassphraseVerifier(passphrase, salt);
      await setSessionPassphrase(passphrase);
      await setPassphraseSet(true);
      await saveConfig({
        passphraseVerifier: verifier,
        lastSyncError: undefined,
      });
      await initializeSyncEngine();
      return { ok: true };
    }

    case 'UNLOCK': {
      const passphrase = message.passphrase as string;
      const verified = await verifyPassphraseForSession(passphrase);
      if (!verified.ok) {
        return verified;
      }
      await setSessionPassphrase(passphrase);
      await saveConfig({ lastSyncError: undefined });
      await initializeSyncEngine();
      return { ok: true };
    }

    case 'LOCK':
      await clearSessionPassphrase();
      await chrome.alarms.clear('profile-bridge-sync');
      return { ok: true };

    case 'PAIR_START': {
      const config = await getConfig();
      const client = new ApiClient(config.serverUrl);
      const result = await client.pairStart();
      await saveConfig({
        deviceToken: result.deviceToken,
        deviceId: result.deviceId,
        groupId: result.groupId,
        deviceLabel: 'Primary device',
        passphraseSalt: result.passphraseSalt,
      });
      return result;
    }

    case 'PAIR_COMPLETE': {
      const config = await getConfig();
      const client = new ApiClient(config.serverUrl);
      const result = await client.pairComplete(
        message.pairingCode as string,
        message.label as string,
      );
      await saveConfig({
        deviceToken: result.deviceToken,
        deviceId: result.deviceId,
        groupId: result.groupId,
        deviceLabel: message.label as string,
        passphraseSalt: result.passphraseSalt,
      });
      await initializeSyncEngine();
      return result;
    }

    case 'SET_SERVER_URL': {
      await saveConfig({ serverUrl: message.url as string });
      return { ok: true };
    }

    case 'SET_SYNC_ENABLED': {
      const config = await getConfig();
      const category = message.category as SyncCategory;
      const enabled = message.enabled as boolean;
      await saveConfig({
        syncEnabled: { ...config.syncEnabled, [category]: enabled },
      });
      return { ok: true };
    }

    case 'GET_EXTENSION_DIFF': {
      const config = await getConfig();
      if (!config.deviceId || !config.deviceToken) {
        return { missingLocally: [], missingRemotely: [], enabledDiffs: [] };
      }
      const passphrase = await getPassphraseFromEngine();
      if (!passphrase || !config.passphraseSalt) {
        return {
          missingLocally: [],
          missingRemotely: [],
          enabledDiffs: [],
          note: 'Requires unlocked passphrase for full diff',
        };
      }
      return loadExtensionDiff(config, passphrase);
    }

    case 'GET_EXTENSION_DIFF_FULL': {
      const config = await getConfig();
      const passphrase =
        (message.passphrase as string | undefined) ?? (await getPassphraseFromEngine()) ?? '';
      if (!config.deviceId || !config.deviceToken || !passphrase) {
        return { missingLocally: [], missingRemotely: [], enabledDiffs: [] };
      }
      return loadExtensionDiff(config, passphrase);
    }

    case 'RESTORE_SNAPSHOT':
      return restoreSnapshot(message.version as number, message.passphrase as string);

    case 'GET_SNAPSHOTS': {
      const config = await getConfig();
      if (!config.deviceToken) return { snapshots: [] };
      const client = new ApiClient(config.serverUrl, config.deviceToken);
      const state = await client.getState();
      return {
        snapshots: state.snapshots.map((s) => ({
          version: s.version,
          updatedAt: s.updatedAt,
          updatedByDeviceId: s.updatedByDeviceId,
        })),
        currentVersion: state.state?.version ?? 0,
      };
    }

    case 'SAVE_WORKSPACE': {
      const config = await getConfig();
      if (!config.deviceId) {
        return { ok: false, error: 'Not paired' };
      }
      const workspace = await saveWorkspace(message.name as string, config.deviceId);
      await scheduleSync();
      return { ok: true, workspace };
    }

    case 'LIST_WORKSPACES':
      return { ok: true, workspaces: await listWorkspaces() };

    case 'RESTORE_WORKSPACE': {
      await restoreWorkspace(message.id as string);
      return { ok: true };
    }

    case 'DELETE_WORKSPACE': {
      const config = await getConfig();
      if (!config.deviceId) {
        return { ok: false, error: 'Not paired' };
      }
      await deleteWorkspace(message.id as string, config.deviceId);
      await scheduleSync();
      return { ok: true };
    }

    case 'GET_THEME_DIFF': {
      const config = await getConfig();
      if (!config.deviceId || !config.deviceToken) {
        return { differs: false };
      }
      const passphrase = await getPassphraseFromEngine();
      if (!passphrase || !config.passphraseSalt) {
        return {
          differs: false,
          note: 'Requires unlocked passphrase for full diff',
        };
      }
      return loadThemeDiff(config, passphrase);
    }

    case 'GET_THEME_DIFF_FULL': {
      const config = await getConfig();
      const passphrase =
        (message.passphrase as string | undefined) ?? (await getPassphraseFromEngine()) ?? '';
      if (!config.deviceId || !config.deviceToken || !passphrase) {
        return { differs: false };
      }
      return loadThemeDiff(config, passphrase);
    }

    default:
      return { ok: false, error: 'Unknown message type' };
  }
}

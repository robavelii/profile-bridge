import type { ExtensionSyncItem, ExtensionSyncState } from '@profile-bridge/shared';
import { extensionContentKey, mergeExtensionStates as mergeExtensionStatesShared } from '@profile-bridge/shared';

export { mergeExtensionStatesShared as mergeExtensionStates };

export async function captureExtensionState(
  deviceId: string,
  previous?: ExtensionSyncState,
): Promise<ExtensionSyncState> {
  const all = await chrome.management.getAll();
  const previousById = new Map(previous?.extensions.map((item) => [item.id, item]) ?? []);
  const now = new Date().toISOString();

  const extensions: ExtensionSyncItem[] = all
    .filter((extension) => extension.type === 'extension' && extension.id !== chrome.runtime.id)
    .map((extension) => {
      const candidate: ExtensionSyncItem = {
        id: extension.id,
        name: extension.name,
        version: extension.version,
        enabled: extension.enabled,
        installType: extension.installType,
        homepageUrl: extension.homepageUrl,
        updateUrl: extension.updateUrl,
        updatedAt: now,
        updatedByDeviceId: deviceId,
      };

      const prev = previousById.get(extension.id);
      if (prev && extensionContentKey(prev) === extensionContentKey(candidate)) {
        candidate.updatedAt = prev.updatedAt ?? previous?.updatedAt ?? now;
        candidate.updatedByDeviceId = prev.updatedByDeviceId ?? previous?.updatedByDeviceId ?? deviceId;
      }

      return candidate;
    });

  const latestUpdatedAt = extensions.reduce(
    (max, item) => (item.updatedAt > max ? item.updatedAt : max),
    previous?.updatedAt ?? now,
  );

  return {
    extensions,
    updatedAt: latestUpdatedAt,
    updatedByDeviceId: deviceId,
  };
}

export async function applyExtensionState(state: ExtensionSyncState): Promise<string[]> {
  const errors: string[] = [];
  const local = await chrome.management.getAll();
  const localById = new Map(
    local.filter((extension) => extension.type === 'extension').map((extension) => [extension.id, extension]),
  );

  for (const remote of state.extensions) {
    const existing = localById.get(remote.id);
    if (!existing) continue;
    if (existing.enabled === remote.enabled) continue;

    try {
      await chrome.management.setEnabled(remote.id, remote.enabled);
    } catch (err) {
      errors.push(
        `${remote.name}: ${err instanceof Error ? err.message : 'failed to set enabled state'}`,
      );
    }
  }

  return errors;
}

export function diffExtensions(
  local: ExtensionSyncState,
  remote: ExtensionSyncState,
): {
  missingLocally: ExtensionSyncItem[];
  missingRemotely: ExtensionSyncItem[];
  enabledDiffs: { item: ExtensionSyncItem; localEnabled: boolean; remoteEnabled: boolean }[];
} {
  const localMap = new Map(local.extensions.map((extension) => [extension.id, extension]));
  const remoteMap = new Map(remote.extensions.map((extension) => [extension.id, extension]));

  const missingLocally: ExtensionSyncItem[] = [];
  const missingRemotely: ExtensionSyncItem[] = [];
  const enabledDiffs: {
    item: ExtensionSyncItem;
    localEnabled: boolean;
    remoteEnabled: boolean;
  }[] = [];

  for (const [, remoteExt] of remoteMap) {
    const localExt = localMap.get(remoteExt.id);
    if (!localExt) {
      missingLocally.push(remoteExt);
    } else if (localExt.enabled !== remoteExt.enabled) {
      enabledDiffs.push({
        item: remoteExt,
        localEnabled: localExt.enabled,
        remoteEnabled: remoteExt.enabled,
      });
    }
  }

  for (const [, localExt] of localMap) {
    if (!remoteMap.has(localExt.id)) {
      missingRemotely.push(localExt);
    }
  }

  return { missingLocally, missingRemotely, enabledDiffs };
}

export function getWebStoreUrl(extensionId: string): string {
  return `https://chromewebstore.google.com/detail/${extensionId}`;
}

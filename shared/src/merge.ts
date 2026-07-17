import type {
  BookmarkSyncItem,
  BookmarkSyncState,
  BookmarkTombstone,
  ConflictEntry,
  ExtensionSyncItem,
  ExtensionSyncState,
  MergeResult,
  SettingsFieldMeta,
  SettingsSyncState,
  ThemeSyncState,
  Workspace,
  WorkspaceSyncState,
  WorkspaceTombstone,
} from './types.js';

function parseTime(iso: string | undefined): number {
  if (!iso) return 0;
  const value = new Date(iso).getTime();
  return Number.isNaN(value) ? 0 : value;
}

function normalizeParentSyncId(parentSyncId: string | null | undefined): string | null {
  if (parentSyncId === '__root__' || parentSyncId == null) return null;
  return parentSyncId;
}

function bookmarkFieldsEqual(a: BookmarkSyncItem, b: BookmarkSyncItem): boolean {
  return (
    a.title === b.title &&
    a.url === b.url &&
    normalizeParentSyncId(a.parentSyncId) === normalizeParentSyncId(b.parentSyncId) &&
    a.index === b.index
  );
}

function itemKey(item: BookmarkSyncItem): string {
  return item.syncId;
}

function tombstoneKey(t: BookmarkTombstone): string {
  return t.syncId;
}

/**
 * 3-way merge for bookmark sync state.
 * base = last synced snapshot, local = current client, remote = other profile.
 */
export function mergeBookmarkStates(
  base: BookmarkSyncState | undefined,
  local: BookmarkSyncState,
  remote: BookmarkSyncState,
  _deviceId: string,
): MergeResult<BookmarkSyncState> {
  const baseItems = new Map(
    (base?.items ?? []).map((i) => [itemKey(i), i]),
  );
  const baseTombstones = new Map(
    (base?.tombstones ?? []).map((t) => [tombstoneKey(t), t]),
  );

  const localItems = new Map(local.items.map((i) => [itemKey(i), i]));
  const remoteItems = new Map(remote.items.map((i) => [itemKey(i), i]));
  const localTombstones = new Map(
    local.tombstones.map((t) => [tombstoneKey(t), t]),
  );
  const remoteTombstones = new Map(
    remote.tombstones.map((t) => [tombstoneKey(t), t]),
  );

  const allSyncIds = new Set<string>([
    ...baseItems.keys(),
    ...localItems.keys(),
    ...remoteItems.keys(),
    ...baseTombstones.keys(),
    ...localTombstones.keys(),
    ...remoteTombstones.keys(),
  ]);

  const mergedItems: BookmarkSyncItem[] = [];
  const mergedTombstones: BookmarkTombstone[] = [];
  const conflicts: ConflictEntry[] = [];
  let hasChanges = false;

  for (const syncId of allSyncIds) {
    const bItem = baseItems.get(syncId);
    const lItem = localItems.get(syncId);
    const rItem = remoteItems.get(syncId);
    const lTomb = localTombstones.get(syncId);
    const rTomb = remoteTombstones.get(syncId);
    const bTomb = baseTombstones.get(syncId);

    const localDeleted = !!lTomb;
    const remoteDeleted = !!rTomb;

    if (localDeleted && remoteDeleted) {
      const winner =
        parseTime(lTomb!.deletedAt) >= parseTime(rTomb!.deletedAt)
          ? lTomb!
          : rTomb!;
      mergedTombstones.push(winner);
      if (!bTomb || winner.deletedAt !== bTomb.deletedAt) hasChanges = true;
      continue;
    }

    if (localDeleted && !remoteDeleted) {
      if (!bItem || (lTomb && parseTime(lTomb.deletedAt) > parseTime(bItem.updatedAt))) {
        mergedTombstones.push(lTomb!);
        if (!bTomb) hasChanges = true;
      } else if (rItem) {
        mergedItems.push(rItem);
        if (!bItem || rItem.updatedAt !== bItem.updatedAt) hasChanges = true;
        if (lTomb && rItem) {
          conflicts.push({
            category: 'bookmarks',
            syncId,
            localVersion: lTomb,
            remoteVersion: rItem,
            winner: 'remote',
            resolvedAt: new Date().toISOString(),
          });
        }
      }
      continue;
    }

    if (remoteDeleted && !localDeleted) {
      if (!bItem || (rTomb && parseTime(rTomb.deletedAt) > parseTime(bItem.updatedAt))) {
        mergedTombstones.push(rTomb!);
        if (!bTomb) hasChanges = true;
      } else if (lItem) {
        mergedItems.push(lItem);
        if (!bItem || lItem.updatedAt !== bItem.updatedAt) hasChanges = true;
        if (rTomb && lItem) {
          conflicts.push({
            category: 'bookmarks',
            syncId,
            localVersion: lItem,
            remoteVersion: rTomb,
            winner: 'local',
            resolvedAt: new Date().toISOString(),
          });
        }
      }
      continue;
    }

    if (!lItem && !rItem) continue;

    if (lItem && !rItem) {
      mergedItems.push(lItem);
      if (!bItem || lItem.updatedAt !== bItem.updatedAt) hasChanges = true;
      continue;
    }

    if (rItem && !lItem) {
      mergedItems.push(rItem);
      if (!bItem || rItem.updatedAt !== bItem.updatedAt) hasChanges = true;
      continue;
    }

    const localChanged =
      !bItem ||
      !bookmarkFieldsEqual(lItem!, bItem) ||
      lItem!.updatedAt !== bItem.updatedAt;

    const remoteChanged =
      !bItem ||
      !bookmarkFieldsEqual(rItem!, bItem) ||
      rItem!.updatedAt !== bItem.updatedAt;

    if (localChanged && remoteChanged && lItem!.updatedAt !== rItem!.updatedAt) {
      const localWins =
        parseTime(lItem!.updatedAt) >= parseTime(rItem!.updatedAt);
      const winner = localWins ? lItem! : rItem!;
      mergedItems.push(winner);
      conflicts.push({
        category: 'bookmarks',
        syncId,
        localVersion: lItem,
        remoteVersion: rItem,
        winner: localWins ? 'local' : 'remote',
        resolvedAt: new Date().toISOString(),
      });
      hasChanges = true;
    } else if (localChanged) {
      mergedItems.push(lItem!);
      if (!bItem || lItem!.updatedAt !== bItem.updatedAt) hasChanges = true;
    } else if (remoteChanged) {
      mergedItems.push(rItem!);
      if (!bItem || rItem!.updatedAt !== bItem.updatedAt) hasChanges = true;
    } else {
      mergedItems.push(lItem!);
    }
  }

  mergedItems.sort((a, b) => {
    const parentCmp = (a.parentSyncId ?? '').localeCompare(b.parentSyncId ?? '');
    if (parentCmp !== 0) return parentCmp;
    return a.index - b.index;
  });

  return {
    merged: {
      items: mergedItems,
      tombstones: mergedTombstones,
    },
    conflicts,
    hasChanges,
  };
}

/** Diff two bookmark states relative to base */
export function diffBookmarkStates(
  base: BookmarkSyncState | undefined,
  current: BookmarkSyncState,
): boolean {
  const result = mergeBookmarkStates(base, current, base ?? { items: [], tombstones: [] }, 'diff');
  return result.hasChanges;
}

function extensionContentKey(item: ExtensionSyncItem): string {
  return JSON.stringify({
    name: item.name,
    version: item.version,
    enabled: item.enabled,
    installType: item.installType,
  });
}

/** Union merge by extension id with per-item last-writer-wins. */
export function mergeExtensionStates(
  local: ExtensionSyncState,
  remote: ExtensionSyncState,
): ExtensionSyncState {
  const byId = new Map<string, ExtensionSyncItem>();

  for (const item of [...local.extensions, ...remote.extensions]) {
    const existing = byId.get(item.id);
    if (!existing) {
      byId.set(item.id, item);
      continue;
    }
    const existingTime = parseTime(existing.updatedAt);
    const itemTime = parseTime(item.updatedAt);
    byId.set(item.id, itemTime >= existingTime ? item : existing);
  }

  const extensions = [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));

  let latestDevice = local.updatedByDeviceId;
  let maxUpdatedAt = local.updatedAt;
  for (const item of extensions) {
    if (parseTime(item.updatedAt) > parseTime(maxUpdatedAt)) {
      maxUpdatedAt = item.updatedAt;
      latestDevice = item.updatedByDeviceId;
    }
  }

  return {
    extensions,
    updatedAt: maxUpdatedAt,
    updatedByDeviceId: latestDevice,
  };
}

function flattenSettingsValues(state: SettingsSyncState): Map<string, unknown> {
  const values = new Map<string, unknown>();

  for (const [category, settings] of Object.entries(state.privacy)) {
    if (typeof settings !== 'object' || !settings) continue;
    for (const [key, details] of Object.entries(settings as Record<string, unknown>)) {
      values.set(`privacy.${category}.${key}`, details);
    }
  }

  for (const [key, value] of Object.entries(state.fontSettings)) {
    values.set(`fontSettings.${key}`, value);
  }

  for (let i = 0; i < state.contentSettings.length; i++) {
    const entry = state.contentSettings[i]!;
    values.set(`contentSettings.${entry.scope}.${entry.primaryPattern}`, entry);
  }

  for (const [key, value] of Object.entries(state.accessibilityFeatures ?? {})) {
    values.set(`accessibilityFeatures.${key}`, value);
  }

  return values;
}

function setNestedValue(
  target: SettingsSyncState,
  path: string,
  value: unknown,
): void {
  if (path.startsWith('privacy.')) {
    const [, category, key] = path.split('.');
    if (!category || !key) return;
    if (!target.privacy[category]) target.privacy[category] = {};
    (target.privacy[category] as Record<string, unknown>)[key] = value;
    return;
  }

  if (path.startsWith('fontSettings.')) {
    const key = path.slice('fontSettings.'.length);
    target.fontSettings[key] = value;
    return;
  }

  if (path.startsWith('contentSettings.')) {
    const entry = value as SettingsSyncState['contentSettings'][number];
    const idx = target.contentSettings.findIndex(
      (e) => e.scope === entry.scope && e.primaryPattern === entry.primaryPattern,
    );
    if (idx >= 0) target.contentSettings[idx] = entry;
    else target.contentSettings.push(entry);
    return;
  }

  if (path.startsWith('accessibilityFeatures.')) {
    const key = path.slice('accessibilityFeatures.'.length);
    if (!target.accessibilityFeatures) target.accessibilityFeatures = {};
    target.accessibilityFeatures[key] = value;
  }
}

/** Field-level last-writer-wins merge for settings. */
export function mergeSettingsStates(
  local: SettingsSyncState,
  remote: SettingsSyncState,
): SettingsSyncState {
  const localValues = flattenSettingsValues(local);
  const remoteValues = flattenSettingsValues(remote);
  const allPaths = new Set([...localValues.keys(), ...remoteValues.keys()]);
  const localMeta = local.fieldMeta ?? {};
  const remoteMeta = remote.fieldMeta ?? {};

  const merged: SettingsSyncState = {
    privacy: {},
    fontSettings: {},
    accessibilityFeatures: {},
    contentSettings: [],
    updatedAt: local.updatedAt,
    updatedByDeviceId: local.updatedByDeviceId,
    fieldMeta: {},
  };

  let latestAt = parseTime(local.updatedAt);
  let latestDevice = local.updatedByDeviceId;

  for (const path of allPaths) {
    const localValue = localValues.get(path);
    const remoteValue = remoteValues.get(path);
    const localFieldMeta: SettingsFieldMeta = localMeta[path] ?? {
      updatedAt: local.updatedAt,
      updatedByDeviceId: local.updatedByDeviceId,
    };
    const remoteFieldMeta: SettingsFieldMeta = remoteMeta[path] ?? {
      updatedAt: remote.updatedAt,
      updatedByDeviceId: remote.updatedByDeviceId,
    };

    let winnerValue: unknown;
    let winnerMeta: SettingsFieldMeta;

    if (localValue === undefined) {
      winnerValue = remoteValue;
      winnerMeta = remoteFieldMeta;
    } else if (remoteValue === undefined) {
      winnerValue = localValue;
      winnerMeta = localFieldMeta;
    } else if (JSON.stringify(localValue) === JSON.stringify(remoteValue)) {
      winnerValue = localValue;
      winnerMeta =
        parseTime(localFieldMeta.updatedAt) >= parseTime(remoteFieldMeta.updatedAt)
          ? localFieldMeta
          : remoteFieldMeta;
    } else {
      const localWins = parseTime(localFieldMeta.updatedAt) >= parseTime(remoteFieldMeta.updatedAt);
      winnerValue = localWins ? localValue : remoteValue;
      winnerMeta = localWins ? localFieldMeta : remoteFieldMeta;
    }

    setNestedValue(merged, path, winnerValue);
    merged.fieldMeta![path] = winnerMeta;

    const winnerTime = parseTime(winnerMeta.updatedAt);
    if (winnerTime > latestAt) {
      latestAt = winnerTime;
      latestDevice = winnerMeta.updatedByDeviceId;
    }
  }

  merged.updatedAt = new Date(latestAt).toISOString();
  merged.updatedByDeviceId = latestDevice;
  return merged;
}

function workspaceContentKey(workspace: Workspace): string {
  return JSON.stringify({
    name: workspace.name,
    windows: workspace.windows,
  });
}

function mergeWorkspaceTombstones(
  local: WorkspaceTombstone[],
  remote: WorkspaceTombstone[],
): Map<string, WorkspaceTombstone> {
  const byId = new Map<string, WorkspaceTombstone>();
  for (const tombstone of [...local, ...remote]) {
    const existing = byId.get(tombstone.id);
    if (!existing || parseTime(tombstone.deletedAt) >= parseTime(existing.deletedAt)) {
      byId.set(tombstone.id, tombstone);
    }
  }
  return byId;
}

/** Union merge by workspace id with per-workspace last-writer-wins and tombstones. */
export function mergeWorkspaceStates(
  local: WorkspaceSyncState,
  remote: WorkspaceSyncState,
): WorkspaceSyncState {
  const tombstones = mergeWorkspaceTombstones(local.tombstones, remote.tombstones);
  const byId = new Map<string, Workspace>();

  for (const workspace of [...local.workspaces, ...remote.workspaces]) {
    const tombstone = tombstones.get(workspace.id);
    if (tombstone && parseTime(tombstone.deletedAt) >= parseTime(workspace.updatedAt)) {
      continue;
    }

    const existing = byId.get(workspace.id);
    if (!existing || parseTime(workspace.updatedAt) >= parseTime(existing.updatedAt)) {
      byId.set(workspace.id, workspace);
    }
  }

  const activeTombstones = [...tombstones.values()].filter((tombstone) => !byId.has(tombstone.id));

  return {
    workspaces: [...byId.values()].sort((a, b) => a.name.localeCompare(b.name)),
    tombstones: activeTombstones.sort((a, b) => a.id.localeCompare(b.id)),
  };
}

/** Whole-value last-writer-wins merge for theme state. */
export function mergeThemeStates(
  local: ThemeSyncState | undefined,
  remote: ThemeSyncState | undefined,
): ThemeSyncState | undefined {
  if (!local && !remote) return undefined;
  if (!local) return remote;
  if (!remote) return local;
  return parseTime(local.updatedAt) >= parseTime(remote.updatedAt) ? local : remote;
}

export { extensionContentKey, workspaceContentKey };

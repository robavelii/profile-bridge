import type {
  Workspace,
  WorkspaceGroup,
  WorkspaceSyncState,
  WorkspaceTab,
  WorkspaceWindow,
} from '@profile-bridge/shared';
import { mergeWorkspaceStates as mergeWorkspaceStatesShared, workspaceContentKey } from '@profile-bridge/shared';
import { getWorkspaceSyncState, saveWorkspaceSyncState } from './storage.js';

export { mergeWorkspaceStatesShared as mergeWorkspaceStates };

const SYNCABLE_URL_PATTERN = /^https?:\/\//i;
const TAB_GROUP_ID_NONE = -1;

function assertTabApisAvailable(): void {
  if (!chrome.tabs?.query || !chrome.windows?.getAll) {
    throw new Error('Tabs API unavailable — reload the extension after granting tabs permission');
  }
  if (!chrome.tabGroups?.query) {
    throw new Error(
      'Tab groups API unavailable — reload the extension at chrome://extensions (needs tabGroups permission)',
    );
  }
}

function isSyncableUrl(url?: string): boolean {
  return !!url && SYNCABLE_URL_PATTERN.test(url);
}

async function chromeCallback<T>(operation: (callback: (result: T) => void) => void): Promise<T> {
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

export async function captureWorkspaceState(
  deviceId: string,
  previous?: WorkspaceSyncState,
): Promise<WorkspaceSyncState> {
  const state = await getWorkspaceSyncState();
  const previousById = new Map(previous?.workspaces.map((workspace) => [workspace.id, workspace]) ?? []);

  const workspaces = state.workspaces.map((workspace) => {
    const prev = previousById.get(workspace.id);
    if (prev && workspaceContentKey(prev) === workspaceContentKey(workspace)) {
      return {
        ...workspace,
        updatedAt: prev.updatedAt,
        createdByDeviceId: prev.createdByDeviceId,
      };
    }
    return workspace;
  });

  return {
    workspaces,
    tombstones: state.tombstones,
  };
}

async function captureCurrentWindows(name: string, deviceId: string): Promise<Workspace> {
  assertTabApisAvailable();

  const [windows, groups] = await Promise.all([
    chromeCallback<chrome.windows.Window[]>((callback) => {
      chrome.windows.getAll({ populate: true }, callback);
    }),
    chromeCallback<chrome.tabGroups.TabGroup[]>((callback) => {
      chrome.tabGroups.query({}, callback);
    }),
  ]);

  const groupRefById = new Map<number, string>();
  let groupCounter = 0;

  const capturedWindows: WorkspaceWindow[] = windows
    .filter((window) => window.type === 'normal')
    .map((window) => {
      const windowGroups = groups.filter((group) => group.windowId === window.id);
      const groupsForWindow: WorkspaceGroup[] = windowGroups.map((group) => {
        let ref = groupRefById.get(group.id);
        if (!ref) {
          groupCounter += 1;
          ref = `group-${groupCounter}`;
          groupRefById.set(group.id, ref);
        }
        return {
          ref,
          title: group.title ?? '',
          color: group.color ?? 'grey',
          collapsed: group.collapsed ?? false,
        };
      });

      const tabs: WorkspaceTab[] = (window.tabs ?? [])
        .filter((tab) => isSyncableUrl(tab.url ?? tab.pendingUrl))
        .map((tab, index) => {
          const groupRef =
            tab.groupId !== undefined && tab.groupId !== TAB_GROUP_ID_NONE
              ? groupRefById.get(tab.groupId)
              : undefined;
          return {
            url: tab.url ?? tab.pendingUrl ?? '',
            title: tab.title ?? tab.url ?? 'Untitled',
            pinned: tab.pinned ?? false,
            index,
            groupRef,
          };
        })
        .filter((tab) => tab.url.length > 0);

      return {
        tabs,
        groups: groupsForWindow.filter((group) =>
          tabs.some((tab) => tab.groupRef === group.ref),
        ),
      };
    })
    .filter((window) => window.tabs.length > 0);

  if (capturedWindows.length === 0) {
    throw new Error('No http/https tabs found in normal windows to save');
  }

  return {
    id: crypto.randomUUID(),
    name,
    createdByDeviceId: deviceId,
    updatedAt: new Date().toISOString(),
    windows: capturedWindows,
  };
}

export async function saveWorkspace(name: string, deviceId: string): Promise<Workspace> {
  const trimmed = name.trim();
  if (!trimmed) {
    throw new Error('Workspace name is required');
  }

  const workspace = await captureCurrentWindows(trimmed, deviceId);
  const state = await getWorkspaceSyncState();
  state.workspaces = [...state.workspaces, workspace];
  await saveWorkspaceSyncState(state);
  return workspace;
}

export async function listWorkspaces(): Promise<Workspace[]> {
  const state = await getWorkspaceSyncState();
  const tombstoned = new Set(state.tombstones.map((tombstone) => tombstone.id));
  return state.workspaces
    .filter((workspace) => !tombstoned.has(workspace.id))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export async function deleteWorkspace(id: string, deviceId: string): Promise<void> {
  const state = await getWorkspaceSyncState();
  state.workspaces = state.workspaces.filter((workspace) => workspace.id !== id);
  state.tombstones = [
    ...state.tombstones.filter((tombstone) => tombstone.id !== id),
    {
      id,
      deletedAt: new Date().toISOString(),
      deletedByDeviceId: deviceId,
    },
  ];
  await saveWorkspaceSyncState(state);
}

export async function restoreWorkspace(id: string): Promise<void> {
  assertTabApisAvailable();

  const state = await getWorkspaceSyncState();
  const tombstoned = new Set(state.tombstones.map((tombstone) => tombstone.id));
  const workspace = state.workspaces.find((candidate) => candidate.id === id);
  if (!workspace || tombstoned.has(id)) {
    throw new Error('Workspace not found');
  }

  for (const windowState of workspace.windows) {
    if (windowState.tabs.length === 0) continue;

    const createdWindow = await chromeCallback<chrome.windows.Window | undefined>((callback) => {
      chrome.windows.create({ url: windowState.tabs[0]!.url, focused: true }, callback);
    });

    if (!createdWindow?.id) {
      throw new Error('Failed to open window for workspace restore');
    }

    const tabIds: number[] = [];
    if (createdWindow.tabs?.[0]?.id !== undefined) {
      tabIds.push(createdWindow.tabs[0].id);
    }

    for (let index = 1; index < windowState.tabs.length; index += 1) {
      const tab = windowState.tabs[index]!;
      const createdTab = await chromeCallback<chrome.tabs.Tab>((callback) => {
        chrome.tabs.create(
          {
            windowId: createdWindow.id,
            url: tab.url,
            pinned: tab.pinned,
            active: false,
          },
          callback,
        );
      });
      if (createdTab.id !== undefined) {
        tabIds.push(createdTab.id);
      }
    }

    const tabsByIndex = new Map<number, number>();
    windowState.tabs.forEach((tab, index) => {
      const tabId = tabIds[index];
      if (tabId !== undefined) {
        tabsByIndex.set(index, tabId);
      }
    });

    const groupRefToTabIds = new Map<string, number[]>();
    windowState.tabs.forEach((tab, index) => {
      if (!tab.groupRef) return;
      const tabId = tabsByIndex.get(index);
      if (tabId === undefined) return;
      const existing = groupRefToTabIds.get(tab.groupRef) ?? [];
      existing.push(tabId);
      groupRefToTabIds.set(tab.groupRef, existing);
    });

    for (const group of windowState.groups) {
      const groupedTabIds = groupRefToTabIds.get(group.ref);
      if (!groupedTabIds || groupedTabIds.length === 0) continue;

      const groupId = await chromeCallback<number>((callback) => {
        chrome.tabs.group({ tabIds: groupedTabIds }, callback);
      });

      await chromeCallback<chrome.tabGroups.TabGroup>((callback) => {
        chrome.tabGroups.update(
          groupId,
          {
            title: group.title,
            color: group.color as chrome.tabGroups.TabGroup['color'],
            collapsed: group.collapsed,
          },
          callback,
        );
      });
    }
  }
}

export async function applyMergedWorkspaceState(state: WorkspaceSyncState): Promise<void> {
  await saveWorkspaceSyncState(state);
}

export function mergeLocalWorkspaceState(
  local: WorkspaceSyncState,
  remote: WorkspaceSyncState,
): WorkspaceSyncState {
  return mergeWorkspaceStatesShared(local, remote);
}

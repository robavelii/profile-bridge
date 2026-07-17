import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { mergeThemeStates, mergeWorkspaceStates } from './merge.js';
import type { ThemeSyncState, WorkspaceSyncState } from './types.js';

describe('mergeWorkspaceStates', () => {
  it('unions workspaces by id with last-writer-wins', () => {
    const local: WorkspaceSyncState = {
      workspaces: [{
        id: 'ws-1',
        name: 'Work',
        createdByDeviceId: 'dev1',
        updatedAt: '2026-01-01T00:00:00.000Z',
        windows: [{ tabs: [{ url: 'https://a.com', title: 'A', pinned: false, index: 0 }], groups: [] }],
      }],
      tombstones: [],
    };
    const remote: WorkspaceSyncState = {
      workspaces: [{
        id: 'ws-1',
        name: 'Work updated',
        createdByDeviceId: 'dev2',
        updatedAt: '2026-01-02T00:00:00.000Z',
        windows: [{ tabs: [{ url: 'https://b.com', title: 'B', pinned: false, index: 0 }], groups: [] }],
      }, {
        id: 'ws-2',
        name: 'Personal',
        createdByDeviceId: 'dev2',
        updatedAt: '2026-01-02T00:00:00.000Z',
        windows: [{ tabs: [{ url: 'https://c.com', title: 'C', pinned: false, index: 0 }], groups: [] }],
      }],
      tombstones: [],
    };

    const merged = mergeWorkspaceStates(local, remote);
    assert.equal(merged.workspaces.length, 2);
    assert.equal(merged.workspaces.find((workspace) => workspace.id === 'ws-1')?.name, 'Work updated');
  });

  it('honors tombstones over older workspace copies', () => {
    const local: WorkspaceSyncState = {
      workspaces: [{
        id: 'ws-1',
        name: 'Work',
        createdByDeviceId: 'dev1',
        updatedAt: '2026-01-01T00:00:00.000Z',
        windows: [{ tabs: [{ url: 'https://a.com', title: 'A', pinned: false, index: 0 }], groups: [] }],
      }],
      tombstones: [],
    };
    const remote: WorkspaceSyncState = {
      workspaces: [],
      tombstones: [{
        id: 'ws-1',
        deletedAt: '2026-01-03T00:00:00.000Z',
        deletedByDeviceId: 'dev2',
      }],
    };

    const merged = mergeWorkspaceStates(local, remote);
    assert.equal(merged.workspaces.length, 0);
    assert.equal(merged.tombstones.length, 1);
  });
});

describe('mergeThemeStates', () => {
  it('picks newer theme state', () => {
    const local: ThemeSyncState = {
      themeId: 'theme-a',
      themeName: 'Alpha',
      updatedAt: '2026-01-01T00:00:00.000Z',
      updatedByDeviceId: 'dev1',
    };
    const remote: ThemeSyncState = {
      themeId: 'theme-b',
      themeName: 'Beta',
      updatedAt: '2026-01-02T00:00:00.000Z',
      updatedByDeviceId: 'dev2',
    };

    const merged = mergeThemeStates(local, remote);
    assert.equal(merged?.themeId, 'theme-b');
  });
});

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { mergeBookmarkStates } from './merge.js';
import type { BookmarkSyncState } from './types.js';

describe('mergeBookmarkStates', () => {
  const empty: BookmarkSyncState = { items: [], tombstones: [] };

  it('merges non-conflicting local change', () => {
    const base: BookmarkSyncState = {
      items: [{
        syncId: 'a',
        parentSyncId: null,
        title: 'Old',
        url: 'https://example.com',
        index: 0,
        updatedAt: '2026-01-01T00:00:00.000Z',
        updatedByDeviceId: 'dev1',
      }],
      tombstones: [],
    };
    const local: BookmarkSyncState = {
      items: [{
        syncId: 'a',
        parentSyncId: null,
        title: 'New',
        url: 'https://example.com',
        index: 0,
        updatedAt: '2026-01-02T00:00:00.000Z',
        updatedByDeviceId: 'dev1',
      }],
      tombstones: [],
    };

    const result = mergeBookmarkStates(base, local, base, 'dev1');
    assert.equal(result.merged.items[0]?.title, 'New');
    assert.equal(result.hasChanges, true);
  });

  it('resolves conflict with last-writer-wins', () => {
    const base: BookmarkSyncState = {
      items: [{
        syncId: 'a',
        parentSyncId: null,
        title: 'Base',
        url: 'https://example.com',
        index: 0,
        updatedAt: '2026-01-01T00:00:00.000Z',
        updatedByDeviceId: 'dev1',
      }],
      tombstones: [],
    };
    const local: BookmarkSyncState = {
      items: [{
        syncId: 'a',
        parentSyncId: null,
        title: 'Local',
        url: 'https://example.com',
        index: 0,
        updatedAt: '2026-01-03T00:00:00.000Z',
        updatedByDeviceId: 'dev1',
      }],
      tombstones: [],
    };
    const remote: BookmarkSyncState = {
      items: [{
        syncId: 'a',
        parentSyncId: null,
        title: 'Remote',
        url: 'https://example.com',
        index: 0,
        updatedAt: '2026-01-02T00:00:00.000Z',
        updatedByDeviceId: 'dev2',
      }],
      tombstones: [],
    };

    const result = mergeBookmarkStates(base, local, remote, 'dev1');
    assert.equal(result.merged.items[0]?.title, 'Local');
    assert.equal(result.conflicts.length, 1);
  });

  it('handles tombstones', () => {
    const base: BookmarkSyncState = {
      items: [{
        syncId: 'a',
        parentSyncId: null,
        title: 'Item',
        url: 'https://example.com',
        index: 0,
        updatedAt: '2026-01-01T00:00:00.000Z',
        updatedByDeviceId: 'dev1',
      }],
      tombstones: [],
    };
    const local: BookmarkSyncState = {
      items: [],
      tombstones: [{
        syncId: 'a',
        deletedAt: '2026-01-02T00:00:00.000Z',
        deletedByDeviceId: 'dev1',
      }],
    };

    const result = mergeBookmarkStates(base, local, base, 'dev1');
    assert.equal(result.merged.items.length, 0);
    assert.equal(result.merged.tombstones.length, 1);
  });

  it('returns no changes when identical', () => {
    const state: BookmarkSyncState = {
      items: [{
        syncId: 'a',
        parentSyncId: null,
        title: 'Same',
        index: 0,
        updatedAt: '2026-01-01T00:00:00.000Z',
        updatedByDeviceId: 'dev1',
      }],
      tombstones: [],
    };
    const result = mergeBookmarkStates(state, state, state, 'dev1');
    assert.equal(result.hasChanges, false);
  });

  void empty;
});

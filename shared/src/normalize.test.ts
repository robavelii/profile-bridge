import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  normalizeBookmarkItem,
  normalizeSyncPayload,
  payloadsSemanticallyEqual,
  PERMANENT_FOLDER_SYNC_IDS,
} from './normalize.js';

describe('normalizeSyncPayload', () => {
  it('normalizes bookmark parent ids and strips permanent tombstones', () => {
    const payload = normalizeSyncPayload({
      schemaVersion: 1,
      bookmarks: {
        items: [{
          syncId: 'a',
          parentSyncId: null,
          title: 'Example',
          url: 'https://example.com',
          index: 0,
          updatedAt: '2026-01-01T00:00:00.000Z',
          updatedByDeviceId: 'dev1',
        }],
        tombstones: [{
          syncId: 'pb-bookmarks-bar',
          deletedAt: '2026-01-02T00:00:00.000Z',
          deletedByDeviceId: 'dev1',
        }],
      },
    });

    assert.equal(payload.bookmarks?.items[0]?.parentSyncId, '__root__');
    assert.equal(payload.bookmarks?.tombstones.length, 0);
  });

  it('fills missing extension timestamps for legacy payloads', () => {
    const payload = normalizeSyncPayload({
      schemaVersion: 1,
      extensions: {
        extensions: [{
          id: 'abc',
          name: 'Test',
          version: '1.0',
          enabled: true,
          installType: 'normal',
          updatedAt: '',
          updatedByDeviceId: '',
        }],
        updatedAt: '2026-01-01T00:00:00.000Z',
        updatedByDeviceId: 'dev1',
      },
    });

    assert.ok(payload.extensions?.extensions[0]?.updatedAt);
    assert.equal(payload.extensions?.extensions[0]?.updatedByDeviceId, 'dev1');
  });

  it('treats null and __root__ parents as equivalent when normalizing items', () => {
    const nullParent = normalizeBookmarkItem({
      syncId: 'a',
      parentSyncId: null,
      title: 'Example',
      index: 0,
      updatedAt: '2026-01-01T00:00:00.000Z',
      updatedByDeviceId: 'dev1',
    });
    assert.equal(nullParent.parentSyncId, '__root__');
    assert.ok(PERMANENT_FOLDER_SYNC_IDS.has('pb-other'));
  });

  it('ignores timestamps when comparing payloads semantically', () => {
    const a = {
      schemaVersion: 1,
      bookmarks: {
        items: [{
          syncId: 'a',
          parentSyncId: '__root__',
          title: 'Example',
          url: 'https://example.com',
          index: 0,
          updatedAt: '2026-01-01T00:00:00.000Z',
          updatedByDeviceId: 'dev1',
        }],
        tombstones: [],
      },
    };
    const b = {
      schemaVersion: 1,
      bookmarks: {
        items: [{
          syncId: 'a',
          parentSyncId: '__root__',
          title: 'Example',
          url: 'https://example.com',
          index: 0,
          updatedAt: '2026-07-17T00:00:00.000Z',
          updatedByDeviceId: 'dev2',
        }],
        tombstones: [],
      },
    };
    assert.equal(payloadsSemanticallyEqual(a, b), true);
  });
});

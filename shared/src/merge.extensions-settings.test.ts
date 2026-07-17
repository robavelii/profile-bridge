import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { mergeExtensionStates, mergeSettingsStates } from './merge.js';
import type { ExtensionSyncState, SettingsSyncState } from './types.js';

describe('mergeExtensionStates', () => {
  it('unions extension ids and picks newer enabled state', () => {
    const local: ExtensionSyncState = {
      extensions: [{
        id: 'a',
        name: 'Alpha',
        version: '1.0',
        enabled: true,
        installType: 'normal',
        updatedAt: '2026-01-01T00:00:00.000Z',
        updatedByDeviceId: 'dev1',
      }],
      updatedAt: '2026-01-01T00:00:00.000Z',
      updatedByDeviceId: 'dev1',
    };
    const remote: ExtensionSyncState = {
      extensions: [{
        id: 'a',
        name: 'Alpha',
        version: '1.0',
        enabled: false,
        installType: 'normal',
        updatedAt: '2026-01-02T00:00:00.000Z',
        updatedByDeviceId: 'dev2',
      }, {
        id: 'b',
        name: 'Beta',
        version: '2.0',
        enabled: true,
        installType: 'normal',
        updatedAt: '2026-01-02T00:00:00.000Z',
        updatedByDeviceId: 'dev2',
      }],
      updatedAt: '2026-01-02T00:00:00.000Z',
      updatedByDeviceId: 'dev2',
    };

    const merged = mergeExtensionStates(local, remote);
    assert.equal(merged.extensions.length, 2);
    assert.equal(merged.extensions.find((ext) => ext.id === 'a')?.enabled, false);
    assert.equal(merged.extensions.find((ext) => ext.id === 'b')?.enabled, true);
  });
});

describe('mergeSettingsStates', () => {
  it('merges privacy fields independently by timestamp', () => {
    const local: SettingsSyncState = {
      privacy: {
        network: {
          doNotTrack: { value: true, levelOfControl: 'controllable_by_this_extension' },
        },
      },
      fontSettings: {},
      accessibilityFeatures: {},
      contentSettings: [],
      updatedAt: '2026-01-01T00:00:00.000Z',
      updatedByDeviceId: 'dev1',
      fieldMeta: {
        'privacy.network.doNotTrack': {
          updatedAt: '2026-01-03T00:00:00.000Z',
          updatedByDeviceId: 'dev1',
        },
      },
    };
    const remote: SettingsSyncState = {
      privacy: {
        network: {
          doNotTrack: { value: false, levelOfControl: 'controllable_by_this_extension' },
        },
      },
      fontSettings: {
        defaultFontSize: { pixelSize: 16 },
      },
      accessibilityFeatures: {},
      contentSettings: [],
      updatedAt: '2026-01-02T00:00:00.000Z',
      updatedByDeviceId: 'dev2',
      fieldMeta: {
        'privacy.network.doNotTrack': {
          updatedAt: '2026-01-02T00:00:00.000Z',
          updatedByDeviceId: 'dev2',
        },
        'fontSettings.defaultFontSize': {
          updatedAt: '2026-01-04T00:00:00.000Z',
          updatedByDeviceId: 'dev2',
        },
      },
    };

    const merged = mergeSettingsStates(local, remote);
    const dnt = (merged.privacy.network as Record<string, unknown>).doNotTrack as { value: boolean };
    assert.equal(dnt.value, true);
    assert.equal((merged.fontSettings.defaultFontSize as { pixelSize: number }).pixelSize, 16);
  });
});

import type {
  ContentSettingEntry,
  SettingsFieldMeta,
  SettingsSyncState,
} from '@profile-bridge/shared';
import { mergeSettingsStates as mergeSettingsStatesShared } from '@profile-bridge/shared';

export { mergeSettingsStatesShared as mergeSettingsStates };

const PRIVACY_SETTINGS: Array<keyof typeof chrome.privacy> = [
  'network',
  'services',
  'websites',
];

const FONT_DETAILS = {
  script: 'Zyyy',
  genericFamily: 'standard' as const,
};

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

function buildFieldMeta(
  state: SettingsSyncState,
  deviceId: string,
  now: string,
  previous?: SettingsSyncState,
): Record<string, SettingsFieldMeta> {
  const meta: Record<string, SettingsFieldMeta> = {};
  const previousMeta = previous?.fieldMeta ?? {};

  for (const [category, settings] of Object.entries(state.privacy)) {
    if (typeof settings !== 'object' || !settings) continue;
    for (const [key, details] of Object.entries(settings as Record<string, unknown>)) {
      const path = `privacy.${category}.${key}`;
      const prevPath = previous?.privacy?.[category] as Record<string, unknown> | undefined;
      const prevValue = prevPath?.[key];
      if (previous && stableStringify(prevValue) === stableStringify(details) && previousMeta[path]) {
        meta[path] = previousMeta[path];
      } else {
        meta[path] = { updatedAt: now, updatedByDeviceId: deviceId };
      }
    }
  }

  for (const [key, value] of Object.entries(state.fontSettings)) {
    const path = `fontSettings.${key}`;
    const prevValue = previous?.fontSettings?.[key];
    if (previous && stableStringify(prevValue) === stableStringify(value) && previousMeta[path]) {
      meta[path] = previousMeta[path];
    } else {
      meta[path] = { updatedAt: now, updatedByDeviceId: deviceId };
    }
  }

  for (const entry of state.contentSettings) {
    const path = `contentSettings.${entry.scope}.${entry.primaryPattern}`;
    const prevEntry = previous?.contentSettings.find(
      (candidate) =>
        candidate.scope === entry.scope && candidate.primaryPattern === entry.primaryPattern,
    );
    if (previous && prevEntry && stableStringify(prevEntry) === stableStringify(entry) && previousMeta[path]) {
      meta[path] = previousMeta[path];
    } else {
      meta[path] = { updatedAt: now, updatedByDeviceId: deviceId };
    }
  }

  for (const [key, value] of Object.entries(state.accessibilityFeatures ?? {})) {
    const path = `accessibilityFeatures.${key}`;
    const prevValue = previous?.accessibilityFeatures?.[key];
    if (previous && stableStringify(prevValue) === stableStringify(value) && previousMeta[path]) {
      meta[path] = previousMeta[path];
    } else {
      meta[path] = { updatedAt: now, updatedByDeviceId: deviceId };
    }
  }

  return meta;
}

async function capturePrivacySettings(): Promise<Record<string, unknown>> {
  const result: Record<string, unknown> = {};
  for (const category of PRIVACY_SETTINGS) {
    const cat = chrome.privacy[category];
    if (!cat) continue;
    const categoryResult: Record<string, unknown> = {};
    for (const [key, setting] of Object.entries(cat)) {
      if (typeof setting === 'object' && setting !== null && 'get' in setting) {
        try {
          const details = await chromeCallback<unknown>((callback) => {
            (setting as chrome.types.ChromeSetting).get({}, callback);
          });
          categoryResult[key] = details;
        } catch {
          /* setting unavailable */
        }
      }
    }
    if (Object.keys(categoryResult).length > 0) {
      result[category as string] = categoryResult;
    }
  }
  return result;
}

async function captureFontSettings(): Promise<Record<string, unknown>> {
  const result: Record<string, unknown> = {};
  try {
    result.font = await chromeCallback<unknown>((callback) => {
      chrome.fontSettings.getFont(FONT_DETAILS, callback);
    });
  } catch {
    /* unavailable */
  }
  try {
    result.defaultFontSize = await chromeCallback<chrome.fontSettings.FontSizeDetails>((callback) => {
      chrome.fontSettings.getDefaultFontSize({}, callback);
    });
  } catch {
    /* unavailable */
  }
  try {
    result.defaultFixedFontSize = await chromeCallback<chrome.fontSettings.FontSizeDetails>((callback) => {
      chrome.fontSettings.getDefaultFixedFontSize({}, callback);
    });
  } catch {
    /* unavailable */
  }
  return result;
}

function stableStringify(value: unknown): string {
  return JSON.stringify(value);
}

/** Site-specific content settings are not useful for profile sync and often fail to apply. */
async function captureContentSettings(): Promise<ContentSettingEntry[]> {
  return [];
}

async function captureAccessibilityFeatures(): Promise<Record<string, unknown>> {
  const result: Record<string, unknown> = {};
  const features = chrome.accessibilityFeatures;
  if (!features) return result;

  for (const [key, setting] of Object.entries(features)) {
    if (typeof setting !== 'object' || setting === null || !('get' in setting)) continue;
    try {
      const details = await chromeCallback<unknown>((callback) => {
        (setting as chrome.types.ChromeSetting).get({}, callback);
      });
      result[key] = details;
    } catch {
      /* setting unavailable */
    }
  }

  return result;
}

function settingsContentEqual(a: SettingsSyncState, b: SettingsSyncState): boolean {
  return (
    stableStringify(a.privacy) === stableStringify(b.privacy) &&
    stableStringify(a.fontSettings) === stableStringify(b.fontSettings) &&
    stableStringify(a.accessibilityFeatures ?? {}) === stableStringify(b.accessibilityFeatures ?? {}) &&
    stableStringify(a.contentSettings) === stableStringify(b.contentSettings)
  );
}

export async function captureSettingsState(
  deviceId: string,
  previous?: SettingsSyncState,
): Promise<SettingsSyncState> {
  const [privacy, fontSettings, contentSettings, accessibilityFeatures] = await Promise.all([
    capturePrivacySettings(),
    captureFontSettings(),
    captureContentSettings(),
    captureAccessibilityFeatures(),
  ]);

  const now = new Date().toISOString();
  const candidate: SettingsSyncState = {
    privacy,
    fontSettings,
    accessibilityFeatures,
    contentSettings,
    updatedAt: now,
    updatedByDeviceId: deviceId,
  };

  if (previous && settingsContentEqual(candidate, previous)) {
    candidate.updatedAt = previous.updatedAt;
    candidate.updatedByDeviceId = previous.updatedByDeviceId;
    candidate.fieldMeta = previous.fieldMeta;
    return candidate;
  }

  candidate.fieldMeta = buildFieldMeta(candidate, deviceId, now, previous);
  const latestField = Object.values(candidate.fieldMeta).reduce(
    (latest, field) => (field.updatedAt > latest ? field.updatedAt : latest),
    now,
  );
  candidate.updatedAt = latestField;
  return candidate;
}

async function applyPrivacySettings(privacy: Record<string, unknown>): Promise<void> {
  for (const [category, settings] of Object.entries(privacy)) {
    const cat = chrome.privacy[category as keyof typeof chrome.privacy];
    if (!cat || typeof settings !== 'object' || !settings) continue;
    for (const [key, details] of Object.entries(settings as Record<string, unknown>)) {
      const setting = (cat as unknown as Record<string, chrome.types.ChromeSetting>)[key];
      if (!setting?.get || !setting.set) continue;
      const desired = details as { value?: unknown };
      if (desired.value === undefined) continue;

      try {
        const current = await new Promise<{ levelOfControl?: string }>((resolve) => {
          setting.get({}, resolve);
        });
        if (current.levelOfControl !== 'controllable_by_this_extension') continue;

        await new Promise<void>((resolve, reject) => {
          setting.set({ value: desired.value }, () => {
            if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
            else resolve();
          });
        });
      } catch {
        /* cannot set */
      }
    }
  }
}

async function applyFontSettings(fontSettings: Record<string, unknown>): Promise<void> {
  if (fontSettings.font) {
    try {
      const font = fontSettings.font as { fontId?: string };
      if (font.fontId) {
        await new Promise<void>((resolve) => {
          chrome.fontSettings.setFont({ ...FONT_DETAILS, fontId: font.fontId! }, resolve);
        });
      }
    } catch {
      /* unavailable */
    }
  }

  if (fontSettings.defaultFontSize) {
    try {
      const fs = fontSettings.defaultFontSize as { pixelSize?: number };
      if (fs.pixelSize) {
        await new Promise<void>((resolve) => {
          chrome.fontSettings.setDefaultFontSize({ pixelSize: fs.pixelSize! }, resolve);
        });
      }
    } catch {
      /* unavailable */
    }
  }

  if (fontSettings.defaultFixedFontSize) {
    try {
      const fs = fontSettings.defaultFixedFontSize as { pixelSize?: number };
      if (fs.pixelSize) {
        await new Promise<void>((resolve) => {
          chrome.fontSettings.setDefaultFixedFontSize({ pixelSize: fs.pixelSize! }, resolve);
        });
      }
    } catch {
      /* unavailable */
    }
  }
}

async function applyContentSettings(_entries: ContentSettingEntry[]): Promise<void> {
  /* intentionally skipped — not profile-level settings */
}

async function applyAccessibilityFeatures(
  accessibilityFeatures: Record<string, unknown>,
): Promise<void> {
  const features = chrome.accessibilityFeatures;
  if (!features) return;

  for (const [key, details] of Object.entries(accessibilityFeatures)) {
    const setting = (features as unknown as Record<string, chrome.types.ChromeSetting>)[key];
    if (!setting?.get || !setting.set) continue;
    const desired = details as { value?: unknown };
    if (desired.value === undefined) continue;

    try {
      const current = await new Promise<{ levelOfControl?: string }>((resolve) => {
        setting.get({}, resolve);
      });
      if (current.levelOfControl !== 'controllable_by_this_extension') continue;

      await new Promise<void>((resolve, reject) => {
        setting.set({ value: desired.value }, () => {
          if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
          else resolve();
        });
      });
    } catch {
      /* cannot set */
    }
  }
}

export async function applySettingsState(state: SettingsSyncState): Promise<void> {
  await applyPrivacySettings(state.privacy);
  await applyFontSettings(state.fontSettings);
  await applyAccessibilityFeatures(state.accessibilityFeatures ?? {});
  await applyContentSettings(state.contentSettings);
}

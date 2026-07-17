/** Sync categories supported in v1 */
export type SyncCategory = 'bookmarks' | 'extensions' | 'settings' | 'workspaces' | 'themes';

export const SYNC_CATEGORIES: SyncCategory[] = [
  'bookmarks',
  'extensions',
  'settings',
  'workspaces',
  'themes',
];

/** Device info stored locally and on server */
export interface DeviceInfo {
  deviceId: string;
  label: string;
  createdAt: string;
}

/** Pairing: start response */
export interface PairStartResponse {
  groupId: string;
  pairingCode: string;
  deviceToken: string;
  deviceId: string;
  expiresAt: string;
  passphraseSalt: string;
}

/** Pairing: complete request */
export interface PairCompleteRequest {
  pairingCode: string;
  label: string;
}

/** Pairing: complete response */
export interface PairCompleteResponse {
  groupId: string;
  deviceToken: string;
  deviceId: string;
  passphraseSalt: string;
}

/** Encrypted state blob stored on server */
export interface EncryptedState {
  version: number;
  ciphertext: string;
  iv: string;
  updatedAt: string;
  updatedByDeviceId: string;
}

/** GET /state response */
export interface GetStateResponse {
  state: EncryptedState | null;
  snapshots: EncryptedState[];
}

/** PUT /state request */
export interface PutStateRequest {
  expectedVersion: number;
  ciphertext: string;
  iv: string;
}

/** PUT /state response */
export interface PutStateResponse {
  version: number;
  updatedAt: string;
}

export interface GroupSaltResponse {
  salt: string | null;
}

/** SSE event payload */
export interface StateChangedEvent {
  type: 'state_changed';
  version: number;
  updatedAt: string;
  updatedByDeviceId: string;
}

export type ServerEvent = StateChangedEvent;

/** API error shape */
export interface ApiError {
  error: string;
  code?: string;
}

/** --- Decrypted sync payload (inside E2E encrypted blob) --- */

export interface SyncPayload {
  schemaVersion: number;
  bookmarks?: BookmarkSyncState;
  extensions?: ExtensionSyncState;
  settings?: SettingsSyncState;
  workspaces?: WorkspaceSyncState;
  theme?: ThemeSyncState;
}

export const SYNC_SCHEMA_VERSION = 1;

/** Bookmark sync state */
export interface BookmarkSyncState {
  items: BookmarkSyncItem[];
  tombstones: BookmarkTombstone[];
}

export interface BookmarkSyncItem {
  syncId: string;
  parentSyncId: string | null;
  title: string;
  url?: string;
  index: number;
  updatedAt: string;
  updatedByDeviceId: string;
}

export interface BookmarkTombstone {
  syncId: string;
  deletedAt: string;
  deletedByDeviceId: string;
}

/** Local bookmark ID mapping */
export interface BookmarkIdMap {
  [localId: string]: string;
}

export interface SyncIdToLocalMap {
  [syncId: string]: string;
}

/** Extension list sync */
export interface ExtensionSyncState {
  extensions: ExtensionSyncItem[];
  updatedAt: string;
  updatedByDeviceId: string;
}

export interface ExtensionSyncItem {
  id: string;
  name: string;
  version: string;
  enabled: boolean;
  installType: string;
  homepageUrl?: string;
  updateUrl?: string;
  updatedAt: string;
  updatedByDeviceId: string;
}

/** Per-field metadata for settings merge */
export interface SettingsFieldMeta {
  updatedAt: string;
  updatedByDeviceId: string;
}

/** Settings sync (privacy, font, accessibility, content settings) */
export interface SettingsSyncState {
  privacy: Record<string, unknown>;
  fontSettings: Record<string, unknown>;
  accessibilityFeatures: Record<string, unknown>;
  contentSettings: ContentSettingEntry[];
  updatedAt: string;
  updatedByDeviceId: string;
  fieldMeta?: Record<string, SettingsFieldMeta>;
}

export interface ContentSettingEntry {
  primaryPattern: string;
  secondaryPattern?: string;
  setting: string;
  scope: string;
}

/** Named workspace: saved windows, tabs, and tab groups */
export interface WorkspaceTab {
  url: string;
  title: string;
  pinned: boolean;
  index: number;
  groupRef?: string;
}

export interface WorkspaceGroup {
  ref: string;
  title: string;
  color: string;
  collapsed: boolean;
}

export interface WorkspaceWindow {
  tabs: WorkspaceTab[];
  groups: WorkspaceGroup[];
}

export interface Workspace {
  id: string;
  name: string;
  createdByDeviceId: string;
  updatedAt: string;
  windows: WorkspaceWindow[];
}

export interface WorkspaceTombstone {
  id: string;
  deletedAt: string;
  deletedByDeviceId?: string;
}

export interface WorkspaceSyncState {
  workspaces: Workspace[];
  tombstones: WorkspaceTombstone[];
}

/** Active Chrome theme (best-effort via management API) */
export interface ThemeSyncState {
  themeId?: string;
  themeName?: string;
  updatedAt: string;
  updatedByDeviceId: string;
}

/** Conflict journal entry for recoverable merges */
export interface ConflictEntry {
  category: SyncCategory;
  syncId: string;
  localVersion: unknown;
  remoteVersion: unknown;
  winner: 'local' | 'remote';
  resolvedAt: string;
}

/** Local passphrase verifier (encrypted blob, no network needed to unlock) */
export interface PassphraseVerifier {
  ciphertext: string;
  iv: string;
}

/** Local extension config stored in chrome.storage */
export interface LocalConfig {
  serverUrl: string;
  deviceToken?: string;
  deviceId?: string;
  groupId?: string;
  deviceLabel?: string;
  passphraseSalt?: string;
  passphraseVerifier?: PassphraseVerifier;
  syncEnabled: Record<SyncCategory, boolean>;
  lastSyncedVersion?: number;
  lastSyncedAt?: string;
  lastSyncError?: string;
}

export const DEFAULT_SYNC_ENABLED: Record<SyncCategory, boolean> = {
  bookmarks: true,
  extensions: true,
  settings: true,
  workspaces: true,
  themes: true,
};

/** Merge result from 3-way sync */
export interface MergeResult<T> {
  merged: T;
  conflicts: ConflictEntry[];
  hasChanges: boolean;
}

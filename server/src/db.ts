import Database from 'better-sqlite3';
import { createHash, randomBytes } from 'crypto';
import { v4 as uuidv4 } from 'uuid';

const MAX_SNAPSHOTS = 10;
const PAIRING_CODE_TTL_MS = 15 * 60 * 1000;

export interface GroupRow {
  id: string;
  created_at: string;
}

export interface DeviceRow {
  id: string;
  group_id: string;
  token_hash: string;
  label: string;
  created_at: string;
  revoked_at: string | null;
}

export interface PairingCodeRow {
  code: string;
  group_id: string;
  expires_at: string;
  used_at: string | null;
}

export interface StateRow {
  group_id: string;
  version: number;
  ciphertext: string;
  iv: string;
  updated_at: string;
  updated_by_device_id: string;
}

export interface SnapshotRow {
  id: number;
  group_id: string;
  version: number;
  ciphertext: string;
  iv: string;
  updated_at: string;
  updated_by_device_id: string;
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function generateToken(): string {
  return randomBytes(32).toString('base64url');
}

export function generatePairingCode(): string {
  return randomBytes(4).toString('hex').toUpperCase();
}

export class Db {
  private db: Database.Database;

  constructor(path: string) {
    this.db = new Database(path);
    this.db.pragma('journal_mode = WAL');
    this.migrate();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS groups (
        id TEXT PRIMARY KEY,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS devices (
        id TEXT PRIMARY KEY,
        group_id TEXT NOT NULL REFERENCES groups(id),
        token_hash TEXT NOT NULL UNIQUE,
        label TEXT NOT NULL,
        created_at TEXT NOT NULL,
        revoked_at TEXT
      );

      CREATE TABLE IF NOT EXISTS pairing_codes (
        code TEXT PRIMARY KEY,
        group_id TEXT NOT NULL REFERENCES groups(id),
        expires_at TEXT NOT NULL,
        used_at TEXT
      );

      CREATE TABLE IF NOT EXISTS states (
        group_id TEXT PRIMARY KEY REFERENCES groups(id),
        version INTEGER NOT NULL DEFAULT 0,
        ciphertext TEXT NOT NULL,
        iv TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        updated_by_device_id TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS state_snapshots (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        group_id TEXT NOT NULL REFERENCES groups(id),
        version INTEGER NOT NULL,
        ciphertext TEXT NOT NULL,
        iv TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        updated_by_device_id TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_devices_token ON devices(token_hash);
      CREATE INDEX IF NOT EXISTS idx_snapshots_group ON state_snapshots(group_id, version DESC);
    `);

    const groupColumns = this.db.prepare(`PRAGMA table_info(groups)`).all() as Array<{ name: string }>;
    if (!groupColumns.some((c) => c.name === 'passphrase_salt')) {
      this.db.exec(`ALTER TABLE groups ADD COLUMN passphrase_salt TEXT`);
    }
  }

  createGroup(): {
    groupId: string;
    deviceId: string;
    deviceToken: string;
    pairingCode: string;
    expiresAt: string;
    passphraseSalt: string;
  } {
    const groupId = uuidv4();
    const deviceId = uuidv4();
    const deviceToken = generateToken();
    const pairingCode = generatePairingCode();
    const passphraseSalt = randomBytes(16).toString('base64');
    const now = new Date().toISOString();
    const expiresAt = new Date(Date.now() + PAIRING_CODE_TTL_MS).toISOString();

    const tx = this.db.transaction(() => {
      this.db
        .prepare('INSERT INTO groups (id, created_at, passphrase_salt) VALUES (?, ?, ?)')
        .run(groupId, now, passphraseSalt);
      this.db.prepare(
        'INSERT INTO devices (id, group_id, token_hash, label, created_at) VALUES (?, ?, ?, ?, ?)',
      ).run(deviceId, groupId, hashToken(deviceToken), 'Primary device', now);
      this.db.prepare(
        'INSERT INTO pairing_codes (code, group_id, expires_at) VALUES (?, ?, ?)',
      ).run(pairingCode, groupId, expiresAt);
    });
    tx();

    return { groupId, deviceId, deviceToken, pairingCode, expiresAt, passphraseSalt };
  }

  completePairing(
    code: string,
    label: string,
  ): { groupId: string; deviceId: string; deviceToken: string; passphraseSalt: string } | null {
    const row = this.db.prepare(
      'SELECT * FROM pairing_codes WHERE code = ? AND used_at IS NULL',
    ).get(code.toUpperCase()) as PairingCodeRow | undefined;

    if (!row) return null;
    if (new Date(row.expires_at).getTime() < Date.now()) return null;

    const deviceId = uuidv4();
    const deviceToken = generateToken();
    const now = new Date().toISOString();

    const tx = this.db.transaction(() => {
      this.db.prepare('UPDATE pairing_codes SET used_at = ? WHERE code = ?').run(now, row.code);
      this.db.prepare(
        'INSERT INTO devices (id, group_id, token_hash, label, created_at) VALUES (?, ?, ?, ?, ?)',
      ).run(deviceId, row.group_id, hashToken(deviceToken), label, now);
    });
    tx();

    const passphraseSalt = this.getGroupSalt(row.group_id) ?? (() => {
      const salt = randomBytes(16).toString('base64');
      this.setGroupSalt(row.group_id, salt);
      return salt;
    })();

    return { groupId: row.group_id, deviceId, deviceToken, passphraseSalt };
  }

  getDeviceByToken(token: string): DeviceRow | null {
    const row = this.db.prepare(
      'SELECT * FROM devices WHERE token_hash = ? AND revoked_at IS NULL',
    ).get(hashToken(token)) as DeviceRow | undefined;
    return row ?? null;
  }

  getState(groupId: string): StateRow | null {
    const row = this.db.prepare('SELECT * FROM states WHERE group_id = ?').get(groupId) as StateRow | undefined;
    return row ?? null;
  }

  getSnapshots(groupId: string, limit = MAX_SNAPSHOTS): SnapshotRow[] {
    return this.db.prepare(
      'SELECT * FROM state_snapshots WHERE group_id = ? ORDER BY version DESC LIMIT ?',
    ).all(groupId, limit) as SnapshotRow[];
  }

  putState(
    groupId: string,
    deviceId: string,
    expectedVersion: number,
    ciphertext: string,
    iv: string,
  ): { ok: true; version: number; updatedAt: string } | { ok: false; currentVersion: number } {
    const existing = this.getState(groupId);
    const currentVersion = existing?.version ?? 0;

    if (expectedVersion !== currentVersion) {
      return { ok: false, currentVersion };
    }

    const newVersion = currentVersion + 1;
    const now = new Date().toISOString();

    const tx = this.db.transaction(() => {
      if (existing) {
        this.db.prepare(
          'INSERT INTO state_snapshots (group_id, version, ciphertext, iv, updated_at, updated_by_device_id) VALUES (?, ?, ?, ?, ?, ?)',
        ).run(groupId, existing.version, existing.ciphertext, existing.iv, existing.updated_at, existing.updated_by_device_id);

        this.db.prepare(
          'UPDATE states SET version = ?, ciphertext = ?, iv = ?, updated_at = ?, updated_by_device_id = ? WHERE group_id = ?',
        ).run(newVersion, ciphertext, iv, now, deviceId, groupId);
      } else {
        this.db.prepare(
          'INSERT INTO states (group_id, version, ciphertext, iv, updated_at, updated_by_device_id) VALUES (?, ?, ?, ?, ?, ?)',
        ).run(groupId, newVersion, ciphertext, iv, now, deviceId);
      }

      const count = (this.db.prepare(
        'SELECT COUNT(*) as c FROM state_snapshots WHERE group_id = ?',
      ).get(groupId) as { c: number }).c;

      if (count > MAX_SNAPSHOTS) {
        this.db.prepare(`
          DELETE FROM state_snapshots WHERE id IN (
            SELECT id FROM state_snapshots WHERE group_id = ? ORDER BY version ASC LIMIT ?
          )
        `).run(groupId, count - MAX_SNAPSHOTS);
      }
    });
    tx();

    return { ok: true, version: newVersion, updatedAt: now };
  }

  getDevices(groupId: string): DeviceRow[] {
    return this.db.prepare(
      'SELECT * FROM devices WHERE group_id = ? AND revoked_at IS NULL ORDER BY created_at',
    ).all(groupId) as DeviceRow[];
  }

  getGroupSalt(groupId: string): string | null {
    const row = this.db.prepare('SELECT passphrase_salt FROM groups WHERE id = ?').get(groupId) as
      | { passphrase_salt: string | null }
      | undefined;
    return row?.passphrase_salt ?? null;
  }

  setGroupSalt(groupId: string, salt: string): void {
    const existing = this.getGroupSalt(groupId);
    if (existing) return;
    this.db.prepare('UPDATE groups SET passphrase_salt = ? WHERE id = ?').run(salt, groupId);
  }

  /** Test helper: simulate groups created before passphrase_salt existed. */
  resetGroupSaltForTest(groupId: string): void {
    this.db.prepare('UPDATE groups SET passphrase_salt = NULL WHERE id = ?').run(groupId);
  }

  close(): void {
    this.db.close();
  }
}

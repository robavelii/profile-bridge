import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { join } from 'node:path';
import { mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { Db } from './db.js';

describe('Db', () => {
  let dbPath: string;
  let db: Db;

  beforeEach(() => {
    dbPath = join(tmpdir(), `profile-bridge-test-${Date.now()}.db`);
    mkdirSync(tmpdir(), { recursive: true });
    db = new Db(dbPath);
  });

  afterEach(() => {
    db.close();
    try {
      rmSync(dbPath);
    } catch {
      // ignore
    }
  });

  it('creates group and completes pairing', () => {
    const start = db.createGroup();
    assert.ok(start.groupId);
    assert.equal(start.pairingCode.length, 8);
    assert.ok(start.passphraseSalt);

    const joined = db.completePairing(start.pairingCode, 'Second device');
    assert.ok(joined);
    assert.equal(joined!.groupId, start.groupId);
    assert.equal(joined!.passphraseSalt, start.passphraseSalt);

    const device = db.getDeviceByToken(joined!.deviceToken);
    assert.equal(device?.label, 'Second device');
  });

  it('returns shared salt from group at pair time', () => {
    const start = db.createGroup();
    assert.equal(db.getGroupSalt(start.groupId), start.passphraseSalt);

    const joined = db.completePairing(start.pairingCode, 'Second device');
    assert.equal(db.getGroupSalt(start.groupId), joined!.passphraseSalt);
  });

  it('setGroupSalt is write-once', () => {
    const start = db.createGroup();
    db.setGroupSalt(start.groupId, 'first-salt');
    db.setGroupSalt(start.groupId, 'second-salt');
    assert.equal(db.getGroupSalt(start.groupId), start.passphraseSalt);
  });

  it('completePairing backfills salt for legacy groups', () => {
    const start = db.createGroup();
    db.resetGroupSaltForTest(start.groupId);
    const joined = db.completePairing(start.pairingCode, 'Legacy joiner');
    assert.ok(joined);
    assert.ok(joined!.passphraseSalt);
    assert.equal(db.getGroupSalt(start.groupId), joined!.passphraseSalt);
  });

  it('rejects expired pairing code reuse', () => {
    const start = db.createGroup();
    db.completePairing(start.pairingCode, 'Device 2');
    const retry = db.completePairing(start.pairingCode, 'Device 3');
    assert.equal(retry, null);
  });

  it('stores and retrieves encrypted state with versioning', () => {
    const start = db.createGroup();
    const device = db.getDeviceByToken(start.deviceToken)!;

    const r1 = db.putState(start.groupId, device.id, 0, 'cipher1', 'iv1');
    assert.equal(r1.ok, true);
    if (r1.ok) assert.equal(r1.version, 1);

    const state = db.getState(start.groupId);
    assert.equal(state?.version, 1);
    assert.equal(state?.ciphertext, 'cipher1');

    const r2 = db.putState(start.groupId, device.id, 1, 'cipher2', 'iv2');
    assert.equal(r2.ok, true);

    const snapshots = db.getSnapshots(start.groupId);
    assert.equal(snapshots.length, 1);
    assert.equal(snapshots[0]?.ciphertext, 'cipher1');
  });

  it('rejects version conflict', () => {
    const start = db.createGroup();
    const device = db.getDeviceByToken(start.deviceToken)!;

    db.putState(start.groupId, device.id, 0, 'c1', 'iv1');
    const conflict = db.putState(start.groupId, device.id, 0, 'c2', 'iv2');
    assert.equal(conflict.ok, false);
    if (!conflict.ok) assert.equal(conflict.currentVersion, 1);
  });
});

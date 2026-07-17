#!/usr/bin/env node
/**
 * Integration test: simulates two Chrome profiles syncing through the server.
 * Run with: npm run test:e2e
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { webcrypto } from 'node:crypto';

const SERVER_URL = process.env.SERVER_URL ?? 'http://localhost:3847';
const PBKDF2_ITERATIONS = 600_000;
const PASSPHRASE = 'integration-test-passphrase';
const crypto = webcrypto;

function toBase64(buffer) {
  return Buffer.from(buffer).toString('base64');
}

function fromBase64(b64) {
  return Buffer.from(b64, 'base64');
}

async function deriveKey(passphrase, saltB64) {
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(passphrase),
    'PBKDF2',
    false,
    ['deriveKey'],
  );
  return crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: fromBase64(saltB64),
      iterations: PBKDF2_ITERATIONS,
      hash: 'SHA-256',
    },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

async function encryptPayload(passphrase, saltB64, plaintext) {
  const key = await deriveKey(passphrase, saltB64);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    new TextEncoder().encode(plaintext),
  );
  return {
    iv: toBase64(iv),
    ciphertext: toBase64(new Uint8Array(encrypted)),
  };
}

async function decryptPayload(passphrase, saltB64, ciphertext, iv) {
  const key = await deriveKey(passphrase, saltB64);
  const decrypted = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: fromBase64(iv) },
    key,
    fromBase64(ciphertext),
  );
  return new TextDecoder().decode(decrypted);
}

async function request(method, path, body, token) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined && body !== null) {
    headers['Content-Type'] = 'application/json';
  }

  const res = await fetch(`${SERVER_URL}${path}`, {
    method,
    headers,
    body: body !== undefined && body !== null ? JSON.stringify(body) : undefined,
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const error = new Error(`${method} ${path} → ${res.status}: ${JSON.stringify(data)}`);
    error.status = res.status;
    throw error;
  }
  return data;
}

async function runTests() {
  console.log('profile-bridge E2E integration test\n');

  const health = await request('GET', '/health');
  console.log('✓ Health:', health.status);

  const profileA = await request('POST', '/pair/start');
  console.log('✓ Profile A created group:', profileA.groupId);
  console.log('  Pairing code:', profileA.pairingCode);
  assertTruthy(profileA.passphraseSalt, 'Pair start should return group salt');

  const profileB = await request('POST', '/pair/complete', {
    pairingCode: profileA.pairingCode,
    label: 'Profile B',
  });
  console.log('✓ Profile B joined group:', profileB.groupId);
  assertEqual(profileB.groupId, profileA.groupId, 'Group IDs must match');
  assertEqual(profileB.passphraseSalt, profileA.passphraseSalt, 'Both profiles must share salt');

  const saltResponseA = await request('GET', '/group/salt', null, profileA.deviceToken);
  assertEqual(saltResponseA.salt, profileA.passphraseSalt, 'Stored salt should match pair response');

  const bookmarkStateA = {
    schemaVersion: 1,
    bookmarks: {
      items: [{
        syncId: 'pb-bookmarks-bar',
        parentSyncId: '__root__',
        title: 'Bookmarks bar',
        index: 0,
        updatedAt: '2026-01-01T00:00:00.000Z',
        updatedByDeviceId: profileA.deviceId,
      }, {
        syncId: 'sync-1',
        parentSyncId: 'pb-bookmarks-bar',
        title: 'Example',
        url: 'https://example.com',
        index: 0,
        updatedAt: '2026-01-01T00:00:00.000Z',
        updatedByDeviceId: profileA.deviceId,
      }],
      tombstones: [],
    },
    extensions: {
      extensions: [],
      updatedAt: '2026-01-01T00:00:00.000Z',
      updatedByDeviceId: profileA.deviceId,
    },
    settings: {
      privacy: {},
      fontSettings: {},
      accessibilityFeatures: {},
      contentSettings: [],
      updatedAt: '2026-01-01T00:00:00.000Z',
      updatedByDeviceId: profileA.deviceId,
    },
    workspaces: {
      workspaces: [{
        id: 'ws-work',
        name: 'Work',
        createdByDeviceId: profileA.deviceId,
        updatedAt: '2026-01-01T00:00:00.000Z',
        windows: [{
          tabs: [{ url: 'https://example.com/work', title: 'Work', pinned: false, index: 0 }],
          groups: [],
        }],
      }],
      tombstones: [],
    },
    theme: {
      themeId: 'theme-default',
      themeName: 'Default',
      updatedAt: '2026-01-01T00:00:00.000Z',
      updatedByDeviceId: profileA.deviceId,
    },
  };

  const encryptedA = await encryptPayload(
    PASSPHRASE,
    profileA.passphraseSalt,
    JSON.stringify(bookmarkStateA),
  );
  const putA = await request(
    'PUT',
    '/state',
    { expectedVersion: 0, ...encryptedA },
    profileA.deviceToken,
  );
  console.log('✓ Profile A pushed encrypted state v' + putA.version);

  const stateB = await request('GET', '/state', null, profileB.deviceToken);
  console.log('✓ Profile B pulled state v' + stateB.state.version);
  assertEqual(stateB.state.version, 1, 'Version should be 1');

  const decryptedB = JSON.parse(
    await decryptPayload(
      PASSPHRASE,
      profileB.passphraseSalt,
      stateB.state.ciphertext,
      stateB.state.iv,
    ),
  );
  assertEqual(decryptedB.bookmarks.items.length, 2, 'Profile B should decrypt bookmark payload');
  assertEqual(decryptedB.bookmarks.items[1].url, 'https://example.com', 'Bookmark URL preserved');
  assertEqual(decryptedB.workspaces.workspaces.length, 1, 'Profile B should decrypt workspace payload');
  assertEqual(decryptedB.theme.themeId, 'theme-default', 'Theme preserved');

  const bookmarkStateB = {
    ...decryptedB,
    extensions: {
      extensions: [{
        id: 'ext-abc',
        name: 'Test Extension',
        version: '1.0',
        enabled: true,
        installType: 'normal',
        updatedAt: '2026-01-02T00:00:00.000Z',
        updatedByDeviceId: profileB.deviceId,
      }],
      updatedAt: '2026-01-02T00:00:00.000Z',
      updatedByDeviceId: profileB.deviceId,
    },
  };

  const encryptedB = await encryptPayload(
    PASSPHRASE,
    profileB.passphraseSalt,
    JSON.stringify(bookmarkStateB),
  );
  const putB = await request(
    'PUT',
    '/state',
    { expectedVersion: 1, ...encryptedB },
    profileB.deviceToken,
  );
  console.log('✓ Profile B pushed merged encrypted state v' + putB.version);

  let conflictCaught = false;
  try {
    await request(
      'PUT',
      '/state',
      { expectedVersion: 0, ...(await encryptPayload(PASSPHRASE, profileA.passphraseSalt, JSON.stringify({ stale: true }))) },
      profileA.deviceToken,
    );
  } catch (err) {
    if (err.status === 409) {
      conflictCaught = true;
      console.log('✓ Version conflict detected (409) as expected');
    } else {
      throw err;
    }
  }
  assertTruthy(conflictCaught, 'Should have gotten version conflict');

  const stateAfterSync = await request('GET', '/state', null, profileA.deviceToken);
  console.log('✓ Snapshots available:', stateAfterSync.snapshots.length);

  const devices = await request('GET', '/devices', null, profileA.deviceToken);
  console.log('✓ Devices paired:', devices.devices.length);
  assertEqual(devices.devices.length, 2, 'Should have 2 devices');

  console.log('\nAll E2E tests passed!');
}

function assertEqual(actual, expected, message) {
  if (actual !== expected) {
    throw new Error(`${message}: expected ${expected}, got ${actual}`);
  }
}

function assertTruthy(value, message) {
  if (!value) throw new Error(message);
}

async function ensureServer() {
  try {
    await request('GET', '/health');
    return null;
  } catch {
    console.log('Starting embedded test server...');
    const dir = mkdtempSync(join(tmpdir(), 'pb-test-'));
    const dbPath = join(dir, 'test.db');

    const proc = spawn('npx', ['tsx', 'src/index.ts'], {
      cwd: join(import.meta.dirname, '..', 'server'),
      env: { ...process.env, PORT: '3847', DB_PATH: dbPath },
      stdio: 'pipe',
    });

    for (let i = 0; i < 30; i++) {
      await new Promise((r) => setTimeout(r, 500));
      try {
        await request('GET', '/health');
        console.log('Embedded server ready\n');
        return { proc, dir };
      } catch {
        // retry
      }
    }
    proc.kill();
    throw new Error('Server failed to start');
  }
}

const server = await ensureServer();
try {
  await runTests();
} finally {
  if (server) {
    server.proc.kill();
    rmSync(server.dir, { recursive: true, force: true });
  }
}

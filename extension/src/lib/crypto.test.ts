import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { decryptPayload, encryptPayload, verifyPassphrase, createPassphraseVerifier, PASSPHRASE_VERIFIER_PLAINTEXT } from './crypto.js';

describe('crypto', () => {
  it('verifies passphrase and round-trips encrypted payloads', async () => {
    const salt = 'c2FsdC1leGFtcGxlMTIzNA==';
    const passphrase = 'test-passphrase-123';
    const payload = JSON.stringify({ hello: 'world', count: 42 });
    const encrypted = await encryptPayload(passphrase, salt, payload);

    assert.equal(
      await verifyPassphrase(passphrase, salt, encrypted.ciphertext, encrypted.iv),
      true,
    );
    assert.equal(
      await verifyPassphrase('wrong', salt, encrypted.ciphertext, encrypted.iv),
      false,
    );

    const decrypted = await decryptPayload(
      passphrase,
      salt,
      encrypted.ciphertext,
      encrypted.iv,
    );
    assert.deepEqual(JSON.parse(decrypted), { hello: 'world', count: 42 });
  });

  it('creates and verifies passphrase verifier blob', async () => {
    const salt = 'c2FsdC1leGFtcGxlMTIzNA==';
    const passphrase = 'test-passphrase-123';
    const verifier = await createPassphraseVerifier(passphrase, salt);
    assert.equal(await verifyPassphrase(passphrase, salt, verifier.ciphertext, verifier.iv), true);
    assert.equal(await verifyPassphrase('wrong', salt, verifier.ciphertext, verifier.iv), false);
    const decrypted = await decryptPayload(passphrase, salt, verifier.ciphertext, verifier.iv);
    assert.equal(decrypted, PASSPHRASE_VERIFIER_PLAINTEXT);
  });
});

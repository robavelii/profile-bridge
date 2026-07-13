const PBKDF2_ITERATIONS = 600_000;
const SALT_BYTES = 16;

function toBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]!);
  return btoa(binary);
}

function fromBase64(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function bufferSource(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

export function generateSalt(): string {
  const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES));
  return toBase64(bufferSource(salt));
}

async function deriveKey(passphrase: string, saltB64: string): Promise<CryptoKey> {
  const enc = new TextEncoder();
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    enc.encode(passphrase),
    'PBKDF2',
    false,
    ['deriveKey'],
  );
  return crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: bufferSource(fromBase64(saltB64)),
      iterations: PBKDF2_ITERATIONS,
      hash: 'SHA-256',
    },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export async function encryptPayload(
  passphrase: string,
  salt: string,
  plaintext: string,
): Promise<{ ciphertext: string; iv: string }> {
  const key = await deriveKey(passphrase, salt);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const enc = new TextEncoder();
  const encrypted = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    enc.encode(plaintext),
  );
  return {
    ciphertext: toBase64(encrypted),
    iv: toBase64(bufferSource(iv)),
  };
}

export async function decryptPayload(
  passphrase: string,
  salt: string,
  ciphertext: string,
  iv: string,
): Promise<string> {
  const key = await deriveKey(passphrase, salt);
  const decrypted = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: bufferSource(fromBase64(iv)) },
    key,
    bufferSource(fromBase64(ciphertext)),
  );
  return new TextDecoder().decode(decrypted);
}

export const PASSPHRASE_VERIFIER_PLAINTEXT = '{"profile-bridge":"verifier-v1"}';

export async function verifyPassphrase(
  passphrase: string,
  salt: string,
  ciphertext: string,
  iv: string,
): Promise<boolean> {
  try {
    await decryptPayload(passphrase, salt, ciphertext, iv);
    return true;
  } catch {
    return false;
  }
}

export async function createPassphraseVerifier(
  passphrase: string,
  salt: string,
): Promise<{ ciphertext: string; iv: string }> {
  return encryptPayload(passphrase, salt, PASSPHRASE_VERIFIER_PLAINTEXT);
}

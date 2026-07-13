import { generateSalt } from './crypto.js';
import { getConfig, saveConfig } from './storage.js';
import { ApiClient } from './api.js';

/** Ensure all devices in a group share the same PBKDF2 salt. */
export async function resolveGroupSalt(client: ApiClient): Promise<string> {
  const config = await getConfig();
  const remote = await client.getGroupSalt();

  if (remote.salt) {
    if (config.passphraseSalt !== remote.salt) {
      await saveConfig({ passphraseSalt: remote.salt });
    }
    return remote.salt;
  }

  const salt = config.passphraseSalt ?? generateSalt();
  const response = await client.setGroupSalt(salt);
  const adopted = response.salt ?? salt;
  if (config.passphraseSalt !== adopted) {
    await saveConfig({ passphraseSalt: adopted });
  }
  return adopted;
}

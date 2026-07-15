function send<T = unknown>(type: string, data: Record<string, unknown> = {}): Promise<T> {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage({ type, ...data }, (response) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      if (
        response &&
        typeof response === 'object' &&
        'ok' in response &&
        (response as { ok: boolean }).ok === false
      ) {
        reject(new Error((response as { error?: string }).error ?? 'Request failed'));
        return;
      }
      resolve(response as T);
    });
  });
}

function setStatus(msg: string): void {
  document.getElementById('status')!.textContent = msg;
}

async function loadConfig(): Promise<void> {
  const config = await chrome.storage.local.get('config');
  const c = config.config as { serverUrl?: string } | undefined;
  if (c?.serverUrl) {
    (document.getElementById('server-url') as HTMLInputElement).value = c.serverUrl;
  }
}

async function loadSnapshots(): Promise<void> {
  const result = await send<{ snapshots: Array<{ version: number; updatedAt: string }>; currentVersion: number }>('GET_SNAPSHOTS');
  const list = document.getElementById('snapshot-list')!;
  if (result.snapshots.length === 0) {
    list.innerHTML = '<li>No snapshots yet</li>';
    return;
  }
  list.innerHTML = result.snapshots.map((s) =>
    `<li>
      Version ${s.version} — ${new Date(s.updatedAt).toLocaleString()}
      ${s.version !== result.currentVersion ? `<button class="btn restore-btn" data-version="${s.version}">Restore</button>` : '<em>(current)</em>'}
    </li>`,
  ).join('');

  list.querySelectorAll('.restore-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const version = parseInt((btn as HTMLElement).dataset.version!, 10);
      const passphrase = (document.getElementById('unlock-passphrase') as HTMLInputElement).value;
      if (!passphrase) {
        setStatus('Enter passphrase first');
        return;
      }
      setStatus(`Restoring version ${version}…`);
      const result = await send<{ ok: boolean; error?: string }>('RESTORE_SNAPSHOT', { version, passphrase });
      setStatus(result.ok ? `Restored version ${version}` : (result.error ?? 'Restore failed'));
      await loadSnapshots();
    });
  });
}

async function loadConflicts(): Promise<void> {
  const conflicts = await send<Array<{ category: string; syncId: string; winner: string; resolvedAt: string }>>('GET_CONFLICTS');
  const list = document.getElementById('conflict-journal')!;
  if (conflicts.length === 0) {
    list.innerHTML = '<li>No conflicts recorded</li>';
    return;
  }
  list.innerHTML = conflicts.map((c) =>
    `<li>${c.category} — ${c.syncId.slice(0, 12)}… — ${c.winner} won at ${new Date(c.resolvedAt).toLocaleString()}</li>`,
  ).join('');
}

document.getElementById('btn-save-server')!.addEventListener('click', async () => {
  const url = (document.getElementById('server-url') as HTMLInputElement).value.trim();
  if (!url) {
    setStatus('Enter a server URL');
    return;
  }
  await send('SET_SERVER_URL', { url });
  setStatus('Server URL saved');
});

document.getElementById('btn-unlock')!.addEventListener('click', async () => {
  const passphrase = (document.getElementById('unlock-passphrase') as HTMLInputElement).value;
  if (!passphrase) {
    setStatus('Enter passphrase');
    return;
  }
  await send('UNLOCK', { passphrase });
  setStatus('Unlocked — sync enabled');
});

document.getElementById('btn-lock')!.addEventListener('click', async () => {
  await send('LOCK');
  setStatus('Locked');
});

document.getElementById('btn-load-ext-diff')!.addEventListener('click', async () => {
  const passphrase = (document.getElementById('unlock-passphrase') as HTMLInputElement).value;
  if (!passphrase) {
    setStatus('Enter passphrase to decrypt remote state');
    return;
  }
  setStatus('Loading extension diff…');
  const diff = await send<{
    missingLocally: Array<{ id: string; name: string }>;
    missingRemotely: Array<{ id: string; name: string }>;
    enabledDiffs: Array<{ item: { id: string; name: string }; localEnabled: boolean; remoteEnabled: boolean }>;
  }>('GET_EXTENSION_DIFF_FULL', { passphrase });

  const list = document.getElementById('ext-diff-list')!;
  const items: string[] = [];

  for (const ext of diff.missingLocally) {
    items.push(`<li>Missing here: <strong>${ext.name}</strong> — <a href="https://chromewebstore.google.com/detail/${ext.id}" target="_blank">Install</a></li>`);
  }
  for (const ext of diff.missingRemotely) {
    items.push(`<li>Only on this profile: ${ext.name}</li>`);
  }
  for (const d of diff.enabledDiffs) {
    items.push(`<li>${d.item.name}: local ${d.localEnabled ? 'on' : 'off'}, remote ${d.remoteEnabled ? 'on' : 'off'}</li>`);
  }

  list.innerHTML = items.length > 0 ? items.join('') : '<li>Profiles are in sync</li>';
  setStatus(
    diff.missingLocally.length > 0
      ? `${diff.missingLocally.length} extension(s) need install; enable state syncs automatically once installed`
      : 'Extension diff loaded',
  );
});

loadConfig();
loadSnapshots();
loadConflicts();

export {};

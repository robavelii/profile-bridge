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

async function loadWorkspaces(): Promise<void> {
  const list = document.getElementById('workspace-list')!;
  try {
    const result = await send<{ workspaces: Array<{ id: string; name: string; windows: Array<{ tabs: unknown[] }> }> }>(
      'LIST_WORKSPACES',
    );
    const workspaces = result.workspaces ?? [];
    if (workspaces.length === 0) {
      list.innerHTML = '<li>No saved workspaces yet</li>';
      return;
    }

    list.innerHTML = workspaces.map((workspace) => {
      const tabCount = workspace.windows.reduce((total, windowState) => total + windowState.tabs.length, 0);
      return `<li>
        <strong>${workspace.name}</strong> — ${tabCount} tab(s)
        <span class="workspace-actions">
          <button type="button" class="restore-workspace" data-id="${workspace.id}">Restore</button>
          <button type="button" class="danger delete-workspace" data-id="${workspace.id}">Delete</button>
        </span>
      </li>`;
    }).join('');

    list.querySelectorAll('.restore-workspace').forEach((button) => {
      button.addEventListener('click', async () => {
        const id = (button as HTMLElement).dataset.id!;
        setStatus('Restoring workspace…');
        try {
          await send('RESTORE_WORKSPACE', { id });
          setStatus('Workspace restored in new window(s)');
        } catch (err) {
          setStatus(err instanceof Error ? err.message : 'Restore failed');
        }
      });
    });

    list.querySelectorAll('.delete-workspace').forEach((button) => {
      button.addEventListener('click', async () => {
        const id = (button as HTMLElement).dataset.id!;
        try {
          await send('DELETE_WORKSPACE', { id });
          await loadWorkspaces();
          setStatus('Workspace deleted');
        } catch (err) {
          setStatus(err instanceof Error ? err.message : 'Delete failed');
        }
      });
    });
  } catch {
    list.innerHTML = '<li>Could not load workspaces</li>';
  }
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

document.getElementById('btn-save-workspace')!.addEventListener('click', async () => {
  const name = (document.getElementById('workspace-name') as HTMLInputElement).value.trim();
  if (!name) {
    setStatus('Enter a workspace name');
    return;
  }
  setStatus('Saving workspace…');
  try {
    await send('SAVE_WORKSPACE', { name });
    (document.getElementById('workspace-name') as HTMLInputElement).value = '';
    await loadWorkspaces();
    setStatus('Workspace saved and queued for sync');
  } catch (err) {
    setStatus(err instanceof Error ? err.message : 'Failed to save workspace');
  }
});

document.getElementById('btn-load-theme-diff')!.addEventListener('click', async () => {
  const passphrase = (document.getElementById('unlock-passphrase') as HTMLInputElement).value;
  if (!passphrase) {
    setStatus('Enter passphrase to decrypt remote state');
    return;
  }
  setStatus('Checking theme diff…');
  const diff = await send<{
    differs: boolean;
    remoteTheme?: { themeId?: string; themeName?: string };
    localTheme?: { themeId?: string; themeName?: string };
  }>('GET_THEME_DIFF_FULL', { passphrase });

  const result = document.getElementById('theme-diff-result')!;
  if (!diff.differs || !diff.remoteTheme?.themeId) {
    result.textContent = 'Themes match (or no remote theme detected).';
    setStatus('Theme diff loaded');
    return;
  }
  if (diff.localTheme?.themeId === diff.remoteTheme.themeId) {
    result.textContent = 'Themes match.';
    setStatus('Theme diff loaded');
    return;
  }

  result.innerHTML = `Other profile uses <strong>${diff.remoteTheme.themeName ?? 'a theme'}</strong>. <a href="https://chromewebstore.google.com/detail/${diff.remoteTheme.themeId}" target="_blank">Install theme</a>`;
  setStatus('Remote theme differs — install link shown');
});

loadConfig();
loadWorkspaces();
loadSnapshots();
loadConflicts();

export {};

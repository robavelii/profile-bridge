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

function show(id: string): void {
  document.getElementById(id)?.classList.remove('hidden');
}

function hide(id: string): void {
  document.getElementById(id)?.classList.add('hidden');
}

function showError(msg: string): void {
  const el = document.getElementById('error')!;
  el.textContent = msg;
  el.classList.remove('hidden');
}

function clearError(): void {
  const el = document.getElementById('error')!;
  el.classList.add('hidden');
}

function formatDate(iso?: string): string {
  if (!iso) return 'Never';
  return new Date(iso).toLocaleString();
}

async function loadThemeDiff(): Promise<void> {
  const summary = document.getElementById('theme-diff-summary')!;
  const link = document.getElementById('theme-install-link')!;

  try {
    const diff = await send<{
      differs: boolean;
      remoteTheme?: { themeId?: string; themeName?: string };
      localTheme?: { themeId?: string; themeName?: string };
    }>('GET_THEME_DIFF');

    if (!diff.differs || !diff.remoteTheme?.themeId) {
      hide('theme-diff');
      return;
    }

    if (diff.localTheme?.themeId === diff.remoteTheme.themeId) {
      hide('theme-diff');
      return;
    }

    show('theme-diff');
    summary.textContent = `Other profile uses ${diff.remoteTheme.themeName ?? 'a different theme'}. Install it here:`;
    link.innerHTML = `<a href="https://chromewebstore.google.com/detail/${diff.remoteTheme.themeId}" target="_blank">Install theme</a>`;
  } catch {
    hide('theme-diff');
  }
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
          <button type="button" data-restore="${workspace.id}">Restore</button>
          <button type="button" class="danger" data-delete="${workspace.id}">Delete</button>
        </span>
      </li>`;
    }).join('');

    list.querySelectorAll('[data-restore]').forEach((button) => {
      button.addEventListener('click', async () => {
        const id = (button as HTMLElement).dataset.restore!;
        try {
          await send('RESTORE_WORKSPACE', { id });
          clearError();
        } catch (err) {
          showError(err instanceof Error ? err.message : 'Restore failed');
        }
      });
    });

    list.querySelectorAll('[data-delete]').forEach((button) => {
      button.addEventListener('click', async () => {
        const id = (button as HTMLElement).dataset.delete!;
        try {
          await send('DELETE_WORKSPACE', { id });
          await loadWorkspaces();
        } catch (err) {
          showError(err instanceof Error ? err.message : 'Delete failed');
        }
      });
    });
  } catch {
    list.innerHTML = '<li>Could not load workspaces</li>';
  }
}

async function loadExtensionDiff(): Promise<void> {
  const summary = document.getElementById('ext-diff-summary')!;
  const list = document.getElementById('ext-missing-list')!;

  try {
    const diff = await send<{
      missingLocally: Array<{ id: string; name: string }>;
      enabledDiffs: Array<{ item: { id: string; name: string }; localEnabled: boolean; remoteEnabled: boolean }>;
    }>('GET_EXTENSION_DIFF');

    if (diff.missingLocally.length === 0 && diff.enabledDiffs.length === 0) {
      hide('extension-diff');
      return;
    }

    show('extension-diff');
    summary.textContent =
      'Missing extensions need a one-click install from the Web Store; enable state syncs automatically when installed.';
    list.innerHTML = [
      ...diff.missingLocally.map(
        (ext) =>
          `<li><a href="https://chromewebstore.google.com/detail/${ext.id}" target="_blank">Install ${ext.name}</a></li>`,
      ),
      ...diff.enabledDiffs.map(
        (entry) =>
          `<li>${entry.item.name}: local ${entry.localEnabled ? 'on' : 'off'}, remote ${entry.remoteEnabled ? 'on' : 'off'}</li>`,
      ),
    ].join('');
  } catch {
    hide('extension-diff');
  }
}

async function refresh(): Promise<void> {
  clearError();
  try {
    const status = await send<{
      isPaired: boolean;
      isPassphraseSet: boolean;
      isUnlocked: boolean;
      lastSyncedAt?: string;
      lastSyncedVersion?: number;
      lastSyncError?: string;
      syncEnabled: Record<string, boolean>;
    }>('GET_STATUS');

    const badge = document.getElementById('status-badge')!;
    hide('unpaired-view');
    hide('passphrase-view');
    hide('synced-view');

    const pairingVisible = !document
      .getElementById('pairing-code-display')
      ?.classList.contains('hidden');

    if (!status.isPaired) {
      badge.textContent = 'Unpaired';
      badge.className = 'badge unpaired';
      show('unpaired-view');
      return;
    }

    if (!status.isPassphraseSet || pairingVisible) {
      badge.textContent = pairingVisible ? 'Share code' : 'Setup';
      badge.className = 'badge unpaired';
      show('unpaired-view');
      show('create-panel');
      show('passphrase-view');
      if (pairingVisible) {
        document.getElementById('passphrase-view')!.querySelector('.hint')!.textContent =
          'Share the pairing code, then set the same encryption passphrase on both profiles.';
      }
      return;
    }

    if (!status.isUnlocked) {
      badge.textContent = 'Locked';
      badge.className = 'badge unpaired';
      show('passphrase-view');
      showError('Enter your passphrase below to enable sync');
      return;
    }

    if (status.lastSyncError) {
      badge.textContent = 'Error';
      badge.className = 'badge unpaired';
    } else {
      badge.textContent = 'Ready';
      badge.className = 'badge idle';
    }

    show('synced-view');

    document.getElementById('last-sync')!.textContent = formatDate(status.lastSyncedAt);
    document.getElementById('version')!.textContent = String(status.lastSyncedVersion ?? '—');

    if (status.lastSyncError) {
      showError(status.lastSyncError);
    }

    (document.getElementById('toggle-bookmarks') as HTMLInputElement).checked = status.syncEnabled.bookmarks;
    (document.getElementById('toggle-extensions') as HTMLInputElement).checked = status.syncEnabled.extensions;
    (document.getElementById('toggle-settings') as HTMLInputElement).checked = status.syncEnabled.settings;
    (document.getElementById('toggle-workspaces') as HTMLInputElement).checked = status.syncEnabled.workspaces;
    (document.getElementById('toggle-themes') as HTMLInputElement).checked = status.syncEnabled.themes;

    const conflicts = await send<Array<{ category: string; syncId: string; winner: string }>>('GET_CONFLICTS');
    const conflictList = document.getElementById('conflict-list')!;
    if (conflicts.length > 0) {
      show('conflicts');
      conflictList.innerHTML = conflicts.slice(0, 5).map((c) =>
        `<li>${c.category}: ${c.syncId.slice(0, 8)}… (${c.winner} won)</li>`,
      ).join('');
    } else {
      hide('conflicts');
    }

    if (status.syncEnabled.extensions) {
      await loadExtensionDiff();
    }
    if (status.syncEnabled.workspaces) {
      await loadWorkspaces();
    }
    if (status.syncEnabled.themes) {
      await loadThemeDiff();
    }
  } catch (err) {
    showError(err instanceof Error ? err.message : 'Failed to load status');
    document.getElementById('status-badge')!.textContent = 'Error';
    document.getElementById('status-badge')!.className = 'badge unpaired';
    show('unpaired-view');
  }
}

document.getElementById('tab-create')!.addEventListener('click', () => {
  document.getElementById('tab-create')!.classList.add('active');
  document.getElementById('tab-join')!.classList.remove('active');
  show('create-panel');
  hide('join-panel');
});

document.getElementById('tab-join')!.addEventListener('click', () => {
  document.getElementById('tab-join')!.classList.add('active');
  document.getElementById('tab-create')!.classList.remove('active');
  hide('create-panel');
  show('join-panel');
});

document.getElementById('btn-create')!.addEventListener('click', async () => {
  const btn = document.getElementById('btn-create') as HTMLButtonElement;
  btn.disabled = true;
  btn.textContent = 'Creating…';
  try {
    clearError();
    const result = await send<{ pairingCode: string }>('PAIR_START');
    if (!result?.pairingCode) {
      throw new Error('Server did not return a pairing code');
    }
    document.getElementById('pairing-code')!.textContent = result.pairingCode;
    show('pairing-code-display');
    document.getElementById('status-badge')!.textContent = 'Share code';
    document.getElementById('status-badge')!.className = 'badge idle';
    show('unpaired-view');
    show('create-panel');
    show('passphrase-view');
  } catch (err) {
    showError(err instanceof Error ? err.message : 'Failed to create group');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Create sync group';
  }
});

document.getElementById('btn-join')!.addEventListener('click', async () => {
  const code = (document.getElementById('join-code') as HTMLInputElement).value.trim();
  const label = (document.getElementById('join-label') as HTMLInputElement).value.trim();
  if (!code || !label) {
    showError('Enter pairing code and device label');
    return;
  }
  try {
    await send('PAIR_COMPLETE', { pairingCode: code, label });
    show('passphrase-view');
    await refresh();
  } catch (err) {
    showError(err instanceof Error ? err.message : 'Failed to join group');
  }
});

document.getElementById('btn-set-passphrase')!.addEventListener('click', async () => {
  const passphrase = (document.getElementById('passphrase') as HTMLInputElement).value;
  if (passphrase.length < 8) {
    showError('Passphrase must be at least 8 characters');
    return;
  }
  try {
    const action = (await send<{ isPassphraseSet?: boolean }>('GET_STATUS')).isPassphraseSet
      ? 'UNLOCK'
      : 'SET_PASSPHRASE';
    await send(action, { passphrase });
    (document.getElementById('passphrase') as HTMLInputElement).value = '';
    await refresh();
  } catch (err) {
    showError(err instanceof Error ? err.message : 'Failed to set passphrase');
  }
});

document.getElementById('btn-sync')!.addEventListener('click', async () => {
  const badge = document.getElementById('status-badge')!;
  badge.textContent = 'Syncing';
  badge.className = 'badge syncing';
  try {
    const result = await send<{ ok: boolean; error?: string }>('SYNC_NOW');
    if (!result.ok) showError(result.error ?? 'Sync failed');
    await refresh();
  } catch (err) {
    showError(err instanceof Error ? err.message : 'Sync failed');
    await refresh();
  }
});

document.getElementById('btn-save-workspace')!.addEventListener('click', async () => {
  const name = (document.getElementById('workspace-name') as HTMLInputElement).value.trim();
  if (!name) {
    showError('Enter a workspace name');
    return;
  }
  try {
    await send('SAVE_WORKSPACE', { name });
    (document.getElementById('workspace-name') as HTMLInputElement).value = '';
    await loadWorkspaces();
    clearError();
  } catch (err) {
    showError(err instanceof Error ? err.message : 'Failed to save workspace');
  }
});

document.getElementById('link-options')!.addEventListener('click', (e) => {
  e.preventDefault();
  chrome.runtime.openOptionsPage();
});

for (const [id, category] of [
  ['toggle-bookmarks', 'bookmarks'],
  ['toggle-extensions', 'extensions'],
  ['toggle-settings', 'settings'],
  ['toggle-workspaces', 'workspaces'],
  ['toggle-themes', 'themes'],
] as const) {
  document.getElementById(id)!.addEventListener('change', async (e) => {
    const enabled = (e.target as HTMLInputElement).checked;
    await send('SET_SYNC_ENABLED', { category, enabled });
  });
}

refresh();

export {};

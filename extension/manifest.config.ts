import type { ManifestV3Export } from '@crxjs/vite-plugin';

const manifest: ManifestV3Export = {
  manifest_version: 3,
  name: 'Profile Bridge',
  version: '0.1.0',
  description:
    'Sync bookmarks, extensions, settings, workspaces, and themes across Chrome profiles with end-to-end encryption.',
  permissions: [
    'bookmarks',
    'storage',
    'alarms',
    'management',
    'privacy',
    'fontSettings',
    'contentSettings',
    'tabs',
    'tabGroups',
    'accessibilityFeatures',
  ],
  host_permissions: ['<all_urls>'],
  background: {
    service_worker: 'src/background/service-worker.ts',
    type: 'module',
  },
  action: {
    default_popup: 'src/popup/popup.html',
    default_title: 'Profile Bridge',
  },
  options_ui: {
    page: 'src/options/options.html',
    open_in_tab: true,
  },
  icons: {
    '16': 'icons/icon16.png',
    '48': 'icons/icon48.png',
    '128': 'icons/icon128.png',
  },
};

export default manifest;

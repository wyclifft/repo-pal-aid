import { APP_VERSION } from '@/constants/appVersion';
import { getNairobiTimestampString } from '@/lib/utils';

const KEY_INSTALLED_VERSION = 'app_installed_version';
const KEY_LAST_UPDATE_TIME = 'app_last_apk_update_time';

/**
 * Initializes and checks the installed APK version against the current APP_VERSION.
 * If a new version is detected, updates localStorage with the new version and sets lastUpdate timestamp.
 */
export function initApkVersionTracking(): { appVersion: string; lastUpdate: string } {
  const formattedVersion = `v${APP_VERSION}`;
  const previousVersion = localStorage.getItem(KEY_INSTALLED_VERSION);
  let lastUpdate = localStorage.getItem(KEY_LAST_UPDATE_TIME);

  if (previousVersion !== APP_VERSION || !lastUpdate) {
    lastUpdate = getNairobiTimestampString();
    localStorage.setItem(KEY_INSTALLED_VERSION, APP_VERSION);
    localStorage.setItem(KEY_LAST_UPDATE_TIME, lastUpdate);
    console.log(`[APK_UPDATE] Detected APK version change (${previousVersion || 'none'} -> ${APP_VERSION}). Last update set to ${lastUpdate}`);
  }

  return {
    appVersion: formattedVersion,
    lastUpdate
  };
}

export function getFormattedAppVersion(): string {
  return `v${APP_VERSION}`;
}

export function getLastApkUpdateTime(): string {
  const { lastUpdate } = initApkVersionTracking();
  return lastUpdate;
}

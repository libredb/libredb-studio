/**
 * Whether this browser put the notice about the engines in use away (./EnginesNotice.tsx). It says nothing about an
 * account, so it stays in the browser and a sign-out leaves it. A browser that keeps nothing shows the notice again.
 */
const KEY = "libredb_engines_notice_dismissed";

export function isNoticePutAway(): boolean {
  try {
    return localStorage.getItem(KEY) !== null;
  } catch {
    return false;
  }
}

export function putNoticeAway(): void {
  try {
    localStorage.setItem(KEY, "1");
  } catch {
    // Nothing can be kept here, so the notice is gone until the page is loaded again.
  }
}

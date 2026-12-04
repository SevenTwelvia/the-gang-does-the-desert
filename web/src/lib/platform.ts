/** What kind of device and browser this is, for install and notification instructions. */

export function isIOS(): boolean {
  const ua = navigator.userAgent;
  // iPads ask for desktop sites and say "Macintosh"; touch gives them away.
  return /iPhone|iPad|iPod/.test(ua) || (ua.includes('Macintosh') && navigator.maxTouchPoints > 1);
}

export function isIPad(): boolean {
  const ua = navigator.userAgent;
  return /iPad/.test(ua) || (ua.includes('Macintosh') && navigator.maxTouchPoints > 1);
}

export function isAndroid(): boolean {
  return /Android/i.test(navigator.userAgent);
}

export function isPhoneOrTablet(): boolean {
  return isIOS() || isAndroid();
}

/** Opened from the Home Screen (or installed on a computer) rather than in a browser tab. */
export function isStandalone(): boolean {
  const nav = navigator as Navigator & { standalone?: boolean };
  return (
    nav.standalone === true ||
    window.matchMedia('(display-mode: standalone)').matches ||
    window.matchMedia('(display-mode: fullscreen)').matches
  );
}

/** "this iPhone", "this phone", "this computer": for lines like "stays signed in about a year". */
export function thisDevice(): string {
  if (isIPad()) return 'this iPad';
  if (isIOS()) return 'this iPhone';
  if (isAndroid()) return 'this phone';
  return 'this computer';
}

export function pushSupported(): boolean {
  return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}

/** iPhones only allow notifications from the Home Screen app. */
export function pushNeedsInstall(): boolean {
  return isIOS() && !isStandalone();
}

export type InstallPlatform = 'iphone' | 'android' | 'computer';

export function installPlatform(): InstallPlatform {
  if (isIOS()) return 'iphone';
  if (isAndroid()) return 'android';
  return 'computer';
}

/**
 * A short, friendly device description for sign-in alerts and passkey names, e.g.
 * "iPhone · Safari" or "Android phone · Home Screen app". No fingerprinting: just the
 * browser's own User-Agent, read once at sign-in.
 */
export function describeDevice(
  userAgent: string | undefined,
  display?: string,
): { label: string; device: string } {
  const ua = userAgent ?? '';
  let device = 'Unknown device';
  if (/iPhone|iPod/.test(ua)) device = 'iPhone';
  else if (/iPad/.test(ua)) device = 'iPad';
  else if (/Android/.test(ua)) device = /Mobile/.test(ua) ? 'Android phone' : 'Android tablet';
  else if (/CrOS/.test(ua)) device = 'Chromebook';
  else if (/Macintosh|Mac OS X/.test(ua)) {
    // iPads ask for the desktop site and report as a Mac; the app tells us about touch separately.
    device = 'Mac';
  } else if (/Windows/.test(ua)) device = 'Windows PC';
  else if (/Linux/.test(ua)) device = 'Linux computer';

  let app = '';
  if (display === 'standalone') app = 'Home Screen app';
  else if (/EdgA?\//.test(ua)) app = 'Edge';
  else if (/SamsungBrowser\//.test(ua)) app = 'Samsung Internet';
  else if (/Firefox\/|FxiOS\//.test(ua)) app = 'Firefox';
  else if (/CriOS\/|Chrome\//.test(ua)) app = 'Chrome';
  else if (/Safari\//.test(ua)) app = 'Safari';

  return { device, label: app ? `${device} · ${app}` : device };
}

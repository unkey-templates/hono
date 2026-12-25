import { randomBytes } from 'node:crypto';

export type DeviceCategory = 'desktop' | 'mobile' | 'bot' | 'other';

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';

export function generateShortCode(length = 7): string {
  const bytes = randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i++) {
    const byte = bytes[i] ?? 0;
    out += CODE_ALPHABET[byte % CODE_ALPHABET.length];
  }
  return out;
}

export function parseRefererHost(referer: string | undefined): string | null {
  if (!referer) return null;
  const trimmed = referer.trim();
  if (trimmed.length === 0) return null;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    const host = url.hostname.toLowerCase();
    return host.length > 0 ? host.slice(0, 255) : null;
  } catch {
    return null;
  }
}

const BOT_PATTERN =
  /bot|crawler|spider|slurp|curl|wget|python-requests|go-http-client|headless|lighthouse|pingdom|uptime|facebookexternalhit|twitterbot|slackbot|discordbot|whatsapp|preview/i;
const MOBILE_PATTERN = /mobile|android|iphone|ipad|ipod|blackberry|iemobile|opera mini/i;
const DESKTOP_PATTERN = /mozilla|chrome|safari|firefox|edg|opera|macintosh|windows nt|x11|linux/i;

export function classifyDevice(userAgent: string | undefined): DeviceCategory {
  if (!userAgent || userAgent.trim().length === 0) return 'other';
  if (BOT_PATTERN.test(userAgent)) return 'bot';
  if (MOBILE_PATTERN.test(userAgent)) return 'mobile';
  if (DESKTOP_PATTERN.test(userAgent)) return 'desktop';
  return 'other';
}

export function toDevice(value: string): DeviceCategory {
  return value === 'desktop' || value === 'mobile' || value === 'bot' ? value : 'other';
}

export function countDevices(rows: { device: string; clicks: number }[]): Record<DeviceCategory, number> {
  const devices = { desktop: 0, mobile: 0, bot: 0, other: 0 };
  for (const row of rows) devices[toDevice(row.device)] += Number(row.clicks);
  return devices;
}

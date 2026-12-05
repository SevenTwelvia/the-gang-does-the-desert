import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const LogLevel = z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']);

const EnvSchema = z.object({
  NODE_ENV: z.string().default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(8080),
  HOST: z.string().default('0.0.0.0'),
  /** Database and files. Put this on the encrypted dataset. */
  DATA_DIR: z.string().optional(),
  /** The master key. Keep this off the data dataset (the owner's choice: the boot drive). */
  KEYS_DIR: z.string().optional(),
  /** Built web app. */
  WEB_DIR: z.string().optional(),
  /** Optional comma-separated host names the app answers on. Empty = any host. */
  ALLOWED_HOSTS: z.string().optional(),
  /**
   * Which proxies may set X-Forwarded-* headers (Nginx Proxy Manager). Comma-separated
   * addresses/CIDRs or the names loopback, linklocal, uniquelocal (private ranges).
   */
  TRUSTED_PROXIES: z.string().default('loopback,linklocal,uniquelocal'),
  /** Optional first-run setup code. Otherwise one is made up and printed in the logs. */
  SETUP_CODE: z.string().optional(),
  LOG_LEVEL: LogLevel.default('info'),
  APP_VERSION: z.string().default('dev'),
  /** GIPHY key for GIF search, which phones do straight with GIPHY (requirements §4). */
  GIPHY_API_KEY: z.string().optional(),
  /**
   * whisper.cpp's whisper-cli and its model file, for voice-note transcripts. WHISPER_MODEL=off
   * turns transcripts off (the image has both built in).
   */
  WHISPER_BIN: z.string().optional(),
  WHISPER_MODEL: z.string().optional(),
  /** ffmpeg and ffprobe, for converting chat videos and voice notes (ffprobe: next to ffmpeg). */
  FFMPEG_BIN: z.string().optional(),
  FFPROBE_BIN: z.string().optional(),
  /**
   * libvips' tools, for Media photos: a folder holding vipsthumbnail and vipsheader, or each
   * tool's path (default: found on PATH).
   */
  VIPS_BIN: z.string().optional(),
  VIPSTHUMBNAIL_BIN: z.string().optional(),
  VIPSHEADER_BIN: z.string().optional(),
  /**
   * The setuid helper that runs ffmpeg, ffprobe, whisper-cli and the vips tools as the separate
   * media user (requirements §13): its full path (the image sets it). Empty runs the tools as
   * the app's own user (development and tests); off turns the helper off on purpose.
   */
  MEDIA_SANDBOX: z.string().optional(),
  /** OpenRouteService key, for the in-app route preview (free account). */
  ORS_API_KEY: z.string().optional(),
  /**
   * Tests only: sends every outside request (weather, warnings, map tiles, routes) to this
   * address instead of the real services, e.g. http://127.0.0.1:9999.
   */
  OUTSIDE_SERVICES_URL: z.url({ protocol: /^https?$/ }).optional(),
});

export interface Config {
  production: boolean;
  port: number;
  host: string;
  dataDir: string;
  keysDir: string;
  webDir: string;
  allowedHosts: string[] | null;
  trustedProxies: string[];
  setupCode: string | null;
  logLevel: z.infer<typeof LogLevel>;
  version: string;
  orsApiKey: string | null;
  /** GIPHY: the key phones search with, and the API they call (the fake one in tests). */
  giphyApiKey: string | null;
  giphyBase: string;
  /** Voice-note transcripts need both (see whisperReady); ffmpeg converts chat media. */
  whisperBin: string | null;
  whisperModel: string | null;
  ffmpegBin: string;
  ffprobeBin: string;
  /** libvips' tools (Media photos). */
  vipsthumbnailBin: string;
  vipsheaderBin: string;
  /** The media user's helper (an absolute path), or null to run tools as the app's user. */
  mediaSandbox: string | null;
  /** Tests only: one address that stands in for every outside service. */
  outsideServicesUrl: string | null;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Bad settings: ${problems}`);
  }
  const e = parsed.data;
  const production = e.NODE_ENV === 'production';
  const list = (s: string | undefined) =>
    (s ?? '')
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean);
  const allowed = list(e.ALLOWED_HOSTS).map((h) => h.toLowerCase());
  const outside = e.OUTSIDE_SERVICES_URL?.replace(/\/+$/, '') || null;
  const ffmpegBin = e.FFMPEG_BIN?.trim() || 'ffmpeg';
  const whisperModel = e.WHISPER_MODEL?.trim() || null;
  const vipsDir = e.VIPS_BIN?.trim() || null;
  const vips = (name: string, own: string | undefined) =>
    own?.trim() || (vipsDir ? path.join(vipsDir, name) : name);
  const sandbox = e.MEDIA_SANDBOX?.trim() || null;
  if (sandbox && sandbox.toLowerCase() !== 'off' && !path.isAbsolute(sandbox)) {
    throw new Error('Bad settings: MEDIA_SANDBOX: the helper’s full path, or off');
  }
  return {
    production,
    port: e.PORT,
    host: e.HOST,
    // Development keeps everything inside the repo (git-ignored); production uses mounted volumes.
    dataDir: path.resolve(e.DATA_DIR ?? (production ? '/data' : path.join(repoRoot, '.data'))),
    keysDir: path.resolve(e.KEYS_DIR ?? (production ? '/keys' : path.join(repoRoot, '.keys'))),
    webDir: path.resolve(e.WEB_DIR ?? path.join(repoRoot, 'web/dist')),
    allowedHosts: allowed.length ? allowed : null,
    trustedProxies: list(e.TRUSTED_PROXIES),
    setupCode: e.SETUP_CODE?.trim() || null,
    logLevel: e.LOG_LEVEL,
    version: e.APP_VERSION,
    orsApiKey: e.ORS_API_KEY?.trim() || null,
    giphyApiKey: e.GIPHY_API_KEY?.trim() || null,
    giphyBase: outside ? `${outside}/giphy` : 'https://api.giphy.com',
    whisperBin: e.WHISPER_BIN?.trim() || null,
    whisperModel: whisperModel && whisperModel.toLowerCase() !== 'off' ? whisperModel : null,
    ffmpegBin,
    ffprobeBin: e.FFPROBE_BIN?.trim() || siblingTool(ffmpegBin, 'ffprobe'),
    vipsthumbnailBin: vips('vipsthumbnail', e.VIPSTHUMBNAIL_BIN),
    vipsheaderBin: vips('vipsheader', e.VIPSHEADER_BIN),
    mediaSandbox: sandbox && sandbox.toLowerCase() !== 'off' ? sandbox : null,
    outsideServicesUrl: outside,
  };
}

/** ffprobe lives next to ffmpeg: "ffmpeg" → "ffprobe", "/opt/ff/ffmpeg" → "/opt/ff/ffprobe". */
function siblingTool(ffmpeg: string, name: string): string {
  const base = path.basename(ffmpeg);
  if (!base.startsWith('ffmpeg')) return name;
  const sibling = name + base.slice('ffmpeg'.length);
  return ffmpeg.includes('/') ? path.join(path.dirname(ffmpeg), sibling) : sibling;
}

/** Transcripts are made only when whisper-cli and its model are both really there. */
export function whisperReady(config: Pick<Config, 'whisperBin' | 'whisperModel'>): boolean {
  if (!config.whisperBin || !config.whisperModel) return false;
  return fs.existsSync(config.whisperBin) && fs.existsSync(config.whisperModel);
}

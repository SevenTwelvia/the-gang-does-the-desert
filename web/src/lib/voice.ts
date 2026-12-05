// Recording voice notes (requirements §8, design/mockups/Chat-Voice.dc.html): MediaRecorder on
// the microphone (asked inside the tap), live level bars from an analyser, a stop at 5:00, and
// the waveform's VOICE_PEAKS bars worked out from the recording (decoded), or from the levels
// heard while recording when the browser can't decode it. The maths is pure and tested in
// voice.test.ts; VoiceSession runs one recording at a time and tells its screen what changed.

import { VOICE_MAX_MS, VOICE_PEAKS } from '@dg/shared/client';

/** The recorder formats to try, best first (Chrome and Android: WebM/Opus; iPhone: MP4/AAC). */
export const VOICE_MIMES = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg', 'audio/webm'];

/** The first format the browser records, or '' to let it choose. */
export function pickVoiceMime(isSupported: (mime: string) => boolean): string {
  for (const m of VOICE_MIMES) {
    try {
      if (isSupported(m)) return m;
    } catch {
      // Some browsers throw for types they don't know.
    }
  }
  return '';
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Scales bars so the loudest is 1 (quiet notes still show a shape), rounded to 2 places. */
export function normalizePeaks(values: readonly number[]): number[] {
  const max = Math.max(0, ...values.map((v) => (Number.isFinite(v) ? Math.abs(v) : 0)));
  if (max <= 0) return values.map(() => 0);
  return values.map((v) => round2(Math.min(1, (Number.isFinite(v) ? Math.abs(v) : 0) / max)));
}

/** The waveform from decoded samples: the loudest sample in each of `bars` equal slices. */
export function peaksFromSamples(samples: ArrayLike<number>, bars = VOICE_PEAKS): number[] {
  const n = samples.length;
  if (!n) return Array.from({ length: bars }, () => 0);
  const out: number[] = [];
  for (let b = 0; b < bars; b++) {
    const start = Math.floor((b * n) / bars);
    const end = Math.max(start + 1, Math.floor(((b + 1) * n) / bars));
    let peak = 0;
    for (let i = start; i < end && i < n; i++) {
      const v = Math.abs(samples[i]!);
      if (v > peak) peak = v;
    }
    out.push(peak);
  }
  return normalizePeaks(out);
}

/** The waveform from levels heard while recording, stretched or squeezed to `bars`. */
export function peaksFromLevels(levels: readonly number[], bars = VOICE_PEAKS): number[] {
  if (!levels.length) return Array.from({ length: bars }, () => 0);
  const out: number[] = [];
  for (let b = 0; b < bars; b++) {
    const start = Math.floor((b * levels.length) / bars);
    const end = Math.max(start + 1, Math.floor(((b + 1) * levels.length) / bars));
    let peak = 0;
    for (let i = start; i < end && i < levels.length; i++) peak = Math.max(peak, levels[i]!);
    out.push(peak);
  }
  return normalizePeaks(out);
}

/** How loud a slice of the microphone is (0–1), from an analyser's time-domain bytes. */
export function levelOf(bytes: ArrayLike<number>): number {
  if (!bytes.length) return 0;
  let sum = 0;
  for (let i = 0; i < bytes.length; i++) {
    const v = (bytes[i]! - 128) / 128;
    sum += v * v;
  }
  // Speech sits well below full scale; lift it so the bars move.
  return Math.min(1, Math.sqrt(sum / bytes.length) * 3);
}

/** Decodes a recording and returns its waveform, or null if this browser can't. */
export async function peaksFromRecording(blob: Blob): Promise<number[] | null> {
  const Ctx =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) return null;
  const ctx = new Ctx();
  try {
    const audio = await ctx.decodeAudioData(await blob.arrayBuffer());
    return peaksFromSamples(audio.getChannelData(0));
  } catch {
    return null;
  } finally {
    void ctx.close().catch(() => undefined);
  }
}

/** A friendly line for why recording didn't start. */
export function micErrorText(err: unknown): string {
  const name = err instanceof DOMException || err instanceof Error ? err.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return 'No microphone permission. Allow the microphone for this app in your browser or phone settings, then try again.';
  }
  if (name === 'NotFoundError' || name === 'OverconstrainedError') {
    return 'No microphone found on this device.';
  }
  if (name === 'NotReadableError') return 'The microphone is busy with another app.';
  if (name === 'Unsupported') return 'This browser can’t record voice notes. Try Chrome or Safari.';
  return 'Recording didn’t start. Try again.';
}

export function canRecordVoice(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.MediaRecorder !== 'undefined' &&
    !!navigator.mediaDevices?.getUserMedia
  );
}

// ---- One recording ----

export type VoicePhase = 'idle' | 'starting' | 'recording' | 'review' | 'error';

export interface VoiceState {
  phase: VoicePhase;
  /** Locked: keeps recording without holding (always, on computers). */
  locked: boolean;
  elapsedMs: number;
  /** The newest levels (0–1), for the live bars. */
  levels: number[];
  /** After stopping: the recording. */
  blob: Blob | null;
  mime: string;
  durationMs: number;
  peaks: number[];
  error: string | null;
}

const IDLE: VoiceState = {
  phase: 'idle',
  locked: false,
  elapsedMs: 0,
  levels: [],
  blob: null,
  mime: '',
  durationMs: 0,
  peaks: [],
  error: null,
};

/** Live bars shown while recording. */
export const LIVE_BARS = 32;
const TICK_MS = 100;

export class VoiceSession {
  private state: VoiceState = IDLE;
  private readonly listeners = new Set<() => void>();
  private stream: MediaStream | null = null;
  private recorder: MediaRecorder | null = null;
  private audio: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private timer: number | undefined;
  private chunks: Blob[] = [];
  private heard: number[] = [];
  private startedAt = 0;
  /** Each start gets a number, so a late answer from an old one is ignored. */
  private run = 0;
  private discard = false;

  subscribe = (l: () => void): (() => void) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };

  get = (): VoiceState => this.state;

  private set(patch: Partial<VoiceState>): void {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((l) => l());
  }

  /** Starts recording. Call it inside the tap: iPhone asks for the microphone only then. */
  async start(locked: boolean): Promise<void> {
    if (this.state.phase === 'starting' || this.state.phase === 'recording') return;
    this.release();
    const run = ++this.run;
    this.discard = false;
    this.set({ ...IDLE, phase: 'starting', locked });
    if (!canRecordVoice()) {
      const e = new Error('unsupported');
      e.name = 'Unsupported';
      this.set({ phase: 'error', error: micErrorText(e) });
      return;
    }
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (err) {
      if (run === this.run) this.set({ phase: 'error', error: micErrorText(err) });
      return;
    }
    // Let go of the button (or cancelled) before the microphone answered.
    if (run !== this.run || this.get().phase !== 'starting') {
      stream.getTracks().forEach((t) => t.stop());
      return;
    }
    this.stream = stream;
    const mime = pickVoiceMime((m) => MediaRecorder.isTypeSupported(m));
    let recorder: MediaRecorder;
    try {
      recorder = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
    } catch (err) {
      this.release();
      this.set({ phase: 'error', error: micErrorText(err) });
      return;
    }
    this.recorder = recorder;
    this.chunks = [];
    this.heard = [];
    recorder.ondataavailable = (e) => {
      if (e.data.size) this.chunks.push(e.data);
    };
    recorder.onstop = () => void this.finish(run, recorder.mimeType || mime || 'audio/webm');
    this.listen(stream);
    recorder.start(250);
    this.startedAt = performance.now();
    this.set({ phase: 'recording' });
    this.timer = window.setInterval(() => this.tick(), TICK_MS);
  }

  private listen(stream: MediaStream): void {
    try {
      const Ctx =
        window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctx) return;
      this.audio = new Ctx();
      const source = this.audio.createMediaStreamSource(stream);
      this.analyser = this.audio.createAnalyser();
      this.analyser.fftSize = 512;
      source.connect(this.analyser);
    } catch {
      this.analyser = null;
    }
  }

  private tick(): void {
    const elapsedMs = Math.round(performance.now() - this.startedAt);
    let level = 0;
    if (this.analyser) {
      const bytes = new Uint8Array(this.analyser.fftSize);
      this.analyser.getByteTimeDomainData(bytes);
      level = levelOf(bytes);
    }
    this.heard.push(level);
    const levels = [...this.state.levels, level].slice(-LIVE_BARS);
    this.set({ elapsedMs, levels });
    // Up to 5:00, then it stops by itself.
    if (elapsedMs >= VOICE_MAX_MS) this.stop();
  }

  /**
   * Keeps recording without holding the button. Also while the microphone is still starting:
   * a quick tap often ends before it answers, and the recording then starts already locked.
   */
  lock(): void {
    const { phase, locked } = this.state;
    if ((phase === 'starting' || phase === 'recording') && !locked) this.set({ locked: true });
  }

  /** Stops recording and goes to "Listen before sending". */
  stop(): void {
    if (this.state.phase === 'starting') {
      // Let go before the microphone was ready: nothing to keep.
      this.cancel();
      return;
    }
    if (this.state.phase !== 'recording' || !this.recorder) return;
    window.clearInterval(this.timer);
    const durationMs = Math.min(VOICE_MAX_MS, Math.round(performance.now() - this.startedAt));
    this.set({ elapsedMs: durationMs, durationMs });
    try {
      this.recorder.stop();
    } catch {
      void this.finish(this.run, this.recorder.mimeType || 'audio/webm');
    }
  }

  private async finish(run: number, mime: string): Promise<void> {
    const chunks = this.chunks;
    const heard = this.heard;
    this.stopTracks();
    if (run !== this.run || this.discard) return;
    const blob = new Blob(chunks, { type: mime.split(';')[0] ?? mime });
    const fallback = peaksFromLevels(heard);
    this.set({ phase: 'review', blob, mime: mime.split(';')[0] ?? mime, peaks: fallback });
    const decoded = await peaksFromRecording(blob);
    if (decoded && run === this.run && this.state.phase === 'review') this.set({ peaks: decoded });
  }

  /** Throws the recording away (Delete, slide away, or closing the chat). */
  cancel(): void {
    this.run++;
    this.discard = true;
    this.release();
    this.set(IDLE);
  }

  /** Clears a message about the microphone. */
  dismiss(): void {
    if (this.state.phase === 'error') this.set(IDLE);
  }

  private stopTracks(): void {
    window.clearInterval(this.timer);
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    void this.audio?.close().catch(() => undefined);
    this.audio = null;
    this.analyser = null;
  }

  private release(): void {
    const rec = this.recorder;
    this.recorder = null;
    if (rec && rec.state !== 'inactive') {
      rec.ondataavailable = null;
      rec.onstop = null;
      try {
        rec.stop();
      } catch {
        // Already stopped.
      }
    }
    this.stopTracks();
    this.chunks = [];
    this.heard = [];
  }
}

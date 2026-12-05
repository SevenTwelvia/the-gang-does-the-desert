import { afterEach, describe, expect, it, vi } from 'vitest';
import { VOICE_PEAKS } from '@dg/shared/client';
import {
  levelOf,
  micErrorText,
  normalizePeaks,
  peaksFromLevels,
  peaksFromSamples,
  pickVoiceMime,
  VoiceSession,
} from './voice';

describe('voice note waveforms', () => {
  it('makes VOICE_PEAKS bars from decoded samples, the loudest at 1', () => {
    const samples = Float32Array.from({ length: 4800 }, (_, i) => Math.sin(i / 10) * (i / 4800));
    const peaks = peaksFromSamples(samples);
    expect(peaks).toHaveLength(VOICE_PEAKS);
    expect(Math.max(...peaks)).toBe(1);
    // Getting louder: the end is louder than the start.
    expect(peaks[peaks.length - 1]!).toBeGreaterThan(peaks[0]!);
    for (const p of peaks) {
      expect(p).toBeGreaterThanOrEqual(0);
      expect(p).toBeLessThanOrEqual(1);
      expect(Math.round(p * 100) / 100).toBe(p);
    }
  });

  it('uses the loudest sample in each slice, negative or positive', () => {
    expect(peaksFromSamples([0, -0.5, 0.25, 0.1], 2)).toEqual([1, 0.5]);
  });

  it('copes with silence and very short recordings', () => {
    expect(peaksFromSamples([], 4)).toEqual([0, 0, 0, 0]);
    expect(peaksFromSamples([0, 0, 0], 3)).toEqual([0, 0, 0]);
    // Fewer samples than bars: each bar still gets one.
    expect(peaksFromSamples([0.2, 0.4], 4)).toHaveLength(4);
  });

  it('stretches or squeezes the levels heard while recording', () => {
    expect(peaksFromLevels([0.1, 0.2], 4)).toEqual([0.5, 0.5, 1, 1]);
    expect(peaksFromLevels([0.1, 0.4, 0.2, 0.2], 2)).toEqual([1, 0.5]);
    expect(peaksFromLevels([], 3)).toEqual([0, 0, 0]);
  });

  it('scales so quiet notes still show a shape', () => {
    expect(normalizePeaks([0.01, 0.02, 0.04])).toEqual([0.25, 0.5, 1]);
    expect(normalizePeaks([Number.NaN, 0.5])).toEqual([0, 1]);
  });

  it('measures the microphone level from analyser bytes', () => {
    expect(levelOf(new Uint8Array(64).fill(128))).toBe(0);
    expect(levelOf(new Uint8Array(64).fill(255))).toBe(1);
    const quiet = levelOf(Uint8Array.from({ length: 64 }, (_, i) => (i % 2 ? 138 : 118)));
    expect(quiet).toBeGreaterThan(0);
    expect(quiet).toBeLessThan(1);
  });
});

describe('recording formats', () => {
  it('picks WebM/Opus where it records, MP4 on iPhone, or lets the browser choose', () => {
    expect(pickVoiceMime((m) => m.startsWith('audio/webm'))).toBe('audio/webm;codecs=opus');
    expect(pickVoiceMime((m) => m === 'audio/mp4')).toBe('audio/mp4');
    expect(pickVoiceMime(() => false)).toBe('');
    expect(
      pickVoiceMime(() => {
        throw new Error('unknown type');
      }),
    ).toBe('');
  });
});

describe('microphone problems', () => {
  const err = (name: string) => Object.assign(new Error(name), { name });
  it('says what went wrong in plain words', () => {
    expect(micErrorText(err('NotAllowedError'))).toMatch(/^No microphone permission/);
    expect(micErrorText(err('NotFoundError'))).toBe('No microphone found on this device.');
    expect(micErrorText(err('NotReadableError'))).toBe('The microphone is busy with another app.');
    expect(micErrorText(err('Whatever'))).toBe('Recording didn’t start. Try again.');
  });
});

describe('a quick tap on the mic', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    Reflect.deleteProperty(navigator, 'mediaDevices');
  });

  it('locks the recording even when the microphone answers after the finger is up', async () => {
    let answer: (s: MediaStream) => void = () => undefined;
    const track = { stop: vi.fn() };
    const stream = { getTracks: () => [track] } as unknown as MediaStream;
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: () => new Promise<MediaStream>((resolve) => (answer = resolve)),
      },
    });
    class FakeRecorder {
      static isTypeSupported = () => true;
      state = 'inactive';
      mimeType = 'audio/webm';
      ondataavailable: unknown = null;
      onstop: unknown = null;
      start() {
        this.state = 'recording';
      }
      stop() {
        this.state = 'inactive';
      }
    }
    vi.stubGlobal('MediaRecorder', FakeRecorder);

    const session = new VoiceSession();
    // Pressed (MicButton starts unlocked) and let go before the microphone answered.
    const started = session.start(false);
    expect(session.get().phase).toBe('starting');
    session.lock();
    answer(stream);
    await started;
    expect(session.get()).toMatchObject({ phase: 'recording', locked: true });
    session.cancel();
    expect(track.stop).toHaveBeenCalled();
  });
});

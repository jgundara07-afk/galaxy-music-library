import { clampDb, dbToLinear, DEFAULT_Q, EQ_BANDS, bandFilterType } from './eq';

export type EngineMode = 'webaudio' | 'plain';

export interface EngineEvents {
  onPlaying: (slot: number) => void;
  onPaused: (slot: number) => void;
  onEnded: (slot: number) => void;
  onError: (slot: number) => void;
  onTimeUpdate: (slot: number) => void;
  onDuration: (slot: number, durationSec: number) => void;
}

interface SlotState {
  el: HTMLAudioElement;
  source: MediaElementAudioSourceNode | null;
  gain: GainNode | null;
  envelope: number;
  replayGain: number;
  srcUrl: string | null;
  pendingSeekMs: number | null;
}

/**
 * Dual-slot audio engine. Two HTMLAudioElements (active + next) share one
 * WebAudio graph: slot gain (crossfade × ReplayGain) → preamp → 10 EQ bands →
 * DynamicsCompressor soft limiter → destination.
 *
 * If WebAudio is unavailable or the graph fails to build, the engine falls back
 * to plain HTMLAudio playback (volume + crossfade + ReplayGain only, no EQ).
 * This is a WebAudio EQ and limiter, not an audiophile DSP chain.
 */
export class AudioEngine {
  mode: EngineMode = 'plain';
  private ctx: AudioContext | null = null;
  private preamp: GainNode | null = null;
  private filters: BiquadFilterNode[] = [];
  private limiter: DynamicsCompressorNode | null = null;
  private slots: SlotState[] = [];
  private graphAttempted = false;
  private eq = { preampDb: 0, bands: [...EQ_BANDS].map(() => 0) };
  private volume = 0.8;
  private muted = false;
  private events: EngineEvents;

  constructor(events: EngineEvents) {
    this.events = events;
  }

  private ensureSlots(): void {
    if (this.slots.length > 0) return;
    for (let index = 0; index < 2; index += 1) {
      const el = new Audio();
      el.preload = 'auto';
      const slot: SlotState = { el, source: null, gain: null, envelope: 1, replayGain: 1, srcUrl: null, pendingSeekMs: null };
      el.addEventListener('playing', () => this.events.onPlaying(index));
      el.addEventListener('pause', () => this.events.onPaused(index));
      el.addEventListener('ended', () => this.events.onEnded(index));
      el.addEventListener('error', () => {
        if (slot.srcUrl) this.events.onError(index);
      });
      el.addEventListener('timeupdate', () => this.events.onTimeUpdate(index));
      const readDuration = () => {
        if (slot.pendingSeekMs != null && el.readyState >= 1) {
          const limit = Number.isFinite(el.duration) && el.duration > 0 ? el.duration * 1000 : slot.pendingSeekMs;
          const target = Math.max(0, Math.min(limit, slot.pendingSeekMs));
          slot.pendingSeekMs = null;
          try {
            el.currentTime = target / 1000;
          } catch {
            // ignore seek failure on unusual files
          }
        }
        if (Number.isFinite(el.duration) && el.duration > 0) this.events.onDuration(index, el.duration);
      };
      el.addEventListener('loadedmetadata', readDuration);
      el.addEventListener('durationchange', readDuration);
      this.slots.push(slot);
    }
  }

  private ensureGraph(): void {
    this.ensureSlots();
    if (this.graphAttempted) return;
    this.graphAttempted = true;
    try {
      if (typeof window === 'undefined') return;
      const Ctor: typeof AudioContext | undefined =
        window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return;
      const ctx = new Ctor();
      const preamp = ctx.createGain();
      preamp.gain.value = dbToLinear(this.eq.preampDb);
      const filters = EQ_BANDS.map((frequency, index) => {
        const filter = ctx.createBiquadFilter();
        filter.type = bandFilterType(index);
        filter.frequency.value = frequency;
        if (filter.type === 'peaking') filter.Q.value = DEFAULT_Q;
        filter.gain.value = clampDb(this.eq.bands[index] ?? 0);
        return filter;
      });
      const limiter = ctx.createDynamicsCompressor();
      limiter.threshold.value = -6;
      limiter.knee.value = 6;
      limiter.ratio.value = 12;
      limiter.attack.value = 0.003;
      limiter.release.value = 0.25;
      let node: AudioNode = preamp;
      for (const filter of filters) {
        node.connect(filter);
        node = filter;
      }
      node.connect(limiter);
      limiter.connect(ctx.destination);
      this.ctx = ctx;
      this.preamp = preamp;
      this.filters = filters;
      this.limiter = limiter;
      this.mode = 'webaudio';
    } catch {
      this.ctx = null;
      this.preamp = null;
      this.filters = [];
      this.limiter = null;
      this.mode = 'plain';
    }
  }

  private attachSlot(slotIndex: number): void {
    const slot = this.slots[slotIndex];
    if (!slot) return;
    if (this.mode !== 'webaudio' || !this.ctx || !this.preamp) return;
    if (slot.source) return;
    try {
      const source = this.ctx.createMediaElementSource(slot.el);
      const gain = this.ctx.createGain();
      source.connect(gain);
      gain.connect(this.preamp);
      slot.source = source;
      slot.gain = gain;
      this.applySlotGain(slotIndex);
    } catch {
      // If one element cannot be routed, run this slot through plain audio.
      slot.source = null;
      slot.gain = null;
    }
  }

  private applySlotGain(slotIndex: number): void {
    const slot = this.slots[slotIndex];
    if (!slot) return;
    if (this.mode === 'webaudio' && slot.gain) {
      slot.gain.gain.value = slot.envelope * slot.replayGain;
      return;
    }
    // Plain fallback: fold envelope and ReplayGain into element volume (clamped at 1).
    const base = this.muted ? 0 : Math.max(0, Math.min(1, this.volume));
    slot.el.volume = Math.max(0, Math.min(1, base * slot.envelope * Math.min(1, slot.replayGain)));
  }

  /** Initialises the WebAudio graph early so the first track has no graph delay. */
  init(): void {
    this.ensureGraph();
  }

  setEq(eq: { preampDb: number; bands: number[] }): void {
    this.eq = { preampDb: clampDb(eq.preampDb), bands: EQ_BANDS.map((_, index) => clampDb(eq.bands?.[index] ?? 0)) };
    if (this.preamp) this.preamp.gain.value = dbToLinear(this.eq.preampDb);
    this.filters.forEach((filter, index) => {
      filter.gain.value = this.eq.bands[index];
    });
  }

  setVolume(volume: number): void {
    this.volume = Math.max(0, Math.min(1, Number.isFinite(volume) ? volume : 0));
    this.ensureSlots();
    this.slots.forEach((slot, index) => {
      if (this.mode === 'webaudio') {
        slot.el.volume = this.volume;
        this.applySlotGain(index);
      } else {
        slot.el.volume = this.muted ? 0 : this.volume;
        this.applySlotGain(index);
      }
    });
  }

  setMuted(muted: boolean): void {
    this.muted = Boolean(muted);
    this.ensureSlots();
    this.slots.forEach((slot, index) => {
      slot.el.muted = this.muted;
      this.applySlotGain(index);
    });
  }

  /** Sets the crossfade envelope (0..1) for a slot. */
  setEnvelope(slotIndex: number, envelope: number): void {
    const slot = this.slots[slotIndex];
    if (!slot) return;
    slot.envelope = Math.max(0, Math.min(1, Number.isFinite(envelope) ? envelope : 0));
    this.applySlotGain(slotIndex);
  }

  /** Sets the linear ReplayGain multiplier for a slot (1 = no change). */
  setReplayGain(slotIndex: number, linear: number): void {
    const slot = this.slots[slotIndex];
    if (!slot) return;
    slot.replayGain = Number.isFinite(linear) && linear > 0 ? Math.min(4, Math.max(0.25, linear)) : 1;
    this.applySlotGain(slotIndex);
  }

  getSlotReplayGain(slotIndex: number): number {
    return this.slots[slotIndex]?.replayGain ?? 1;
  }

  loadSlot(slotIndex: number, url: string, options: { replayGain?: number; startMs?: number } = {}): void {
    this.ensureGraph();
    const slot = this.slots[slotIndex];
    if (!slot) return;
    slot.srcUrl = url;
    slot.replayGain = Number.isFinite(options.replayGain) && (options.replayGain as number) > 0 ? Math.min(4, Math.max(0.25, options.replayGain as number)) : 1;
    slot.envelope = 1;
    slot.pendingSeekMs = options.startMs && options.startMs > 0 ? options.startMs : null;
    try {
      slot.el.pause();
    } catch {
      // ignore
    }
    slot.el.src = url;
    slot.el.load();
    this.attachSlot(slotIndex);
    this.applySlotGain(slotIndex);
  }

  /** Clears a slot completely (no src, paused, envelope reset). */
  clearSlot(slotIndex: number): void {
    const slot = this.slots[slotIndex];
    if (!slot) return;
    try {
      slot.el.pause();
    } catch {
      // ignore
    }
    slot.srcUrl = null;
    slot.pendingSeekMs = null;
    slot.envelope = 1;
    slot.el.removeAttribute('src');
    try {
      slot.el.load();
    } catch {
      // ignore
    }
    this.applySlotGain(slotIndex);
  }

  hasSource(slotIndex: number): boolean {
    return Boolean(this.slots[slotIndex]?.srcUrl);
  }

  isSlotReady(slotIndex: number): boolean {
    const slot = this.slots[slotIndex];
    return Boolean(slot && slot.srcUrl && slot.el.readyState >= 2);
  }

  slotUrl(slotIndex: number): string | null {
    return this.slots[slotIndex]?.srcUrl ?? null;
  }

  playSlot(slotIndex: number): Promise<void> {
    this.ensureGraph();
    const slot = this.slots[slotIndex];
    if (!slot) return Promise.resolve();
    this.attachSlot(slotIndex);
    if (this.ctx && this.ctx.state === 'suspended') void this.ctx.resume().catch(() => {});
    return slot.el.play().then(() => undefined);
  }

  pauseSlot(slotIndex: number): void {
    const slot = this.slots[slotIndex];
    if (!slot) return;
    try {
      slot.el.pause();
    } catch {
      // ignore
    }
  }

  seekSlot(slotIndex: number, ms: number): void {
    const slot = this.slots[slotIndex];
    if (!slot) return;
    const target = Math.max(0, ms);
    if (slot.el.readyState >= 1) {
      try {
        slot.el.currentTime = target / 1000;
        slot.pendingSeekMs = null;
        return;
      } catch {
        // fall through to pending seek
      }
    }
    slot.pendingSeekMs = target;
  }

  slotTimeMs(slotIndex: number): number {
    const slot = this.slots[slotIndex];
    return slot ? Math.max(0, Math.round(slot.el.currentTime * 1000)) : 0;
  }

  slotDurationMs(slotIndex: number): number {
    const slot = this.slots[slotIndex];
    if (!slot) return 0;
    return Number.isFinite(slot.el.duration) && slot.el.duration > 0 ? Math.round(slot.el.duration * 1000) : 0;
  }

  slotIsPlaying(slotIndex: number): boolean {
    const slot = this.slots[slotIndex];
    return Boolean(slot && !slot.el.paused && !slot.el.ended);
  }

  /** Test/diagnostic snapshot of the audio graph. */
  debugInfo(): { mode: EngineMode; ctxState: string | null; limiter: boolean; bands: number[]; envelopes: number[]; replayGains: number[] } {
    return {
      mode: this.mode,
      ctxState: this.ctx ? this.ctx.state : null,
      limiter: Boolean(this.limiter),
      bands: this.filters.map((filter) => filter.gain.value),
      envelopes: this.slots.map((slot) => slot.envelope),
      replayGains: this.slots.map((slot) => slot.replayGain),
    };
  }
}

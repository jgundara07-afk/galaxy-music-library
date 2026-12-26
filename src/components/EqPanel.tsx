import { useMemo, useState, type FormEvent } from 'react';
import { Check, Save, Trash2 } from 'lucide-react';
import { clsx } from 'clsx';
import { EQ_BANDS, eqCurvePath, formatDb } from '../lib/eq';
import { usePlayerStore } from '../lib/playerStore';
import { Slider } from './Slider';
import { SectionHeading } from './States';

const REPLAYGAIN_OPTIONS: Array<{ value: 'off' | 'track' | 'album'; label: string }> = [
  { value: 'off', label: 'Off' },
  { value: 'track', label: 'Track' },
  { value: 'album', label: 'Album' },
];

function bandLabel(frequency: number): string {
  return frequency >= 1000 ? `${frequency / 1000}k` : String(frequency);
}

function presetSlug(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function EqPanel() {
  const eq = usePlayerStore((state) => state.eq);
  const presets = usePlayerStore((state) => state.eqPresets);
  const crossfadeSec = usePlayerStore((state) => state.crossfadeSec);
  const replayGainMode = usePlayerStore((state) => state.replayGainMode);
  const engineMode = usePlayerStore((state) => state.engineMode);
  const activeReplayGainDb = usePlayerStore((state) => state.activeReplayGainDb);
  const applyEqPreset = usePlayerStore((state) => state.applyEqPreset);
  const setEqBand = usePlayerStore((state) => state.setEqBand);
  const setEqPreamp = usePlayerStore((state) => state.setEqPreamp);
  const setCrossfadeSec = usePlayerStore((state) => state.setCrossfadeSec);
  const setReplayGainMode = usePlayerStore((state) => state.setReplayGainMode);
  const saveEqPreset = usePlayerStore((state) => state.saveEqPreset);
  const deleteEqPreset = usePlayerStore((state) => state.deleteEqPreset);

  const [presetName, setPresetName] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const curvePath = useMemo(() => eqCurvePath(eq.bands, eq.preampDb, 320, 96), [eq.bands, eq.preampDb]);
  const activePreset = presets.find((preset) => preset.name.toLowerCase() === eq.presetName.toLowerCase());
  const engineLabel = engineMode === 'webaudio' ? 'WebAudio EQ and limiter' : engineMode === 'plain' ? 'Plain audio fallback' : 'Audio engine idle';

  const onSave = async (event: FormEvent) => {
    event.preventDefault();
    const name = presetName.trim();
    if (!name) {
      setSaveError('Type a name for the preset first.');
      return;
    }
    setSaving(true);
    setSaveError(null);
    const ok = await saveEqPreset(name);
    setSaving(false);
    if (ok) setPresetName('');
  };

  return (
    <section className="mt-10 border-t border-line pt-7" aria-labelledby="eq-heading" data-testid="eq-panel">
      <SectionHeading title="Equalizer and playback" id="eq-heading" count={engineLabel} />

      <div className="panel flex flex-col gap-6 px-4 py-5 sm:px-5">
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Equalizer presets" data-testid="eq-presets">
            {presets.map((preset) => {
              const isActive = preset.name.toLowerCase() === eq.presetName.toLowerCase();
              return (
                <button
                  key={preset.id}
                  type="button"
                  className={clsx('chip', isActive && 'border-bright text-ink')}
                  aria-pressed={isActive}
                  onClick={() => applyEqPreset(preset.name)}
                  data-testid={`eq-preset-${presetSlug(preset.name)}`}
                >
                  {isActive ? <Check size={13} aria-hidden="true" className="text-bright" /> : null}
                  {preset.name}
                </button>
              );
            })}
            {eq.presetName === 'Custom' ? <span className="chip border-bright text-ink">Custom</span> : null}
          </div>

          <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
            <div className="min-w-0 flex-1">
              <svg
                viewBox="0 0 320 96"
                className="eq-curve h-24 w-full"
                role="img"
                aria-label={`Equalizer frequency response, preamp ${formatDb(eq.preampDb)}`}
                data-testid="eq-curve"
                preserveAspectRatio="none"
              >
                <line x1="0" y1="48" x2="320" y2="48" className="eq-curve-zero" />
                {EQ_BANDS.map((frequency) => {
                  const x = (Math.log(frequency / 20) / Math.log(1000)) * 320;
                  return <line key={frequency} x1={x} y1="0" x2={x} y2="96" className="eq-curve-grid" />;
                })}
                <path d={curvePath} className="eq-curve-line" />
              </svg>
              <div className="mt-1 flex items-center justify-between font-mono text-[12px] text-soft">
                <span>20 Hz</span>
                <span>1 kHz</span>
                <span>20 kHz</span>
              </div>
            </div>
            <div className="w-full sm:w-52">
              <div className="flex items-center justify-between text-[12px] text-glow">
                <span>Preamp</span>
                <span className="font-mono text-ink" data-testid="eq-preamp-value">
                  {formatDb(eq.preampDb)}
                </span>
              </div>
              <div className="mt-2">
                <Slider
                  value={eq.preampDb}
                  min={-12}
                  max={12}
                  step={0.5}
                  onValueChange={(value) => setEqPreamp(value)}
                  ariaLabel="Preamp"
                  ariaValueText={formatDb(eq.preampDb)}
                  testId="eq-preamp"
                />
              </div>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-x-4 gap-y-4 sm:grid-cols-5" data-testid="eq-bands">
          {EQ_BANDS.map((frequency, index) => (
            <div key={frequency} className="min-w-0">
              <div className="flex items-center justify-between font-mono text-[12px] text-glow">
                <span>{bandLabel(frequency)} Hz</span>
                <span className="text-ink" data-testid={`eq-band-value-${frequency}`}>
                  {formatDb(eq.bands[index])}
                </span>
              </div>
              <div className="mt-2">
                <Slider
                  value={eq.bands[index] ?? 0}
                  min={-12}
                  max={12}
                  step={0.5}
                  onValueChange={(value) => setEqBand(index, value)}
                  ariaLabel={`${bandLabel(frequency)} Hz band gain`}
                  ariaValueText={formatDb(eq.bands[index])}
                  testId={`eq-band-${frequency}`}
                />
              </div>
            </div>
          ))}
        </div>

        <div className="flex flex-col gap-3 border-t border-line pt-4 sm:flex-row sm:items-end sm:justify-between">
          <form className="flex flex-wrap items-end gap-2" onSubmit={(event) => void onSave(event)}>
            <div className="min-w-[180px] flex-1">
              <label className="label" htmlFor="eq-preset-name">
                Save current curve as a preset
              </label>
              <input
                id="eq-preset-name"
                className="field h-9"
                value={presetName}
                onChange={(event) => {
                  setPresetName(event.target.value);
                  setSaveError(null);
                }}
                placeholder="Preset name, for example Evening"
                maxLength={40}
                autoComplete="off"
                data-testid="eq-preset-name"
              />
            </div>
            <button type="submit" className="btn btn-secondary btn-sm h-9" disabled={saving} data-testid="eq-save-preset">
              <Save size={14} aria-hidden="true" />
              {saving ? 'Saving…' : 'Save preset'}
            </button>
          </form>
          {activePreset && !activePreset.isBuiltin ? (
            <button
              type="button"
              className="btn btn-ghost btn-sm h-9 text-rose"
              onClick={() => void deleteEqPreset(activePreset.id)}
              data-testid="eq-delete-preset"
            >
              <Trash2 size={14} aria-hidden="true" />
              Delete “{activePreset.name}”
            </button>
          ) : null}
        </div>
        {saveError ? (
          <p className="text-[12px] text-rose" role="alert" data-testid="eq-save-error">
            {saveError}
          </p>
        ) : null}

        <div className="grid gap-5 border-t border-line pt-4 sm:grid-cols-2">
          <div>
            <div className="flex items-center justify-between text-[12px] text-glow">
              <span>Crossfade between tracks</span>
              <span className="font-mono text-ink" data-testid="crossfade-value">
                {crossfadeSec === 0 ? '0 s (gapless)' : `${crossfadeSec.toFixed(1)} s`}
              </span>
            </div>
            <div className="mt-2">
              <Slider
                value={crossfadeSec}
                min={0}
                max={12}
                step={0.5}
                onValueChange={(value) => setCrossfadeSec(value)}
                ariaLabel="Crossfade seconds"
                ariaValueText={`${crossfadeSec.toFixed(1)} seconds`}
                testId="crossfade-slider"
              />
            </div>
            <p className="mt-2 text-[12px] leading-relaxed text-glow">
              0 seconds hands over at the track boundary with no fade. Above 0 seconds uses an equal-power fade of up to 12 seconds.
            </p>
          </div>

          <div>
            <div className="flex items-center justify-between text-[12px] text-glow">
              <span>ReplayGain</span>
              <span className="font-mono text-ink" data-testid="replaygain-applied">
                {activeReplayGainDb != null ? `Applied ${formatDb(activeReplayGainDb)}` : 'No gain applied'}
              </span>
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-1.5" role="group" aria-label="ReplayGain mode">
              {REPLAYGAIN_OPTIONS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  className={clsx('chip', replayGainMode === option.value && 'border-bright text-ink')}
                  aria-pressed={replayGainMode === option.value}
                  onClick={() => setReplayGainMode(option.value)}
                  data-testid={`replaygain-${option.value}`}
                >
                  {option.label}
                </button>
              ))}
            </div>
            <p className="mt-2 text-[12px] leading-relaxed text-glow">
              Uses gain tags when present, otherwise a volume estimate made at import. Gain is clamped to ±12 dB.
            </p>
          </div>
        </div>

        <p className="border-t border-line pt-3 text-[12px] leading-relaxed text-soft" data-testid="audio-engine">
          {engineMode === 'webaudio'
            ? 'Audio engine: WebAudio graph with 10-band EQ, preamp, and a soft DynamicsCompressor limiter. This is not an audiophile DSP chain.'
            : engineMode === 'plain'
              ? 'Audio engine: plain audio fallback. EQ is off because WebAudio could not start; volume, crossfade, and ReplayGain still work.'
              : 'Audio engine: starts with the first track. WebAudio EQ, preamp, and soft limiter are used when available; plain audio is the fallback.'}
        </p>
      </div>
    </section>
  );
}

#!/usr/bin/env node
/**
 * Builds the ten deterministic audio fixtures used by tests and demos.
 * Requires ffmpeg on PATH. Cover art is generated procedurally; no third-party
 * images or recordings are used.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const OUT_DIR = path.join(ROOT, 'fixtures', 'music');
const COVER_DIR = path.join(OUT_DIR, 'covers');
const FORCE = process.argv.includes('--force');

const T = {
  ground: [18, 14, 30],
  surface: [27, 21, 48],
  raised: [36, 27, 66],
  ink: [244, 240, 255],
  soft: [169, 155, 199],
  tyrian: [123, 45, 142],
  bright: [168, 85, 247],
  glow: [201, 167, 235],
  line: [51, 42, 82],
};

const FIXTURES = [
  { file: '01 - Nova Vale - First Light.mp3', title: 'First Light', artist: 'Nova Vale', album: 'Orbit Sketches', track: 1, year: 2024, genre: 'Ambient', duration: 14, freq: 220, cover: 'orbit-sketches' },
  { file: '02 - Nova Vale - Low Gravity.mp3', title: 'Low Gravity', artist: 'Nova Vale', album: 'Orbit Sketches', track: 2, year: 2024, genre: 'Ambient', duration: 16, freq: 247, cover: 'orbit-sketches' },
  { file: '03 - Nova Vale - Hourglass.mp3', title: 'Hourglass', artist: 'Nova Vale', album: 'Orbit Sketches', track: 3, year: 2024, genre: 'Ambient', duration: 13, freq: 262, cover: 'orbit-sketches' },
  { file: '04 - The Lantern Set - Violet Static.mp3', title: 'Violet Static', artist: 'The Lantern Set', album: 'Soft Signals', track: 1, year: 2022, genre: 'Electronic', duration: 15, freq: 294, cover: 'soft-signals' },
  { file: '05 - The Lantern Set - Paper Satellites.mp3', title: 'Paper Satellites', artist: 'The Lantern Set', album: 'Soft Signals', track: 2, year: 2022, genre: 'Electronic', duration: 12, freq: 330, cover: 'soft-signals' },
  { file: '06 - Mira Sol - Afterglow.mp3', title: 'Afterglow', artist: 'Mira Sol', album: 'Tidal Bloom', track: 1, year: 2025, genre: 'Dream Pop', duration: 17, freq: 349, cover: 'tidal-bloom' },
  { file: '07 - Mira Sol - Salt Air.mp3', title: 'Salt Air', artist: 'Mira Sol', album: 'Tidal Bloom', track: 2, year: 2025, genre: 'Dream Pop', duration: 14, freq: 392, cover: 'tidal-bloom' },
  { file: '08 - Mira Sol - Night Ferry.mp3', title: 'Night Ferry', artist: 'Mira Sol', album: 'Tidal Bloom', track: 3, year: 2025, genre: 'Dream Pop', duration: 16, freq: 440, cover: 'tidal-bloom' },
  // Deliberately untagged: metadata editor / review flow fixture.
  { file: 'Track 09.mp3', title: null, artist: null, album: null, track: null, year: null, genre: null, duration: 11, freq: 494, cover: null, expectReview: true },
  // Deliberately incomplete: title and artist only, no album, track, year, or cover.
  { file: '10 - The Lantern Set - Silver Thread.mp3', title: 'Silver Thread', artist: 'The Lantern Set', album: null, track: null, year: null, genre: null, duration: 15, freq: 523, cover: null, expectReview: true },
];

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function smooth(edge0, edge1, x) {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

const mix = (a, b, t) => a + (b - a) * t;
const clamp01 = (v) => Math.min(1, Math.max(0, v));

function renderCover(kind, size = 600) {
  const seed = kind === 'orbit-sketches' ? 11 : kind === 'soft-signals' ? 29 : 47;
  const rand = mulberry32(seed);
  const stars = Array.from({ length: 95 }, () => ({
    x: rand(),
    y: rand(),
    r: 0.8 + rand() * 1.8,
    a: 0.25 + rand() * 0.65,
    c: rand() > 0.68 ? T.glow : rand() > 0.5 ? T.soft : T.ink,
  }));
  const rgb = new Float32Array(size * size * 3);
  const px = (x, y, color, alpha) => {
    if (x < 0 || y < 0 || x >= size || y >= size || alpha <= 0) return;
    const a = clamp01(alpha);
    const i = (y * size + x) * 3;
    rgb[i] = mix(rgb[i], color[0], a);
    rgb[i + 1] = mix(rgb[i + 1], color[1], a);
    rgb[i + 2] = mix(rgb[i + 2], color[2], a);
  };
  const stroke = (x, y, cx, cy, r, width, color, alpha) => {
    const d = Math.hypot(x - cx, y - cy) - r;
    const a = smooth(width, 0, Math.abs(d));
    if (a > 0) px(x, y, color, a * alpha);
  };
  const disc = (x, y, cx, cy, r, color, alpha) => {
    const d = Math.hypot(x - cx, y - cy);
    const a = smooth(r + 1.2, r - 1.2, d);
    if (a > 0) px(x, y, color, a * alpha);
  };

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const nx = (x + 0.5) / size;
      const ny = (y + 0.5) / size;
      const i = (y * size + x) * 3;
      const shade = 0.5 + 0.5 * Math.sin((nx * 0.7 + ny) * Math.PI);
      const base = T.ground.map((v, j) => mix(v, T.surface[j], shade * 0.55));
      rgb[i] = base[0];
      rgb[i + 1] = base[1];
      rgb[i + 2] = base[2];

      if (kind === 'orbit-sketches') {
        // A tilted orbit map: wide arc, thin path, and a quiet planet.
        const tiltX = (nx - 0.5) * Math.cos(-0.42) - (ny - 0.5) * Math.sin(-0.42) + 0.5;
        const tiltY = (nx - 0.5) * Math.sin(-0.42) + (ny - 0.5) * Math.cos(-0.42) + 0.5;
        const arcDist = Math.abs(tiltX - 0.16) / 0.62;
        if (ny < 0.7 && ny > 0.2) {
          const halo = Math.exp(-Math.pow((ny - 0.36) * 8, 2)) * 0.12;
          px(x, y, T.tyrian, halo);
        }
        stroke(x, y, 0.56 * size, 0.4 * size, 0.27 * size, 2.4, T.glow, 0.9);
        stroke(x, y, 0.56 * size, 0.4 * size, 0.36 * size, 1.3, T.soft, 0.45);
        stroke(x, y, 0.56 * size, 0.4 * size, 0.155 * size, 1.5, T.bright, 0.7);
        disc(x, y, 0.56 * size, 0.4 * size, 0.075 * size, T.ink, 0.9);
        disc(x, y, 0.535 * size, 0.38 * size, 0.03 * size, T.surface, 0.3);
        disc(x, y, 0.2 * size, 0.72 * size, 0.085 * size, T.tyrian, 0.95);
        stroke(x, y, 0.2 * size, 0.72 * size, 0.085 * size, 2, T.glow, 0.8);
        disc(x, y, 0.82 * size, 0.76 * size, 0.022 * size, T.glow, 0.95);
        // diagonal line, clipped to the lower half
        if (ny > 0.62 && Math.abs((ny - 0.62) - (nx - 0.1) * 0.24) < 0.0022) px(x, y, T.soft, 0.55);
        if (ny > 0.72 && Math.abs((ny - 0.72) - (nx - 0.1) * 0.24) < 0.0012) px(x, y, T.line, 0.9);
        void arcDist;
      } else if (kind === 'soft-signals') {
        // Three signal waves crossing a deep field.
        const waves = [
          { f: 1.25, amp: 0.075, off: 0.36, phase: 0.4, color: T.glow, w: 0.0045, a: 0.95 },
          { f: 1.65, amp: 0.06, off: 0.5, phase: 1.8, color: T.bright, w: 0.0035, a: 0.75 },
          { f: 0.9, amp: 0.09, off: 0.64, phase: 3.1, color: T.soft, w: 0.0022, a: 0.65 },
        ];
        const band = Math.exp(-Math.pow((ny - 0.52) * 5, 2)) * 0.15;
        px(x, y, T.raised, band);
        for (const w of waves) {
          const cy = w.off + Math.sin(nx * Math.PI * 2 * w.f + w.phase) * w.amp;
          const d = Math.abs(ny - cy);
          if (d < w.w * 1.8) px(x, y, w.color, smooth(w.w * 1.8, w.w * 0.35, d) * w.a);
        }
        stroke(x, y, 0.7 * size, 0.27 * size, 0.12 * size, 2.2, T.glow, 0.9);
        disc(x, y, 0.7 * size, 0.27 * size, 0.042 * size, T.ink, 0.96);
        // equalizer ticks along the bottom
        const col = Math.round(nx * 22);
        const local = nx * 22 - col;
        const barHeight = 0.03 + 0.1 * Math.abs(Math.sin(col * 1.7 + 0.4));
        if (local > 0.25 && local < 0.75 && ny > 0.88 - barHeight && ny < 0.88) {
          px(x, y, T.tyrian, 0.95);
          px(x, y, T.glow, smooth(0.88, 0.88 - barHeight, ny) * 0.35);
        }
        if (Math.abs(ny - 0.88) < 0.0012) px(x, y, T.line, 0.95);
      } else {
        // Tidal Bloom: six rotated ellipse petals around a bright center.
        const dx = nx - 0.52;
        const dy = ny - 0.47;
        for (let k = 0; k < 6; k += 1) {
          const angle = (k / 6) * Math.PI + 0.25;
          const u = dx * Math.cos(angle) + dy * Math.sin(angle);
          const v = -dx * Math.sin(angle) + dy * Math.cos(angle);
          const e = Math.hypot(u / 0.37, v / 0.135);
          if (e > 0.165 && e < 1.02) {
            const edge = smooth(0.9, 1.0, e);
            const halo = smooth(0.5, 0.92, e) * 0.13;
            px(x, y, k % 2 === 0 ? T.tyrian : T.bright, halo + edge * 0.68);
          }
          const ring = smooth(0.016, 0, Math.abs(e - 1));
          if (ring > 0) px(x, y, k % 2 === 0 ? T.glow : T.soft, ring * 0.85);
        }
        disc(x, y, 0.52 * size, 0.47 * size, 0.085 * size, T.ink, 0.95);
        disc(x, y, 0.505 * size, 0.455 * size, 0.03 * size, T.glow, 0.65);
        if (Math.abs(dy - 0.28 - Math.sin(nx * Math.PI * 2 * 0.8) * 0.022) < 0.0016 && nx > 0.12 && nx < 0.88) {
          px(x, y, T.soft, 0.55);
        }
      }
    }
  }

  for (const s of stars) {
    const sx = Math.round(s.x * size);
    const sy = Math.round(s.y * size);
    const r = Math.max(1, Math.round(s.r));
    for (let yy = sy - r; yy <= sy + r; yy += 1) {
      for (let xx = sx - r; xx <= sx + r; xx += 1) {
        const d = Math.hypot(xx - sx, yy - sy);
        const a = smooth(r + 0.4, 0.2, d) * s.a;
        if (a > 0) px(xx, yy, s.c, a);
      }
    }
  }

  // Light grain keeps large flat areas from banding after JPEG encoding.
  const grain = mulberry32(seed + 101);
  for (let i = 0; i < rgb.length; i += 1) {
    rgb[i] = Math.min(255, Math.max(0, Math.round(rgb[i] + (grain() - 0.5) * 4)));
  }
  return rgb;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let c = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) c = CRC_TABLE[(c ^ buffer[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

function encodePng(rgb, width, height) {
  const stride = width * 3 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * stride] = 0;
    for (let x = 0; x < width * 3; x += 1) raw[y * stride + 1 + x] = rgb[y * width * 3 + x];
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function run(command, args) {
  const result = spawnSync(command, args, { encoding: 'utf8', windowsHide: true });
  if (result.status !== 0) {
    throw new Error(`${command} failed:\n${result.stderr || result.stdout}`);
  }
  return result;
}

function sha256(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function generateFixture(fixture, coverFiles) {
  const outputPath = path.join(OUT_DIR, fixture.file);
  const tmpWav = path.join(OUT_DIR, `.tmp-${fixture.freq}.wav`);
  const coverPath = fixture.cover ? coverFiles[fixture.cover] : null;
  const dur = fixture.duration;
  const freq = fixture.freq;
  // Two soft sine tones with gentle movement and fades. Quiet enough to listen to.
  const filter = [
    `[0:a]volume=0.16[a0];`,
    `[1:a]volume=0.05[a1];`,
    `[a0][a1]amix=inputs=2:duration=shortest:normalize=0,`,
    `tremolo=f=0.38:d=0.22,`,
    `afade=t=in:st=0:d=1.1,afade=t=out:st=${(dur - 2).toFixed(2)}:d=2[a]`,
  ].join('');
  run('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', `sine=frequency=${freq}:duration=${dur}:sample_rate=44100`,
    '-f', 'lavfi', '-i', `sine=frequency=${Math.round(freq * 1.5)}:duration=${dur}:sample_rate=44100`,
    '-filter_complex', filter, '-map', '[a]', '-ac', '2', '-ar', '44100', tmpWav,
  ]);
  const metaArgs = [];
  const addMeta = (key, value) => {
    if (value !== null && value !== undefined && value !== '') metaArgs.push('-metadata', `${key}=${value}`);
  };
  const args = ['-hide_banner', '-loglevel', 'error', '-y', '-i', tmpWav];
  if (coverPath) {
    args.push('-i', coverPath, '-map', '0:a:0', '-map', '1:v:0', '-c:v', 'mjpeg', '-disposition:v:0', 'attached_pic');
    metaArgs.push('-metadata:s:v', 'title=Album cover', '-metadata:s:v', 'comment=Cover (front)');
  } else {
    args.push('-map', '0:a:0');
  }
  addMeta('title', fixture.title);
  addMeta('artist', fixture.artist);
  addMeta('album', fixture.album);
  addMeta('track', fixture.track);
  addMeta('date', fixture.year);
  addMeta('genre', fixture.genre);
  args.push('-c:a', 'libmp3lame', '-b:a', '128k', '-id3v2_version', '3', ...metaArgs, outputPath);
  run('ffmpeg', args);
  fs.rmSync(tmpWav, { force: true });
  return {
    ...fixture,
    path: path.relative(ROOT, outputPath).split(path.sep).join('/'),
    coverPath: coverPath ? path.relative(ROOT, coverPath).split(path.sep).join('/') : null,
    bytes: fs.statSync(outputPath).size,
    sha256: sha256(outputPath),
  };
}

function main() {
  fs.mkdirSync(COVER_DIR, { recursive: true });
  const coverKinds = [...new Set(FIXTURES.map((f) => f.cover).filter(Boolean))];
  const coverFiles = {};
  for (const kind of coverKinds) {
    const coverPath = path.join(COVER_DIR, `${kind}.png`);
    const existing = fs.existsSync(coverPath);
    if (!existing || FORCE) {
      const rgb = renderCover(kind);
      fs.writeFileSync(coverPath, encodePng(rgb, 600, 600));
      console.log(`cover  ${kind}.png`);
    }
    coverFiles[kind] = coverPath;
  }
  const manifest = [];
  for (const fixture of FIXTURES) {
    const outputPath = path.join(OUT_DIR, fixture.file);
    const coverPath = fixture.cover ? coverFiles[fixture.cover] : null;
    const upToDate =
      fs.existsSync(outputPath) &&
      fs.statSync(outputPath).size > 10000 &&
      (!coverPath || fs.statSync(outputPath).mtimeMs >= fs.statSync(coverPath).mtimeMs);
    if (!upToDate || FORCE) {
      const entry = generateFixture(fixture, coverFiles);
      manifest.push(entry);
      console.log(`audio  ${fixture.file}  ${entry.bytes} bytes`);
    } else {
      manifest.push({
        ...fixture,
        path: path.relative(ROOT, outputPath).split(path.sep).join('/'),
        coverPath: coverPath ? path.relative(ROOT, coverPath).split(path.sep).join('/') : null,
        bytes: fs.statSync(outputPath).size,
        sha256: sha256(outputPath),
      });
    }
  }
  const manifestPath = path.join(ROOT, 'fixtures', 'manifest.json');
  fs.writeFileSync(
    manifestPath,
    `${JSON.stringify(
      {
        description: 'Ten generated tone fixtures with embedded metadata. No third-party recordings or artwork.',
        generatedAt: new Date().toISOString(),
        count: manifest.length,
        fixtures: manifest.map(({ sha256, ...rest }) => ({ ...rest, sha256 })),
      },
      null,
      2,
    )}\n`,
  );
  console.log(`Wrote ${manifest.length} fixtures and fixtures/manifest.json`);
}

main();

#!/usr/bin/env node
/**
 * Generates src-tauri/icons/source.svg (a galaxy-themed app icon, deterministic)
 * and, unless --no-render is passed, asks the Tauri CLI to render the full icon
 * set (icon.ico, PNG sizes, Store logos) into src-tauri/icons.
 *
 * Usage: node scripts/tauri-generate-icons.mjs
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const ICONS = path.join(ROOT, 'src-tauri', 'icons');
const SOURCE = path.join(ICONS, 'source.svg');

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

const rnd = mulberry32(20261225);
const gauss = () => {
  const u = Math.max(rnd(), 1e-9);
  const v = rnd();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
};
const n = (v) => Number(v.toFixed(1));
const f = (v) => Number(v.toFixed(3));

function lerp(a, b, t) {
  return a + (b - a) * t;
}
function mix(c1, c2, t) {
  return `rgb(${Math.round(lerp(c1[0], c2[0], t))},${Math.round(lerp(c1[1], c2[1], t))},${Math.round(lerp(c1[2], c2[2], t))})`;
}

// Spiral arms in local galaxy coordinates (unit disc, tilted disc is applied via <g>).
const ARMS = 2;
const TURNS = 1.28;
const spiralPath = (arm) => {
  const pts = [];
  const steps = 90;
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    const r = 34 + t * 448;
    const theta = arm * Math.PI + t * TURNS * 2 * Math.PI;
    pts.push(`${n(Math.cos(theta) * r)},${n(Math.sin(theta) * r)}`);
  }
  return `M ${pts.join(' L ')}`;
};

let defs = '';
let layers = '';

// --- glow defs -----------------------------------------------------------------
defs += `
  <radialGradient id="bg" cx="50%" cy="42%" r="78%">
    <stop offset="0" stop-color="#2b1a63"/>
    <stop offset="0.42" stop-color="#170f38"/>
    <stop offset="0.78" stop-color="#0d0a20"/>
    <stop offset="1" stop-color="#070512"/>
  </radialGradient>
  <radialGradient id="haze" cx="50%" cy="50%" r="50%">
    <stop offset="0" stop-color="#ff8ad8" stop-opacity="0.55"/>
    <stop offset="0.38" stop-color="#8b5cff" stop-opacity="0.32"/>
    <stop offset="0.72" stop-color="#3f6bff" stop-opacity="0.12"/>
    <stop offset="1" stop-color="#3f6bff" stop-opacity="0"/>
  </radialGradient>
  <radialGradient id="core" cx="50%" cy="50%" r="50%">
    <stop offset="0" stop-color="#fff6e2" stop-opacity="1"/>
    <stop offset="0.28" stop-color="#ffd79a" stop-opacity="0.95"/>
    <stop offset="0.6" stop-color="#ff9f6e" stop-opacity="0.5"/>
    <stop offset="1" stop-color="#ff6fb5" stop-opacity="0"/>
  </radialGradient>
  <radialGradient id="coreHalo" cx="50%" cy="50%" r="50%">
    <stop offset="0" stop-color="#ffc78a" stop-opacity="0.55"/>
    <stop offset="0.5" stop-color="#ff7ac2" stop-opacity="0.2"/>
    <stop offset="1" stop-color="#7a5cff" stop-opacity="0"/>
  </radialGradient>
  <linearGradient id="armWarm" x1="0" y1="0" x2="1" y2="1">
    <stop offset="0" stop-color="#ffd49a"/>
    <stop offset="0.45" stop-color="#ff7ac8"/>
    <stop offset="1" stop-color="#7f6bff"/>
  </linearGradient>
  <linearGradient id="armCool" x1="1" y1="0" x2="0" y2="1">
    <stop offset="0" stop-color="#ffe0b0"/>
    <stop offset="0.5" stop-color="#ff6fc4"/>
    <stop offset="1" stop-color="#5b8cff"/>
  </linearGradient>
  <filter id="blurXL" x="-40%" y="-40%" width="180%" height="180%"><feGaussianBlur stdDeviation="30"/></filter>
  <filter id="blurL" x="-40%" y="-40%" width="180%" height="180%"><feGaussianBlur stdDeviation="13"/></filter>
  <filter id="blurM" x="-40%" y="-40%" width="180%" height="180%"><feGaussianBlur stdDeviation="5"/></filter>
  <filter id="blurS" x="-40%" y="-40%" width="180%" height="180%"><feGaussianBlur stdDeviation="1.6"/></filter>
  <filter id="blurGlow" x="-120%" y="-120%" width="340%" height="340%"><feGaussianBlur stdDeviation="4.5"/></filter>
`;

// --- background stars ----------------------------------------------------------
let stars = '';
for (let i = 0; i < 120; i += 1) {
  const x = 60 + rnd() * 904;
  const y = 60 + rnd() * 904;
  const r = 0.9 + rnd() * rnd() * 3.1;
  const o = 0.25 + rnd() * 0.65;
  const fill = rnd() < 0.25 ? '#ffd9c2' : rnd() < 0.5 ? '#c9d6ff' : '#ffffff';
  stars += `<circle cx="${n(x)}" cy="${n(y)}" r="${n(r)}" fill="${fill}" opacity="${f(o)}"/>`;
}
const sparkle = (x, y, s, o) =>
  `<path d="M ${x} ${y - s} Q ${x + s * 0.16} ${y - s * 0.16} ${x + s} ${y} Q ${x + s * 0.16} ${y + s * 0.16} ${x} ${y + s} Q ${x - s * 0.16} ${y + s * 0.16} ${x - s} ${y} Q ${x - s * 0.16} ${y - s * 0.16} ${x} ${y - s} Z" fill="#fff4e4" opacity="${o}"/>`;
let sparkles = '';
for (let i = 0; i < 7; i += 1) {
  const x = 120 + rnd() * 784;
  const y = 110 + rnd() * 804;
  if (Math.hypot(x - 512, y - 512) < 250) continue;
  sparkles += sparkle(n(x), n(y), n(9 + rnd() * 12), f(0.55 + rnd() * 0.4));
}

// --- galaxy (tilted disc: rotate + squash) --------------------------------------
const TILT = 'translate(512 512) rotate(-24) scale(1 0.66)';
let galaxy = '';
galaxy += `<ellipse cx="0" cy="0" rx="520" ry="520" fill="url(#haze)" opacity="0.9"/>`;

// arms: wide soft glow, mid ribbon, thin bright filament
for (let arm = 0; arm < ARMS; arm += 1) {
  const d = spiralPath(arm);
  const grad = arm === 0 ? 'url(#armWarm)' : 'url(#armCool)';
  galaxy += `<path d="${d}" fill="none" stroke="${grad}" stroke-width="86" stroke-linecap="round" opacity="0.36" filter="url(#blurXL)"/>`;
  galaxy += `<path d="${d}" fill="none" stroke="${grad}" stroke-width="34" stroke-linecap="round" opacity="0.62" filter="url(#blurL)"/>`;
  galaxy += `<path d="${d}" fill="none" stroke="#ffe2c4" stroke-width="7" stroke-linecap="round" opacity="0.62" filter="url(#blurM)"/>`;
}

// dust lanes: thin dark-ish gaps just inside arms for depth
for (let arm = 0; arm < ARMS; arm += 1) {
  const pts = [];
  for (let i = 0; i <= 70; i += 1) {
    const t = i / 70;
    const r = 60 + t * 400;
    const theta = arm * Math.PI + 0.16 + t * TURNS * 2 * Math.PI;
    pts.push(`${n(Math.cos(theta) * r)},${n(Math.sin(theta) * r)}`);
  }
  galaxy += `<path d="M ${pts.join(' L ')}" fill="none" stroke="#120a2c" stroke-width="10" stroke-linecap="round" opacity="0.22" filter="url(#blurM)"/>`;
}

// particles along the arms
for (let i = 0; i < 720; i += 1) {
  const arm = i % 2;
  const t = Math.pow(rnd(), 0.72);
  const r = 40 + t * 452 + gauss() * (8 + 18 * t);
  const theta = arm * Math.PI + t * TURNS * 2 * Math.PI + gauss() * 0.09;
  const x = Math.cos(theta) * r;
  const y = Math.sin(theta) * r;
  const size = 0.9 + rnd() * rnd() * 5.2 * (0.55 + 0.6 * t);
  let color;
  if (rnd() < 0.2) color = '#fff3df';
  else if (t < 0.28) color = mix([255, 226, 178], [255, 150, 196], t / 0.28);
  else if (t < 0.62) color = mix([255, 150, 196], [176, 112, 255], (t - 0.28) / 0.34);
  else color = mix([176, 112, 255], [92, 142, 255], (t - 0.62) / 0.38);
  const o = 0.35 + rnd() * 0.55;
  if (size > 2.6) {
    galaxy += `<circle cx="${n(x)}" cy="${n(y)}" r="${n(size)}" fill="${color}" opacity="${f(o)}" filter="url(#blurS)"/>`;
  }
  galaxy += `<circle cx="${n(x)}" cy="${n(y)}" r="${n(Math.max(0.8, size * 0.55))}" fill="${color}" opacity="${f(Math.min(1, o + 0.15))}"/>`;
}

// halo particles (thicker toward the centre)
for (let i = 0; i < 260; i += 1) {
  const r = Math.abs(gauss()) * 190;
  const a = rnd() * Math.PI * 2;
  const x = Math.cos(a) * r;
  const y = Math.sin(a) * r * 0.9;
  const size = 0.8 + rnd() * 2.2;
  galaxy += `<circle cx="${n(x)}" cy="${n(y)}" r="${n(size)}" fill="#ffd8a8" opacity="${f(0.2 + rnd() * 0.45)}"/>`;
}

// core glow
galaxy += `<ellipse cx="0" cy="0" rx="260" ry="220" fill="url(#coreHalo)" filter="url(#blurL)"/>`;
galaxy += `<ellipse cx="0" cy="0" rx="128" ry="86" fill="url(#core)" filter="url(#blurM)"/>`;
galaxy += `<ellipse cx="0" cy="0" rx="46" ry="30" fill="#fff8ea" opacity="0.95" filter="url(#blurS)"/>`;

const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
  <defs>
    ${defs}
    <clipPath id="clip"><rect x="0" y="0" width="1024" height="1024" rx="214" ry="214"/></clipPath>
  </defs>
  <g clip-path="url(#clip)">
    <rect x="0" y="0" width="1024" height="1024" fill="url(#bg)"/>
    ${stars}
    ${sparkles}
    <g transform="${TILT}">
      ${galaxy}
    </g>
    <rect x="6" y="6" width="1012" height="1012" rx="210" ry="210" fill="none" stroke="#ffffff" stroke-opacity="0.08" stroke-width="10"/>
  </g>
</svg>
`;

fs.mkdirSync(ICONS, { recursive: true });
fs.writeFileSync(SOURCE, svg, 'utf8');
console.log(`[tauri-icons] wrote ${SOURCE} (${(svg.length / 1024).toFixed(1)} KB)`);

if (!process.argv.includes('--no-render')) {
  const tauriJs = path.join(ROOT, 'node_modules', '@tauri-apps', 'cli', 'tauri.js');
  if (!fs.existsSync(tauriJs)) {
    console.error(`[tauri-icons] Tauri CLI not found at ${tauriJs}; run npm install first.`);
    process.exit(1);
  }
  const result = spawnSync(process.execPath, [tauriJs, 'icon', SOURCE, '-o', ICONS], {
    cwd: ROOT,
    stdio: 'inherit',
  });
  if (result.status !== 0) {
    console.error('[tauri-icons] tauri icon failed');
    process.exit(result.status ?? 1);
  }
  console.log('[tauri-icons] rendered icon set into', ICONS);
}

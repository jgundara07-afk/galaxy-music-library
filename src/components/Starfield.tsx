import { useEffect, useRef } from 'react';

interface Star {
  x: number;
  y: number;
  radius: number;
  phase: number;
  period: number;
  tone: 0 | 1 | 2;
  depth: number;
  base: number;
  group: number;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const STAR_TONES = ['244, 240, 255', '201, 167, 235', '169, 155, 199'] as const;
const STAR_COUNT = 120;
const GROUP_COUNT = 8;

/**
 * Fixed canvas backdrop: 120 twinkling stars (3–6 s cycles), a handful of
 * constellation chains at 0.18 opacity, and a slow orbit pulse.
 * Honors prefers-reduced-motion (static render), pauses while the tab is
 * hidden, and eases toward the pointer for a shallow parallax.
 */
export function Starfield() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    let reduced = motionQuery.matches;
    let width = 0;
    let height = 0;
    let raf = 0;
    let running = false;
    let lastFrame = 0;
    const pointer = { x: 0, y: 0, tx: 0, ty: 0 };

    const rand = mulberry32(0x9a1a57a2);
    const stars: Star[] = Array.from({ length: STAR_COUNT }, (_, index) => ({
      x: rand(),
      y: rand(),
      radius: 0.55 + rand() * 1.45,
      phase: rand() * Math.PI * 2,
      period: 3 + rand() * 3,
      tone: (index % 5 === 0 ? 0 : index % 2 === 0 ? 1 : 2) as 0 | 1 | 2,
      depth: 0.35 + rand() * 1.5,
      base: 0.28 + rand() * 0.5,
      group: -1,
    }));

    // Build a few constellation chains from nearby stars so lines feel intentional.
    const clusters: Array<{ anchors: number[]; centerX: number; centerY: number }> = [];
    for (let g = 0; g < GROUP_COUNT; g += 1) {
      const anchorIndex = 4 + Math.floor((g * (STAR_COUNT - 10)) / GROUP_COUNT) + Math.floor(rand() * 4);
      const anchor = stars[anchorIndex];
      if (anchor.group !== -1) continue;
      const candidates = stars
        .map((star, index) => ({ star, index }))
        .filter(({ star, index }) => index !== anchorIndex && star.group === -1 && Math.abs(star.x - anchor.x) < 0.16 && Math.abs(star.y - anchor.y) < 0.2)
        .sort((a, b) => {
          const da = Math.hypot(a.star.x - anchor.x, (a.star.y - anchor.y) * 1.4);
          const db = Math.hypot(b.star.x - anchor.x, (b.star.y - anchor.y) * 1.4);
          return da - db;
        })
        .slice(0, 4);
      const chain = [anchorIndex, ...candidates.map((c) => c.index)];
      chain.forEach((index) => {
        stars[index].group = g;
      });
      clusters.push({ anchors: chain, centerX: anchor.x, centerY: anchor.y });
    }

    // Chain order: connect the anchor to each nearby star, then link pairs.
    const chains: number[][] = clusters.map((cluster) => {
      const [anchorIndex, ...rest] = cluster.anchors;
      if (rest.length === 0) return [];
      const ordered = [anchorIndex];
      // Walk nearest-neighbour so the chain does not zig-zag wildly.
      const pool = [...rest];
      while (pool.length > 0) {
        const last = stars[ordered[ordered.length - 1]];
        let best = 0;
        let bestDistance = Infinity;
        pool.forEach((index, i) => {
          const d = Math.hypot(stars[index].x - last.x, (stars[index].y - last.y) * 1.3);
          if (d < bestDistance) {
            bestDistance = d;
            best = i;
          }
        });
        ordered.push(pool.splice(best, 1)[0]);
      }
      return ordered;
    });

    const resize = () => {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      width = window.innerWidth;
      height = window.innerHeight;
      canvas.width = Math.max(1, Math.round(width * dpr));
      canvas.height = Math.max(1, Math.round(height * dpr));
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (reduced) draw(0);
    };

    const draw = (seconds: number) => {
      if (!width || !height) return;
      ctx.clearRect(0, 0, width, height);

      // A quiet nebula pool in the upper right keeps the ground from feeling flat.
      const poolX = width * 0.82 - pointer.x * 10;
      const poolY = height * 0.16 - pointer.y * 8;
      const poolRadius = Math.max(width, height) * 0.36;
      const pool = ctx.createRadialGradient(poolX, poolY, 0, poolX, poolY, poolRadius);
      pool.addColorStop(0, 'rgba(123, 45, 142, 0.22)');
      pool.addColorStop(0.45, 'rgba(123, 45, 142, 0.07)');
      pool.addColorStop(1, 'rgba(123, 45, 142, 0)');
      ctx.fillStyle = pool;
      ctx.fillRect(0, 0, width, height);

      // Orbit pulse: two fine ellipses breathing slowly around a shared center.
      const pulse = reduced ? 0.5 : 0.5 + 0.5 * Math.sin((seconds / 11) * Math.PI * 2);
      const orbitCx = width * 0.8 - pointer.x * 14;
      const orbitCy = height * 0.24 - pointer.y * 10;
      ctx.save();
      ctx.translate(orbitCx, orbitCy);
      ctx.rotate(-0.42);
      ctx.strokeStyle = `rgba(201, 167, 235, ${0.07 + pulse * 0.05})`;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.ellipse(0, 0, Math.max(220, width * 0.24) * (1 + pulse * 0.015), Math.max(84, height * 0.1) * (1 + pulse * 0.02), 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = `rgba(201, 167, 235, ${0.05 + (1 - pulse) * 0.04})`;
      ctx.beginPath();
      ctx.ellipse(0, 0, Math.max(150, width * 0.16) * (1 + (1 - pulse) * 0.02), Math.max(58, height * 0.07) * (1 + (1 - pulse) * 0.025), 0, 0, Math.PI * 2);
      ctx.stroke();
      // A single bright point travelling very slowly along the outer orbit.
      const travel = reduced ? 0.7 : (seconds / 46) % 1;
      const angle = travel * Math.PI * 2;
      const rx = Math.max(220, width * 0.24);
      const ry = Math.max(84, height * 0.1);
      const dotX = Math.cos(angle) * rx;
      const dotY = Math.sin(angle) * ry;
      ctx.fillStyle = 'rgba(244, 240, 255, 0.75)';
      ctx.beginPath();
      ctx.arc(dotX, dotY, 1.6, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      // Constellations: faint chains. The canvas is masked out under the main
      // reading area, so these lines stay behind the sidebar and side gutters.
      ctx.lineWidth = 1;
      ctx.strokeStyle = 'rgba(201, 167, 235, 0.14)';
      for (const chain of chains) {
        if (chain.length < 2) continue;
        ctx.beginPath();
        chain.forEach((starIndex, i) => {
          const star = stars[starIndex];
          const x = star.x * width - pointer.x * star.depth * 9;
          const y = star.y * height - pointer.y * star.depth * 7;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
        ctx.stroke();
      }

      // Stars.
      for (const star of stars) {
        const twinkle = reduced ? 0.8 : 0.52 + 0.48 * Math.sin((seconds / star.period) * Math.PI * 2 + star.phase);
        const alpha = Math.min(0.92, star.base * twinkle + (star.group >= 0 ? 0.16 : 0));
        const x = star.x * width - pointer.x * star.depth * 16;
        const y = star.y * height - pointer.y * star.depth * 12;
        const radius = star.radius * (star.group >= 0 ? 1.08 : 1);
        ctx.fillStyle = `rgba(${STAR_TONES[star.tone]}, ${alpha.toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(x, y, radius, 0, Math.PI * 2);
        ctx.fill();
        if (radius > 1.55) {
          ctx.fillStyle = `rgba(${STAR_TONES[star.tone]}, ${(alpha * 0.16).toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(x, y, radius * 3.1, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    };

    const frame = (time: number) => {
      if (!running) return;
      // ~30 fps is plenty for a slow ambient backdrop and keeps CPU use low.
      if (time - lastFrame >= 32) {
        lastFrame = time;
        pointer.x += (pointer.tx - pointer.x) * 0.06;
        pointer.y += (pointer.ty - pointer.y) * 0.06;
        draw(time / 1000);
      }
      raf = requestAnimationFrame(frame);
    };

    const start = () => {
      if (running || reduced || document.hidden) {
        if (reduced) draw(0);
        return;
      }
      running = true;
      lastFrame = 0;
      raf = requestAnimationFrame(frame);
    };

    const stop = () => {
      running = false;
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
    };

    const onPointerMove = (event: PointerEvent) => {
      if (reduced) return;
      pointer.tx = (event.clientX / Math.max(1, width)) * 2 - 1;
      pointer.ty = (event.clientY / Math.max(1, height)) * 2 - 1;
    };
    const onPointerLeave = () => {
      pointer.tx = 0;
      pointer.ty = 0;
    };
    const onVisibility = () => {
      if (document.hidden) stop();
      else start();
    };
    const onMotionChange = () => {
      reduced = motionQuery.matches;
      if (reduced) {
        stop();
        draw(0);
      } else {
        pointer.x = 0;
        pointer.y = 0;
        pointer.tx = 0;
        pointer.ty = 0;
        start();
      }
    };

    resize();
    draw(0);
    start();

    window.addEventListener('resize', resize);
    window.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('pointerleave', onPointerLeave);
    document.addEventListener('visibilitychange', onVisibility);
    motionQuery.addEventListener('change', onMotionChange);

    return () => {
      stop();
      window.removeEventListener('resize', resize);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerleave', onPointerLeave);
      document.removeEventListener('visibilitychange', onVisibility);
      motionQuery.removeEventListener('change', onMotionChange);
    };
  }, []);

  return <canvas ref={canvasRef} className="starfield" aria-hidden="true" data-testid="starfield" />;
}

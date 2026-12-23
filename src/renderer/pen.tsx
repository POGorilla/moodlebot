import { useEffect, useRef } from 'preact/hooks';
import type { BotStatus } from '../shared/api.ts';

const BASELINE = 24;
const STEP = 3;
/** Loops reach backwards, so the line starts and ends outside the window. */
const OVERHANG = 36;
const FRAME_MS = 1000 / 30;

interface Strokes {
  pulse: number;
  loop: number;
  jolt: number;
}

const TARGETS: Record<BotStatus, Strokes> = {
  stopped: { pulse: 0, loop: 0, jolt: 0 },
  connecting: { pulse: 5, loop: 0, jolt: 0 },
  listening: { pulse: 10, loop: 0, jolt: 0 },
  thinking: { pulse: 0, loop: 16, jolt: 0 },
  error: { pulse: 0, loop: 0, jolt: 20 },
};

function drawPath(width: number, seconds: number, { pulse, loop, jolt }: Strokes): string {
  let path = '';
  for (let start = -OVERHANG; start <= width + OVERHANG; start += STEP) {
    const angle = start / 9 - seconds * 7;
    const beat = (((start - seconds * 90) % 240) + 240) % 240;
    const fromJolt = start - width * 0.55;
    const x = start + Math.cos(angle) * loop * 1.1;
    let y = BASELINE + Math.sin(angle) * loop;
    if (beat < 72) y -= Math.sin((beat / 72) * Math.PI * 3) * Math.sin((beat / 72) * Math.PI) * pulse * 1.6;
    if (Math.abs(fromJolt) < 30) y += Math.sin(fromJolt / 5) * jolt * (1 - Math.abs(fromJolt) / 30);
    path += `${path ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`;
  }
  return path;
}

export function PenLine({ status }: { status: BotStatus }) {
  const line = useRef<SVGPathElement>(null);
  const strokes = useRef<Strokes>({ pulse: 0, loop: 0, jolt: 0 });

  useEffect(() => {
    const path = line.current!;
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const target = TARGETS[status];
    let frame = 0;
    let last = 0;
    const draw = (time: number) => {
      const settled = (Object.keys(target) as (keyof Strokes)[]).every((name) => Math.abs(strokes.current[name] - target[name]) < 0.05);
      if (time - last >= FRAME_MS || still) {
        last = time;
        for (const name of Object.keys(target) as (keyof Strokes)[]) {
          strokes.current[name] += (target[name] - strokes.current[name]) * (still ? 1 : 0.25);
        }
        path.setAttribute('d', drawPath(path.ownerSVGElement!.clientWidth, still ? 0 : time / 1000, strokes.current));
      }
      const moves = target.pulse > 0 || target.loop > 0;
      if (!still && (moves || !settled)) frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);
    const redraw = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      last = 0;
      frame = requestAnimationFrame(draw);
    });
    redraw.observe(path.ownerSVGElement!);
    return () => {
      cancelAnimationFrame(frame);
      redraw.disconnect();
    };
  }, [status]);

  return (
    <svg class={`pen pen-${status}`} aria-hidden="true">
      <path ref={line} />
    </svg>
  );
}

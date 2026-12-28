import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Maximize2 } from 'lucide-react';
import { cx } from '@/utils/cx';
import {
  CARRIER_KINDS, CARRIER_TIERS, entriesOf, parseTier, pointsOf,
  type CarrierListKind, type CarrierLootModel, type CarrierPoint, type CarrierValidation,
} from '@/utils/carrierLoot';
import { TIER_FILL, TIER_LABEL, TIER_SWATCH, formatVec, type CarrierSelection } from './carrierLootUi';

interface CarrierRoomPlotProps {
  model: CarrierLootModel;
  validation: CarrierValidation;
  /** The list being edited; its points are drawn in front and at full strength. */
  activeKind: CarrierListKind;
  selection: CarrierSelection | null;
  onSelectPoint: (kind: CarrierListKind, pointId: string) => void;
  className?: string;
}

interface View {
  /** World x / z at the centre of the plot. */
  cx: number;
  cz: number;
  /** Pixels per metre. */
  scale: number;
}

const PAD = 28;
const MIN_SCALE = 2;
const MAX_SCALE = 4000;
/** Pointer travel (px) that still counts as a click rather than a pan. */
const CLICK_SLOP = 4;

function fitView(points: CarrierPoint[], width: number, height: number): View {
  if (points.length === 0 || width <= 0 || height <= 0) return { cx: 0, cz: 0, scale: 40 };
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const p of points) {
    minX = Math.min(minX, p.position[0]);
    maxX = Math.max(maxX, p.position[0]);
    minZ = Math.min(minZ, p.position[2]);
    maxZ = Math.max(maxZ, p.position[2]);
  }
  // A single point, or a row of them, has no extent on one axis; give it a metre.
  const spanX = Math.max(maxX - minX, 1);
  const spanZ = Math.max(maxZ - minZ, 1);
  const scale = Math.min((width - PAD * 2) / spanX, (height - PAD * 2) / spanZ);
  return { cx: (minX + maxX) / 2, cz: (minZ + maxZ) / 2, scale: Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale)) };
}

/** A round length for the scale bar that comes out near 70 px at the current zoom. */
function scaleBar(scale: number): { metres: number; px: number } {
  const target = 70 / scale;
  const steps = [0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100];
  const metres = steps.reduce((best, s) => (Math.abs(s - target) < Math.abs(best - target) ? s : best), steps[0]);
  return { metres, px: metres * scale };
}

/**
 * Top-down plot of the room's spawn points: x to the right, z (north) up, so it reads the
 * same way round as the map tools. Guns are diamonds and items are circles; the colour is
 * the tier. Markers keep a constant size on screen, because the points sit centimetres
 * apart and the plot is only useful zoomed well in.
 */
export const CarrierRoomPlot: React.FC<CarrierRoomPlotProps> = ({
  model, validation, activeKind, selection, onSelectPoint, className,
}) => {
  const boxRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [view, setView] = useState<View | null>(null);
  const [hover, setHover] = useState<{ kind: CarrierListKind; id: string } | null>(null);
  const drag = useRef<{ x: number; y: number; view: View; moved: boolean } | null>(null);

  const allPoints = useMemo(() => [...model.gunPoints, ...model.itemPoints], [model.gunPoints, model.itemPoints]);

  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const measure = () => setSize({ width: el.clientWidth, height: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const fitted = useMemo(() => fitView(allPoints, size.width, size.height), [allPoints, size.width, size.height]);
  // Until the user pans or zooms the plot follows the data, so a newly added point is
  // never off screen. Their own view sticks from then on, until they press Fit.
  const v = view ?? fitted;

  const toScreen = useCallback(
    (p: CarrierPoint): [number, number] => [
      size.width / 2 + (p.position[0] - v.cx) * v.scale,
      size.height / 2 - (p.position[2] - v.cz) * v.scale,
    ],
    [size.width, size.height, v.cx, v.cz, v.scale],
  );

  // React's onWheel is passive, so the page would scroll under the zoom; bind natively.
  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;
      setView((current) => {
        const from = current ?? fitted;
        const scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, from.scale * Math.exp(-e.deltaY * 0.0015)));
        // Keep the world point under the cursor where it is.
        const wx = from.cx + (px - rect.width / 2) / from.scale;
        const wz = from.cz - (py - rect.height / 2) / from.scale;
        return { scale, cx: wx - (px - rect.width / 2) / scale, cz: wz + (py - rect.height / 2) / scale };
      });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [fitted]);

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    drag.current = { x: e.clientX, y: e.clientY, view: v, moved: false };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    if (!d.moved && Math.hypot(dx, dy) < CLICK_SLOP) return;
    d.moved = true;
    setView({ scale: d.view.scale, cx: d.view.cx - dx / d.view.scale, cz: d.view.cz + dy / d.view.scale });
  };

  const onPointerUp = (e: React.PointerEvent) => {
    const d = drag.current;
    drag.current = null;
    (e.currentTarget as HTMLElement).releasePointerCapture?.(e.pointerId);
    if (!d || d.moved) return;
    // A click, not a pan: the pointer is captured by the box, so find the marker under it.
    const target = document.elementFromPoint(e.clientX, e.clientY)?.closest<SVGElement>('[data-point-id]');
    if (target) onSelectPoint(target.dataset.pointKind as CarrierListKind, target.dataset.pointId!);
  };

  const pinnedTypes = useCallback(
    (kind: CarrierListKind, pointId: string): string[] =>
      entriesOf(model, kind).filter((e) => e.pinPointId === pointId).map((e) => e.type || '(no class)'),
    [model],
  );

  // Draw the list being edited last so its markers are the ones on top and clickable.
  const order: CarrierListKind[] = activeKind === 'gun' ? ['item', 'gun'] : ['gun', 'item'];
  const bar = scaleBar(v.scale);

  const hovered = hover ? pointsOf(model, hover.kind).find((p) => p.id === hover.id) : undefined;
  const hoveredNumber = hover && hovered ? pointsOf(model, hover.kind).indexOf(hovered) + 1 : 0;

  return (
    <div className={cx('flex flex-col rounded-xl border border-gray-200 dark:border-gray-800 bg-white dark:bg-gray-900 overflow-hidden', className)}>
      <div className="flex items-center justify-between px-3 py-2 border-b border-gray-200 dark:border-gray-800">
        <span className="text-xs font-bold uppercase tracking-wider text-gray-400">Room plan</span>
        <button
          type="button"
          onClick={() => setView(null)}
          disabled={!view}
          title="Fit all points"
          className="flex items-center gap-1 text-xs text-gray-500 hover:text-primary-600 disabled:opacity-40 disabled:hover:text-gray-500"
        >
          <Maximize2 size={12} /> Fit
        </button>
      </div>

      <div
        ref={boxRef}
        data-testid="carrier-room-plot"
        className="relative flex-1 min-h-0 cursor-grab active:cursor-grabbing touch-none select-none bg-gray-50 dark:bg-gray-950"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerLeave={() => setHover(null)}
      >
        {allPoints.length === 0 ? (
          <div className="absolute inset-0 flex items-center justify-center text-xs text-gray-400">No spawn points yet.</div>
        ) : (
          <svg width={size.width} height={size.height} className="block">
            {order.map((kind) =>
              pointsOf(model, kind).map((point, index) => {
                const [sx, sy] = toScreen(point);
                const tier = parseTier(point.tier);
                const dead = validation.deadPointIds.has(point.id) || tier === 'none' || tier === 'invalid';
                const selected = selection?.kind === kind && selection.pointId === point.id;
                const isHover = hover?.kind === kind && hover.id === point.id;
                const r = selected || isHover ? 6.5 : 5;
                const yaw = point.orientation[0];
                const turned = point.orientation.some((n) => n !== 0);
                // DayZ yaw: 0 faces north (+z), increasing clockwise.
                const hx = sx + Math.sin((yaw * Math.PI) / 180) * 13;
                const hy = sy - Math.cos((yaw * Math.PI) / 180) * 13;
                const fill = dead
                  ? 'fill-gray-300 stroke-gray-500 dark:fill-gray-700 dark:stroke-gray-500'
                  : TIER_FILL[tier as keyof typeof TIER_FILL];
                return (
                  <g
                    key={`${kind}:${point.id}`}
                    data-point-id={point.id}
                    data-point-kind={kind}
                    className={cx('cursor-pointer', kind !== activeKind && !selected && 'opacity-45')}
                    onPointerEnter={() => setHover({ kind, id: point.id })}
                    onPointerLeave={() => setHover(null)}
                  >
                    {turned && <line x1={sx} y1={sy} x2={hx} y2={hy} className="stroke-gray-500 dark:stroke-gray-400" strokeWidth={1.5} />}
                    {selected && <circle cx={sx} cy={sy} r={11} className="fill-none stroke-primary-500" strokeWidth={2} />}
                    {kind === 'gun' ? (
                      <rect
                        x={sx - r} y={sy - r} width={r * 2} height={r * 2}
                        transform={`rotate(45 ${sx} ${sy})`}
                        className={fill} strokeWidth={1}
                      />
                    ) : (
                      <circle cx={sx} cy={sy} r={r} className={fill} strokeWidth={1} />
                    )}
                    {/* A generous invisible target: the visible marker is 10px across. */}
                    <circle cx={sx} cy={sy} r={10} className="fill-transparent" />
                    <title>{`${kind} point #${index + 1}`}</title>
                  </g>
                );
              }),
            )}
          </svg>
        )}

        <div className="pointer-events-none absolute left-2 top-2 flex flex-col items-center text-[10px] font-bold text-gray-400">
          <span>N</span>
          <span className="leading-none">↑</span>
        </div>

        {allPoints.length > 0 && (
          <div className="pointer-events-none absolute left-2 bottom-2 text-[10px] text-gray-500 dark:text-gray-400">
            <div className="border-x border-b border-gray-500 dark:border-gray-400 h-1.5" style={{ width: bar.px }} />
            <span>{bar.metres >= 1 ? `${bar.metres} m` : `${Math.round(bar.metres * 100)} cm`}</span>
          </div>
        )}

        {hover && hovered && (
          <div className="pointer-events-none absolute right-2 top-2 max-w-[70%] rounded-lg bg-gray-900/90 px-2.5 py-1.5 text-[11px] text-white shadow-lg">
            <div className="font-semibold">
              {hover.kind} point #{hoveredNumber}
              {' · '}
              {parseTier(hovered.tier) === 'none' ? 'no tier' : hovered.tier}
            </div>
            <div className="font-mono text-gray-300">{formatVec(hovered.position)}</div>
            {hovered.orientation.some((n) => n !== 0) && (
              <div className="font-mono text-gray-300">facing {formatVec(hovered.orientation)}</div>
            )}
            {pinnedTypes(hover.kind, hover.id).length > 0 && (
              <div className="text-gray-300">pinned: {pinnedTypes(hover.kind, hover.id).join(', ')}</div>
            )}
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 border-t border-gray-200 dark:border-gray-800 text-[11px] text-gray-500 dark:text-gray-400">
        {CARRIER_TIERS.map((tier) => (
          <span key={tier} className="flex items-center gap-1">
            <span className={cx('size-2.5 rounded-full', TIER_SWATCH[tier])} /> {TIER_LABEL[tier]}
          </span>
        ))}
        <span className="flex items-center gap-1"><span className="size-2.5 rounded-full bg-gray-300 dark:bg-gray-700 border border-gray-500" /> Unusable</span>
        <span className="ml-auto flex items-center gap-3">
          {CARRIER_KINDS.map((kind) => (
            <span key={kind} className="flex items-center gap-1">
              <span className={cx('size-2 bg-gray-500', kind === 'gun' ? 'rotate-45' : 'rounded-full')} /> {kind}
            </span>
          ))}
        </span>
      </div>
    </div>
  );
};

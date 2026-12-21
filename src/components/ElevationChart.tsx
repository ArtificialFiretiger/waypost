import { useMemo, useRef, useState } from 'react';
import type { GpxPoint } from '../types';
import { formatDistance, formatElevation } from '../utils/gpx';

interface ElevationChartProps {
  points: GpxPoint[];
  unit: 'km' | 'mi';
  height?: number;
  hoveredIndex: number | null;
  onHoverIndex: (index: number | null) => void;
}

export function ElevationChart({
  points,
  unit,
  height = 152,
  hoveredIndex,
  onHoverIndex,
}: ElevationChartProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [localWidth, setLocalWidth] = useState(640);

  const chartData = useMemo(() => {
    const valid = points
      .map((pt, idx) => ({ pt, idx }))
      .filter((item): item is { pt: GpxPoint & { ele: number }; idx: number } => typeof item.pt.ele === 'number');
    if (valid.length < 2) return null;

    const totalDist = Math.max(0.01, points[points.length - 1].distKm);
    const eles = valid.map((v) => v.pt.ele);
    const rawMin = Math.min(...eles);
    const rawMax = Math.max(...eles);
    const span = Math.max(20, rawMax - rawMin);
    const minEle = rawMin - span * 0.12;
    const maxEle = rawMax + span * 0.14;

    return { valid, totalDist, rawMin, rawMax, minEle, maxEle };
  }, [points]);

  if (!chartData) {
    return (
      <div className="flex h-24 items-center justify-center rounded-lg border border-[#E2E6E0] bg-[#FAFBF9] px-4 text-xs text-[#526058]">
        No elevation readings were recorded inside this GPX track.
      </div>
    );
  }

  const width = Math.max(320, localWidth);
  const pad = { top: 14, right: 16, bottom: 26, left: 48 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;

  const xFor = (distKm: number) => pad.left + (distKm / chartData.totalDist) * plotW;
  const yFor = (ele: number) =>
    pad.top + plotH - ((ele - chartData.minEle) / (chartData.maxEle - chartData.minEle)) * plotH;

  const linePath = chartData.valid
    .map((item, i) => `${i === 0 ? 'M' : 'L'} ${xFor(item.pt.distKm).toFixed(1)} ${yFor(item.pt.ele).toFixed(1)}`)
    .join(' ');

  const areaPath = `${linePath} L ${xFor(chartData.valid[chartData.valid.length - 1].pt.distKm).toFixed(1)} ${(
    pad.top + plotH
  ).toFixed(1)} L ${xFor(chartData.valid[0].pt.distKm).toFixed(1)} ${(pad.top + plotH).toFixed(1)} Z`;

  const yTicks = [chartData.rawMin, (chartData.rawMin + chartData.rawMax) / 2, chartData.rawMax];
  const xTicks = [0, chartData.totalDist * 0.25, chartData.totalDist * 0.5, chartData.totalDist * 0.75, chartData.totalDist];

  const activeItem =
    hoveredIndex !== null
      ? chartData.valid.find((v) => v.idx === hoveredIndex) ??
        chartData.valid.reduce((prev, curr) =>
          Math.abs(curr.idx - hoveredIndex) < Math.abs(prev.idx - hoveredIndex) ? curr : prev
        )
      : null;

  const handlePointerMove = (e: React.MouseEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    setLocalWidth(rect.width || 640);
    const x = e.clientX - rect.left;
    const clampedDist = Math.max(0, Math.min(chartData.totalDist, ((x - pad.left) / plotW) * chartData.totalDist));

    let nearest = chartData.valid[0];
    let minDiff = Math.abs(nearest.pt.distKm - clampedDist);
    for (const item of chartData.valid) {
      const diff = Math.abs(item.pt.distKm - clampedDist);
      if (diff < minDiff) {
        minDiff = diff;
        nearest = item;
      }
    }
    onHoverIndex(nearest.idx);
  };

  return (
    <div ref={containerRef} className="w-full select-none">
      <div className="mb-1.5 flex items-center justify-between text-xs text-[#526058]">
        <span className="font-medium text-[#17201B]">Elevation profile</span>
        {activeItem ? (
          <span className="font-mono tabular-nums text-[#17201B]">
            {formatDistance(activeItem.pt.distKm, unit)} · {formatElevation(activeItem.pt.ele, unit)}
          </span>
        ) : (
          <span className="font-mono tabular-nums">
            {formatElevation(chartData.rawMin, unit)} – {formatElevation(chartData.rawMax, unit)}
          </span>
        )}
      </div>

      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full overflow-visible rounded-lg border border-[#E2E6E0] bg-[#FAFBF9]"
        style={{ height }}
        onMouseMove={handlePointerMove}
        onMouseLeave={() => onHoverIndex(null)}
        role="img"
        aria-label="Route elevation profile chart"
      >
        <defs>
          <linearGradient id="waypost-ele-fill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#1F5A3F" stopOpacity="0.22" />
            <stop offset="100%" stopColor="#1F5A3F" stopOpacity="0.02" />
          </linearGradient>
        </defs>

        {/* Horizontal grid lines */}
        {yTicks.map((tick, idx) => {
          const y = yFor(tick);
          return (
            <g key={idx}>
              <line
                x1={pad.left}
                x2={width - pad.right}
                y1={y}
                y2={y}
                stroke="#E2E6E0"
                strokeWidth={1}
                strokeDasharray={idx === 1 ? '3 3' : undefined}
              />
              <text
                x={pad.left - 8}
                y={y + 4}
                textAnchor="end"
                className="fill-[#64736A] font-mono text-[10px]"
              >
                {unit === 'mi' ? `${Math.round(tick * 3.28084)}` : `${Math.round(tick)}`}
              </text>
            </g>
          );
        })}

        {/* X ticks */}
        {xTicks.map((dist, idx) => (
          <text
            key={idx}
            x={xFor(dist)}
            y={height - 7}
            textAnchor={idx === 0 ? 'start' : idx === xTicks.length - 1 ? 'end' : 'middle'}
            className="fill-[#64736A] font-mono text-[10px]"
          >
            {formatDistance(dist, unit)}
          </text>
        ))}

        {/* Area & Line */}
        <path d={areaPath} fill="url(#waypost-ele-fill)" />
        <path d={linePath} fill="none" stroke="#1F5A3F" strokeWidth={2} strokeLinejoin="round" />

        {/* Hover scrub indicator */}
        {activeItem && (
          <g>
            <line
              x1={xFor(activeItem.pt.distKm)}
              x2={xFor(activeItem.pt.distKm)}
              y1={pad.top}
              y2={pad.top + plotH}
              stroke="#B4691E"
              strokeWidth={1.25}
              strokeDasharray="3 2"
            />
            <circle
              cx={xFor(activeItem.pt.distKm)}
              cy={yFor(activeItem.pt.ele)}
              r={4.5}
              fill="#B4691E"
              stroke="#FFFFFF"
              strokeWidth={2}
            />
          </g>
        )}
      </svg>
    </div>
  );
}

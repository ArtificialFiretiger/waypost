import { useMemo, useState } from 'react';
import { CalendarPlus, Download, Pencil, Plus, Share2, Trash2, Upload } from 'lucide-react';
import type { Difficulty, GpxRoute } from '../types';
import {
  formatCoordinates,
  formatDistance,
  formatDuration,
  formatElevation,
  triggerGpxDownload,
} from '../utils/gpx';
import { ElevationChart } from './ElevationChart';
import { FallbackImage } from './FallbackImage';
import { GpxUploadPanel } from './GpxUploadPanel';
import { RouteMap } from './RouteMap';

interface RoutesViewProps {
  routes: GpxRoute[];
  walkerName: string;
  unit: 'km' | 'mi';
  initialShowUpload?: boolean;
  canManageRoute?: (route: GpxRoute) => boolean;
  onAddRoute: (route: GpxRoute) => void;
  onEditRoute?: (route: GpxRoute) => void;
  onDeleteRoute: (routeId: string) => void;
  onOrganiseWithRoute: (routeId: string) => void;
}

export function RoutesView({
  routes,
  walkerName,
  unit,
  initialShowUpload = false,
  canManageRoute,
  onAddRoute,
  onEditRoute,
  onDeleteRoute,
  onOrganiseWithRoute,
}: RoutesViewProps) {
  const [showUpload, setShowUpload] = useState(initialShowUpload);
  const [selectedId, setSelectedId] = useState<string | null>(routes[0]?.id ?? null);
  const [difficultyFilter, setDifficultyFilter] = useState<'All' | Difficulty>('All');
  const [query, setQuery] = useState('');
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const filteredRoutes = useMemo(() => {
    const q = query.trim().toLowerCase();
    return routes.filter((r) => {
      if (difficultyFilter !== 'All' && r.difficulty !== difficultyFilter) return false;
      if (!q) return true;
      return (
        r.name.toLowerCase().includes(q) ||
        r.region.toLowerCase().includes(q) ||
        r.uploadedBy.toLowerCase().includes(q)
      );
    });
  }, [routes, difficultyFilter, query]);

  const activeRoute =
    filteredRoutes.find((r) => r.id === selectedId) ?? filteredRoutes[0] ?? null;

  const handleCopySummary = async (route: GpxRoute) => {
    const text = `${route.name} (${route.region})\nDistance: ${formatDistance(
      route.distanceKm,
      unit
    )} · Climb: +${formatElevation(route.elevationGainM, unit)} · Est. ${formatDuration(
      route.estimatedMinutes
    )}\nDifficulty: ${route.difficulty}\nStart: ${formatCoordinates(
      route.points[0].lat,
      route.points[0].lng
    )}${route.description ? `\n${route.description}` : ''}`;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(route.id);
      window.setTimeout(() => setCopiedId(null), 2000);
    } catch {
      // Clipboard may be restricted
    }
  };

  return (
    <main className="mx-auto max-w-[1280px] px-5 py-8 sm:px-8">
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4 border-b border-[#DCE1DA] pb-6">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight text-[#17201B]">
            Shared GPX routes
          </h1>
          <p className="mt-1.5 max-w-xl text-sm text-[#526058]">
            Upload <span className="font-mono text-xs text-[#17201B]">.gpx</span> files to map elevation profiles, preview waypoints, and share favourite hiking tracks across the group.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setShowUpload((v) => !v)}
          className="inline-flex items-center gap-2 rounded-lg bg-[#1F5A3F] px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-[#174631] whitespace-nowrap shrink-0"
        >
          {showUpload ? <Plus className="h-4 w-4 rotate-45" /> : <Upload className="h-4 w-4" />}
          <span>{showUpload ? 'Close uploader' : 'Upload GPX file'}</span>
        </button>
      </div>

      {showUpload && (
        <div className="mb-8">
          <GpxUploadPanel
            walkerName={walkerName}
            unit={unit}
            sampleRouteForDownload={routes[0]}
            onSaveRoute={(newRoute) => {
              onAddRoute(newRoute);
              setSelectedId(newRoute.id);
              setShowUpload(false);
            }}
            onCancel={() => setShowUpload(false)}
          />
        </div>
      )}

      {/* Filter bar */}
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search routes or regions…"
            className="w-64 rounded-lg border border-[#D4DAD2] bg-white px-3 py-2 text-sm text-[#17201B] placeholder:text-[#7A877F] focus:border-[#1F5A3F] focus:outline-none focus:ring-2 focus:ring-[#1F5A3F]/15"
          />
          <div className="flex items-center gap-1 rounded-lg bg-[#EAEEE8] p-1">
            {(['All', 'Easy', 'Moderate', 'Strenuous'] as const).map((level) => (
              <button
                key={level}
                type="button"
                onClick={() => setDifficultyFilter(level)}
                className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  difficultyFilter === level
                    ? 'bg-white text-[#17201B] shadow-xs'
                    : 'text-[#526058] hover:text-[#17201B]'
                }`}
              >
                {level}
              </button>
            ))}
          </div>
        </div>
        <span className="text-xs text-[#64736A] tabular-nums">
          {filteredRoutes.length} {filteredRoutes.length === 1 ? 'route' : 'routes'}
        </span>
      </div>

      {filteredRoutes.length === 0 ? (
        <div className="rounded-xl border border-[#DCE1DA] bg-white px-6 py-16 text-center">
          <p className="text-base font-medium text-[#17201B]">No matching GPX routes</p>
          <p className="mt-1 text-sm text-[#526058]">
            Try clearing your filter or upload a new GPX track for the group.
          </p>
          <button
            type="button"
            onClick={() => setShowUpload(true)}
            className="mt-5 inline-flex items-center gap-2 rounded-lg bg-[#1F5A3F] px-4 py-2 text-sm font-medium text-white hover:bg-[#174631]"
          >
            <Upload className="h-4 w-4" />
            <span>Upload first GPX route</span>
          </button>
        </div>
      ) : (
        <div className="grid gap-6 lg:grid-cols-12">
          {/* Route list */}
          <div className="space-y-3 lg:col-span-5">
            {filteredRoutes.map((route) => {
              const selected = activeRoute?.id === route.id;
              return (
                <button
                  key={route.id}
                  type="button"
                  onClick={() => {
                    setSelectedId(route.id);
                    setHoveredIdx(null);
                  }}
                  className={`flex w-full items-stretch gap-3.5 rounded-xl border bg-white p-3 text-left transition-all ${
                    selected
                      ? 'border-[#1F5A3F] ring-1 ring-[#1F5A3F]/20'
                      : 'border-[#DCE1DA] hover:border-[#B8C2B5]'
                  }`}
                >
                  <div className="h-20 w-24 shrink-0 overflow-hidden rounded-lg bg-[#E7ECE6]">
                    <FallbackImage
                      src={route.coverImage}
                      alt={route.name}
                      className="h-full w-full object-cover"
                    />
                  </div>
                  <div className="flex min-w-0 flex-1 flex-col justify-between py-0.5">
                    <div>
                      <p className="truncate text-xs text-[#64736A]">
                        {route.region} · {route.difficulty}
                      </p>
                      <h3 className="mt-0.5 truncate text-base font-semibold text-[#17201B]">
                        {route.name}
                      </h3>
                    </div>
                    <p className="font-mono text-xs tabular-nums text-[#3B4941]">
                      {formatDistance(route.distanceKm, unit)} · +{formatElevation(route.elevationGainM, unit)} · {route.isLoop ? 'Loop' : 'Linear'}
                    </p>
                  </div>
                </button>
              );
            })}
          </div>

          {/* Active route detail & map */}
          {activeRoute && (
            <div className="rounded-xl border border-[#DCE1DA] bg-white p-5 lg:col-span-7">
              <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
                <div>
                  <p className="text-xs text-[#64736A]">
                    {activeRoute.region} · {activeRoute.difficulty} · shared by {activeRoute.uploadedBy}
                  </p>
                  <h2 className="mt-0.5 text-2xl font-semibold text-[#17201B]">
                    {activeRoute.name}
                  </h2>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {canManageRoute?.(activeRoute) && onEditRoute && (
                    <button
                      type="button"
                      onClick={() => onEditRoute(activeRoute)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[#1F5A3F]/30 bg-[#EEF5F0] px-3 py-2 text-xs font-medium text-[#1F5A3F] hover:bg-[#E1EFE6] whitespace-nowrap shrink-0"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                      <span>Edit route</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => triggerGpxDownload(activeRoute)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[#D4DAD2] px-3 py-2 text-xs font-medium text-[#17201B] hover:bg-[#F3F5F1] whitespace-nowrap shrink-0"
                  >
                    <Download className="h-3.5 w-3.5 text-[#1F5A3F]" />
                    <span>Download .gpx</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleCopySummary(activeRoute)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[#D4DAD2] px-3 py-2 text-xs font-medium text-[#17201B] hover:bg-[#F3F5F1] whitespace-nowrap shrink-0"
                  >
                    <Share2 className="h-3.5 w-3.5 text-[#526058]" />
                    <span>{copiedId === activeRoute.id ? 'Copied' : 'Share'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onDeleteRoute(activeRoute.id)}
                    aria-label="Delete route"
                    className="flex h-8 w-8 items-center justify-center rounded-lg text-[#A63A2B] hover:bg-[#FBECEB]"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              </div>

              <RouteMap
                activeRoute={activeRoute}
                hoveredPointIndex={hoveredIdx}
                heightClassName="h-[340px]"
                unit={unit}
              />

              <div className="mt-4">
                <ElevationChart
                  points={activeRoute.points}
                  unit={unit}
                  hoveredIndex={hoveredIdx}
                  onHoverIndex={setHoveredIdx}
                />
              </div>

              <div className="mt-5 grid grid-cols-2 gap-4 border-t border-[#EAECE7] pt-4 sm:grid-cols-4">
                <div>
                  <p className="text-xs text-[#64736A]">Distance</p>
                  <p className="mt-0.5 font-mono text-sm font-medium tabular-nums text-[#17201B]">
                    {formatDistance(activeRoute.distanceKm, unit)}
                  </p>
                </div>
                <div>
                  <p className="text-xs text-[#64736A]">Elevation gain</p>
                  <p className="mt-0.5 font-mono text-sm font-medium tabular-nums text-[#17201B]">
                    +{formatElevation(activeRoute.elevationGainM, unit)}
                  </p>
                </div>
                <div>
                  <p className="text-xs text-[#64736A]">Est. time</p>
                  <p className="mt-0.5 font-mono text-sm font-medium tabular-nums text-[#17201B]">
                    {formatDuration(activeRoute.estimatedMinutes)}
                  </p>
                </div>
                <div>
                  <p className="text-xs text-[#64736A]">Waypoints</p>
                  <p className="mt-0.5 font-mono text-sm font-medium tabular-nums text-[#17201B]">
                    {activeRoute.waypoints.length}
                  </p>
                </div>
              </div>

              {activeRoute.description && (
                <p className="mt-4 text-sm leading-relaxed text-[#3B4941]">
                  {activeRoute.description}
                </p>
              )}

              {activeRoute.waypoints.length > 0 && (
                <div className="mt-4 border-t border-[#EAECE7] pt-4">
                  <h3 className="text-xs font-medium text-[#64736A]">Marked waypoints</h3>
                  <ul className="mt-2 space-y-1.5 text-sm">
                    {activeRoute.waypoints.map((wp, idx) => (
                      <li key={idx} className="flex items-baseline justify-between gap-3">
                        <span className="font-medium text-[#17201B]">
                          {wp.name}
                          {wp.desc ? <span className="font-normal text-[#526058]"> — {wp.desc}</span> : null}
                        </span>
                        {wp.ele !== undefined && (
                          <span className="font-mono text-xs tabular-nums text-[#64736A] whitespace-nowrap shrink-0">
                            {formatElevation(wp.ele, unit)}
                          </span>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-[#EAECE7] pt-4">
                <p className="font-mono text-[11px] text-[#7A877F]">
                  {activeRoute.sourceFileName} · {formatCoordinates(activeRoute.points[0].lat, activeRoute.points[0].lng)}
                </p>
                <button
                  type="button"
                  onClick={() => onOrganiseWithRoute(activeRoute.id)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#1F5A3F] px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-[#174631] whitespace-nowrap shrink-0"
                >
                  <CalendarPlus className="h-4 w-4" />
                  <span>Organise walk on this route</span>
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </main>
  );
}

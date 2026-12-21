import { useMemo, useState } from 'react';
import { Calendar, Check, Users } from 'lucide-react';
import type { GpxRoute, Walk } from '../types';
import { formatDistance, formatElevation, formatWalkDate } from '../utils/gpx';
import { ElevationChart } from './ElevationChart';
import { RouteMap } from './RouteMap';

interface MapAtlasViewProps {
  walks: Walk[];
  routes: GpxRoute[];
  walkerName: string;
  unit: 'km' | 'mi';
  apiAvailable: boolean;
  onOpenWalk: (walk: Walk) => void;
  onToggleInterest: (walkId: string) => void;
}

export function MapAtlasView({
  walks,
  routes,
  walkerName,
  unit,
  apiAvailable,
  onOpenWalk,
  onToggleInterest,
}: MapAtlasViewProps) {
  const [layerMode, setLayerMode] = useState<'walks' | 'routes'>('walks');
  const [selectedWalkId, setSelectedWalkId] = useState<string | null>(walks[0]?.id ?? null);
  const [selectedRouteId, setSelectedRouteId] = useState<string | null>(routes[0]?.id ?? null);
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const selectedWalk = walks.find((w) => w.id === selectedWalkId) ?? null;
  const activeRoute = useMemo(() => {
    if (layerMode === 'routes') {
      return routes.find((r) => r.id === selectedRouteId) ?? routes[0] ?? null;
    }
    if (selectedWalk?.routeId) {
      return routes.find((r) => r.id === selectedWalk.routeId) ?? null;
    }
    return null;
  }, [layerMode, routes, selectedRouteId, selectedWalk]);

  const secondaryRoutes = useMemo(() => {
    return routes.filter((r) => r.id !== activeRoute?.id);
  }, [routes, activeRoute?.id]);

  return (
    <main className="flex flex-col lg:h-[calc(100vh-65px)] lg:flex-row">
      {/* Sidebar list */}
      <aside className="flex w-full flex-col border-b border-[#DCE1DA] bg-white lg:w-[360px] lg:shrink-0 lg:border-r lg:border-b-0">
        <div className="border-b border-[#EAECE7] px-4 py-3.5">
          <div className="flex items-center gap-1 rounded-lg bg-[#EAEEE8] p-1">
            <button
              type="button"
              onClick={() => {
                setLayerMode('walks');
                setHoveredIdx(null);
              }}
              className={`flex-1 rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                layerMode === 'walks'
                  ? 'bg-white text-[#17201B] shadow-xs'
                  : 'text-[#526058] hover:text-[#17201B]'
              }`}
            >
              Walks ({walks.length})
            </button>
            <button
              type="button"
              onClick={() => {
                setLayerMode('routes');
                setHoveredIdx(null);
              }}
              className={`flex-1 rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                layerMode === 'routes'
                  ? 'bg-white text-[#17201B] shadow-xs'
                  : 'text-[#526058] hover:text-[#17201B]'
              }`}
            >
              GPX routes ({routes.length})
            </button>
          </div>
        </div>

        <div className="max-h-72 flex-1 divide-y divide-[#EAECE7] overflow-y-auto lg:max-h-none">
          {layerMode === 'walks' ? (
            walks.length === 0 ? (
              <p className="p-5 text-sm text-[#64736A]">No walks scheduled yet.</p>
            ) : (
              walks.map((walk) => {
                const selected = walk.id === selectedWalkId;
                const interested = walk.interestedMembers.includes(walkerName);
                return (
                  <div
                    key={walk.id}
                    onClick={() => {
                      setSelectedWalkId(walk.id);
                      setHoveredIdx(null);
                    }}
                    className={`cursor-pointer px-4 py-3.5 transition-colors ${
                      selected ? 'bg-[#F0F5F1]' : 'hover:bg-[#F8FAF7]'
                    }`}
                  >
                    <p className="text-xs text-[#64736A]">
                      {formatWalkDate(walk.date)} · {walk.time} · {walk.difficulty}
                    </p>
                    <h3 className="mt-0.5 text-sm font-semibold text-[#17201B]">{walk.title}</h3>
                    <p className="mt-0.5 text-xs text-[#526058]">{walk.locationName}</p>
                    <div className="mt-2 flex items-center justify-between gap-2">
                      <span className="font-mono text-[11px] tabular-nums text-[#3B4941]">
                        {formatDistance(walk.distanceKm, unit)} · {walk.interestedMembers.length} interested
                      </span>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onToggleInterest(walk.id);
                          }}
                          className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium transition-colors whitespace-nowrap ${
                            interested
                              ? 'bg-[#E2EFE7] text-[#1F5A3F]'
                              : 'border border-[#D4DAD2] text-[#3B4941] hover:bg-white'
                          }`}
                        >
                          {interested ? <Check className="h-3 w-3" /> : <Users className="h-3 w-3" />}
                          <span>{interested ? 'Going' : 'Interest'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onOpenWalk(walk);
                          }}
                          className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-[#1F5A3F] hover:bg-white whitespace-nowrap"
                        >
                          <Calendar className="h-3 w-3" />
                          <span>Details</span>
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })
            )
          ) : routes.length === 0 ? (
            <p className="p-5 text-sm text-[#64736A]">No GPX routes uploaded yet.</p>
          ) : (
            routes.map((route) => {
              const selected = route.id === activeRoute?.id;
              return (
                <button
                  key={route.id}
                  type="button"
                  onClick={() => {
                    setSelectedRouteId(route.id);
                    setHoveredIdx(null);
                  }}
                  className={`block w-full px-4 py-3.5 text-left transition-colors ${
                    selected ? 'bg-[#F0F5F1]' : 'hover:bg-[#F8FAF7]'
                  }`}
                >
                  <p className="text-xs text-[#64736A]">
                    {route.region} · {route.difficulty}
                  </p>
                  <h3 className="mt-0.5 text-sm font-semibold text-[#17201B]">{route.name}</h3>
                  <p className="mt-1 font-mono text-[11px] tabular-nums text-[#3B4941]">
                    {formatDistance(route.distanceKm, unit)} · +{formatElevation(route.elevationGainM, unit)} · {route.isLoop ? 'Loop' : 'Linear'}
                  </p>
                </button>
              );
            })
          )}
        </div>
      </aside>

      {/* Main map + optional synced elevation chart */}
      <section className="flex min-h-[500px] flex-1 flex-col gap-3 bg-[#F6F7F4] p-4">
        <div className="min-h-[380px] flex-1">
          <RouteMap
            walks={walks}
            selectedWalkId={layerMode === 'walks' ? selectedWalkId : null}
            onSelectWalk={(id) => {
              setLayerMode('walks');
              setSelectedWalkId(id);
              setHoveredIdx(null);
            }}
            activeRoute={activeRoute}
            secondaryRoutes={secondaryRoutes}
            onSelectRoute={(id) => {
              setLayerMode('routes');
              setSelectedRouteId(id);
              setHoveredIdx(null);
            }}
            hoveredPointIndex={hoveredIdx}
            heightClassName="h-full min-h-[380px]"
            unit={unit}
            apiAvailable={apiAvailable}
          />
        </div>

        {activeRoute && (
          <div className="rounded-xl border border-[#DCE1DA] bg-white px-4 py-3">
            <ElevationChart
              points={activeRoute.points}
              unit={unit}
              height={120}
              hoveredIndex={hoveredIdx}
              onHoverIndex={setHoveredIdx}
            />
          </div>
        )}
      </section>
    </main>
  );
}

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AdvancedMarker,
  InfoWindow,
  Map as GoogleMap,
  useAdvancedMarkerRef,
  useMap,
  useMapsLibrary,
} from '@vis.gl/react-google-maps';
import { Compass, Layers, LocateFixed, MapPin, Mountain } from 'lucide-react';
import type { GpxPoint, GpxRoute, GpxWaypoint, LatLngPoint, Walk } from '../types';
import { formatDistance, formatElevation } from '../utils/gpx';

type MapLayerType = 'terrain' | 'roadmap' | 'hybrid';

export interface RouteMapProps {
  /** Walks to plot as trailhead markers (optional). */
  walks?: Walk[];
  /** Currently selected walk ID (highlights marker & optionally shows InfoWindow). */
  selectedWalkId?: string | null;
  onSelectWalk?: (walkId: string) => void;
  /** Primary GPX route to draw prominently on the map. */
  activeRoute?: GpxRoute | null;
  /** Additional background GPX routes (drawn faintly). */
  secondaryRoutes?: GpxRoute[];
  onSelectRoute?: (routeId: string) => void;
  /** Optional raw preview points before saving an uploaded GPX. */
  previewPoints?: GpxPoint[];
  previewWaypoints?: GpxWaypoint[];
  /** Live hovered index from ElevationChart to scrub along activeRoute or previewPoints. */
  hoveredPointIndex?: number | null;
  /** Optional click handler to drop a pin when organising a walk. */
  pickable?: boolean;
  pickedLocation?: LatLngPoint | null;
  onPickLocation?: (coords: LatLngPoint) => void;
  /** Optional callback invoked after reverse-geocoding a clicked map coordinate. */
  onResolvedPickLocation?: (place: { name: string; address: string; coordinates: LatLngPoint }) => void;
  /** Optional one-shot pan/zoom target (e.g. after clicking Locate me). */
  focusLocation?: { lat: number; lng: number; nonce: number } | null;
  /** CSS height class or pixel height for container (mandatory non-zero height). */
  heightClassName?: string;
  unit?: 'km' | 'mi';
  apiAvailable?: boolean;
  defaultCenter?: LatLngPoint;
  defaultZoom?: number;
  compactControls?: boolean;
}

/** Draws imperative google.maps.Polyline tracks stored in useRef (never in useState). */
function TrackPolylines({
  activePoints,
  secondaryRoutes,
  onSelectRoute,
}: {
  activePoints: GpxPoint[] | null;
  secondaryRoutes: GpxRoute[];
  onSelectRoute?: (routeId: string) => void;
}) {
  const map = useMap();
  const activeCasingRef = useRef<google.maps.Polyline | null>(null);
  const activeLineRef = useRef<google.maps.Polyline | null>(null);
  const secondaryRefs = useRef<google.maps.Polyline[]>([]);
  const onSelectRouteRef = useRef(onSelectRoute);

  useEffect(() => {
    onSelectRouteRef.current = onSelectRoute;
  });

  useEffect(() => {
    if (!map) return;

    // Clean up previous secondary lines
    for (const poly of secondaryRefs.current) {
      poly.setMap(null);
    }
    secondaryRefs.current = [];

    for (const route of secondaryRoutes) {
      if (route.points.length < 2) continue;
      const poly = new google.maps.Polyline({
        path: route.points.map((p) => ({ lat: p.lat, lng: p.lng })),
        strokeColor: '#4A6656',
        strokeOpacity: 0.45,
        strokeWeight: 3,
        clickable: Boolean(onSelectRouteRef.current),
        zIndex: 10,
      });
      if (onSelectRouteRef.current) {
        poly.addListener('click', () => onSelectRouteRef.current?.(route.id));
      }
      poly.setMap(map);
      secondaryRefs.current.push(poly);
    }

    return () => {
      for (const poly of secondaryRefs.current) {
        poly.setMap(null);
      }
      secondaryRefs.current = [];
    };
  }, [map, secondaryRoutes]);

  useEffect(() => {
    if (!map) return;

    if (activeCasingRef.current) {
      activeCasingRef.current.setMap(null);
      activeCasingRef.current = null;
    }
    if (activeLineRef.current) {
      activeLineRef.current.setMap(null);
      activeLineRef.current = null;
    }

    if (!activePoints || activePoints.length < 2) return;
    const path = activePoints.map((p) => ({ lat: p.lat, lng: p.lng }));

    const casing = new google.maps.Polyline({
      path,
      strokeColor: '#FFFFFF',
      strokeOpacity: 0.92,
      strokeWeight: 7,
      zIndex: 30,
    });
    const line = new google.maps.Polyline({
      path,
      strokeColor: '#1F5A3F',
      strokeOpacity: 0.96,
      strokeWeight: 4,
      zIndex: 31,
    });

    casing.setMap(map);
    line.setMap(map);
    activeCasingRef.current = casing;
    activeLineRef.current = line;

    return () => {
      casing.setMap(null);
      line.setMap(null);
    };
  }, [map, activePoints]);

  return null;
}

/** Handles smooth map fitBounds & mapTypeId syncing without looping API calls. */
function MapViewportController({
  fitKey,
  boundsPoints,
  mapTypeId,
  focusLocation,
  onRegisterFit,
}: {
  fitKey: string;
  boundsPoints: LatLngPoint[];
  mapTypeId: MapLayerType;
  focusLocation?: { lat: number; lng: number; nonce: number } | null;
  onRegisterFit: (fn: () => void) => void;
}) {
  const map = useMap();
  const pointsRef = useRef(boundsPoints);

  useEffect(() => {
    pointsRef.current = boundsPoints;
  });

  useEffect(() => {
    if (!map) return;
    map.setMapTypeId(mapTypeId);
  }, [map, mapTypeId]);

  const fitNow = useCallback(() => {
    if (!map) return;
    const pts = pointsRef.current;
    if (pts.length === 0) return;
    if (pts.length === 1) {
      map.setCenter({ lat: pts[0].lat, lng: pts[0].lng });
      map.setZoom(13);
      return;
    }
    const bounds = new google.maps.LatLngBounds();
    for (const pt of pts) {
      bounds.extend({ lat: pt.lat, lng: pt.lng });
    }
    map.fitBounds(bounds, { top: 44, right: 44, bottom: 44, left: 44 });
  }, [map]);

  useEffect(() => {
    onRegisterFit(fitNow);
  }, [fitNow, onRegisterFit]);

  useEffect(() => {
    if (!map || !fitKey) return;
    fitNow();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, fitKey]);

  useEffect(() => {
    if (!map || !focusLocation) return;
    map.panTo({ lat: focusLocation.lat, lng: focusLocation.lng });
    map.setZoom(15);
  }, [map, focusLocation]);

  return null;
}

const PLUS_CODE_RE = /^[23456789CFGHJMPQRVWX]{4,8}\+[23456789CFGHJMPQRVWX]{2,}/i;

function pickBestPlaceName(results: google.maps.GeocoderResult[], coords: LatLngPoint): {
  name: string;
  address: string;
} {
  const usable = results.filter((r) => {
    const first = (r.formatted_address ?? '').split(',')[0]?.trim() ?? '';
    return first !== '' && !PLUS_CODE_RE.test(first);
  });
  const pool = usable.length > 0 ? usable : results;
  if (pool.length === 0) {
    return { name: `${coords.lat.toFixed(5)}, ${coords.lng.toFixed(5)}`, address: '' };
  }

  // Prefer natural features, parks, POIs, or street-level results over huge administrative regions
  const preferredTypes = [
    'point_of_interest',
    'park',
    'natural_feature',
    'establishment',
    'premise',
    'street_address',
    'route',
    'neighborhood',
    'sublocality',
    'locality',
  ];
  let best = pool[0];
  for (const t of preferredTypes) {
    const match = pool.find((r) => r.types?.includes(t));
    if (match) {
      best = match;
      break;
    }
  }

  const address = (best.formatted_address ?? '').trim();
  const segments = address
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s !== '' && !PLUS_CODE_RE.test(s));

  const name =
    segments.length >= 2
      ? `${segments[0]}, ${segments[1]}`
      : segments[0] || `${coords.lat.toFixed(5)}, ${coords.lng.toFixed(5)}`;

  return { name, address };
}

/** Loads the Geocoding library only when pickable is true inside <APIProvider>. */
function MapReverseGeocoder({
  register,
}: {
  register: (
    fn: ((coords: LatLngPoint) => Promise<{ name: string; address: string }>) | null
  ) => void;
}) {
  const geocodingLib = useMapsLibrary('geocoding');
  const geocoderRef = useRef<google.maps.Geocoder | null>(null);

  useEffect(() => {
    if (!geocodingLib) {
      geocoderRef.current = null;
      register(null);
      return;
    }
    const geocoder = new geocodingLib.Geocoder();
    geocoderRef.current = geocoder;
    register(async (coords: LatLngPoint) => {
      try {
        const res = await geocoder.geocode({ location: coords });
        return pickBestPlaceName(res.results ?? [], coords);
      } catch {
        return { name: `${coords.lat.toFixed(5)}, ${coords.lng.toFixed(5)}`, address: '' };
      }
    });
    return () => {
      geocoderRef.current = null;
      register(null);
    };
  }, [geocodingLib, register]);

  return null;
}

function WalkMarkerItem({
  walk,
  selected,
  onSelect,
  unit,
}: {
  walk: Walk;
  selected: boolean;
  onSelect?: (walkId: string) => void;
  unit: 'km' | 'mi';
}) {
  const [markerRef, marker] = useAdvancedMarkerRef();
  const [infoOpen, setInfoOpen] = useState(false);

  useEffect(() => {
    if (!selected) setInfoOpen(false);
  }, [selected]);

  return (
    <>
      <AdvancedMarker
        ref={markerRef}
        position={{ lat: walk.coordinates.lat, lng: walk.coordinates.lng }}
        zIndex={selected ? 50 : 20}
        title={walk.title}
        onClick={() => {
          onSelect?.(walk.id);
          setInfoOpen(true);
        }}
      >
        <div
          className={`flex items-center justify-center rounded-full border-2 shadow-sm transition-transform ${
            selected
              ? 'h-8 w-8 scale-110 border-white bg-[#1F5A3F] text-white'
              : 'h-6 w-6 border-white bg-[#2C3E35] text-white hover:scale-110'
          }`}
        >
          <Mountain className={selected ? 'h-4 w-4' : 'h-3 w-3'} strokeWidth={2} />
        </div>
      </AdvancedMarker>
      {infoOpen && marker && (
        <InfoWindow anchor={marker} maxWidth={240} onCloseClick={() => setInfoOpen(false)}>
          <div className="p-0.5 text-[#17201B]">
            <p className="font-semibold text-sm leading-snug">{walk.title}</p>
            <p className="mt-0.5 text-xs text-[#526058]">{walk.locationName}</p>
            <p className="mt-1 font-mono text-[11px] tabular-nums text-[#526058]">
              {formatDistance(walk.distanceKm, unit)} · {walk.interestedMembers.length} interested
            </p>
          </div>
        </InfoWindow>
      )}
    </>
  );
}

/** Clean vector topographic preview when Google Maps key is unavailable or quota is reached. */
function FallbackTrackPreview({
  points,
  waypoints,
  walks,
  hoveredPointIndex,
  title,
  heightClassName,
}: {
  points: GpxPoint[];
  waypoints: GpxWaypoint[];
  walks: Walk[];
  hoveredPointIndex: number | null;
  title?: string;
  heightClassName: string;
}) {
  const allCoords = useMemo(() => {
    const arr: Array<{ lat: number; lng: number }> = [];
    for (const p of points) arr.push({ lat: p.lat, lng: p.lng });
    for (const w of walks) arr.push(w.coordinates);
    return arr;
  }, [points, walks]);

  const projected = useMemo(() => {
    if (allCoords.length === 0) return null;
    let minLat = Infinity;
    let maxLat = -Infinity;
    let minLng = Infinity;
    let maxLng = -Infinity;
    for (const c of allCoords) {
      if (c.lat < minLat) minLat = c.lat;
      if (c.lat > maxLat) maxLat = c.lat;
      if (c.lng < minLng) minLng = c.lng;
      if (c.lng > maxLng) maxLng = c.lng;
    }
    const latSpan = Math.max(0.01, maxLat - minLat);
    const lngSpan = Math.max(0.01, maxLng - minLng);
    const W = 600;
    const H = 360;
    const pad = 42;
    const scaleX = (W - pad * 2) / lngSpan;
    const scaleY = (H - pad * 2) / latSpan;
    const scale = Math.min(scaleX, scaleY);
    const offsetX = (W - lngSpan * scale) / 2;
    const offsetY = (H - latSpan * scale) / 2;

    const toXY = (lat: number, lng: number) => ({
      x: offsetX + (lng - minLng) * scale,
      y: H - (offsetY + (lat - minLat) * scale),
    });

    return { W, H, toXY };
  }, [allCoords]);

  const trackPath =
    projected && points.length >= 2
      ? points
          .map((p, i) => {
            const { x, y } = projected.toXY(p.lat, p.lng);
            return `${i === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)}`;
          })
          .join(' ')
      : '';

  const hoverPt =
    projected && hoveredPointIndex !== null && points[hoveredPointIndex]
      ? projected.toXY(points[hoveredPointIndex].lat, points[hoveredPointIndex].lng)
      : null;

  return (
    <div
      className={`relative overflow-hidden rounded-xl border border-[#E2E6E0] bg-[#EEF2EC] ${heightClassName}`}
    >
      <div
        className="h-full w-full"
        style={{
          backgroundImage:
            'radial-gradient(circle at 20% 25%, rgba(31,90,63,0.08), transparent 45%), radial-gradient(circle at 80% 70%, rgba(180,105,30,0.06), transparent 40%)',
        }}
      >
        {projected ? (
          <svg
            viewBox={`0 0 ${projected.W} ${projected.H}`}
            className="h-full w-full"
            role="img"
            aria-label={title ? `Topographic route schematic for ${title}` : 'Route schematic preview'}
          >
            {/* Subtle contour-like grid rings */}
            <g stroke="#CBD5C8" strokeWidth="0.8" fill="none" opacity="0.65">
              <ellipse cx="300" cy="180" rx="230" ry="125" strokeDasharray="4 4" />
              <ellipse cx="300" cy="180" rx="155" ry="82" />
              <ellipse cx="300" cy="180" rx="85" ry="44" />
            </g>

            {trackPath && (
              <>
                <path
                  d={trackPath}
                  fill="none"
                  stroke="#FFFFFF"
                  strokeWidth="8"
                  strokeLinejoin="round"
                  strokeLinecap="round"
                />
                <path
                  d={trackPath}
                  fill="none"
                  stroke="#1F5A3F"
                  strokeWidth="4"
                  strokeLinejoin="round"
                  strokeLinecap="round"
                />
              </>
            )}

            {waypoints.map((wp, i) => {
              const { x, y } = projected.toXY(wp.lat, wp.lng);
              return (
                <g key={i}>
                  <circle cx={x} cy={y} r={5} fill="#B4691E" stroke="#FFFFFF" strokeWidth={2} />
                  <text x={x + 8} y={y + 4} className="fill-[#17201B] text-[11px] font-medium">
                    {wp.name}
                  </text>
                </g>
              );
            })}

            {points[0] && (() => {
              const start = projected.toXY(points[0].lat, points[0].lng);
              return (
                <circle
                  cx={start.x}
                  cy={start.y}
                  r={7}
                  fill="#1F5A3F"
                  stroke="#FFFFFF"
                  strokeWidth={2.5}
                />
              );
            })()}

            {hoverPt && (
              <circle
                cx={hoverPt.x}
                cy={hoverPt.y}
                r={7}
                fill="#B4691E"
                stroke="#FFFFFF"
                strokeWidth={2.5}
              />
            )}
          </svg>
        ) : (
          <div className="flex h-full flex-col items-center justify-center p-6 text-center text-sm text-[#526058]">
            <Compass className="mb-2 h-6 w-6 opacity-60" />
            Upload a GPX track or add a walk location to view the route map.
          </div>
        )}
      </div>

      <div className="pointer-events-none absolute top-3 left-3 flex items-center gap-1.5 rounded-lg border border-[#E2E6E0] bg-white/95 px-2.5 py-1.5 text-xs text-[#526058] shadow-xs">
        <MapPin className="h-3.5 w-3.5 text-[#1F5A3F]" />
        <span>Route schematic preview</span>
      </div>
    </div>
  );
}

export function RouteMap({
  walks = [],
  selectedWalkId = null,
  onSelectWalk,
  activeRoute = null,
  secondaryRoutes = [],
  onSelectRoute,
  previewPoints,
  previewWaypoints,
  hoveredPointIndex = null,
  pickable = false,
  pickedLocation = null,
  onPickLocation,
  onResolvedPickLocation,
  focusLocation = null,
  heightClassName = 'h-[420px]',
  unit = 'km',
  apiAvailable = true,
  defaultCenter = { lat: 53.8, lng: -2.5 },
  defaultZoom = 7,
  compactControls = false,
}: RouteMapProps) {
  const [mapTypeId, setMapTypeId] = useState<MapLayerType>('terrain');
  const fitFnRef = useRef<(() => void) | null>(null);
  const reverseGeocodeRef = useRef<
    ((coords: LatLngPoint) => Promise<{ name: string; address: string }>) | null
  >(null);
  const pickSeqRef = useRef(0);

  const registerReverseGeocoder = useCallback(
    (fn: ((coords: LatLngPoint) => Promise<{ name: string; address: string }>) | null) => {
      reverseGeocodeRef.current = fn;
    },
    []
  );

  const activePoints = useMemo(() => {
    if (previewPoints && previewPoints.length >= 2) return previewPoints;
    if (activeRoute && activeRoute.points.length >= 2) return activeRoute.points;
    return null;
  }, [activeRoute, previewPoints]);

  const activeWaypoints = useMemo(() => {
    if (previewWaypoints) return previewWaypoints;
    return activeRoute?.waypoints ?? [];
  }, [activeRoute, previewWaypoints]);

  const boundsPoints = useMemo<LatLngPoint[]>(() => {
    if (activePoints && activePoints.length > 0) {
      // Sample bounds points cleanly
      const step = Math.max(1, Math.floor(activePoints.length / 24));
      const pts: LatLngPoint[] = [];
      for (let i = 0; i < activePoints.length; i += step) {
        pts.push({ lat: activePoints[i].lat, lng: activePoints[i].lng });
      }
      const last = activePoints[activePoints.length - 1];
      pts.push({ lat: last.lat, lng: last.lng });
      return pts;
    }
    if (pickedLocation) return [pickedLocation];
    if (walks.length > 0) {
      const selected = walks.find((w) => w.id === selectedWalkId);
      if (selected && secondaryRoutes.length === 0) return [selected.coordinates];
      return walks.map((w) => w.coordinates);
    }
    return [];
  }, [activePoints, pickedLocation, walks, selectedWalkId, secondaryRoutes.length]);

  const fitKey = useMemo(() => {
    if (previewPoints && previewPoints.length > 0) {
      return `preview:${previewPoints.length}:${previewPoints[0].lat.toFixed(4)}:${previewPoints[0].lng.toFixed(4)}`;
    }
    if (activeRoute) return `route:${activeRoute.id}`;
    if (pickedLocation) {
      return pickable
        ? 'pick:initial'
        : `pick:${pickedLocation.lat.toFixed(4)}:${pickedLocation.lng.toFixed(4)}`;
    }
    if (selectedWalkId && secondaryRoutes.length === 0) return `walk:${selectedWalkId}`;
    return `all:${walks.length}`;
  }, [previewPoints, activeRoute, pickedLocation, pickable, selectedWalkId, walks.length, secondaryRoutes.length]);

  const hoveredPoint =
    activePoints && hoveredPointIndex !== null && activePoints[hoveredPointIndex]
      ? activePoints[hoveredPointIndex]
      : null;

  const startPoint = activePoints && activePoints.length > 0 ? activePoints[0] : null;
  const endPoint =
    activePoints && activePoints.length > 1 && !(activeRoute?.isLoop ?? false)
      ? activePoints[activePoints.length - 1]
      : null;

  const handleRegisterFit = useCallback((fn: () => void) => {
    fitFnRef.current = fn;
  }, []);

  if (!apiAvailable) {
    return (
      <FallbackTrackPreview
        points={activePoints ?? []}
        waypoints={activeWaypoints}
        walks={walks}
        hoveredPointIndex={hoveredPointIndex}
        title={activeRoute?.name}
        heightClassName={heightClassName}
      />
    );
  }

  return (
    <div
      className={`relative w-full overflow-hidden rounded-xl border border-[#E2E6E0] bg-[#EEF2EC] ${heightClassName}`}
    >
      <GoogleMap
        mapId="DEMO_MAP_ID"
        defaultCenter={defaultCenter}
        defaultZoom={defaultZoom}
        gestureHandling="greedy"
        mapTypeControl={false}
        streetViewControl={false}
        fullscreenControl={false}
        internalUsageAttributionIds={['gmp_mcp_codeassist_v1_aistudio']}
        style={{ width: '100%', height: '100%' }}
        onClick={(ev) => {
          if (pickable && onPickLocation && ev.detail.latLng) {
            const coords: LatLngPoint = {
              lat: Number(ev.detail.latLng.lat.toFixed(6)),
              lng: Number(ev.detail.latLng.lng.toFixed(6)),
            };
            onPickLocation(coords);
            if (onResolvedPickLocation) {
              const seq = ++pickSeqRef.current;
              const geocoder = reverseGeocodeRef.current;
              if (geocoder) {
                void geocoder(coords).then((resolved) => {
                  if (pickSeqRef.current !== seq) return;
                  onResolvedPickLocation({ ...resolved, coordinates: coords });
                });
              } else {
                onResolvedPickLocation({
                  name: `${coords.lat.toFixed(5)}, ${coords.lng.toFixed(5)}`,
                  address: '',
                  coordinates: coords,
                });
              }
            }
          }
        }}
      >
        {pickable && <MapReverseGeocoder register={registerReverseGeocoder} />}

        <MapViewportController
          fitKey={fitKey}
          boundsPoints={boundsPoints}
          mapTypeId={mapTypeId}
          focusLocation={focusLocation}
          onRegisterFit={handleRegisterFit}
        />

        <TrackPolylines
          activePoints={activePoints}
          secondaryRoutes={secondaryRoutes}
          onSelectRoute={onSelectRoute}
        />

        {/* Walk trailhead markers */}
        {walks.map((walk) => (
          <WalkMarkerItem
            key={walk.id}
            walk={walk}
            selected={walk.id === selectedWalkId}
            onSelect={onSelectWalk}
            unit={unit}
          />
        ))}

        {/* Picked location marker inside Organise Walk modal */}
        {pickedLocation && (
          <AdvancedMarker position={pickedLocation} zIndex={60} title="Selected meeting location">
            <div className="flex h-8 w-8 items-center justify-center rounded-full border-2 border-white bg-[#B4691E] text-white shadow-md">
              <MapPin className="h-4 w-4" strokeWidth={2.2} />
            </div>
          </AdvancedMarker>
        )}

        {/* Active GPX start marker */}
        {startPoint && (
          <AdvancedMarker
            position={{ lat: startPoint.lat, lng: startPoint.lng }}
            zIndex={42}
            title="Route start"
          >
            <div className="flex h-6 items-center gap-1 rounded-full border-2 border-white bg-[#1F5A3F] px-2 text-[10px] font-semibold text-white shadow-sm">
              Start
            </div>
          </AdvancedMarker>
        )}

        {/* Active GPX finish marker for non-loop routes */}
        {endPoint && (
          <AdvancedMarker
            position={{ lat: endPoint.lat, lng: endPoint.lng }}
            zIndex={41}
            title="Route finish"
          >
            <div className="flex h-6 items-center gap-1 rounded-full border-2 border-white bg-[#17201B] px-2 text-[10px] font-semibold text-white shadow-sm">
              Finish
            </div>
          </AdvancedMarker>
        )}

        {/* Active GPX waypoints */}
        {activeWaypoints.map((wp, idx) => (
          <AdvancedMarker
            key={`${wp.name}-${idx}`}
            position={{ lat: wp.lat, lng: wp.lng }}
            zIndex={40}
            title={wp.ele ? `${wp.name} (${formatElevation(wp.ele, unit)})` : wp.name}
          >
            <div className="flex items-center gap-1 rounded-md border border-white bg-[#B4691E] px-1.5 py-0.5 text-[10px] font-medium text-white shadow-sm">
              <span className="max-w-[96px] truncate">{wp.name}</span>
            </div>
          </AdvancedMarker>
        ))}

        {/* Elevation scrub marker */}
        {hoveredPoint && (
          <AdvancedMarker
            position={{ lat: hoveredPoint.lat, lng: hoveredPoint.lng }}
            zIndex={70}
            title={`${formatDistance(hoveredPoint.distKm, unit)}${
              hoveredPoint.ele !== undefined ? ` · ${formatElevation(hoveredPoint.ele, unit)}` : ''
            }`}
          >
            <div className="h-4 w-4 rounded-full border-[2.5px] border-white bg-[#B4691E] shadow-md" />
          </AdvancedMarker>
        )}
      </GoogleMap>

      {/* Clean Map Layer & Fit Controls */}
      <div className="absolute top-3 right-3 flex items-center gap-2">
        <div
          className="flex items-center rounded-lg border border-[#D8DDD5] bg-white/95 p-0.5 shadow-xs backdrop-blur-sm"
          role="group"
          aria-label="Map layer"
        >
          {(['terrain', 'roadmap', 'hybrid'] as MapLayerType[]).map((layer) => (
            <button
              key={layer}
              type="button"
              onClick={() => setMapTypeId(layer)}
              className={`rounded-md px-2.5 py-1 text-xs font-medium capitalize transition-colors whitespace-nowrap shrink-0 ${
                mapTypeId === layer
                  ? 'bg-[#1F5A3F] text-white'
                  : 'text-[#526058] hover:text-[#17201B]'
              }`}
            >
              {compactControls && layer === 'hybrid' ? 'Sat' : layer === 'hybrid' ? 'Satellite' : layer === 'roadmap' ? 'Map' : 'Terrain'}
            </button>
          ))}
        </div>

        {boundsPoints.length > 0 && (
          <button
            type="button"
            onClick={() => fitFnRef.current?.()}
            className="flex h-8 items-center gap-1 rounded-lg border border-[#D8DDD5] bg-white/95 px-2.5 text-xs font-medium text-[#17201B] shadow-xs transition-colors hover:bg-white whitespace-nowrap shrink-0"
            title="Fit route in view"
          >
            <LocateFixed className="h-3.5 w-3.5 text-[#1F5A3F]" />
            {!compactControls && <span>Fit</span>}
          </button>
        )}
      </div>

      {pickable && (
        <div className="pointer-events-none absolute bottom-3 left-3 flex items-center gap-1.5 rounded-lg border border-[#D8DDD5] bg-white/95 px-2.5 py-1.5 text-xs text-[#17201B] shadow-xs">
          <Layers className="h-3.5 w-3.5 text-[#1F5A3F]" />
          <span>Click anywhere on the map to move the start pin</span>
        </div>
      )}
    </div>
  );
}

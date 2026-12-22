import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { Layers, LocateFixed } from 'lucide-react';
import type { GpxPoint, GpxRoute, GpxWaypoint, LatLngPoint, Walk } from '../types';
import { api } from '../utils/api';
import { formatDistance, formatElevation } from '../utils/gpx';

type MapLayerType = 'terrain' | 'roadmap' | 'hybrid';

interface TileLayerSpec {
  url: string;
  attribution: string;
  maxZoom: number;
}

const TILE_LAYERS: Record<MapLayerType, TileLayerSpec> = {
  terrain: {
    url: 'https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png',
    attribution: '© OpenStreetMap contributors, SRTM | © OpenTopoMap',
    maxZoom: 17,
  },
  roadmap: {
    url: 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',
    attribution: '© OpenStreetMap contributors',
    maxZoom: 19,
  },
  hybrid: {
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    attribution: 'Tiles © Esri & OpenStreetMap contributors',
    maxZoom: 19,
  },
};

export interface RouteMapProps {
  /** Walks to plot as trailhead markers (optional). */
  walks?: Walk[];
  /** Currently selected walk ID (highlights marker & opens popup on click). */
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
  /** Optional session token used for authenticated reverse geocoding calls. */
  authToken?: string | null;
  /** Optional one-shot pan/zoom target (e.g. after clicking Locate me). */
  focusLocation?: { lat: number; lng: number; nonce: number } | null;
  /** Incrementing nonce to trigger an explicit fitBounds from parent controls. */
  fitSequence?: number;
  /** Interactive GPX waypoint editor props. */
  editorActive?: boolean;
  editorPoints?: Array<{ lat: number; lng: number; name?: string; ele?: number }>;
  /** Full stitched path (snapped trails/roads or straight legs) connecting editorPoints. */
  editorPathPoints?: Array<{ lat: number; lng: number; ele?: number }>;
  /** Optional return leg path when editorIsLoop is enabled. */
  editorReturnPoints?: Array<{ lat: number; lng: number; ele?: number }>;
  /** Optional downsampled track aligned 1:1 with ElevationChart hover index in editor mode. */
  editorScrubPoints?: Array<{ lat: number; lng: number; ele?: number }>;
  editorIsLoop?: boolean;
  selectedEditorIndex?: number | null;
  onEditorAddPoint?: (coords: LatLngPoint) => void;
  onEditorMovePoint?: (index: number, coords: LatLngPoint) => void;
  onSelectEditorPoint?: (index: number) => void;
  /** CSS height class or pixel height for container (mandatory non-zero height). */
  heightClassName?: string;
  unit?: 'km' | 'mi';
  defaultCenter?: LatLngPoint;
  defaultZoom?: number;
  compactControls?: boolean;
}

function createWalkMarkerHtml(selected: boolean): string {
  const sizeClass = selected
    ? 'h-8 w-8 scale-110 bg-[#1F5A3F]'
    : 'h-6 w-6 bg-[#2C3E35] hover:scale-110';
  const svgSize = selected ? 'h-4 w-4' : 'h-3 w-3';
  return `<div class="flex items-center justify-center rounded-full border-2 border-white text-white shadow-sm transition-transform ${sizeClass}"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="${svgSize}"><path d="m8 3 4 8 5-5 5 15H2L8 3z"/></svg></div>`;
}

function createPickedPinHtml(): string {
  return `<div class="flex h-8 w-8 items-center justify-center rounded-full border-2 border-white bg-[#B4691E] text-white shadow-md"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" class="h-4 w-4"><path d="M20 10c0 4.993-5.539 10.193-7.399 11.799a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 16 0"/><circle cx="12" cy="10" r="3"/></svg></div>`;
}

function createBadgeElement(label: string, bgClass: string): HTMLDivElement {
  const wrap = document.createElement('div');
  wrap.className = `pointer-events-none inline-flex h-6 -translate-x-1/2 -translate-y-1/2 items-center rounded-full border-2 border-white px-2 text-[10px] font-semibold text-white shadow-sm whitespace-nowrap ${bgClass}`;
  wrap.textContent = label;
  return wrap;
}

const TRAIL_COLOR = '#7E22CE';
const SECONDARY_TRAIL_COLOR = '#9333EA';

function cleanWaypointLabel(name: string | undefined): string {
  if (!name) return '';
  return name
    .replace(/\bwaypoints?\b/gi, '')
    .replace(/^[\s:–—-]+|[\s:–—-]+$/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function getWaypointDisplay(name: string | undefined, index: number): {
  circleText: string;
  extraLabel: string;
  titleText: string;
} {
  const cleaned = cleanWaypointLabel(name);
  const isNumeric = /^\d+$/.test(cleaned);
  const circleText = isNumeric ? cleaned : String(index + 1);
  const extraLabel = cleaned && !isNumeric ? cleaned : '';
  const titleText = extraLabel || circleText;
  return { circleText, extraLabel, titleText };
}

function createWaypointElement(name: string | undefined, index: number): HTMLDivElement {
  const { circleText, extraLabel } = getWaypointDisplay(name, index);
  const wrap = document.createElement('div');
  wrap.className = 'pointer-events-none relative h-6 w-6 -translate-x-1/2 -translate-y-1/2';

  const circle = document.createElement('div');
  circle.className =
    'flex h-6 w-6 items-center justify-center rounded-full border-2 border-white bg-black text-[11px] font-semibold text-white shadow-md';
  circle.textContent = circleText;
  wrap.appendChild(circle);

  if (extraLabel) {
    const label = document.createElement('span');
    label.className =
      'pointer-events-none absolute top-1/2 left-7 -translate-y-1/2 max-w-[120px] truncate rounded-md border border-white bg-black/90 px-1.5 py-0.5 text-[10px] font-medium text-white shadow-sm whitespace-nowrap';
    label.textContent = extraLabel;
    wrap.appendChild(label);
  }

  return wrap;
}

function createEditorWaypointElement(
  index: number,
  name: string | undefined,
  isSelected: boolean
): HTMLDivElement {
  const { extraLabel } = getWaypointDisplay(name, index);
  const wrap = document.createElement('div');
  wrap.className = 'relative h-7 w-7 cursor-grab active:cursor-grabbing';

  const badge = document.createElement('div');
  const selectedClass = isSelected ? 'ring-4 ring-black/25 scale-110' : '';
  badge.className = `flex h-7 w-7 items-center justify-center rounded-full border-2 border-white bg-black text-[11px] font-semibold text-white shadow-md transition-transform ${selectedClass}`;
  badge.textContent = String(index + 1);
  wrap.appendChild(badge);

  if (extraLabel) {
    const label = document.createElement('span');
    label.className =
      'pointer-events-none absolute top-1/2 left-8 -translate-y-1/2 max-w-[120px] truncate rounded-md border border-white bg-black/90 px-1.5 py-0.5 text-[11px] font-medium text-white shadow-sm whitespace-nowrap';
    label.textContent = extraLabel;
    wrap.appendChild(label);
  }

  return wrap;
}

function buildWalkPopupElement(walk: Walk, unit: 'km' | 'mi'): HTMLDivElement {
  const root = document.createElement('div');
  root.className = 'min-w-[160px] max-w-[230px] p-0.5 text-[#17201B] font-sans';

  const titleEl = document.createElement('p');
  titleEl.className = 'text-sm font-semibold leading-snug text-[#17201B]';
  titleEl.textContent = walk.title;
  root.appendChild(titleEl);

  const locEl = document.createElement('p');
  locEl.className = 'mt-0.5 text-xs text-[#526058]';
  locEl.textContent = walk.locationName;
  root.appendChild(locEl);

  const metaEl = document.createElement('p');
  metaEl.className = 'mt-1 font-mono text-[11px] tabular-nums text-[#526058]';
  metaEl.textContent = `${formatDistance(walk.distanceKm, unit)} · ${walk.interestedMembers.length} interested`;
  root.appendChild(metaEl);

  return root;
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
  authToken = null,
  focusLocation = null,
  fitSequence = 0,
  editorActive = false,
  editorPoints = [],
  editorPathPoints,
  editorReturnPoints,
  editorScrubPoints,
  editorIsLoop = false,
  selectedEditorIndex = null,
  onEditorAddPoint,
  onEditorMovePoint,
  onSelectEditorPoint,
  heightClassName = 'h-[420px]',
  unit = 'km',
  defaultCenter = { lat: 53.8, lng: -2.5 },
  defaultZoom = 7,
  compactControls = false,
}: RouteMapProps) {
  const [mapLayer, setMapLayer] = useState<MapLayerType>('terrain');
  const [tileNotice, setTileNotice] = useState<string | null>(null);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const tileLayerRef = useRef<L.TileLayer | null>(null);
  const mountedLayerRef = useRef<MapLayerType | null>(null);
  const needsFitRef = useRef(false);
  const secondaryLayerRef = useRef<L.LayerGroup | null>(null);
  const activeLayerRef = useRef<L.LayerGroup | null>(null);
  const walkMarkersLayerRef = useRef<L.LayerGroup | null>(null);
  const overlayLayerRef = useRef<L.LayerGroup | null>(null);
  const editorLayerRef = useRef<L.LayerGroup | null>(null);
  const hoverMarkerRef = useRef<L.Marker | null>(null);

  const pickSeqRef = useRef(0);
  const pickableRef = useRef(pickable);
  const editorActiveRef = useRef(editorActive);
  const onPickLocationRef = useRef(onPickLocation);
  const onResolvedPickLocationRef = useRef(onResolvedPickLocation);
  const onSelectWalkRef = useRef(onSelectWalk);
  const onSelectRouteRef = useRef(onSelectRoute);
  const onEditorAddPointRef = useRef(onEditorAddPoint);
  const onEditorMovePointRef = useRef(onEditorMovePoint);
  const onSelectEditorPointRef = useRef(onSelectEditorPoint);
  const authTokenRef = useRef(authToken);

  useEffect(() => {
    pickableRef.current = pickable;
    editorActiveRef.current = editorActive;
    onPickLocationRef.current = onPickLocation;
    onResolvedPickLocationRef.current = onResolvedPickLocation;
    onSelectWalkRef.current = onSelectWalk;
    onSelectRouteRef.current = onSelectRoute;
    onEditorAddPointRef.current = onEditorAddPoint;
    onEditorMovePointRef.current = onEditorMovePoint;
    onSelectEditorPointRef.current = onSelectEditorPoint;
    authTokenRef.current = authToken;
  });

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
    if (editorActive && editorPathPoints && editorPathPoints.length > 0) {
      const step = Math.max(1, Math.floor(editorPathPoints.length / 24));
      const pts: LatLngPoint[] = [];
      for (let i = 0; i < editorPathPoints.length; i += step) {
        pts.push({ lat: editorPathPoints[i].lat, lng: editorPathPoints[i].lng });
      }
      const last = editorPathPoints[editorPathPoints.length - 1];
      pts.push({ lat: last.lat, lng: last.lng });
      return pts;
    }
    if (editorActive && editorPoints.length > 0) {
      return editorPoints.map((p) => ({ lat: p.lat, lng: p.lng }));
    }
    if (activePoints && activePoints.length > 0) {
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
  }, [
    editorActive,
    editorPathPoints,
    editorPoints,
    activePoints,
    pickedLocation,
    walks,
    selectedWalkId,
    secondaryRoutes.length,
  ]);

  const boundsPointsRef = useRef(boundsPoints);
  useEffect(() => {
    boundsPointsRef.current = boundsPoints;
  }, [boundsPoints]);

  const fitKey = useMemo(() => {
    if (editorActive) {
      return 'editor:manual';
    }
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
  }, [editorActive, previewPoints, activeRoute, pickedLocation, pickable, selectedWalkId, walks.length, secondaryRoutes.length]);

  const scrubSourcePoints = editorActive
    ? editorScrubPoints && editorScrubPoints.length > 1
      ? editorScrubPoints
      : editorPathPoints && editorPathPoints.length > 1
        ? editorPathPoints
        : null
    : activePoints;

  const hoveredPoint =
    scrubSourcePoints && hoveredPointIndex !== null && scrubSourcePoints[hoveredPointIndex]
      ? scrubSourcePoints[hoveredPointIndex]
      : null;

  const startPoint = activePoints && activePoints.length > 0 ? activePoints[0] : null;
  const endPoint =
    activePoints && activePoints.length > 1 && !(activeRoute?.isLoop ?? false)
      ? activePoints[activePoints.length - 1]
      : null;

  const fitNow = useCallback(() => {
    const map = mapRef.current;
    if (!map) return;
    const pts = boundsPointsRef.current;
    if (pts.length === 0) return;
    const size = map.getSize();
    if (size.x === 0 || size.y === 0) {
      needsFitRef.current = true;
      return;
    }
    needsFitRef.current = false;
    if (pts.length === 1) {
      map.setView([pts[0].lat, pts[0].lng], 13, { animate: false });
      return;
    }
    const bounds = L.latLngBounds(pts.map((pt) => [pt.lat, pt.lng] as [number, number]));
    if (bounds.isValid()) {
      map.fitBounds(bounds, { padding: [44, 44], maxZoom: 15, animate: false });
    }
  }, []);

  const attachTileLayer = useCallback((map: L.Map, layer: MapLayerType) => {
    const spec = TILE_LAYERS[layer];
    if (tileLayerRef.current) {
      map.removeLayer(tileLayerRef.current);
      tileLayerRef.current = null;
    }
    let loadedCount = 0;
    let errorCount = 0;
    let fellBack = false;
    const nextLayer = L.tileLayer(spec.url, {
      attribution: spec.attribution,
      maxZoom: spec.maxZoom,
    });
    nextLayer.on('tileload', () => {
      loadedCount += 1;
    });
    nextLayer.on('tileerror', () => {
      if (tileLayerRef.current !== nextLayer) return;
      errorCount += 1;
      if (!fellBack && loadedCount === 0 && errorCount >= 4 && layer === 'terrain') {
        fellBack = true;
        setTileNotice('Terrain tiles unavailable — switched to Map view.');
        setMapLayer('roadmap');
      }
    });
    nextLayer.addTo(map);
    nextLayer.bringToBack();
    tileLayerRef.current = nextLayer;
    mountedLayerRef.current = layer;
    map.setMaxZoom(spec.maxZoom);
    if (map.getZoom() > spec.maxZoom) {
      map.setZoom(spec.maxZoom);
    }
  }, []);

  // Initialise Leaflet map instance once
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const map = L.map(el, {
      center: [defaultCenter.lat, defaultCenter.lng],
      zoom: defaultZoom,
      zoomControl: false,
      attributionControl: false,
    });

    L.control.zoom({ position: 'topleft' }).addTo(map);
    L.control.attribution({ position: 'bottomright', prefix: false }).addTo(map);

    attachTileLayer(map, mapLayer);

    const secondaryGroup = L.layerGroup().addTo(map);
    const activeGroup = L.layerGroup().addTo(map);
    const walkGroup = L.layerGroup().addTo(map);
    const overlayGroup = L.layerGroup().addTo(map);
    const editorGroup = L.layerGroup().addTo(map);

    mapRef.current = map;
    secondaryLayerRef.current = secondaryGroup;
    activeLayerRef.current = activeGroup;
    walkMarkersLayerRef.current = walkGroup;
    overlayLayerRef.current = overlayGroup;
    editorLayerRef.current = editorGroup;

    const handleMapClick = (ev: L.LeafletMouseEvent) => {
      const coords: LatLngPoint = {
        lat: Number(ev.latlng.lat.toFixed(6)),
        lng: Number(ev.latlng.lng.toFixed(6)),
      };

      if (editorActiveRef.current && onEditorAddPointRef.current) {
        onEditorAddPointRef.current(coords);
        return;
      }

      if (!pickableRef.current || !onPickLocationRef.current) return;
      onPickLocationRef.current(coords);
      if (onResolvedPickLocationRef.current) {
        const seq = ++pickSeqRef.current;
        void api
          .reverseGeocode(coords, authTokenRef.current)
          .then((resolved) => {
            if (pickSeqRef.current !== seq) return;
            onResolvedPickLocationRef.current?.({
              name: resolved.name || `${coords.lat.toFixed(5)}, ${coords.lng.toFixed(5)}`,
              address: resolved.address || '',
              coordinates: coords,
            });
          })
          .catch(() => {
            if (pickSeqRef.current !== seq) return;
            onResolvedPickLocationRef.current?.({
              name: `${coords.lat.toFixed(5)}, ${coords.lng.toFixed(5)}`,
              address: '',
              coordinates: coords,
            });
          });
      }
    };

    map.on('click', handleMapClick);

    const ro = new ResizeObserver(() => {
      map.invalidateSize({ animate: false });
      if (needsFitRef.current) {
        const size = map.getSize();
        if (size.x > 0 && size.y > 0) {
          fitNow();
        }
      }
    });
    ro.observe(el);

    return () => {
      ro.disconnect();
      map.off('click', handleMapClick);
      hoverMarkerRef.current = null;
      map.remove();
      mapRef.current = null;
      tileLayerRef.current = null;
      mountedLayerRef.current = null;
      needsFitRef.current = false;
      secondaryLayerRef.current = null;
      activeLayerRef.current = null;
      walkMarkersLayerRef.current = null;
      overlayLayerRef.current = null;
      editorLayerRef.current = null;
    };
    // Intentionally initialised once; subsequent center/zoom changes are driven by fitKey & focusLocation
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Switch tile provider cleanly when layer tab changes
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (mountedLayerRef.current === mapLayer && tileLayerRef.current) return;
    attachTileLayer(map, mapLayer);
  }, [mapLayer, attachTileLayer]);

  // Cursor hint when map is pickable or editing waypoints
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    el.style.cursor = pickable || editorActive ? 'crosshair' : '';
  }, [pickable, editorActive]);

  // Auto-fit map view when fitKey changes (never on pickable pin click or editor clicks)
  useEffect(() => {
    if (!mapRef.current || !fitKey) return;
    fitNow();
    const rafId = window.requestAnimationFrame(() => {
      mapRef.current?.invalidateSize({ animate: false });
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [fitKey, fitNow]);

  // Explicit parent-triggered fit (e.g. loading an existing GPX route into editor)
  useEffect(() => {
    if (!mapRef.current || !fitSequence) return;
    fitNow();
  }, [fitSequence, fitNow]);

  // One-shot pan/zoom focus (e.g. Locate me or Place suggestion chosen)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !focusLocation) return;
    const maxZ = TILE_LAYERS[mapLayer].maxZoom;
    map.setView([focusLocation.lat, focusLocation.lng], Math.min(15, maxZ), { animate: true });
  }, [focusLocation, mapLayer]);

  // Draw secondary routes
  useEffect(() => {
    const group = secondaryLayerRef.current;
    if (!group) return;
    group.clearLayers();

    for (const route of secondaryRoutes) {
      if (route.points.length < 2) continue;
      const latlngs = route.points.map((p) => [p.lat, p.lng] as [number, number]);
      const poly = L.polyline(latlngs, {
        color: SECONDARY_TRAIL_COLOR,
        opacity: 0.45,
        weight: 3,
        interactive: Boolean(onSelectRouteRef.current),
      });
      if (onSelectRouteRef.current) {
        poly.on('click', (e) => {
          L.DomEvent.stopPropagation(e);
          onSelectRouteRef.current?.(route.id);
        });
      }
      poly.addTo(group);
    }
  }, [secondaryRoutes]);

  // Draw active GPX route with crisp white casing
  useEffect(() => {
    const group = activeLayerRef.current;
    if (!group) return;
    group.clearLayers();

    if (!activePoints || activePoints.length < 2) return;
    const latlngs = activePoints.map((p) => [p.lat, p.lng] as [number, number]);

    L.polyline(latlngs, {
      color: '#FFFFFF',
      opacity: 0.94,
      weight: 7,
      interactive: false,
    }).addTo(group);

    L.polyline(latlngs, {
      color: TRAIL_COLOR,
      opacity: 0.96,
      weight: 4,
      interactive: false,
    }).addTo(group);
  }, [activePoints]);

  // Render walk trailhead markers & safe DOM popups
  useEffect(() => {
    const group = walkMarkersLayerRef.current;
    if (!group) return;
    group.clearLayers();

    for (const walk of walks) {
      const isSelected = walk.id === selectedWalkId;
      const icon = L.divIcon({
        className: 'bg-transparent border-0',
        html: createWalkMarkerHtml(isSelected),
        iconSize: isSelected ? [32, 32] : [24, 24],
        iconAnchor: isSelected ? [16, 16] : [12, 12],
        popupAnchor: [0, -14],
      });

      const marker = L.marker([walk.coordinates.lat, walk.coordinates.lng], {
        icon,
        title: walk.title,
        zIndexOffset: isSelected ? 500 : 100,
      });

      marker.bindPopup(() => buildWalkPopupElement(walk, unit), {
        maxWidth: 240,
        closeButton: true,
      });

      marker.on('click', () => {
        onSelectWalkRef.current?.(walk.id);
      });

      marker.addTo(group);
    }
  }, [walks, selectedWalkId, unit]);

  // Render picked pin, start/finish badges, and route waypoints
  useEffect(() => {
    const group = overlayLayerRef.current;
    if (!group) return;
    group.clearLayers();

    if (startPoint) {
      L.marker([startPoint.lat, startPoint.lng], {
        icon: L.divIcon({
          className: 'bg-transparent border-0',
          html: createBadgeElement('Start', 'bg-[#1F5A3F]'),
          iconSize: [0, 0],
          iconAnchor: [0, 0],
        }),
        interactive: false,
        zIndexOffset: 320,
      }).addTo(group);
    }

    if (endPoint) {
      L.marker([endPoint.lat, endPoint.lng], {
        icon: L.divIcon({
          className: 'bg-transparent border-0',
          html: createBadgeElement('Finish', 'bg-[#17201B]'),
          iconSize: [0, 0],
          iconAnchor: [0, 0],
        }),
        interactive: false,
        zIndexOffset: 310,
      }).addTo(group);
    }

    activeWaypoints.forEach((wp, idx) => {
      const { titleText } = getWaypointDisplay(wp.name, idx);
      L.marker([wp.lat, wp.lng], {
        icon: L.divIcon({
          className: 'bg-transparent border-0',
          html: createWaypointElement(wp.name, idx),
          iconSize: [0, 0],
          iconAnchor: [0, 0],
        }),
        interactive: false,
        title: wp.ele !== undefined ? `${titleText} (${formatElevation(wp.ele, unit)})` : titleText,
        zIndexOffset: 300,
      }).addTo(group);
    });

    if (pickedLocation) {
      L.marker([pickedLocation.lat, pickedLocation.lng], {
        icon: L.divIcon({
          className: 'bg-transparent border-0',
          html: createPickedPinHtml(),
          iconSize: [32, 32],
          iconAnchor: [16, 16],
        }),
        interactive: false,
        title: 'Selected meeting location',
        zIndexOffset: 600,
      }).addTo(group);
    }
  }, [pickedLocation, startPoint, endPoint, activeWaypoints, unit]);

  // Render interactive GPX Editor waypoints & live snapped/direct polyline
  useEffect(() => {
    const group = editorLayerRef.current;
    if (!group) return;
    group.clearLayers();

    if (!editorActive || editorPoints.length === 0) return;

    const lineSource =
      editorPathPoints && editorPathPoints.length >= 2 ? editorPathPoints : editorPoints;

    if (lineSource.length >= 2) {
      const latlngs = lineSource.map((p) => [p.lat, p.lng] as [number, number]);
      L.polyline(latlngs, {
        color: '#FFFFFF',
        opacity: 0.94,
        weight: 7,
        interactive: false,
      }).addTo(group);

      L.polyline(latlngs, {
        color: TRAIL_COLOR,
        opacity: 0.96,
        weight: 4,
        interactive: false,
      }).addTo(group);

      if (editorIsLoop && editorPoints.length >= 2) {
        const returnSource =
          editorReturnPoints && editorReturnPoints.length >= 2
            ? editorReturnPoints
            : [editorPoints[editorPoints.length - 1], editorPoints[0]];
        const returnLeg = returnSource.map((p) => [p.lat, p.lng] as [number, number]);
        L.polyline(returnLeg, {
          color: '#FFFFFF',
          opacity: 0.88,
          weight: 6,
          dashArray: '7 6',
          interactive: false,
        }).addTo(group);
        L.polyline(returnLeg, {
          color: TRAIL_COLOR,
          opacity: 0.92,
          weight: 3.5,
          dashArray: '7 6',
          interactive: false,
        }).addTo(group);
      }
    }

    editorPoints.forEach((pt, idx) => {
      const isSelected = idx === selectedEditorIndex;
      const icon = L.divIcon({
        className: 'bg-transparent border-0',
        html: createEditorWaypointElement(idx, pt.name, isSelected),
        iconSize: [28, 28],
        iconAnchor: [14, 14],
      });

      const { titleText } = getWaypointDisplay(pt.name, idx);
      const marker = L.marker([pt.lat, pt.lng], {
        icon,
        draggable: true,
        title: titleText,
        zIndexOffset: isSelected ? 700 : 620,
      });

      marker.on('click', (ev) => {
        L.DomEvent.stopPropagation(ev);
        onSelectEditorPointRef.current?.(idx);
      });

      marker.on('dragend', () => {
        const ll = marker.getLatLng();
        onEditorMovePointRef.current?.(idx, {
          lat: Number(ll.lat.toFixed(6)),
          lng: Number(ll.lng.toFixed(6)),
        });
      });

      marker.addTo(group);
    });
  }, [
    editorActive,
    editorPoints,
    editorPathPoints,
    editorReturnPoints,
    editorIsLoop,
    selectedEditorIndex,
  ]);

  // Render hovered elevation scrub dot without redrawing other overlays
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (!hoveredPoint) {
      if (hoverMarkerRef.current) {
        map.removeLayer(hoverMarkerRef.current);
        hoverMarkerRef.current = null;
      }
      return;
    }

    const pos: L.LatLngExpression = [hoveredPoint.lat, hoveredPoint.lng];
    if (!hoverMarkerRef.current) {
      hoverMarkerRef.current = L.marker(pos, {
        icon: L.divIcon({
          className: 'bg-transparent border-0',
          html: '<div class="pointer-events-none h-4 w-4 rounded-full border-[2.5px] border-white bg-[#B4691E] shadow-md"></div>',
          iconSize: [16, 16],
          iconAnchor: [8, 8],
        }),
        interactive: false,
        zIndexOffset: 750,
      }).addTo(map);
    } else {
      hoverMarkerRef.current.setLatLng(pos);
    }
  }, [hoveredPoint]);

  return (
    <div
      className={`relative isolate z-0 flex w-full flex-col overflow-hidden rounded-xl border border-[#E2E6E0] bg-[#EEF2EC] ${heightClassName}`}
    >
      <div ref={containerRef} className="min-h-0 w-full flex-1" />

      {/* Clean Map Layer & Fit Controls */}
      <div className="pointer-events-auto absolute top-3 right-3 z-[500] flex items-center gap-2">
        <div
          className="flex items-center rounded-lg border border-[#D8DDD5] bg-white/95 p-0.5 shadow-xs backdrop-blur-sm"
          role="group"
          aria-label="Map layer"
        >
          {(['terrain', 'roadmap', 'hybrid'] as MapLayerType[]).map((layer) => (
            <button
              key={layer}
              type="button"
              onClick={() => {
                setTileNotice(null);
                setMapLayer(layer);
              }}
              className={`rounded-md px-2.5 py-1 text-xs font-medium capitalize transition-colors whitespace-nowrap shrink-0 ${
                mapLayer === layer
                  ? 'bg-[#1F5A3F] text-white'
                  : 'text-[#526058] hover:text-[#17201B]'
              }`}
            >
              {compactControls && layer === 'hybrid'
                ? 'Sat'
                : layer === 'hybrid'
                  ? 'Satellite'
                  : layer === 'roadmap'
                    ? 'Map'
                    : 'Terrain'}
            </button>
          ))}
        </div>

        {boundsPoints.length > 0 && (
          <button
            type="button"
            onClick={fitNow}
            className="flex h-8 items-center gap-1 rounded-lg border border-[#D8DDD5] bg-white/95 px-2.5 text-xs font-medium text-[#17201B] shadow-xs transition-colors hover:bg-white whitespace-nowrap shrink-0"
            title="Fit route in view"
          >
            <LocateFixed className="h-3.5 w-3.5 text-[#1F5A3F]" />
            {!compactControls && <span>Fit</span>}
          </button>
        )}
      </div>

      {tileNotice && (
        <div className="pointer-events-none absolute top-14 right-3 z-[450] rounded-lg border border-[#D8DDD5] bg-white/95 px-2.5 py-1 text-[11px] font-medium text-[#526058] shadow-xs">
          {tileNotice}
        </div>
      )}

      {(editorActive || pickable) && (
        <div className="pointer-events-none absolute bottom-3 left-3 z-[450] flex items-center gap-1.5 rounded-lg border border-[#D8DDD5] bg-white/95 px-2.5 py-1.5 text-xs text-[#17201B] shadow-xs">
          <Layers className="h-3.5 w-3.5 text-[#1F5A3F]" />
          <span>
            {editorActive
              ? 'Click map to add a point · Drag numbered circles to adjust'
              : 'Click anywhere on the map to move the start pin'}
          </span>
        </div>
      )}
    </div>
  );
}

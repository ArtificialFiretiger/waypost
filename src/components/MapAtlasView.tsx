import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bike,
  BookmarkPlus,
  Calendar,
  CalendarPlus,
  Car,
  Check,
  ChevronDown,
  ChevronUp,
  Crosshair,
  Download,
  Footprints,
  Loader2,
  LocateFixed,
  Pencil,
  RotateCcw,
  Route as RouteIcon,
  Save,
  Spline,
  Trash2,
  Undo2,
  Users,
  Wand2,
} from 'lucide-react';
import { COVER_IMAGES } from '../data/seed';
import type {
  Difficulty,
  GpxPoint,
  GpxRoute,
  GpxWaypoint,
  LatLngPoint,
  RouteSnapPoint,
  RouteSnapProfile,
  Walk,
} from '../types';
import { api } from '../utils/api';
import {
  computeTrackMetrics,
  formatDistance,
  formatDuration,
  formatElevation,
  formatWalkDate,
  haversineKm,
  inferDifficulty,
  triggerGpxDownload,
} from '../utils/gpx';
import { ElevationChart } from './ElevationChart';
import { PlaceAutocompleteInput } from './PlaceAutocompleteInput';
import { RouteMap } from './RouteMap';

interface MapAtlasViewProps {
  walks: Walk[];
  routes: GpxRoute[];
  walkerName: string;
  authToken?: string | null;
  unit: 'km' | 'mi';
  canManageRoute?: (route: GpxRoute) => boolean;
  initialEditRoute?: { route: GpxRoute; nonce: number } | null;
  initialStartPoint?: {
    lat: number;
    lng: number;
    name: string;
    region?: string;
    description?: string;
    nonce: number;
  } | null;
  onOpenWalk: (walk: Walk) => void;
  onToggleInterest: (walkId: string) => void;
  onSaveRoute?: (route: GpxRoute) => Promise<GpxRoute | null> | void;
  onUpdateRoute?: (route: GpxRoute) => Promise<GpxRoute | null> | void;
  onCreateWalkFromRoute?: (route: GpxRoute) => Promise<void> | void;
}

interface DraftWaypoint {
  id: string;
  lat: number;
  lng: number;
  name: string;
  ele?: number;
}

interface SnappedLeg {
  profile: RouteSnapProfile;
  fromLat: number;
  fromLng: number;
  toLat: number;
  toLng: number;
  points: RouteSnapPoint[];
}

interface EditorUndoSnapshot {
  points: DraftWaypoint[];
  legRoutes: Record<string, SnappedLeg>;
}

const SNAP_PROFILES: Array<{
  id: RouteSnapProfile;
  label: string;
  hint: string;
}> = [
  { id: 'trail', label: 'Trails', hint: 'Snap paths between waypoints to footpaths, trails & tracks' },
  { id: 'cycle', label: 'Tracks', hint: 'Snap paths between waypoints to bridleways, tracks & cycleways' },
  { id: 'road', label: 'Roads', hint: 'Snap paths between waypoints to roads & country lanes' },
  { id: 'straight', label: 'Direct', hint: 'Connect waypoints with straight lines (open moorland / off-trail)' },
];

function makeWaypointId(): string {
  return `wpt-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

function makeLegKey(fromId: string, toId: string): string {
  return `${fromId}->${toId}`;
}

function legMatchesEndpoints(
  leg: SnappedLeg | undefined,
  from: { lat: number; lng: number },
  to: { lat: number; lng: number }
): leg is SnappedLeg {
  if (!leg) return false;
  return (
    Math.abs(leg.fromLat - from.lat) < 1e-5 &&
    Math.abs(leg.fromLng - from.lng) < 1e-5 &&
    Math.abs(leg.toLat - to.lat) < 1e-5 &&
    Math.abs(leg.toLng - to.lng) < 1e-5
  );
}

function sampleRouteIntoDraftWaypoints(route: GpxRoute): DraftWaypoint[] {
  const waypoints = route.waypoints ?? [];
  const points = route.points ?? [];

  if (waypoints.length >= 2) {
    return waypoints.map((wp, idx) => ({
      id: makeWaypointId(),
      lat: wp.lat,
      lng: wp.lng,
      name: wp.name || String(idx + 1),
      ...(wp.ele !== undefined ? { ele: wp.ele } : {}),
    }));
  }

  if (points.length === 0) return [];

  const maxMarkers = 16;
  const sampled: typeof points = [];
  if (points.length <= maxMarkers) {
    sampled.push(...points);
  } else {
    const step = (points.length - 1) / (maxMarkers - 1);
    for (let i = 0; i < maxMarkers; i++) {
      sampled.push(points[Math.round(i * step)]);
    }
  }

  return sampled.map((pt, idx) => {
    const nearby = waypoints.find((wp) => haversineKm(wp.lat, wp.lng, pt.lat, pt.lng) <= 0.15);
    return {
      id: makeWaypointId(),
      lat: pt.lat,
      lng: pt.lng,
      name: nearby?.name || (idx === 0 ? 'Start' : String(idx + 1)),
      ...(pt.ele !== undefined ? { ele: pt.ele } : {}),
    };
  });
}

function buildPreservedLegRoutes(
  loaded: DraftWaypoint[],
  trackPoints: GpxPoint[],
  isLoop: boolean
): Record<string, SnappedLeg> {
  const out: Record<string, SnappedLeg> = {};
  if (loaded.length < 2 || trackPoints.length < 2) return out;

  // Map each loaded waypoint monotonically to the closest index in trackPoints
  const indices: number[] = [];
  let searchStart = 0;
  for (let wi = 0; wi < loaded.length; wi++) {
    const wp = loaded[wi];
    let bestIdx = searchStart;
    let bestDist = Infinity;
    for (let pi = searchStart; pi < trackPoints.length; pi++) {
      const d = haversineKm(wp.lat, wp.lng, trackPoints[pi].lat, trackPoints[pi].lng);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = pi;
      }
    }
    indices.push(bestIdx);
    searchStart = bestIdx;
  }

  for (let i = 0; i < loaded.length - 1; i++) {
    const a = loaded[i];
    const b = loaded[i + 1];
    const iStart = indices[i];
    const iEnd = indices[i + 1];
    if (iEnd > iStart) {
      const slice = trackPoints.slice(iStart, iEnd + 1).map((pt) => ({
        lat: pt.lat,
        lng: pt.lng,
        ...(pt.ele !== undefined ? { ele: pt.ele } : {}),
      }));
      if (slice.length >= 2) {
        out[makeLegKey(a.id, b.id)] = {
          profile: slice.length > 2 ? 'trail' : 'straight',
          fromLat: a.lat,
          fromLng: a.lng,
          toLat: b.lat,
          toLng: b.lng,
          points: slice,
        };
      }
    }
  }

  if (isLoop) {
    const lastWp = loaded[loaded.length - 1];
    const firstWp = loaded[0];
    const lastIdx = indices[indices.length - 1];
    if (lastIdx < trackPoints.length - 1) {
      const slice = trackPoints.slice(lastIdx).map((pt) => ({
        lat: pt.lat,
        lng: pt.lng,
        ...(pt.ele !== undefined ? { ele: pt.ele } : {}),
      }));
      if (slice.length >= 2) {
        out[makeLegKey(lastWp.id, firstWp.id)] = {
          profile: slice.length > 2 ? 'trail' : 'straight',
          fromLat: lastWp.lat,
          fromLng: lastWp.lng,
          toLat: firstWp.lat,
          toLng: firstWp.lng,
          points: slice,
        };
      }
    }
  }

  return out;
}

function profileBadgeLabel(profile: RouteSnapProfile): string {
  switch (profile) {
    case 'trail':
      return 'Trail';
    case 'cycle':
      return 'Track';
    case 'road':
      return 'Road';
    default:
      return 'Direct';
  }
}

function profileIcon(profile: RouteSnapProfile) {
  switch (profile) {
    case 'trail':
      return <Footprints className="h-3 w-3 shrink-0" />;
    case 'cycle':
      return <Bike className="h-3 w-3 shrink-0" />;
    case 'road':
      return <Car className="h-3 w-3 shrink-0" />;
    default:
      return <Spline className="h-3 w-3 shrink-0" />;
  }
}

export function MapAtlasView({
  walks,
  routes,
  walkerName,
  authToken = null,
  unit,
  canManageRoute,
  initialEditRoute = null,
  initialStartPoint = null,
  onOpenWalk,
  onToggleInterest,
  onSaveRoute,
  onUpdateRoute,
  onCreateWalkFromRoute,
}: MapAtlasViewProps) {
  const [layerMode, setLayerMode] = useState<'walks' | 'routes' | 'editor'>('walks');
  const [selectedWalkId, setSelectedWalkId] = useState<string | null>(walks[0]?.id ?? null);
  const [selectedRouteId, setSelectedRouteId] = useState<string | null>(routes[0]?.id ?? null);
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  // GPX Editor state
  const [editingRoute, setEditingRoute] = useState<GpxRoute | null>(null);
  const [draftPoints, setDraftPoints] = useState<DraftWaypoint[]>([]);
  const [legRoutes, setLegRoutes] = useState<Record<string, SnappedLeg>>({});
  const [undoStack, setUndoStack] = useState<EditorUndoSnapshot[]>([]);
  const [snapProfile, setSnapProfile] = useState<RouteSnapProfile>('trail');
  const [snappingCount, setSnappingCount] = useState(0);
  const [selectedEditorIndex, setSelectedEditorIndex] = useState<number | null>(null);
  const [draftName, setDraftName] = useState('');
  const [draftRegion, setDraftRegion] = useState('');
  const [draftDifficulty, setDraftDifficulty] = useState<'Auto' | Difficulty>('Auto');
  const [draftNotes, setDraftNotes] = useState('');
  const [closeLoop, setCloseLoop] = useState(false);

  const [placeSearch, setPlaceSearch] = useState('');
  const [focusLocation, setFocusLocation] = useState<{ lat: number; lng: number; nonce: number } | null>(null);
  const [fitSequence, setFitSequence] = useState(0);
  const [locating, setLocating] = useState(false);
  const [savingRoute, setSavingRoute] = useState(false);
  const [overwritingRoute, setOverwritingRoute] = useState(false);
  const [creatingWalk, setCreatingWalk] = useState(false);
  const [editorNotice, setEditorNotice] = useState<string | null>(null);
  const [editorError, setEditorError] = useState<string | null>(null);

  const draftPointsRef = useRef(draftPoints);
  draftPointsRef.current = draftPoints;
  const legRoutesRef = useRef(legRoutes);
  legRoutesRef.current = legRoutes;
  const closeLoopRef = useRef(closeLoop);
  closeLoopRef.current = closeLoop;
  const mountedRef = useRef(true);
  const lastEditNonceRef = useRef<number | null>(null);
  const lastStartNonceRef = useRef<number | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const selectedWalk = walks.find((w) => w.id === selectedWalkId) ?? null;
  const activeRoute = useMemo(() => {
    if (layerMode === 'editor') return null;
    if (layerMode === 'routes') {
      return routes.find((r) => r.id === selectedRouteId) ?? routes[0] ?? null;
    }
    if (selectedWalk?.routeId) {
      return routes.find((r) => r.id === selectedWalk.routeId) ?? null;
    }
    return null;
  }, [layerMode, routes, selectedRouteId, selectedWalk]);

  const secondaryRoutes = useMemo(() => {
    if (layerMode === 'editor') return routes;
    return routes.filter((r) => r.id !== activeRoute?.id);
  }, [layerMode, routes, activeRoute?.id]);

  const snapLegPair = useCallback(
    async (
      from: DraftWaypoint,
      to: DraftWaypoint,
      profile: Exclude<RouteSnapProfile, 'straight'>
    ): Promise<boolean> => {
      const key = makeLegKey(from.id, to.id);
      if (mountedRef.current) {
        setSnappingCount((c) => c + 1);
      }
      try {
        const res = await api.snapRoutePoints({
          profile,
          points: [
            { lat: from.lat, lng: from.lng },
            { lat: to.lat, lng: to.lng },
          ],
        });
        if (!mountedRef.current) return false;

        // Discard stale async response if waypoints moved or were deleted in the meantime
        const currentPts = draftPointsRef.current;
        const curFrom = currentPts.find((p) => p.id === from.id);
        const curTo = currentPts.find((p) => p.id === to.id);
        if (
          !curFrom ||
          !curTo ||
          Math.abs(curFrom.lat - from.lat) > 1e-5 ||
          Math.abs(curFrom.lng - from.lng) > 1e-5 ||
          Math.abs(curTo.lat - to.lat) > 1e-5 ||
          Math.abs(curTo.lng - to.lng) > 1e-5
        ) {
          return false;
        }

        if (res.snapped && res.points.length >= 2) {
          setLegRoutes((prev) => ({
            ...prev,
            [key]: {
              profile,
              fromLat: from.lat,
              fromLng: from.lng,
              toLat: to.lat,
              toLng: to.lng,
              points: res.points,
            },
          }));
          return true;
        }
        return false;
      } catch {
        return false;
      } finally {
        if (mountedRef.current) {
          setSnappingCount((c) => Math.max(0, c - 1));
        }
      }
    },
    []
  );

  const snapMultipleLegs = useCallback(
    async (
      pairs: Array<{ from: DraftWaypoint; to: DraftWaypoint }>,
      profile: Exclude<RouteSnapProfile, 'straight'>
    ) => {
      if (pairs.length === 0) return;
      let missedCount = 0;
      const batchSize = 3;
      for (let i = 0; i < pairs.length; i += batchSize) {
        const chunk = pairs.slice(i, i + batchSize);
        const outcomes = await Promise.all(
          chunk.map((pair) => snapLegPair(pair.from, pair.to, profile))
        );
        for (const ok of outcomes) {
          if (!ok) missedCount += 1;
        }
      }
      if (!mountedRef.current) return;
      if (missedCount > 0) {
        setEditorNotice(
          missedCount === pairs.length
            ? 'No mapped path found near those waypoints — kept straight line.'
            : `Snapped paths; kept straight line on ${missedCount} off-trail segment${missedCount > 1 ? 's' : ''}.`
        );
      }
    },
    [snapLegPair]
  );

  const pushUndoState = useCallback(
    (nextPoints: DraftWaypoint[], nextLegs?: Record<string, SnappedLeg>) => {
      const prevSnapshot: EditorUndoSnapshot = {
        points: draftPointsRef.current,
        legRoutes: legRoutesRef.current,
      };
      setUndoStack((hist) => [...hist.slice(-24), prevSnapshot]);
      setDraftPoints(nextPoints);
      if (nextLegs !== undefined) {
        setLegRoutes(nextLegs);
      }
      setEditorNotice(null);
      setEditorError(null);
    },
    []
  );

  const handleAddEditorPoint = useCallback(
    (coords: LatLngPoint) => {
      const prev = draftPointsRef.current;
      const nextIdx = prev.length;
      const newPoint: DraftWaypoint = {
        id: makeWaypointId(),
        lat: coords.lat,
        lng: coords.lng,
        name: String(nextIdx + 1),
      };
      const nextPoints = [...prev, newPoint];
      pushUndoState(nextPoints);
      setSelectedEditorIndex(nextIdx);

      if (snapProfile !== 'straight' && prev.length >= 1) {
        const pairs: Array<{ from: DraftWaypoint; to: DraftWaypoint }> = [
          { from: prev[prev.length - 1], to: newPoint },
        ];
        if (closeLoopRef.current && nextPoints.length >= 2) {
          pairs.push({ from: newPoint, to: nextPoints[0] });
        }
        void snapMultipleLegs(pairs, snapProfile);
      }
    },
    [pushUndoState, snapProfile, snapMultipleLegs]
  );

  const handleMoveEditorPoint = useCallback(
    (index: number, coords: LatLngPoint) => {
      const prev = draftPointsRef.current;
      const target = prev[index];
      if (!target) return;

      const updated: DraftWaypoint = { ...target, lat: coords.lat, lng: coords.lng };
      const nextPoints = prev.map((pt, idx) => (idx === index ? updated : pt));

      // Drop stale cached paths touching the moved waypoint
      const nextLegs = { ...legRoutesRef.current };
      for (const k of Object.keys(nextLegs)) {
        if (k.startsWith(`${target.id}->`) || k.endsWith(`->${target.id}`)) {
          delete nextLegs[k];
        }
      }

      pushUndoState(nextPoints, nextLegs);
      setSelectedEditorIndex(index);

      if (snapProfile !== 'straight') {
        const pairs: Array<{ from: DraftWaypoint; to: DraftWaypoint }> = [];
        if (index > 0) {
          pairs.push({ from: nextPoints[index - 1], to: updated });
        }
        if (index < nextPoints.length - 1) {
          pairs.push({ from: updated, to: nextPoints[index + 1] });
        }
        if (closeLoopRef.current && nextPoints.length >= 2) {
          if (index === 0) {
            pairs.push({ from: nextPoints[nextPoints.length - 1], to: updated });
          } else if (index === nextPoints.length - 1) {
            pairs.push({ from: updated, to: nextPoints[0] });
          }
        }
        if (pairs.length > 0) {
          void snapMultipleLegs(pairs, snapProfile);
        }
      }
    },
    [pushUndoState, snapProfile, snapMultipleLegs]
  );

  const handleRemovePoint = (index: number) => {
    const prev = draftPointsRef.current;
    const removed = prev[index];
    if (!removed) return;
    const nextPoints = prev.filter((_, idx) => idx !== index);
    const nextLegs = { ...legRoutesRef.current };
    for (const k of Object.keys(nextLegs)) {
      if (k.startsWith(`${removed.id}->`) || k.endsWith(`->${removed.id}`)) {
        delete nextLegs[k];
      }
    }
    pushUndoState(nextPoints, nextLegs);
    setSelectedEditorIndex((cur) => {
      if (cur === null) return null;
      if (cur === index) return null;
      return cur > index ? cur - 1 : cur;
    });

    if (snapProfile !== 'straight' && index > 0 && index < nextPoints.length) {
      void snapMultipleLegs([{ from: nextPoints[index - 1], to: nextPoints[index] }], snapProfile);
    } else if (
      snapProfile !== 'straight' &&
      closeLoopRef.current &&
      nextPoints.length >= 2 &&
      (index === 0 || index === nextPoints.length)
    ) {
      void snapMultipleLegs(
        [{ from: nextPoints[nextPoints.length - 1], to: nextPoints[0] }],
        snapProfile
      );
    }
  };

  const handleMoveOrder = (index: number, direction: -1 | 1) => {
    const targetIdx = index + direction;
    const prev = draftPointsRef.current;
    if (targetIdx < 0 || targetIdx >= prev.length) return;
    const movedA = prev[index];
    const movedB = prev[targetIdx];
    const nextPoints = [...prev];
    const [moved] = nextPoints.splice(index, 1);
    nextPoints.splice(targetIdx, 0, moved);

    const nextLegs = { ...legRoutesRef.current };
    for (const k of Object.keys(nextLegs)) {
      if (
        k.startsWith(`${movedA.id}->`) ||
        k.endsWith(`->${movedA.id}`) ||
        k.startsWith(`${movedB.id}->`) ||
        k.endsWith(`->${movedB.id}`)
      ) {
        delete nextLegs[k];
      }
    }

    pushUndoState(nextPoints, nextLegs);
    setSelectedEditorIndex(targetIdx);

    if (snapProfile !== 'straight' && nextPoints.length >= 2) {
      const pairs: Array<{ from: DraftWaypoint; to: DraftWaypoint }> = [];
      for (let i = 0; i < nextPoints.length - 1; i++) {
        const a = nextPoints[i];
        const b = nextPoints[i + 1];
        if (!legMatchesEndpoints(nextLegs[makeLegKey(a.id, b.id)], a, b)) {
          pairs.push({ from: a, to: b });
        }
      }
      if (closeLoopRef.current) {
        const last = nextPoints[nextPoints.length - 1];
        const first = nextPoints[0];
        if (!legMatchesEndpoints(nextLegs[makeLegKey(last.id, first.id)], last, first)) {
          pairs.push({ from: last, to: first });
        }
      }
      if (pairs.length > 0) {
        void snapMultipleLegs(pairs, snapProfile);
      }
    }
  };

  const handleReversePoints = () => {
    if (draftPoints.length < 2) return;
    const nextPoints = [...draftPoints].reverse();
    pushUndoState(nextPoints, {});
    setSelectedEditorIndex(null);

    if (snapProfile !== 'straight') {
      const pairs: Array<{ from: DraftWaypoint; to: DraftWaypoint }> = [];
      for (let i = 0; i < nextPoints.length - 1; i++) {
        pairs.push({ from: nextPoints[i], to: nextPoints[i + 1] });
      }
      if (closeLoopRef.current) {
        pairs.push({ from: nextPoints[nextPoints.length - 1], to: nextPoints[0] });
      }
      void snapMultipleLegs(pairs, snapProfile);
    }
  };

  const handleClearPoints = () => {
    if (draftPoints.length === 0) return;
    pushUndoState([], {});
    setSelectedEditorIndex(null);
  };

  const handleUndo = () => {
    setUndoStack((hist) => {
      if (hist.length === 0) return hist;
      const previous = hist[hist.length - 1];
      setDraftPoints(previous.points);
      setLegRoutes(previous.legRoutes);
      setSelectedEditorIndex(null);
      setEditorNotice(null);
      setEditorError(null);
      return hist.slice(0, -1);
    });
  };

  const collectAllPairs = (pts: DraftWaypoint[], includeLoop: boolean) => {
    const pairs: Array<{ from: DraftWaypoint; to: DraftWaypoint }> = [];
    for (let i = 0; i < pts.length - 1; i++) {
      pairs.push({ from: pts[i], to: pts[i + 1] });
    }
    if (includeLoop && pts.length >= 2) {
      pairs.push({ from: pts[pts.length - 1], to: pts[0] });
    }
    return pairs;
  };

  const handleSelectSnapProfile = (nextProfile: RouteSnapProfile) => {
    setSnapProfile(nextProfile);
    setEditorError(null);
    setEditorNotice(null);

    if (nextProfile === 'straight') {
      if (Object.keys(legRoutesRef.current).length > 0 && draftPointsRef.current.length >= 2) {
        pushUndoState(draftPointsRef.current, {});
      }
      return;
    }

    if (draftPointsRef.current.length >= 2) {
      const pairs = collectAllPairs(draftPointsRef.current, closeLoopRef.current);
      void snapMultipleLegs(pairs, nextProfile);
    }
  };

  const handleSnapAllLegs = () => {
    if (draftPoints.length < 2) return;
    const targetProfile: Exclude<RouteSnapProfile, 'straight'> =
      snapProfile === 'straight' ? 'trail' : snapProfile;
    if (snapProfile === 'straight') {
      setSnapProfile('trail');
    }
    setEditorError(null);
    setEditorNotice(null);
    const pairs = collectAllPairs(draftPoints, closeLoop);
    void snapMultipleLegs(pairs, targetProfile);
  };

  const handleToggleLegSnap = (from: DraftWaypoint, to: DraftWaypoint) => {
    const key = makeLegKey(from.id, to.id);
    const existing = legRoutesRef.current[key];
    if (legMatchesEndpoints(existing, from, to)) {
      const nextLegs = { ...legRoutesRef.current };
      delete nextLegs[key];
      pushUndoState(draftPointsRef.current, nextLegs);
      return;
    }
    const targetProfile: Exclude<RouteSnapProfile, 'straight'> =
      snapProfile === 'straight' ? 'trail' : snapProfile;
    void snapMultipleLegs([{ from, to }], targetProfile);
  };

  const handleToggleCloseLoop = (checked: boolean) => {
    setCloseLoop(checked);
    if (checked && snapProfile !== 'straight' && draftPoints.length >= 2) {
      const last = draftPoints[draftPoints.length - 1];
      const first = draftPoints[0];
      const existing = legRoutesRef.current[makeLegKey(last.id, first.id)];
      if (!legMatchesEndpoints(existing, last, first)) {
        void snapMultipleLegs([{ from: last, to: first }], snapProfile);
      }
    }
  };

  const handleStartNewDraft = () => {
    setEditingRoute(null);
    setDraftPoints([]);
    setLegRoutes({});
    setUndoStack([]);
    setSelectedEditorIndex(null);
    setDraftName('');
    setDraftRegion('');
    setDraftDifficulty('Auto');
    setDraftNotes('');
    setCloseLoop(false);
    setEditorNotice(null);
    setEditorError(null);
  };

  const handleLoadRouteIntoEditor = useCallback(
    (route: GpxRoute) => {
      const loaded = sampleRouteIntoDraftWaypoints(route);
      const preservedLegs = buildPreservedLegRoutes(
        loaded,
        route.points ?? [],
        Boolean(route.isLoop)
      );
      setEditingRoute(route);
      setDraftPoints(loaded);
      setLegRoutes(preservedLegs);
      setUndoStack([]);
      setSelectedEditorIndex(loaded.length > 0 ? 0 : null);
      setDraftName(route.name);
      setDraftRegion(route.region || '');
      setDraftDifficulty(route.difficulty);
      setDraftNotes(route.description || '');
      setCloseLoop(Boolean(route.isLoop));
      setEditorNotice(`Loaded ${loaded.length} waypoints from "${route.name}".`);
      setEditorError(null);
      setHoveredIdx(null);
      setLayerMode('editor');
      setFitSequence((n) => n + 1);

      if (snapProfile !== 'straight' && loaded.length >= 2) {
        const missingPairs: Array<{ from: DraftWaypoint; to: DraftWaypoint }> = [];
        for (let i = 0; i < loaded.length - 1; i++) {
          const a = loaded[i];
          const b = loaded[i + 1];
          if (!legMatchesEndpoints(preservedLegs[makeLegKey(a.id, b.id)], a, b)) {
            missingPairs.push({ from: a, to: b });
          }
        }
        if (route.isLoop) {
          const last = loaded[loaded.length - 1];
          const first = loaded[0];
          if (!legMatchesEndpoints(preservedLegs[makeLegKey(last.id, first.id)], last, first)) {
            missingPairs.push({ from: last, to: first });
          }
        }
        if (missingPairs.length > 0) {
          void snapMultipleLegs(missingPairs, snapProfile);
        }
      }
    },
    [snapMultipleLegs, snapProfile]
  );

  useEffect(() => {
    if (!initialEditRoute) return;
    if (lastEditNonceRef.current === initialEditRoute.nonce) return;
    lastEditNonceRef.current = initialEditRoute.nonce;
    handleLoadRouteIntoEditor(initialEditRoute.route);
  }, [initialEditRoute, handleLoadRouteIntoEditor]);

  useEffect(() => {
    if (!initialStartPoint) return;
    if (lastStartNonceRef.current === initialStartPoint.nonce) return;
    lastStartNonceRef.current = initialStartPoint.nonce;

    const startPt: DraftWaypoint = {
      id: makeWaypointId(),
      lat: Number(initialStartPoint.lat.toFixed(6)),
      lng: Number(initialStartPoint.lng.toFixed(6)),
      name: 'Start',
    };
    setEditingRoute(null);
    setDraftPoints([startPt]);
    setLegRoutes({});
    setUndoStack([]);
    setSelectedEditorIndex(0);
    setDraftName(initialStartPoint.name);
    setDraftRegion(initialStartPoint.region || '');
    setDraftDifficulty('Auto');
    setDraftNotes(initialStartPoint.description || '');
    setCloseLoop(false);
    setEditorNotice(
      `Start point loaded from "${initialStartPoint.name}". Click the map to plot the rest of the route.`
    );
    setEditorError(null);
    setHoveredIdx(null);
    setLayerMode('editor');
    setFocusLocation({ lat: startPt.lat, lng: startPt.lng, nonce: initialStartPoint.nonce });
  }, [initialStartPoint]);

  const handleLocateMe = () => {
    if (!navigator.geolocation) {
      setEditorError('Location access is not available in this browser.');
      return;
    }
    setLocating(true);
    setEditorError(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocating(false);
        setFocusLocation({
          lat: Number(pos.coords.latitude.toFixed(6)),
          lng: Number(pos.coords.longitude.toFixed(6)),
          nonce: Date.now(),
        });
      },
      () => {
        setLocating(false);
        setEditorError('Could not read GPS position. Try searching for a nearby town or car park.');
      },
      { enableHighAccuracy: true, timeout: 10000 }
    );
  };

  // Stitch active snapped / direct legs into continuous polyline + per-waypoint distances
  const { stitchedPathPoints, returnPathPoints, cumulativeDistancesKm } = useMemo(() => {
    if (draftPoints.length === 0) {
      return {
        stitchedPathPoints: [] as RouteSnapPoint[],
        returnPathPoints: [] as RouteSnapPoint[],
        cumulativeDistancesKm: [] as number[],
      };
    }

    const outPath: RouteSnapPoint[] = [];
    const cumDists: number[] = [0];
    let totalKm = 0;

    const appendSeg = (seg: RouteSnapPoint[]) => {
      for (const pt of seg) {
        const last = outPath[outPath.length - 1];
        if (last) {
          if (Math.abs(last.lat - pt.lat) < 1e-6 && Math.abs(last.lng - pt.lng) < 1e-6) {
            continue;
          }
          totalKm += haversineKm(last.lat, last.lng, pt.lat, pt.lng);
        }
        outPath.push(pt);
      }
    };

    if (draftPoints.length === 1) {
      outPath.push({
        lat: draftPoints[0].lat,
        lng: draftPoints[0].lng,
        ...(draftPoints[0].ele !== undefined ? { ele: draftPoints[0].ele } : {}),
      });
    } else {
      for (let i = 0; i < draftPoints.length - 1; i++) {
        const a = draftPoints[i];
        const b = draftPoints[i + 1];
        const matched = legRoutes[makeLegKey(a.id, b.id)];
        const seg: RouteSnapPoint[] = legMatchesEndpoints(matched, a, b)
          ? matched.points
          : [
              { lat: a.lat, lng: a.lng, ...(a.ele !== undefined ? { ele: a.ele } : {}) },
              { lat: b.lat, lng: b.lng, ...(b.ele !== undefined ? { ele: b.ele } : {}) },
            ];
        appendSeg(seg);
        cumDists.push(totalKm);
      }
    }

    let returnSeg: RouteSnapPoint[] = [];
    if (closeLoop && draftPoints.length >= 2) {
      const last = draftPoints[draftPoints.length - 1];
      const first = draftPoints[0];
      const matchedReturn = legRoutes[makeLegKey(last.id, first.id)];
      returnSeg = legMatchesEndpoints(matchedReturn, last, first)
        ? matchedReturn.points
        : [
            { lat: last.lat, lng: last.lng, ...(last.ele !== undefined ? { ele: last.ele } : {}) },
            { lat: first.lat, lng: first.lng, ...(first.ele !== undefined ? { ele: first.ele } : {}) },
          ];
    }

    return {
      stitchedPathPoints: outPath,
      returnPathPoints: returnSeg,
      cumulativeDistancesKm: cumDists,
    };
  }, [draftPoints, legRoutes, closeLoop]);

  const draftMetrics = useMemo(() => {
    if (draftPoints.length < 2 || stitchedPathPoints.length < 2) return null;
    const rawTrack =
      closeLoop && returnPathPoints.length >= 2
        ? [...stitchedPathPoints, ...returnPathPoints.slice(1)]
        : stitchedPathPoints;
    const metrics = computeTrackMetrics(rawTrack);
    return {
      ...metrics,
      isLoop: closeLoop ? true : metrics.isLoop,
    };
  }, [draftPoints.length, stitchedPathPoints, returnPathPoints, closeLoop]);

  const editorElevationPoints = useMemo<GpxPoint[]>(() => {
    if (!draftMetrics || !draftMetrics.points.some((p) => typeof p.ele === 'number')) {
      return [];
    }
    return draftMetrics.points;
  }, [draftMetrics]);

  const buildDraftRoute = (): GpxRoute | null => {
    if (draftPoints.length < 2 || !draftMetrics) return null;

    const firstNamed = draftPoints[0]?.name?.trim();
    const resolvedName =
      draftName.trim() ||
      (firstNamed && !/^(?:Waypoint\s+)?\d+$/i.test(firstNamed)
        ? `${firstNamed} Walk`
        : 'Custom Route');

    const waypoints: GpxWaypoint[] = draftPoints.map((pt, idx) => ({
      lat: Math.round(pt.lat * 1e6) / 1e6,
      lng: Math.round(pt.lng * 1e6) / 1e6,
      name: (pt.name.trim() || String(idx + 1)).slice(0, 80),
      ...(pt.ele !== undefined ? { ele: Math.round(pt.ele) } : {}),
    }));

    const difficulty: Difficulty =
      draftDifficulty === 'Auto'
        ? inferDifficulty(draftMetrics.distanceKm, draftMetrics.elevationGainM)
        : draftDifficulty;

    const slug =
      resolvedName
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '') || 'custom-route';

    return {
      id: `route-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: resolvedName.slice(0, 90),
      region: (draftRegion.trim() || 'Custom route').slice(0, 60),
      description:
        draftNotes.trim() ||
        `Plotted with ${waypoints.length} waypoints in the Waypost GPX editor.`,
      uploadedBy: walkerName,
      uploadedAt: new Date().toISOString(),
      sourceFileName: `${slug}.gpx`,
      distanceKm: draftMetrics.distanceKm,
      elevationGainM: draftMetrics.elevationGainM,
      elevationLossM: draftMetrics.elevationLossM,
      minElevationM: draftMetrics.minElevationM,
      maxElevationM: draftMetrics.maxElevationM,
      estimatedMinutes: draftMetrics.estimatedMinutes,
      difficulty,
      isLoop: draftMetrics.isLoop,
      bounds: draftMetrics.bounds,
      points: draftMetrics.points,
      waypoints,
      coverImage: COVER_IMAGES.ridge,
    };
  };

  const handleDownloadDraftGpx = () => {
    const route = buildDraftRoute();
    if (!route) {
      setEditorError('Add at least 2 waypoints on the map before exporting a GPX file.');
      return;
    }
    setEditorError(null);
    triggerGpxDownload(route);
    setEditorNotice(`Downloaded ${route.sourceFileName}`);
  };

  const handleSaveDraftRoute = async () => {
    const route = buildDraftRoute();
    if (!route) {
      setEditorError('Add at least 2 waypoints on the map before saving.');
      return;
    }
    if (!onSaveRoute) return;
    setSavingRoute(true);
    setEditorError(null);
    setEditorNotice(null);
    try {
      const saved = await onSaveRoute(route);
      if (saved) {
        setSelectedRouteId(saved.id);
        setEditingRoute(saved);
        setEditorNotice(
          editingRoute
            ? `Saved as new route "${saved.name}".`
            : `Saved "${saved.name}" to the GPX routes library.`
        );
      } else {
        setEditorError('Could not save GPX route. Check your connection and try again.');
      }
    } catch (err) {
      setEditorError(err instanceof Error ? err.message : 'Could not save GPX route.');
    } finally {
      setSavingRoute(false);
    }
  };

  const handleSaveOverRoute = async () => {
    if (!editingRoute) return;
    const draft = buildDraftRoute();
    if (!draft) {
      setEditorError('Add at least 2 waypoints on the map before saving.');
      return;
    }
    if (!onUpdateRoute) return;
    setOverwritingRoute(true);
    setEditorError(null);
    setEditorNotice(null);
    try {
      const payload: GpxRoute = {
        ...draft,
        id: editingRoute.id,
        uploadedBy: editingRoute.uploadedBy,
        ...(editingRoute.uploadedById ? { uploadedById: editingRoute.uploadedById } : {}),
        uploadedAt: editingRoute.uploadedAt,
        coverImage: editingRoute.coverImage || draft.coverImage,
      };
      const saved = await onUpdateRoute(payload);
      if (saved) {
        setSelectedRouteId(saved.id);
        setEditingRoute(saved);
        setEditorNotice(`Saved changes over "${saved.name}".`);
      } else {
        setEditorError('Could not overwrite this GPX route.');
      }
    } catch (err) {
      setEditorError(err instanceof Error ? err.message : 'Could not overwrite this GPX route.');
    } finally {
      setOverwritingRoute(false);
    }
  };

  const handleTurnIntoWalk = async () => {
    const route = buildDraftRoute();
    if (!route) {
      setEditorError('Add at least 2 waypoints on the map before turning it into a walk.');
      return;
    }
    if (!onCreateWalkFromRoute) return;
    setCreatingWalk(true);
    setEditorError(null);
    setEditorNotice(null);
    try {
      await onCreateWalkFromRoute(route);
    } catch (err) {
      setEditorError(err instanceof Error ? err.message : 'Could not create walk from GPX route.');
    } finally {
      setCreatingWalk(false);
    }
  };

  const canOverwriteEditingRoute = Boolean(
    editingRoute &&
      onUpdateRoute &&
      (canManageRoute ? canManageRoute(editingRoute) : true)
  );

  return (
    <main className="flex flex-col lg:h-[calc(100vh-65px)] lg:flex-row">
      {/* Sidebar list / GPX Editor */}
      <aside className="flex w-full flex-col border-b border-[#DCE1DA] bg-white lg:w-[400px] lg:shrink-0 lg:border-r lg:border-b-0">
        <div className="border-b border-[#EAECE7] px-3.5 py-3">
          <div className="grid grid-cols-3 items-center gap-1 rounded-lg bg-[#EAEEE8] p-1">
            <button
              type="button"
              onClick={() => {
                setLayerMode('walks');
                setHoveredIdx(null);
              }}
              className={`rounded-md px-2 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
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
              className={`rounded-md px-2 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                layerMode === 'routes'
                  ? 'bg-white text-[#17201B] shadow-xs'
                  : 'text-[#526058] hover:text-[#17201B]'
              }`}
            >
              Routes ({routes.length})
            </button>
            <button
              type="button"
              onClick={() => {
                setLayerMode('editor');
                setHoveredIdx(null);
              }}
              className={`inline-flex items-center justify-center gap-1 rounded-md px-2 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                layerMode === 'editor'
                  ? 'bg-white text-[#1F5A3F] shadow-xs'
                  : 'text-[#526058] hover:text-[#17201B]'
              }`}
            >
              <RouteIcon className="h-3.5 w-3.5 shrink-0" />
              <span>GPX Editor</span>
            </button>
          </div>
        </div>

        {layerMode === 'editor' ? (
          <div className="flex min-h-0 flex-1 flex-col">
            <div className="max-h-[460px] flex-1 space-y-4 overflow-y-auto px-4 py-3.5 lg:max-h-none">
              {editingRoute && (
                <div className="flex items-center justify-between gap-2 rounded-lg border border-[#C6DEC9] bg-[#EEF6F0] px-3 py-2 text-xs text-[#1F5A3F]">
                  <span className="min-w-0 truncate font-medium">
                    Editing: {editingRoute.name}
                  </span>
                  <button
                    type="button"
                    onClick={handleStartNewDraft}
                    className="rounded px-1.5 py-0.5 text-[11px] font-medium text-[#1F5A3F] underline hover:text-[#174631] whitespace-nowrap shrink-0"
                  >
                    New blank
                  </button>
                </div>
              )}

              {/* Path Routing Mode selector */}
              <div>
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[#17201B]">
                    Snap path between waypoints
                  </span>
                  {snappingCount > 0 ? (
                    <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[#1F5A3F]">
                      <Loader2 className="h-3 w-3 animate-spin" />
                      <span>Snapping…</span>
                    </span>
                  ) : (
                    draftPoints.length >= 2 && (
                      <button
                        type="button"
                        onClick={handleSnapAllLegs}
                        className="inline-flex items-center gap-1 text-[11px] font-medium text-[#1F5A3F] hover:text-[#174631] whitespace-nowrap shrink-0"
                        title="Re-snap all segments between waypoints"
                      >
                        <Wand2 className="h-3 w-3" />
                        <span>Snap all legs</span>
                      </button>
                    )
                  )}
                </div>

                <div className="grid grid-cols-4 gap-1 rounded-lg bg-[#EAEEE8] p-1">
                  {SNAP_PROFILES.map((mode) => {
                    const active = snapProfile === mode.id;
                    return (
                      <button
                        key={mode.id}
                        type="button"
                        title={mode.hint}
                        onClick={() => handleSelectSnapProfile(mode.id)}
                        className={`inline-flex items-center justify-center gap-1 rounded-md px-1.5 py-1.5 text-[11px] font-medium transition-colors whitespace-nowrap ${
                          active
                            ? 'bg-white text-[#1F5A3F] shadow-xs'
                            : 'text-[#526058] hover:text-[#17201B]'
                        }`}
                      >
                        {profileIcon(mode.id)}
                        <span>{mode.label}</span>
                      </button>
                    );
                  })}
                </div>
                <p className="mt-1 text-[11px] text-[#64736A]">
                  {SNAP_PROFILES.find((m) => m.id === snapProfile)?.hint}
                </p>
              </div>

              {/* Jump to map area */}
              <div className="border-t border-[#EAECE7] pt-3">
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <label
                    htmlFor="gpx-editor-place-search"
                    className="text-xs font-medium text-[#3B4941]"
                  >
                    Jump to starting area
                  </label>
                  <button
                    type="button"
                    onClick={handleLocateMe}
                    disabled={locating}
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-[#1F5A3F] hover:text-[#174631] disabled:opacity-50 whitespace-nowrap shrink-0"
                  >
                    <LocateFixed className="h-3 w-3" />
                    <span>{locating ? 'Locating…' : 'My location'}</span>
                  </button>
                </div>
                <PlaceAutocompleteInput
                  id="gpx-editor-place-search"
                  value={placeSearch}
                  onChange={setPlaceSearch}
                  authToken={authToken}
                  placeholder="Search village, peak, or car park"
                  onSelectPlace={(place) => {
                    setFocusLocation({ ...place.coordinates, nonce: Date.now() });
                    if (!draftRegion.trim()) {
                      setDraftRegion(place.name);
                    }
                  }}
                />
              </div>

              {/* Route metadata */}
              <div className="space-y-2.5 border-t border-[#EAECE7] pt-3">
                <div>
                  <label htmlFor="gpx-draft-name" className="block text-xs font-medium text-[#3B4941]">
                    Route name
                  </label>
                  <input
                    id="gpx-draft-name"
                    type="text"
                    value={draftName}
                    onChange={(e) => setDraftName(e.target.value)}
                    placeholder="e.g. Kinder Scout Ridge Loop"
                    className="mt-1 w-full rounded-lg border border-[#D4DAD2] bg-white px-3 py-2 text-sm text-[#17201B] placeholder:text-[#8A958E] focus:border-[#1F5A3F] focus:outline-none focus:ring-2 focus:ring-[#1F5A3F]/15"
                  />
                </div>

                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label
                      htmlFor="gpx-draft-region"
                      className="block text-xs font-medium text-[#3B4941]"
                    >
                      Area / region
                    </label>
                    <input
                      id="gpx-draft-region"
                      type="text"
                      value={draftRegion}
                      onChange={(e) => setDraftRegion(e.target.value)}
                      placeholder="e.g. Peak District"
                      className="mt-1 w-full rounded-lg border border-[#D4DAD2] bg-white px-2.5 py-1.5 text-xs text-[#17201B] placeholder:text-[#8A958E] focus:border-[#1F5A3F] focus:outline-none focus:ring-2 focus:ring-[#1F5A3F]/15"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="gpx-draft-difficulty"
                      className="block text-xs font-medium text-[#3B4941]"
                    >
                      Difficulty
                    </label>
                    <select
                      id="gpx-draft-difficulty"
                      value={draftDifficulty}
                      onChange={(e) => setDraftDifficulty(e.target.value as 'Auto' | Difficulty)}
                      className="mt-1 w-full rounded-lg border border-[#D4DAD2] bg-white px-2.5 py-1.5 text-xs text-[#17201B] focus:border-[#1F5A3F] focus:outline-none focus:ring-2 focus:ring-[#1F5A3F]/15"
                    >
                      <option value="Auto">Auto-estimate</option>
                      <option value="Easy">Easy</option>
                      <option value="Moderate">Moderate</option>
                      <option value="Strenuous">Strenuous</option>
                    </select>
                  </div>
                </div>

                <div>
                  <label htmlFor="gpx-draft-notes" className="block text-xs font-medium text-[#3B4941]">
                    Notes (optional)
                  </label>
                  <input
                    id="gpx-draft-notes"
                    type="text"
                    value={draftNotes}
                    onChange={(e) => setDraftNotes(e.target.value)}
                    placeholder="Terrain, stiles, refreshment stops…"
                    className="mt-1 w-full rounded-lg border border-[#D4DAD2] bg-white px-2.5 py-1.5 text-xs text-[#17201B] placeholder:text-[#8A958E] focus:border-[#1F5A3F] focus:outline-none focus:ring-2 focus:ring-[#1F5A3F]/15"
                  />
                </div>

                <label className="flex cursor-pointer items-center gap-2 pt-0.5 text-xs text-[#17201B]">
                  <input
                    type="checkbox"
                    checked={closeLoop}
                    onChange={(e) => handleToggleCloseLoop(e.target.checked)}
                    className="h-4 w-4 rounded border-[#C7CFC5] text-[#1F5A3F] focus:ring-[#1F5A3F]"
                  />
                  <span>Close loop (return from final waypoint to start)</span>
                </label>
              </div>

              {/* Waypoint list & toolbar */}
              <div className="border-t border-[#EAECE7] pt-3">
                <div className="mb-2 flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[#17201B]">
                    Waypoints ({draftPoints.length})
                  </span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={handleUndo}
                      disabled={undoStack.length === 0}
                      title="Undo last waypoint change"
                      className="inline-flex items-center gap-1 rounded border border-[#DCE1DA] px-2 py-1 text-[11px] font-medium text-[#3B4941] hover:bg-[#F5F7F4] disabled:cursor-not-allowed disabled:opacity-40 whitespace-nowrap"
                    >
                      <Undo2 className="h-3 w-3" />
                      <span>Undo</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleReversePoints}
                      disabled={draftPoints.length < 2}
                      title="Reverse route direction"
                      className="inline-flex items-center gap-1 rounded border border-[#DCE1DA] px-2 py-1 text-[11px] font-medium text-[#3B4941] hover:bg-[#F5F7F4] disabled:cursor-not-allowed disabled:opacity-40 whitespace-nowrap"
                    >
                      <RotateCcw className="h-3 w-3" />
                      <span>Reverse</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleClearPoints}
                      disabled={draftPoints.length === 0}
                      title="Clear all waypoints"
                      className="inline-flex items-center gap-1 rounded border border-[#DCE1DA] px-2 py-1 text-[11px] font-medium text-[#8C2F2B] hover:bg-[#FDF3F2] disabled:cursor-not-allowed disabled:opacity-40 whitespace-nowrap"
                    >
                      <Trash2 className="h-3 w-3" />
                      <span>Clear</span>
                    </button>
                  </div>
                </div>

                {draftPoints.length === 0 ? (
                  <div className="rounded-lg border border-dashed border-[#CFD6CD] bg-[#F8FAF7] px-3.5 py-4 text-xs leading-relaxed text-[#526058]">
                    Click anywhere on the map to place point 1, then keep clicking along trails, paths, or roads to auto-route between stops.
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    {draftPoints.map((pt, idx) => {
                      const isSelected = idx === selectedEditorIndex;
                      const cumKm = cumulativeDistancesKm[idx] ?? 0;
                      const prevPt = idx > 0 ? draftPoints[idx - 1] : null;
                      const incomingLeg = prevPt
                        ? legRoutes[makeLegKey(prevPt.id, pt.id)]
                        : undefined;
                      const isLegSnapped = prevPt
                        ? legMatchesEndpoints(incomingLeg, prevPt, pt)
                        : false;

                      return (
                        <div
                          key={pt.id}
                          onClick={() => setSelectedEditorIndex(idx)}
                          className={`rounded-lg border p-2 transition-colors ${
                            isSelected
                              ? 'border-[#B4691E]/50 bg-[#FDF8F2]'
                              : 'border-[#E3E7E0] bg-white hover:bg-[#F8FAF7]'
                          }`}
                        >
                          <div className="flex items-center gap-2">
                            <span
                              className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-black text-[11px] font-semibold text-white ${
                                isSelected ? 'ring-2 ring-black/25' : ''
                              }`}
                            >
                              {idx + 1}
                            </span>

                            <input
                              type="text"
                              value={pt.name}
                              onClick={(e) => e.stopPropagation()}
                              onFocus={() => setSelectedEditorIndex(idx)}
                              onChange={(e) => {
                                const val = e.target.value;
                                setDraftPoints((prev) =>
                                  prev.map((item, i) => (i === idx ? { ...item, name: val } : item))
                                );
                              }}
                              aria-label={`Waypoint ${idx + 1} name`}
                              className="min-w-0 flex-1 rounded border border-transparent bg-transparent px-1.5 py-0.5 text-xs font-medium text-[#17201B] focus:border-[#D4DAD2] focus:bg-white focus:outline-none"
                            />

                            <div className="flex shrink-0 items-center gap-0.5">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setSelectedEditorIndex(idx);
                                  setFocusLocation({ lat: pt.lat, lng: pt.lng, nonce: Date.now() });
                                }}
                                title="Centre map on waypoint"
                                className="rounded p-1 text-[#64736A] hover:bg-[#EAEEE8] hover:text-[#17201B]"
                              >
                                <Crosshair className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                disabled={idx === 0}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleMoveOrder(idx, -1);
                                }}
                                title="Move earlier"
                                className="rounded p-1 text-[#64736A] hover:bg-[#EAEEE8] hover:text-[#17201B] disabled:opacity-30"
                              >
                                <ChevronUp className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                disabled={idx === draftPoints.length - 1}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleMoveOrder(idx, 1);
                                }}
                                title="Move later"
                                className="rounded p-1 text-[#64736A] hover:bg-[#EAEEE8] hover:text-[#17201B] disabled:opacity-30"
                              >
                                <ChevronDown className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleRemovePoint(idx);
                                }}
                                title="Remove waypoint"
                                className="rounded p-1 text-[#64736A] hover:bg-[#FDF3F2] hover:text-[#8C2F2B]"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </div>

                          <div className="mt-1 flex items-center justify-between gap-2 pl-7 font-mono text-[10px] tabular-nums text-[#64736A]">
                            <span>
                              {pt.lat.toFixed(5)}, {pt.lng.toFixed(5)}
                            </span>
                            <div className="flex items-center gap-1.5 font-sans">
                              {prevPt && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleToggleLegSnap(prevPt, pt);
                                  }}
                                  title={
                                    isLegSnapped
                                      ? 'Switch this segment to straight line'
                                      : 'Snap this segment to paths/trails'
                                  }
                                  className={`rounded px-1.5 py-0.5 text-[10px] font-medium transition-colors whitespace-nowrap ${
                                    isLegSnapped
                                      ? 'bg-[#E5EFE9] text-[#1F5A3F] hover:bg-[#D5E6DC]'
                                      : 'bg-[#F0F2EE] text-[#526058] hover:bg-[#E2E6E0]'
                                  }`}
                                >
                                  {isLegSnapped && incomingLeg
                                    ? profileBadgeLabel(incomingLeg.profile)
                                    : 'Direct'}
                                </button>
                              )}
                              <span className="font-mono tabular-nums">
                                {idx === 0 ? 'Start' : formatDistance(cumKm, unit)}
                              </span>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>

            {/* Sticky GPX summary & actions */}
            <div className="border-t border-[#DCE1DA] bg-[#F8FAF7] px-4 py-3">
              <div className="grid grid-cols-3 gap-2 border-b border-[#E3E7E0] pb-2.5 text-center">
                <div>
                  <p className="text-[10px] font-medium uppercase tracking-wide text-[#64736A]">
                    Waypoints
                  </p>
                  <p className="font-mono text-xs font-semibold tabular-nums text-[#17201B]">
                    {draftPoints.length}
                  </p>
                </div>
                <div>
                  <p className="text-[10px] font-medium uppercase tracking-wide text-[#64736A]">
                    Distance
                  </p>
                  <p className="font-mono text-xs font-semibold tabular-nums text-[#17201B]">
                    {draftMetrics ? formatDistance(draftMetrics.distanceKm, unit) : '—'}
                  </p>
                </div>
                <div>
                  <p className="text-[10px] font-medium uppercase tracking-wide text-[#64736A]">
                    {draftMetrics && draftMetrics.elevationGainM > 0 ? 'Ascent' : 'Est. time'}
                  </p>
                  <p className="font-mono text-xs font-semibold tabular-nums text-[#17201B]">
                    {draftMetrics
                      ? draftMetrics.elevationGainM > 0
                        ? `+${formatElevation(draftMetrics.elevationGainM, unit)}`
                        : formatDuration(draftMetrics.estimatedMinutes)
                      : '—'}
                  </p>
                </div>
              </div>

              {editorError && (
                <p className="mt-2 rounded-md border border-[#EBC6C3] bg-[#FDF3F2] px-2.5 py-1.5 text-xs text-[#8C2F2B]">
                  {editorError}
                </p>
              )}

              {editorNotice && (
                <p className="mt-2 rounded-md border border-[#C6DEC9] bg-[#EEF6F0] px-2.5 py-1.5 text-xs text-[#1F5A3F]">
                  {editorNotice}
                </p>
              )}

              {draftPoints.length < 2 && !editorError && (
                <p className="mt-2 text-[11px] text-[#64736A]">
                  Add at least 2 waypoints to export GPX or turn into a walk.
                </p>
              )}

              <div className="mt-2.5 grid grid-cols-2 gap-2">
                <button
                  type="button"
                  disabled={draftPoints.length < 2}
                  onClick={handleDownloadDraftGpx}
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-[#D4DAD2] bg-white px-3 py-2 text-xs font-medium text-[#17201B] transition-colors hover:bg-[#F1F4F0] disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap"
                >
                  <Download className="h-3.5 w-3.5 text-[#1F5A3F]" />
                  <span>Save as GPX</span>
                </button>
                <button
                  type="button"
                  disabled={draftPoints.length < 2 || savingRoute || overwritingRoute || !onSaveRoute}
                  onClick={() => void handleSaveDraftRoute()}
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-[#1F5A3F]/30 bg-[#EEF5F0] px-3 py-2 text-xs font-medium text-[#1F5A3F] transition-colors hover:bg-[#E1EFE6] disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap"
                >
                  <BookmarkPlus className="h-3.5 w-3.5" />
                  <span>
                    {savingRoute
                      ? 'Saving…'
                      : editingRoute
                        ? 'Save as NEW'
                        : 'Save to Routes'}
                  </span>
                </button>
              </div>

              {canOverwriteEditingRoute ? (
                <div className="mt-2 grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    disabled={draftPoints.length < 2 || overwritingRoute || savingRoute}
                    onClick={() => void handleSaveOverRoute()}
                    className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#1F5A3F] px-3 py-2 text-xs font-medium text-white transition-colors hover:bg-[#174631] disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap"
                  >
                    <Save className="h-3.5 w-3.5" />
                    <span>{overwritingRoute ? 'Saving…' : 'Save Over'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={draftPoints.length < 2 || creatingWalk || !onCreateWalkFromRoute}
                    onClick={() => void handleTurnIntoWalk()}
                    className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-[#1F5A3F] bg-white px-3 py-2 text-xs font-medium text-[#1F5A3F] transition-colors hover:bg-[#EEF5F0] disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap"
                  >
                    <CalendarPlus className="h-3.5 w-3.5" />
                    <span>{creatingWalk ? 'Preparing…' : 'Turn into a walk'}</span>
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={draftPoints.length < 2 || creatingWalk || !onCreateWalkFromRoute}
                  onClick={() => void handleTurnIntoWalk()}
                  className="mt-2 inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-[#1F5A3F] px-3 py-2 text-xs font-medium text-white transition-colors hover:bg-[#174631] disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap"
                >
                  <CalendarPlus className="h-3.5 w-3.5" />
                  <span>{creatingWalk ? 'Preparing walk…' : 'Turn into a walk'}</span>
                </button>
              )}
            </div>
          </div>
        ) : (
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
              <div className="p-5 text-sm text-[#64736A]">
                <p>No GPX routes uploaded yet.</p>
                <button
                  type="button"
                  onClick={() => setLayerMode('editor')}
                  className="mt-3 inline-flex items-center gap-1.5 rounded-lg bg-[#1F5A3F] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#174631]"
                >
                  <RouteIcon className="h-3.5 w-3.5" />
                  <span>Draw a GPX route</span>
                </button>
              </div>
            ) : (
              routes.map((route) => {
                const selected = route.id === activeRoute?.id;
                return (
                  <div
                    key={route.id}
                    onClick={() => {
                      setSelectedRouteId(route.id);
                      setHoveredIdx(null);
                    }}
                    className={`cursor-pointer px-4 py-3.5 transition-colors ${
                      selected ? 'bg-[#F0F5F1]' : 'hover:bg-[#F8FAF7]'
                    }`}
                  >
                    <p className="text-xs text-[#64736A]">
                      {route.region} · {route.difficulty}
                    </p>
                    <h3 className="mt-0.5 text-sm font-semibold text-[#17201B]">{route.name}</h3>
                    <div className="mt-1.5 flex items-center justify-between gap-2">
                      <p className="font-mono text-[11px] tabular-nums text-[#3B4941]">
                        {formatDistance(route.distanceKm, unit)} · +{formatElevation(route.elevationGainM, unit)} ·{' '}
                        {route.isLoop ? 'Loop' : 'Linear'}
                      </p>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleLoadRouteIntoEditor(route);
                        }}
                        className="inline-flex items-center gap-1 rounded-md border border-[#D4DAD2] bg-white px-2 py-1 text-[11px] font-medium text-[#1F5A3F] transition-colors hover:bg-[#EEF5F0] whitespace-nowrap shrink-0"
                      >
                        <Pencil className="h-3 w-3" />
                        <span>{canManageRoute?.(route) ? 'Edit route' : 'Edit copy'}</span>
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        )}
      </aside>

      {/* Main map + optional synced elevation chart */}
      <section className="flex min-h-[500px] min-w-0 flex-1 flex-col gap-3 bg-[#F6F7F4] p-4 lg:min-h-0">
        <div className="flex min-h-[420px] flex-1 flex-col lg:min-h-0">
          <RouteMap
            walks={layerMode === 'editor' ? [] : walks}
            selectedWalkId={layerMode === 'walks' ? selectedWalkId : null}
            onSelectWalk={
              layerMode === 'editor'
                ? undefined
                : (id) => {
                    setLayerMode('walks');
                    setSelectedWalkId(id);
                    setHoveredIdx(null);
                  }
            }
            activeRoute={activeRoute}
            secondaryRoutes={secondaryRoutes}
            onSelectRoute={
              layerMode === 'editor'
                ? undefined
                : (id) => {
                    setLayerMode('routes');
                    setSelectedRouteId(id);
                    setHoveredIdx(null);
                  }
            }
            hoveredPointIndex={hoveredIdx}
            authToken={authToken}
            focusLocation={focusLocation}
            fitSequence={fitSequence}
            editorActive={layerMode === 'editor'}
            editorPoints={draftPoints}
            editorPathPoints={stitchedPathPoints}
            editorReturnPoints={returnPathPoints}
            editorScrubPoints={editorElevationPoints}
            editorIsLoop={closeLoop}
            selectedEditorIndex={selectedEditorIndex}
            onEditorAddPoint={handleAddEditorPoint}
            onEditorMovePoint={handleMoveEditorPoint}
            onSelectEditorPoint={setSelectedEditorIndex}
            heightClassName="h-[440px] sm:h-[500px] lg:h-full lg:min-h-[360px]"
            unit={unit}
          />
        </div>

        {layerMode === 'editor' && editorElevationPoints.length >= 2 && (
          <div className="rounded-xl border border-[#DCE1DA] bg-white px-4 py-3">
            <ElevationChart
              points={editorElevationPoints}
              unit={unit}
              height={110}
              hoveredIndex={hoveredIdx}
              onHoverIndex={setHoveredIdx}
            />
          </div>
        )}

        {activeRoute && layerMode !== 'editor' && (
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

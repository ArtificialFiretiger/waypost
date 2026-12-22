import { useEffect, useRef, useState } from 'react';
import { Check, Crosshair, ExternalLink, Loader2, Route, Search, Upload, X } from 'lucide-react';
import { COVER_IMAGE_OPTIONS, COVER_IMAGES } from '../data/seed';
import type {
  Difficulty,
  ExternalGpxSearchResult,
  GpxRoute,
  GpxSourceProvider,
  GpxSourceStatus,
  LatLngPoint,
  Walk,
  WalkStatus,
} from '../types';
import { api } from '../utils/api';
import { formatCoordinates, formatDistance, formatElevation, parseGpxString } from '../utils/gpx';
import { PlaceAutocompleteInput } from './PlaceAutocompleteInput';
import { resolveAssetUrl } from './FallbackImage';
import { RouteMap } from './RouteMap';

interface OrganiseWalkModalProps {
  open: boolean;
  onClose: () => void;
  walkerName: string;
  authToken?: string | null;
  routes: GpxRoute[];
  editingWalk?: Walk | null;
  preselectedRouteId?: string | null;
  unit: 'km' | 'mi';
  onSaveWalk: (
    walk: Walk,
    newlyUploadedRoute?: GpxRoute,
    statusEmailOption?: { notifyInterested: boolean; note: string }
  ) => void;
  onAddGpxWaypointsFromStart?: (start: {
    lat: number;
    lng: number;
    name: string;
    region: string;
    description: string;
  }) => void;
}

function defaultDatePlusDays(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function OrganiseWalkModal({
  open,
  onClose,
  walkerName,
  authToken,
  routes,
  editingWalk,
  preselectedRouteId,
  unit,
  onSaveWalk,
  onAddGpxWaypointsFromStart,
}: OrganiseWalkModalProps) {
  const gpxInputRef = useRef<HTMLInputElement>(null);

  const [title, setTitle] = useState('');
  const [date, setDate] = useState(defaultDatePlusDays(7));
  const [time, setTime] = useState('09:30');
  const [leader, setLeader] = useState(walkerName);
  const [locationName, setLocationName] = useState('');
  const [meetingPoint, setMeetingPoint] = useState('');
  const [coordinates, setCoordinates] = useState<LatLngPoint>({ lat: 54.458, lng: -2.99 });
  const [difficulty, setDifficulty] = useState<Difficulty>('Moderate');
  const [distanceKm, setDistanceKm] = useState('8.5');
  const [elevationGainM, setElevationGainM] = useState('240');
  const [description, setDescription] = useState('');
  const [routeId, setRouteId] = useState<string>('');
  const [coverImage, setCoverImage] = useState<string>(COVER_IMAGES.valley);
  const [status, setStatus] = useState<WalkStatus>('scheduled');
  const [statusNote, setStatusNote] = useState('');
  const [editUpdateNote, setEditUpdateNote] = useState('');
  const [notifyInterested, setNotifyInterested] = useState(false);
  const [inlineRoute, setInlineRoute] = useState<GpxRoute | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [locating, setLocating] = useState(false);
  const [locateError, setLocateError] = useState<string | null>(null);
  const [focusLocation, setFocusLocation] = useState<{ lat: number; lng: number; nonce: number } | null>(null);
  const [userGpsLocation, setUserGpsLocation] = useState<LatLngPoint | null>(null);
  const [gpsStatus, setGpsStatus] = useState<{ accuracyM: number | null } | null>(null);
  const [resolvingPinLocation, setResolvingPinLocation] = useState(false);
  const [gpxSearchOpen, setGpxSearchOpen] = useState(false);
  const [gpxSearchQuery, setGpxSearchQuery] = useState('');
  const [gpxRadiusKm, setGpxRadiusKm] = useState<number>(15);
  const [gpxSearching, setGpxSearching] = useState(false);
  const [gpxSearchError, setGpxSearchError] = useState<string | null>(null);
  const [gpxResults, setGpxResults] = useState<ExternalGpxSearchResult[]>([]);
  const [gpxSources, setGpxSources] = useState<GpxSourceStatus[]>([]);
  const [gpxSourceFilter, setGpxSourceFilter] = useState<'all' | GpxSourceProvider>('all');
  const [importingResultId, setImportingResultId] = useState<string | null>(null);
  const [importedNotice, setImportedNotice] = useState<string | null>(null);
  const openRef = useRef(open);
  openRef.current = open;
  const pointerDownOnBackdropRef = useRef(false);
  const pinResolveTokenRef = useRef(0);
  const lastPickSeqRef = useRef(0);
  const searchSeqRef = useRef(0);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setLocateError(null);
    setLocating(false);
    setFocusLocation(null);
    setUserGpsLocation(null);
    setGpsStatus(null);
    setResolvingPinLocation(false);
    setGpxSearchOpen(false);
    setGpxSearchQuery(editingWalk ? editingWalk.locationName : '');
    setGpxRadiusKm(15);
    setGpxSearching(false);
    setGpxSearchError(null);
    setGpxResults([]);
    setGpxSources([]);
    setGpxSourceFilter('all');
    setImportingResultId(null);
    setImportedNotice(null);
    pinResolveTokenRef.current += 1;
    searchSeqRef.current += 1;
    setInlineRoute(null);
    pointerDownOnBackdropRef.current = false;

    if (editingWalk) {
      setTitle(editingWalk.title);
      setDate(editingWalk.date);
      setTime(editingWalk.time);
      setLeader(editingWalk.leader);
      setLocationName(editingWalk.locationName);
      setMeetingPoint(editingWalk.meetingPoint);
      setCoordinates(editingWalk.coordinates);
      setDifficulty(editingWalk.difficulty);
      setDistanceKm(String(editingWalk.distanceKm));
      setElevationGainM(String(editingWalk.elevationGainM));
      setDescription(editingWalk.description);
      setRouteId(editingWalk.routeId || '');
      setCoverImage(editingWalk.coverImage || COVER_IMAGES.valley);
      setStatus(editingWalk.status === 'cancelled' ? 'cancelled' : 'scheduled');
      setStatusNote(editingWalk.statusNote || '');
      setEditUpdateNote('');
      setNotifyInterested(false);
      return;
    }

    setTitle('');
    setDate(defaultDatePlusDays(7));
    setTime('09:30');
    setLeader(walkerName);
    setMeetingPoint('');
    setDescription('');
    setStatus('scheduled');
    setStatusNote('');
    setEditUpdateNote('');
    setNotifyInterested(false);

    const matchedRoute = preselectedRouteId ? routes.find((r) => r.id === preselectedRouteId) : null;
    if (matchedRoute) {
      setRouteId(matchedRoute.id);
      setTitle(matchedRoute.name);
      setLocationName(
        matchedRoute.region && matchedRoute.region !== 'Custom route'
          ? matchedRoute.region
          : matchedRoute.name
      );
      if (
        matchedRoute.waypoints[0]?.name &&
        !/^Waypoint\s+\d+$/i.test(matchedRoute.waypoints[0].name)
      ) {
        setMeetingPoint(matchedRoute.waypoints[0].name);
      }
      if (matchedRoute.description) {
        setDescription(matchedRoute.description);
      }
      setCoordinates({ lat: matchedRoute.points[0].lat, lng: matchedRoute.points[0].lng });
      setDifficulty(matchedRoute.difficulty);
      setDistanceKm(String(matchedRoute.distanceKm));
      setElevationGainM(String(matchedRoute.elevationGainM));
      setCoverImage(matchedRoute.coverImage || COVER_IMAGES.ridge);
    } else {
      setRouteId('');
      setLocationName('');
      setCoordinates({ lat: 54.458, lng: -2.99 });
      setDifficulty('Moderate');
      setDistanceKm('8.5');
      setElevationGainM('240');
      setCoverImage(COVER_IMAGES.valley);
    }
  }, [open, editingWalk, preselectedRouteId, routes, walkerName]);

  if (!open) return null;

  const activeRouteObj = inlineRoute || routes.find((r) => r.id === routeId) || null;

  const handleSelectExistingRoute = (nextId: string) => {
    setInlineRoute(null);
    setRouteId(nextId);
    const r = routes.find((item) => item.id === nextId);
    if (r) {
      setDistanceKm(String(r.distanceKm));
      setElevationGainM(String(r.elevationGainM));
      setDifficulty(r.difficulty);
      if (r.points[0]) {
        setCoordinates({ lat: r.points[0].lat, lng: r.points[0].lng });
      }
      if (!locationName.trim()) {
        setLocationName(r.region || r.name);
      }
      if (r.coverImage) setCoverImage(r.coverImage);
    }
  };

  const handleInlineGpx = async (file: File) => {
    setError(null);
    try {
      const xml = await file.text();
      const parsed = parseGpxString(xml, file.name);
      const newRoute: GpxRoute = {
        id: `route-${Date.now()}`,
        name: parsed.name,
        region: locationName.trim() || 'Shared club route',
        description: parsed.description,
        difficulty: parsed.difficulty,
        uploadedBy: leader.trim() || walkerName,
        uploadedAt: new Date().toISOString(),
        sourceFileName: file.name,
        points: parsed.points,
        waypoints: parsed.waypoints,
        distanceKm: parsed.distanceKm,
        elevationGainM: parsed.elevationGainM,
        elevationLossM: parsed.elevationLossM,
        minElevationM: parsed.minElevationM,
        maxElevationM: parsed.maxElevationM,
        estimatedMinutes: parsed.estimatedMinutes,
        isLoop: parsed.isLoop,
        bounds: parsed.bounds,
        coverImage,
      };
      setInlineRoute(newRoute);
      setRouteId(newRoute.id);
      setDistanceKm(String(newRoute.distanceKm));
      setElevationGainM(String(newRoute.elevationGainM));
      setDifficulty(newRoute.difficulty);
      setCoordinates({ lat: newRoute.points[0].lat, lng: newRoute.points[0].lng });
      if (!locationName.trim()) setLocationName(newRoute.name);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to read GPX file.');
    }
  };

  const runGpxSearch = async (
    overrideQuery?: string,
    overrideCoords?: LatLngPoint,
    overrideRadius?: number,
    overrideGps?: LatLngPoint | null
  ) => {
    const targetCoords = overrideCoords ?? coordinates;
    const effectiveGps = overrideGps !== undefined ? overrideGps : userGpsLocation;
    const queryText = (overrideQuery !== undefined ? overrideQuery : gpxSearchQuery || locationName).trim();
    const radius = overrideRadius ?? gpxRadiusKm;
    const seq = ++searchSeqRef.current;

    setGpxSearching(true);
    setGpxSearchError(null);
    try {
      const data = await api.searchGpxRoutes(
        {
          lat: targetCoords.lat,
          lng: targetCoords.lng,
          gpsLat: effectiveGps?.lat,
          gpsLng: effectiveGps?.lng,
          q: queryText || undefined,
          radiusKm: radius,
        },
        authToken
      );
      if (!openRef.current || searchSeqRef.current !== seq) return;
      setGpxResults(data.results);
      setGpxSources(data.sources);
      setGpxSourceFilter('all');
    } catch (err) {
      if (!openRef.current || searchSeqRef.current !== seq) return;
      setGpxSearchError(err instanceof Error ? err.message : 'Unable to search GPX sources right now.');
    } finally {
      if (openRef.current && searchSeqRef.current === seq) {
        setGpxSearching(false);
      }
    }
  };

  const handleOpenGpxSearch = () => {
    const nextOpen = !gpxSearchOpen;
    setGpxSearchOpen(nextOpen);
    if (nextOpen) {
      const seedQuery = locationName.trim() || gpxSearchQuery.trim();
      setGpxSearchQuery(seedQuery);
      void runGpxSearch(seedQuery, coordinates, gpxRadiusKm, userGpsLocation);
    }
  };

  const handleImportSearchResult = async (item: ExternalGpxSearchResult) => {
    setGpxSearchError(null);
    setImportedNotice(null);

    if (item.importRef.provider === 'club') {
      const existing = routes.find((r) => r.id === item.importRef.id);
      if (existing) {
        handleSelectExistingRoute(existing.id);
        setImportedNotice(`Attached "${existing.name}" from Club Library.`);
        setGpxSearchOpen(false);
        return;
      }
    }

    setImportingResultId(item.id);
    try {
      const imported = await api.importExternalGpx(
        {
          importRef: item.importRef,
          regionHint: locationName.trim() || item.region || undefined,
          nameHint: item.name,
        },
        authToken
      );
      if (!openRef.current) return;
      const routeWithMeta: GpxRoute = {
        ...imported,
        uploadedBy: leader.trim() || imported.uploadedBy || walkerName,
        coverImage,
      };
      setInlineRoute(routeWithMeta);
      setRouteId(routeWithMeta.id);
      setDistanceKm(String(routeWithMeta.distanceKm));
      setElevationGainM(String(routeWithMeta.elevationGainM));
      setDifficulty(routeWithMeta.difficulty);
      if (routeWithMeta.points[0]) {
        setCoordinates({ lat: routeWithMeta.points[0].lat, lng: routeWithMeta.points[0].lng });
      }
      if (!locationName.trim()) {
        setLocationName(routeWithMeta.name);
      }
      setImportedNotice(
        `Attached "${routeWithMeta.name}" (${formatDistance(routeWithMeta.distanceKm, unit)}, +${formatElevation(routeWithMeta.elevationGainM, unit)} climb) from ${item.sourceLabel}.`
      );
      setGpxSearchOpen(false);
    } catch (err) {
      if (!openRef.current) return;
      setGpxSearchError(err instanceof Error ? err.message : 'Could not import that GPX route.');
    } finally {
      if (openRef.current) {
        setImportingResultId(null);
      }
    }
  };

  const handleLocateMe = () => {
    setLocateError(null);
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setLocateError('Location services are not supported in this browser.');
      return;
    }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        if (!openRef.current) return;
        const next: LatLngPoint = {
          lat: Number(pos.coords.latitude.toFixed(6)),
          lng: Number(pos.coords.longitude.toFixed(6)),
        };
        const accuracyM = Number.isFinite(pos.coords.accuracy) ? Math.round(pos.coords.accuracy) : null;
        pinResolveTokenRef.current += 1;
        setResolvingPinLocation(false);
        setCoordinates(next);
        setUserGpsLocation(next);
        setGpsStatus({ accuracyM });
        setFocusLocation({ ...next, nonce: Date.now() });
        const clearedCurrentLabel = locationName.trim().toLowerCase() === 'current location';
        setLocationName((prev) => (prev.trim().toLowerCase() === 'current location' ? '' : prev));
        setLocating(false);
        if (gpxSearchOpen) {
          const nextQuery = clearedCurrentLabel ? '' : (gpxSearchQuery || locationName).trim();
          if (clearedCurrentLabel) setGpxSearchQuery('');
          void runGpxSearch(nextQuery, next, gpxRadiusKm, next);
        }
      },
      (geoErr) => {
        if (!openRef.current) return;
        setLocating(false);
        if (geoErr.code === geoErr.PERMISSION_DENIED) {
          setLocateError('Location access was denied. Enable permission in your browser settings.');
        } else if (geoErr.code === geoErr.TIMEOUT) {
          setLocateError('Timed out finding your GPS location. Try again or click the map.');
        } else {
          setLocateError('Unable to determine your GPS location right now.');
        }
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 }
    );
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) {
      setError('Please give your walk a title.');
      return;
    }
    const resolvedLocationName =
      locationName.trim() ||
      (gpsStatus ? `GPS meeting point (${coordinates.lat.toFixed(4)}, ${coordinates.lng.toFixed(4)})` : '');
    if (!resolvedLocationName) {
      setError('Please add a meeting location or use Locate me.');
      return;
    }
    if (!leader.trim()) {
      setError('Please name the walk leader.');
      return;
    }

    const rawDist = Number(distanceKm.trim());
    const rawEle = Number(elevationGainM.trim());
    if (distanceKm.trim() === '' || !Number.isFinite(rawDist) || rawDist < 0) {
      setError('Please enter a valid non-negative distance.');
      return;
    }
    if (elevationGainM.trim() === '' || !Number.isFinite(rawEle) || rawEle < 0) {
      setError('Please enter a valid non-negative elevation gain.');
      return;
    }
    const estMinutes = Math.max(20, Math.round(((rawDist / 5 + rawEle / 600) * 60) / 5) * 5);

    const prevStatus: WalkStatus = editingWalk?.status === 'cancelled' ? 'cancelled' : 'scheduled';
    const statusChanged = Boolean(editingWalk && prevStatus !== status);
    const cleanedEditNote = editUpdateNote.trim();
    const effectiveStatusNote =
      statusNote.trim() || (statusChanged && cleanedEditNote ? cleanedEditNote : '');

    const savedWalk: Walk = {
      id: editingWalk ? editingWalk.id : `walk-${Date.now()}`,
      title: title.trim(),
      date,
      time,
      leader: leader.trim(),
      locationName: resolvedLocationName,
      meetingPoint: meetingPoint.trim(),
      coordinates,
      difficulty,
      distanceKm: rawDist,
      elevationGainM: rawEle,
      estimatedMinutes: estMinutes,
      description: description.trim(),
      routeId: routeId || undefined,
      interestedMembers: editingWalk ? editingWalk.interestedMembers : [leader.trim()],
      coverImage,
      createdBy: editingWalk ? editingWalk.createdBy : walkerName,
      ...(editingWalk?.createdById ? { createdById: editingWalk.createdById } : {}),
      createdAt: editingWalk ? editingWalk.createdAt : new Date().toISOString(),
      status,
      ...(effectiveStatusNote ? { statusNote: effectiveStatusNote } : {}),
      ...(editingWalk?.statusUpdatedAt ? { statusUpdatedAt: editingWalk.statusUpdatedAt } : {}),
    };

    onSaveWalk(
      savedWalk,
      inlineRoute ?? undefined,
      editingWalk
        ? { notifyInterested, note: cleanedEditNote }
        : undefined
    );
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-[1100] flex items-center justify-center bg-[#121915]/50 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="organise-walk-title"
      onMouseDown={(e) => {
        pointerDownOnBackdropRef.current = e.target === e.currentTarget;
      }}
      onClick={(e) => {
        const shouldClose = pointerDownOnBackdropRef.current && e.target === e.currentTarget;
        pointerDownOnBackdropRef.current = false;
        if (shouldClose) onClose();
      }}
    >
      <div className="flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-[#DCE1DA] bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-[#EAECE7] px-6 py-4">
          <div>
            <h2 id="organise-walk-title" className="text-xl font-semibold text-[#17201B]">
              {editingWalk ? 'Edit walk' : 'Organise a walk'}
            </h2>
            <p className="mt-0.5 text-xs text-[#64736A]">
              Add the date, time, leader, location, and an optional GPX route.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="flex h-9 w-9 items-center justify-center rounded-lg text-[#526058] transition-colors hover:bg-[#F3F5F1] hover:text-[#17201B]"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="overflow-y-auto px-6 py-5">
          <div className="grid gap-6 lg:grid-cols-12">
            <div className="space-y-4 lg:col-span-6">
              <div>
                <label htmlFor="walk-title" className="mb-1 block text-xs font-medium text-[#3B4941]">
                  Walk title
                </label>
                <input
                  id="walk-title"
                  type="text"
                  required
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="e.g. Sunday Ridge & Tarn Circuit"
                  className="w-full rounded-lg border border-[#D4DAD2] bg-white px-3 py-2.5 text-sm text-[#17201B] placeholder:text-[#86938B] focus:border-[#1F5A3F] focus:outline-none focus:ring-2 focus:ring-[#1F5A3F]/15"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="walk-date" className="mb-1 block text-xs font-medium text-[#3B4941]">
                    Date
                  </label>
                  <input
                    id="walk-date"
                    type="date"
                    required
                    value={date}
                    onChange={(e) => setDate(e.target.value)}
                    className="w-full rounded-lg border border-[#D4DAD2] bg-white px-3 py-2 text-sm text-[#17201B] focus:border-[#1F5A3F] focus:outline-none focus:ring-2 focus:ring-[#1F5A3F]/15"
                  />
                </div>
                <div>
                  <label htmlFor="walk-time" className="mb-1 block text-xs font-medium text-[#3B4941]">
                    Start time
                  </label>
                  <input
                    id="walk-time"
                    type="time"
                    required
                    value={time}
                    onChange={(e) => setTime(e.target.value)}
                    className="w-full rounded-lg border border-[#D4DAD2] bg-white px-3 py-2 text-sm text-[#17201B] focus:border-[#1F5A3F] focus:outline-none focus:ring-2 focus:ring-[#1F5A3F]/15"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="walk-leader" className="mb-1 block text-xs font-medium text-[#3B4941]">
                    Walk leader
                  </label>
                  <input
                    id="walk-leader"
                    type="text"
                    required
                    value={leader}
                    onChange={(e) => setLeader(e.target.value)}
                    className="w-full rounded-lg border border-[#D4DAD2] bg-white px-3 py-2 text-sm text-[#17201B] focus:border-[#1F5A3F] focus:outline-none focus:ring-2 focus:ring-[#1F5A3F]/15"
                  />
                </div>
                <div>
                  <label htmlFor="walk-difficulty" className="mb-1 block text-xs font-medium text-[#3B4941]">
                    Difficulty
                  </label>
                  <select
                    id="walk-difficulty"
                    value={difficulty}
                    onChange={(e) => setDifficulty(e.target.value as Difficulty)}
                    className="w-full rounded-lg border border-[#D4DAD2] bg-white px-3 py-2 text-sm text-[#17201B] focus:border-[#1F5A3F] focus:outline-none focus:ring-2 focus:ring-[#1F5A3F]/15"
                  >
                    <option value="Easy">Easy</option>
                    <option value="Moderate">Moderate</option>
                    <option value="Strenuous">Strenuous</option>
                  </select>
                </div>
              </div>

              <div>
                <div className="mb-1 flex items-center justify-between gap-2">
                  <label htmlFor="walk-location-input" className="text-xs font-medium text-[#3B4941]">
                    Location
                  </label>
                  <button
                    type="button"
                    onClick={handleLocateMe}
                    disabled={locating}
                    className="inline-flex items-center gap-1 text-xs font-medium text-[#1F5A3F] transition-colors hover:underline disabled:opacity-60 whitespace-nowrap shrink-0"
                  >
                    {locating ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Crosshair className="h-3.5 w-3.5" />
                    )}
                    <span>{locating ? 'Locating…' : 'Locate me'}</span>
                  </button>
                </div>
                <PlaceAutocompleteInput
                  id="walk-location-input"
                  value={locationName}
                  onChange={(val) => {
                    pinResolveTokenRef.current += 1;
                    setResolvingPinLocation(false);
                    setLocationName(val);
                  }}
                  authToken={authToken}
                  biasLocation={userGpsLocation ?? coordinates}
                  placeholder={
                    gpsStatus
                      ? 'Optional: search nearby spot or enter a name'
                      : 'Search trailhead, car park, or town'
                  }
                  onSelectPlace={(place) => {
                    pinResolveTokenRef.current += 1;
                    setResolvingPinLocation(false);
                    setLocateError(null);
                    setGpsStatus(null);
                    setLocationName(place.name);
                    setCoordinates(place.coordinates);
                    setFocusLocation({ ...place.coordinates, nonce: Date.now() });
                    if (!meetingPoint.trim()) {
                      setMeetingPoint(place.address);
                    }
                    if (gpxSearchOpen) {
                      setGpxSearchQuery(place.name);
                      void runGpxSearch(place.name, place.coordinates, gpxRadiusKm);
                    }
                  }}
                />
                <p className="mt-1 font-mono text-[11px] tabular-nums text-[#64736A]">
                  Pin: {formatCoordinates(coordinates.lat, coordinates.lng)}
                  {resolvingPinLocation && (
                    <span className="ml-2 font-sans text-[#1F5A3F]">Updating location…</span>
                  )}
                </p>
                {gpsStatus && (
                  <p className="mt-1 text-xs text-[#1F5A3F]">
                    GPS pin set
                    {gpsStatus.accuracyM !== null ? ` (±${gpsStatus.accuracyM} m)` : ''} — searches above are biased near you.
                  </p>
                )}
                {locateError && (
                  <p role="alert" className="mt-1 text-xs text-[#A63A2B]">
                    {locateError}
                  </p>
                )}
              </div>

              <div>
                <label htmlFor="walk-meeting" className="mb-1 block text-xs font-medium text-[#3B4941]">
                  Meeting point notes
                </label>
                <input
                  id="walk-meeting"
                  type="text"
                  value={meetingPoint}
                  onChange={(e) => setMeetingPoint(e.target.value)}
                  placeholder="e.g. Beside the noticeboard by the main gate"
                  className="w-full rounded-lg border border-[#D4DAD2] bg-white px-3 py-2 text-sm text-[#17201B] placeholder:text-[#86938B] focus:border-[#1F5A3F] focus:outline-none focus:ring-2 focus:ring-[#1F5A3F]/15"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="walk-dist" className="mb-1 block text-xs font-medium text-[#3B4941]">
                    Distance (km)
                  </label>
                  <input
                    id="walk-dist"
                    type="number"
                    step="any"
                    min="0"
                    inputMode="decimal"
                    value={distanceKm}
                    onChange={(e) => setDistanceKm(e.target.value)}
                    className="w-full rounded-lg border border-[#D4DAD2] bg-white px-3 py-2 font-mono text-sm tabular-nums text-[#17201B] focus:border-[#1F5A3F] focus:outline-none focus:ring-2 focus:ring-[#1F5A3F]/15"
                  />
                </div>
                <div>
                  <label htmlFor="walk-ele" className="mb-1 block text-xs font-medium text-[#3B4941]">
                    Elevation gain (m)
                  </label>
                  <input
                    id="walk-ele"
                    type="number"
                    step="any"
                    min="0"
                    inputMode="decimal"
                    value={elevationGainM}
                    onChange={(e) => setElevationGainM(e.target.value)}
                    className="w-full rounded-lg border border-[#D4DAD2] bg-white px-3 py-2 font-mono text-sm tabular-nums text-[#17201B] focus:border-[#1F5A3F] focus:outline-none focus:ring-2 focus:ring-[#1F5A3F]/15"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="walk-desc" className="mb-1 block text-xs font-medium text-[#3B4941]">
                  Walk description
                </label>
                <textarea
                  id="walk-desc"
                  rows={3}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Pace, kit advice, lunch stop, or dog policy…"
                  className="w-full rounded-lg border border-[#D4DAD2] bg-white px-3 py-2 text-sm text-[#17201B] placeholder:text-[#86938B] focus:border-[#1F5A3F] focus:outline-none focus:ring-2 focus:ring-[#1F5A3F]/15"
                />
              </div>

              {editingWalk && (
                <div className="space-y-3 rounded-xl border border-[#DCE1DA] bg-[#F8FAF7] p-4">
                  <div className="grid grid-cols-2 gap-3 items-end">
                    <div>
                      <label htmlFor="walk-status" className="mb-1 block text-xs font-medium text-[#3B4941]">
                        Walk status
                      </label>
                      <select
                        id="walk-status"
                        value={status}
                        onChange={(e) => {
                          const next = e.target.value as WalkStatus;
                          setStatus(next);
                          const prev: WalkStatus = editingWalk.status === 'cancelled' ? 'cancelled' : 'scheduled';
                          if (next !== prev && editingWalk.interestedMembers.length > 0) {
                            setNotifyInterested(true);
                          }
                        }}
                        className="w-full rounded-lg border border-[#D4DAD2] bg-white px-3 py-2 text-sm font-medium text-[#17201B] focus:border-[#1F5A3F] focus:outline-none focus:ring-2 focus:ring-[#1F5A3F]/15"
                      >
                        <option value="scheduled">Scheduled</option>
                        <option value="cancelled">Cancelled</option>
                      </select>
                    </div>
                    <p className="pb-2 text-xs text-[#64736A] tabular-nums">
                      {editingWalk.interestedMembers.length} interested walker
                      {editingWalk.interestedMembers.length === 1 ? '' : 's'}
                    </p>
                  </div>

                  {(status === 'cancelled' ||
                    Boolean(editingWalk.statusNote) ||
                    status !== (editingWalk.status === 'cancelled' ? 'cancelled' : 'scheduled')) && (
                    <div>
                      <label htmlFor="walk-status-note" className="mb-1 block text-xs font-medium text-[#3B4941]">
                        Status banner note (optional)
                      </label>
                      <input
                        id="walk-status-note"
                        type="text"
                        value={statusNote}
                        onChange={(e) => setStatusNote(e.target.value)}
                        placeholder="Shown at the top of the walk page"
                        className="w-full rounded-lg border border-[#D4DAD2] bg-white px-3 py-2 text-sm text-[#17201B] placeholder:text-[#86938B] focus:border-[#1F5A3F] focus:outline-none focus:ring-2 focus:ring-[#1F5A3F]/15"
                      />
                    </div>
                  )}

                  <div className="border-t border-[#E4E8E2] pt-3 space-y-2.5">
                    <div>
                      <label htmlFor="walk-edit-note" className="mb-1 block text-xs font-medium text-[#3B4941]">
                        Edit note for change log &amp; email (optional)
                      </label>
                      <input
                        id="walk-edit-note"
                        type="text"
                        maxLength={400}
                        value={editUpdateNote}
                        onChange={(e) => setEditUpdateNote(e.target.value)}
                        placeholder="e.g. Moved start time to 10:00 or updated car park pin"
                        className="w-full rounded-lg border border-[#D4DAD2] bg-white px-3 py-2 text-sm text-[#17201B] placeholder:text-[#86938B] focus:border-[#1F5A3F] focus:outline-none focus:ring-2 focus:ring-[#1F5A3F]/15"
                      />
                    </div>

                    <label className="flex items-start gap-2 text-xs text-[#3B4941] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={notifyInterested}
                        onChange={(e) => setNotifyInterested(e.target.checked)}
                        className="mt-0.5 rounded border-[#CBD3C9] text-[#1F5A3F] focus:ring-[#1F5A3F]"
                      />
                      <span>
                        Email interested walkers about these changes ({editingWalk.interestedMembers.length})
                      </span>
                    </label>
                  </div>
                </div>
              )}
            </div>

            <div className="space-y-4 lg:col-span-6">
              <div>
                <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                  <label htmlFor="walk-route" className="text-xs font-medium text-[#3B4941]">
                    Attach GPX route (optional)
                  </label>
                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      onClick={handleOpenGpxSearch}
                      className="inline-flex items-center gap-1 text-xs font-medium text-[#1F5A3F] hover:underline whitespace-nowrap shrink-0"
                    >
                      <Search className="h-3.5 w-3.5" />
                      <span>{gpxSearchOpen ? 'Hide GPX search' : 'Search free GPX'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => gpxInputRef.current?.click()}
                      className="inline-flex items-center gap-1 text-xs font-medium text-[#1F5A3F] hover:underline whitespace-nowrap shrink-0"
                    >
                      <Upload className="h-3.5 w-3.5" />
                      <span>Upload new .gpx</span>
                    </button>
                  </div>
                  <input
                    ref={gpxInputRef}
                    type="file"
                    accept=".gpx,application/gpx+xml,application/xml,text/xml"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) void handleInlineGpx(f);
                      e.target.value = '';
                    }}
                  />
                </div>
                <select
                  id="walk-route"
                  value={inlineRoute ? inlineRoute.id : routeId}
                  onChange={(e) => {
                    setImportedNotice(null);
                    handleSelectExistingRoute(e.target.value);
                  }}
                  className="w-full rounded-lg border border-[#D4DAD2] bg-white px-3 py-2 text-sm text-[#17201B] focus:border-[#1F5A3F] focus:outline-none focus:ring-2 focus:ring-[#1F5A3F]/15"
                >
                  <option value="">No GPX route attached</option>
                  {inlineRoute && (
                    <option value={inlineRoute.id}>
                      Attached: {inlineRoute.name} ({formatDistance(inlineRoute.distanceKm, unit)})
                    </option>
                  )}
                  {routes.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name} ({formatDistance(r.distanceKm, unit)})
                    </option>
                  ))}
                </select>
                {importedNotice && (
                  <p className="mt-1.5 text-xs text-[#1F5A3F]">{importedNotice}</p>
                )}
                {editingWalk && onAddGpxWaypointsFromStart && (
                  <button
                    type="button"
                    onClick={() => {
                      onAddGpxWaypointsFromStart({
                        lat: coordinates.lat,
                        lng: coordinates.lng,
                        name: title.trim() || editingWalk.title,
                        region: locationName.trim() || editingWalk.locationName,
                        description: description.trim(),
                      });
                    }}
                    className="mt-2 inline-flex items-center gap-1.5 text-xs font-medium text-[#1F5A3F] hover:underline"
                  >
                    <Route className="h-3.5 w-3.5 shrink-0" />
                    <span>Add GPX waypoints using the start point</span>
                  </button>
                )}
              </div>

              {gpxSearchOpen && (() => {
                const isPinAtGps =
                  userGpsLocation !== null &&
                  Math.abs(coordinates.lat - userGpsLocation.lat) < 0.0005 &&
                  Math.abs(coordinates.lng - userGpsLocation.lng) < 0.0005;

                return (
                <div className="rounded-xl border border-[#DCE1DA] bg-[#F8FAF7] p-3.5 space-y-3">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-semibold text-[#17201B]">
                        Search free GPX routes near {isPinAtGps ? 'your GPS location' : 'current pin'}
                      </p>
                      <p className="mt-0.5 font-mono text-[11px] tabular-nums text-[#526058]">
                        Within {formatDistance(gpxRadiusKm, unit)} of {formatCoordinates(coordinates.lat, coordinates.lng)}
                      </p>
                      <p className="mt-0.5 text-[11px] text-[#64736A]">
                        {userGpsLocation ? (
                          <>
                            <span className="font-medium text-[#1F5A3F]">
                              GPS ready{gpsStatus?.accuracyM !== null && gpsStatus?.accuracyM !== undefined ? ` (±${gpsStatus.accuracyM} m)` : ''}
                            </span>
                            {!isPinAtGps && (
                              <>
                                {' · '}
                                <button
                                  type="button"
                                  onClick={() => {
                                    setCoordinates(userGpsLocation);
                                    setFocusLocation({ ...userGpsLocation, nonce: Date.now() });
                                    void runGpxSearch(gpxSearchQuery, userGpsLocation, gpxRadiusKm, userGpsLocation);
                                  }}
                                  className="font-medium text-[#1F5A3F] hover:underline"
                                >
                                  Snap pin to GPS
                                </button>
                              </>
                            )}
                          </>
                        ) : (
                          <>
                            <span>No GPS fix yet · </span>
                            <button
                              type="button"
                              onClick={handleLocateMe}
                              disabled={locating}
                              className="inline-flex items-center gap-1 font-medium text-[#1F5A3F] hover:underline disabled:opacity-60"
                            >
                              <Crosshair className="h-3 w-3" />
                              <span>{locating ? 'Locating…' : 'Use my GPS'}</span>
                            </button>
                          </>
                        )}
                      </p>
                    </div>
                    <select
                      aria-label="GPX search radius"
                      value={gpxRadiusKm}
                      onChange={(e) => {
                        const nextR = Number(e.target.value);
                        setGpxRadiusKm(nextR);
                        void runGpxSearch(gpxSearchQuery, coordinates, nextR);
                      }}
                      className="rounded-md border border-[#D4DAD2] bg-white px-2 py-1 text-xs text-[#17201B] focus:border-[#1F5A3F] focus:outline-none"
                    >
                      <option value={5}>Within 5 km</option>
                      <option value={10}>Within 10 km</option>
                      <option value={15}>Within 15 km</option>
                      <option value={30}>Within 30 km</option>
                    </select>
                  </div>

                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={gpxSearchQuery}
                      onChange={(e) => setGpxSearchQuery(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          void runGpxSearch();
                        }
                      }}
                      placeholder={locationName.trim() || 'Optional trail or place keyword'}
                      className="min-w-0 flex-1 rounded-lg border border-[#D4DAD2] bg-white px-3 py-1.5 text-xs text-[#17201B] placeholder:text-[#86938B] focus:border-[#1F5A3F] focus:outline-none focus:ring-2 focus:ring-[#1F5A3F]/15"
                    />
                    <button
                      type="button"
                      onClick={() => void runGpxSearch()}
                      disabled={gpxSearching}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[#1F5A3F] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#174631] disabled:opacity-60 whitespace-nowrap shrink-0"
                    >
                      {gpxSearching ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Search className="h-3.5 w-3.5" />
                      )}
                      <span>{gpxSearching ? 'Searching…' : 'Search'}</span>
                    </button>
                  </div>

                  {gpxSources.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setGpxSourceFilter('all')}
                        className={`rounded-md px-2 py-1 text-[11px] font-medium transition-colors ${
                          gpxSourceFilter === 'all'
                            ? 'bg-[#1F5A3F] text-white'
                            : 'border border-[#D4DAD2] bg-white text-[#3B4941] hover:bg-[#F3F5F1]'
                        }`}
                      >
                        All ({gpxResults.length})
                      </button>
                      {gpxSources.map((s) => (
                        <button
                          key={s.source}
                          type="button"
                          disabled={s.count === 0}
                          onClick={() => setGpxSourceFilter(s.source)}
                          className={`rounded-md px-2 py-1 text-[11px] font-medium transition-colors disabled:opacity-50 ${
                            gpxSourceFilter === s.source
                              ? 'bg-[#1F5A3F] text-white'
                              : 'border border-[#D4DAD2] bg-white text-[#3B4941] hover:bg-[#F3F5F1]'
                          }`}
                          title={
                            s.status === 'unavailable'
                              ? `${s.label} temporarily unavailable`
                              : `${s.label}: ${s.count} route${s.count === 1 ? '' : 's'}`
                          }
                        >
                          {s.label} ({s.count})
                        </button>
                      ))}
                    </div>
                  )}

                  {gpxSearchError && (
                    <p role="alert" className="text-xs text-[#A63A2B]">
                      {gpxSearchError}
                    </p>
                  )}

                  {gpxSearching && gpxResults.length === 0 ? (
                    <div className="flex items-center justify-center gap-2 py-6 text-xs text-[#526058]">
                      <Loader2 className="h-4 w-4 animate-spin text-[#1F5A3F]" />
                      <span>Querying trail databases near {formatCoordinates(coordinates.lat, coordinates.lng)}…</span>
                    </div>
                  ) : (() => {
                    const visible =
                      gpxSourceFilter === 'all'
                        ? gpxResults
                        : gpxResults.filter((item) => item.source === gpxSourceFilter);
                    if (visible.length === 0) {
                      return (
                        <p className="py-4 text-center text-xs text-[#64736A]">
                          No trails found within {formatDistance(gpxRadiusKm, unit)} of this pin. Try widening the radius to 30 km, clearing the text filter, or moving the map pin.
                        </p>
                      );
                    }
                    return (
                      <div className="max-h-60 space-y-2 overflow-y-auto pr-1">
                        {visible.map((item) => {
                          const isImporting = importingResultId === item.id;
                          const hasSafeExternalUrl =
                            typeof item.externalUrl === 'string' && item.externalUrl.startsWith('https://');
                          return (
                            <div
                              key={item.id}
                              className="flex items-start justify-between gap-3 rounded-lg border border-[#DCE1DA] bg-white p-2.5"
                            >
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5">
                                  <p className="truncate text-xs font-semibold text-[#17201B]">
                                    {item.name}
                                  </p>
                                  {hasSafeExternalUrl && (
                                    <a
                                      href={item.externalUrl}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      aria-label={`Open ${item.name} on ${item.sourceLabel}`}
                                      className="shrink-0 text-[#64736A] hover:text-[#1F5A3F]"
                                    >
                                      <ExternalLink className="h-3 w-3" />
                                    </a>
                                  )}
                                </div>
                                <div className="mt-1 flex flex-wrap items-center gap-1.5">
                                  {item.distanceFromPinKm !== null && (
                                    <span className="rounded border border-[#CFE0D5] bg-[#EDF5F0] px-1.5 py-0.5 font-mono text-[11px] font-medium tabular-nums text-[#1F5A3F]">
                                      {formatDistance(item.distanceFromPinKm, unit)} {isPinAtGps ? 'from your GPS' : 'from pin'}
                                    </span>
                                  )}
                                  {item.distanceFromGpsKm !== null && item.distanceFromGpsKm !== undefined && !isPinAtGps && (
                                    <span className="rounded border border-[#DCE1DA] bg-[#F8FAF7] px-1.5 py-0.5 font-mono text-[11px] tabular-nums text-[#3B4941]">
                                      {formatDistance(item.distanceFromGpsKm, unit)} from GPS
                                    </span>
                                  )}
                                  <span className="truncate text-[11px] text-[#526058]">
                                    <span className="font-medium text-[#1F5A3F]">{item.sourceLabel}</span>
                                    {item.region ? ` · ${item.region}` : ''}
                                  </span>
                                </div>
                                <p className="mt-1 font-mono text-[11px] tabular-nums text-[#3B4941]">
                                  {item.distanceKm !== null
                                    ? `${formatDistance(item.distanceKm, unit)} route`
                                    : 'Length computed on import'}
                                  {item.elevationGainM !== null
                                    ? ` · +${formatElevation(item.elevationGainM, unit)}`
                                    : ''}
                                  {typeof item.isLoop === 'boolean'
                                    ? ` · ${item.isLoop ? 'Loop' : 'Linear'}`
                                    : ''}
                                </p>
                              </div>
                              <button
                                type="button"
                                disabled={importingResultId !== null}
                                onClick={() => void handleImportSearchResult(item)}
                                className="inline-flex items-center gap-1 rounded-lg border border-[#1F5A3F] bg-[#EDF5F0] px-2.5 py-1.5 text-xs font-medium text-[#1F5A3F] transition-colors hover:bg-[#1F5A3F] hover:text-white disabled:opacity-50 whitespace-nowrap shrink-0"
                              >
                                {isImporting && <Loader2 className="h-3 w-3 animate-spin" />}
                                <span>{isImporting ? 'Importing…' : 'Use GPX'}</span>
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    );
                  })()}
                </div>
                );
              })()}

              <RouteMap
                activeRoute={activeRouteObj}
                pickable
                pickedLocation={coordinates}
                onPickLocation={(coords) => {
                  const seq = ++pinResolveTokenRef.current;
                  lastPickSeqRef.current = seq;
                  setLocateError(null);
                  setGpsStatus(null);
                  setCoordinates(coords);
                  setResolvingPinLocation(true);
                  if (gpxSearchOpen) {
                    void runGpxSearch(gpxSearchQuery, coords, gpxRadiusKm);
                  }
                }}
                onResolvedPickLocation={(place) => {
                  if (!openRef.current) return;
                  if (lastPickSeqRef.current !== pinResolveTokenRef.current) {
                    return;
                  }
                  setResolvingPinLocation(false);
                  if (place.name) {
                    setLocationName(place.name);
                  }
                }}
                authToken={authToken}
                focusLocation={focusLocation}
                heightClassName="h-[260px]"
                unit={unit}
                defaultCenter={coordinates}
                defaultZoom={11}
                compactControls
              />

              <div>
                <span className="mb-1.5 block text-xs font-medium text-[#3B4941]">Cover photograph</span>
                <div className="grid grid-cols-4 gap-2">
                  {COVER_IMAGE_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setCoverImage(opt.src)}
                      className={`relative overflow-hidden rounded-lg border-2 transition-all ${
                        coverImage === opt.src ? 'border-[#1F5A3F]' : 'border-transparent opacity-75 hover:opacity-100'
                      }`}
                      title={opt.label}
                    >
                      <img
                        src={resolveAssetUrl(opt.src)}
                        alt={opt.label}
                        referrerPolicy="no-referrer"
                        className="h-14 w-full object-cover"
                      />
                      {coverImage === opt.src && (
                        <span className="absolute right-1 bottom-1 flex h-4 w-4 items-center justify-center rounded-full bg-[#1F5A3F] text-white">
                          <Check className="h-2.5 w-2.5" strokeWidth={3} />
                        </span>
                      )}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>

          {error && (
            <p role="alert" className="mt-4 text-sm text-[#A63A2B]">
              {error}
            </p>
          )}

          <div className="mt-6 flex items-center justify-end gap-2 border-t border-[#EAECE7] pt-4">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg px-4 py-2 text-sm font-medium text-[#526058] hover:text-[#17201B]"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-lg bg-[#1F5A3F] px-5 py-2.5 text-sm font-medium text-white transition-colors hover:bg-[#174631] whitespace-nowrap shrink-0"
            >
              {editingWalk ? 'Save changes' : 'Publish walk'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

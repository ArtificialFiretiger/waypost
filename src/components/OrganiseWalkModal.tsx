import { useEffect, useRef, useState } from 'react';
import { Check, Upload, X } from 'lucide-react';
import { COVER_IMAGE_OPTIONS, COVER_IMAGES } from '../data/seed';
import type { Difficulty, GpxRoute, LatLngPoint, Walk } from '../types';
import { formatCoordinates, formatDistance, parseGpxString } from '../utils/gpx';
import { PlaceAutocompleteInput } from './PlaceAutocompleteInput';
import { resolveAssetUrl } from './FallbackImage';
import { RouteMap } from './RouteMap';

interface OrganiseWalkModalProps {
  open: boolean;
  onClose: () => void;
  walkerName: string;
  routes: GpxRoute[];
  editingWalk?: Walk | null;
  preselectedRouteId?: string | null;
  unit: 'km' | 'mi';
  apiAvailable: boolean;
  onSaveWalk: (walk: Walk, newlyUploadedRoute?: GpxRoute) => void;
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
  routes,
  editingWalk,
  preselectedRouteId,
  unit,
  apiAvailable,
  onSaveWalk,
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
  const [inlineRoute, setInlineRoute] = useState<GpxRoute | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setInlineRoute(null);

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
      return;
    }

    setTitle('');
    setDate(defaultDatePlusDays(7));
    setTime('09:30');
    setLeader(walkerName);
    setMeetingPoint('');
    setDescription('');

    const matchedRoute = preselectedRouteId ? routes.find((r) => r.id === preselectedRouteId) : null;
    if (matchedRoute) {
      setRouteId(matchedRoute.id);
      setLocationName(matchedRoute.name);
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

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) {
      setError('Please give your walk a title.');
      return;
    }
    if (!locationName.trim()) {
      setError('Please add a meeting location.');
      return;
    }
    if (!leader.trim()) {
      setError('Please name the walk leader.');
      return;
    }

    const parsedDist = Math.max(0.5, Number.parseFloat(distanceKm) || 5);
    const parsedEle = Math.max(0, Number.parseFloat(elevationGainM) || 0);
    const estMinutes = Math.max(20, Math.round(((parsedDist / 5 + parsedEle / 600) * 60) / 5) * 5);

    const savedWalk: Walk = {
      id: editingWalk ? editingWalk.id : `walk-${Date.now()}`,
      title: title.trim(),
      date,
      time,
      leader: leader.trim(),
      locationName: locationName.trim(),
      meetingPoint: meetingPoint.trim(),
      coordinates,
      difficulty,
      distanceKm: Math.round(parsedDist * 100) / 100,
      elevationGainM: Math.round(parsedEle),
      estimatedMinutes: estMinutes,
      description: description.trim(),
      routeId: routeId || undefined,
      interestedMembers: editingWalk ? editingWalk.interestedMembers : [leader.trim()],
      coverImage,
      createdBy: editingWalk ? editingWalk.createdBy : walkerName,
      createdAt: editingWalk ? editingWalk.createdAt : new Date().toISOString(),
    };

    onSaveWalk(savedWalk, inlineRoute ?? undefined);
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#121915]/50 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="organise-walk-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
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
                <label htmlFor="walk-location-input" className="mb-1 block text-xs font-medium text-[#3B4941]">
                  Location
                </label>
                <PlaceAutocompleteInput
                  id="walk-location-input"
                  value={locationName}
                  onChange={setLocationName}
                  apiAvailable={apiAvailable}
                  onSelectPlace={(place) => {
                    setLocationName(place.name);
                    setCoordinates(place.coordinates);
                    if (!meetingPoint.trim()) {
                      setMeetingPoint(place.address);
                    }
                  }}
                />
                <p className="mt-1 font-mono text-[11px] tabular-nums text-[#64736A]">
                  Pin: {formatCoordinates(coordinates.lat, coordinates.lng)}
                </p>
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
                    step="0.1"
                    min="0.5"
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
                    step="10"
                    min="0"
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
            </div>

            <div className="space-y-4 lg:col-span-6">
              <div>
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <label htmlFor="walk-route" className="text-xs font-medium text-[#3B4941]">
                    Attach GPX route (optional)
                  </label>
                  <button
                    type="button"
                    onClick={() => gpxInputRef.current?.click()}
                    className="inline-flex items-center gap-1 text-xs font-medium text-[#1F5A3F] hover:underline whitespace-nowrap shrink-0"
                  >
                    <Upload className="h-3.5 w-3.5" />
                    <span>Upload new .gpx</span>
                  </button>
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
                  onChange={(e) => handleSelectExistingRoute(e.target.value)}
                  className="w-full rounded-lg border border-[#D4DAD2] bg-white px-3 py-2 text-sm text-[#17201B] focus:border-[#1F5A3F] focus:outline-none focus:ring-2 focus:ring-[#1F5A3F]/15"
                >
                  <option value="">No GPX route attached</option>
                  {inlineRoute && (
                    <option value={inlineRoute.id}>
                      New upload: {inlineRoute.name} ({formatDistance(inlineRoute.distanceKm, unit)})
                    </option>
                  )}
                  {routes.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name} ({formatDistance(r.distanceKm, unit)})
                    </option>
                  ))}
                </select>
              </div>

              <RouteMap
                activeRoute={activeRouteObj}
                pickable
                pickedLocation={coordinates}
                onPickLocation={setCoordinates}
                heightClassName="h-[260px]"
                unit={unit}
                apiAvailable={apiAvailable}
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

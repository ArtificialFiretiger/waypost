import { useCallback, useEffect, useMemo, useState } from 'react';
import { APIProvider } from '@vis.gl/react-google-maps';
import { Calendar, Check, MapPin, Plus, Route, Upload, Users } from 'lucide-react';
import { COVER_IMAGES } from './data/seed';
import { AdminView } from './components/AdminView';
import { FallbackImage } from './components/FallbackImage';
import { MapAtlasView } from './components/MapAtlasView';
import { MyWalksView } from './components/MyWalksView';
import { OrganiseWalkModal } from './components/OrganiseWalkModal';
import { RoutesView } from './components/RoutesView';
import { WalkDetailModal } from './components/WalkDetailModal';
import type { ClubData, Difficulty, GpxRoute, MemberPublic, NavTab, Walk } from './types';
import { api } from './utils/api';
import { formatDistance, formatDuration, formatElevation, formatWalkDate } from './utils/gpx';

const MAPS_API_KEY = (import.meta.env.VITE_GOOGLE_MAPS_API_KEY as string | undefined)?.trim() ?? '';
const PREFS_KEY = 'waypost-ui-prefs-v1';

function loadUiPrefs(): { walkerName: string; unitSystem: 'km' | 'mi' } {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return { walkerName: 'Mike Griffin', unitSystem: 'km' };
    const parsed = JSON.parse(raw) as { walkerName?: string; unitSystem?: string };
    return {
      walkerName: parsed.walkerName?.trim() || 'Mike Griffin',
      unitSystem: parsed.unitSystem === 'mi' ? 'mi' : 'km',
    };
  } catch {
    return { walkerName: 'Mike Griffin', unitSystem: 'km' };
  }
}

export default function App() {
  const initialPrefs = useMemo(() => loadUiPrefs(), []);

  const [walks, setWalks] = useState<Walk[]>([]);
  const [routes, setRoutes] = useState<GpxRoute[]>([]);
  const [members, setMembers] = useState<MemberPublic[]>([]);
  const [loading, setLoading] = useState(true);
  const [serverError, setServerError] = useState<string | null>(null);

  const [walkerName, setWalkerName] = useState(initialPrefs.walkerName);
  const [unitSystem, setUnitSystem] = useState<'km' | 'mi'>(initialPrefs.unitSystem);

  // Admin session token held strictly in React memory (never persisted to localStorage)
  const [adminToken, setAdminToken] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<NavTab>('walks');
  const [openUploadOnRoutes, setOpenUploadOnRoutes] = useState(false);

  const [quotaExceeded, setQuotaExceeded] = useState(false);

  // Filters on Walks home view
  const [searchQuery, setSearchQuery] = useState('');
  const [difficultyFilter, setDifficultyFilter] = useState<'All' | Difficulty>('All');
  const [sortBy, setSortBy] = useState<'soonest' | 'popular' | 'distance'>('soonest');

  // Inline walker name quick edit
  const [editingName, setEditingName] = useState(false);
  const [draftName, setDraftName] = useState(initialPrefs.walkerName);

  // Modals
  const [organiseOpen, setOrganiseOpen] = useState(false);
  const [editingWalk, setEditingWalk] = useState<Walk | null>(null);
  const [preselectedRouteId, setPreselectedRouteId] = useState<string | null>(null);
  const [detailWalkId, setDetailWalkId] = useState<string | null>(null);

  useEffect(() => {
    const handleQuota = () => setQuotaExceeded(true);
    window.addEventListener('gmp-quota-exceeded', handleQuota);
    return () => window.removeEventListener('gmp-quota-exceeded', handleQuota);
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify({ walkerName, unitSystem }));
    } catch {
      // Ignore storage failures
    }
  }, [walkerName, unitSystem]);

  const fetchBootstrap = useCallback(async () => {
    setLoading(true);
    setServerError(null);
    try {
      const data = await api.bootstrap();
      setWalks(data.walks);
      setRoutes(data.routes);
      setMembers(data.members);
    } catch (err) {
      setServerError(
        err instanceof Error ? err.message : 'Unable to reach the server JSON storage.'
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchBootstrap();
  }, [fetchBootstrap]);

  const apiAvailable = Boolean(MAPS_API_KEY) && !quotaExceeded;

  const updateWalkerName = useCallback((nextName: string) => {
    const cleaned = nextName.trim();
    if (!cleaned) return;
    setWalkerName(cleaned);
    setDraftName(cleaned);
    setEditingName(false);
  }, []);

  const handleToggleInterest = useCallback(
    async (walkId: string) => {
      setServerError(null);
      try {
        const updated = await api.toggleInterest(walkId, walkerName);
        setWalks((prev) => prev.map((w) => (w.id === walkId ? updated : w)));
      } catch (err) {
        setServerError(err instanceof Error ? err.message : 'Could not update interest on server.');
      }
    },
    [walkerName]
  );

  const handleSaveWalk = useCallback(
    async (saved: Walk, newlyUploadedRoute?: GpxRoute) => {
      setServerError(null);
      try {
        if (newlyUploadedRoute) {
          const savedRoute = await api.createRoute(newlyUploadedRoute);
          setRoutes((prev) => [savedRoute, ...prev.filter((r) => r.id !== savedRoute.id)]);
        }
        const exists = walks.some((w) => w.id === saved.id);
        const persisted = exists ? await api.updateWalk(saved) : await api.createWalk(saved);
        setWalks((prev) =>
          exists
            ? prev.map((w) => (w.id === persisted.id ? persisted : w))
            : [persisted, ...prev]
        );
      } catch (err) {
        setServerError(err instanceof Error ? err.message : 'Could not save walk to server.');
      } finally {
        setEditingWalk(null);
        setPreselectedRouteId(null);
      }
    },
    [walks]
  );

  const handleDeleteWalk = useCallback(async (walkId: string) => {
    setServerError(null);
    try {
      await api.deleteWalk(walkId);
      setWalks((prev) => prev.filter((w) => w.id !== walkId));
    } catch (err) {
      setServerError(err instanceof Error ? err.message : 'Could not delete walk.');
    }
  }, []);

  const handleAddRoute = useCallback(async (route: GpxRoute) => {
    setServerError(null);
    try {
      const saved = await api.createRoute(route);
      setRoutes((prev) => [saved, ...prev.filter((r) => r.id !== saved.id)]);
    } catch (err) {
      setServerError(err instanceof Error ? err.message : 'Could not save GPX route.');
    }
  }, []);

  const handleDeleteRoute = useCallback(async (routeId: string) => {
    setServerError(null);
    try {
      await api.deleteRoute(routeId);
      setRoutes((prev) => prev.filter((r) => r.id !== routeId));
      setWalks((prev) => prev.map((w) => (w.routeId === routeId ? { ...w, routeId: undefined } : w)));
    } catch (err) {
      setServerError(err instanceof Error ? err.message : 'Could not delete GPX route.');
    }
  }, []);

  const filteredWalks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = walks.filter((w) => {
      if (difficultyFilter !== 'All' && w.difficulty !== difficultyFilter) return false;
      if (!q) return true;
      return (
        w.title.toLowerCase().includes(q) ||
        w.locationName.toLowerCase().includes(q) ||
        w.leader.toLowerCase().includes(q)
      );
    });

    return [...list].sort((a, b) => {
      if (sortBy === 'popular') return b.interestedMembers.length - a.interestedMembers.length;
      if (sortBy === 'distance') return b.distanceKm - a.distanceKm;
      return `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`);
    });
  }, [walks, searchQuery, difficultyFilter, sortBy]);

  const totalInterest = useMemo(
    () => walks.reduce((acc, w) => acc + w.interestedMembers.length, 0),
    [walks]
  );

  const totalRouteKm = useMemo(
    () => routes.reduce((acc, r) => acc + r.distanceKm, 0),
    [routes]
  );

  const clubData: ClubData = useMemo(
    () => ({ walkerName, walks, routes, unitSystem }),
    [walkerName, walks, routes, unitSystem]
  );

  const detailWalk = walks.find((w) => w.id === detailWalkId) ?? null;
  const detailRoute = detailWalk?.routeId
    ? routes.find((r) => r.id === detailWalk.routeId) ?? null
    : null;

  const openNewWalkModal = (routeId?: string) => {
    setEditingWalk(null);
    setPreselectedRouteId(routeId ?? null);
    setOrganiseOpen(true);
  };

  const navItems: Array<{ id: NavTab; label: string }> = [
    { id: 'walks', label: 'Walks' },
    { id: 'routes', label: 'Routes' },
    { id: 'map', label: 'Map' },
    { id: 'my-walks', label: 'My walks' },
    { id: 'admin', label: 'Admin' },
  ];

  const appShell = (
    <div className="min-h-screen bg-[#F6F7F4] text-[#17201B]">
      {/* Required Google Maps Demo Key Quota Banner */}
      {quotaExceeded && (
        <div className="sticky top-0 z-50 border-b border-amber-200 bg-amber-50 px-4 py-2.5 text-center text-xs text-amber-900 shadow-sm md:text-sm">
          <span>
            Google Maps Platform quota reached. If you are the app owner, visit{' '}
            <a
              href="https://developers.google.com/maps/ai/ai-studio?utm_campaign=gmp_mcp_codeassist_v1_aistudio#quota_exceeded_errors"
              target="_blank"
              rel="noopener noreferrer"
              className="font-semibold text-amber-950 underline hover:text-amber-800"
            >
              maps developer site
            </a>{' '}
            for instructions to update your account.
          </span>
        </div>
      )}

      {/* Top Bar Contract: exactly 3 zones separated by gap-8 */}
      <header className="sticky top-0 z-40 border-b border-[#DCE1DA] bg-white/95 backdrop-blur-sm">
        <div className="mx-auto flex h-16 max-w-[1280px] items-center justify-between gap-8 px-5 sm:px-8">
          {/* Zone 1: Single text element wordmark */}
          <button
            type="button"
            onClick={() => setActiveTab('walks')}
            className="text-xl font-bold tracking-tight text-[#17201B] whitespace-nowrap shrink-0"
            style={{ fontFamily: 'var(--font-display)' }}
          >
            Waypost
          </button>

          {/* Zone 2: 5 concise single-line nav links */}
          <nav
            aria-label="Primary navigation"
            className="hidden items-center gap-7 text-sm font-medium sm:flex"
          >
            {navItems.map((item) => {
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setOpenUploadOnRoutes(false);
                    setActiveTab(item.id);
                  }}
                  className={`relative py-1 transition-colors whitespace-nowrap shrink-0 ${
                    active ? 'text-[#1F5A3F]' : 'text-[#526058] hover:text-[#17201B]'
                  }`}
                >
                  {item.label}
                  {active && (
                    <span className="absolute right-0 -bottom-[19px] left-0 h-[2px] bg-[#1F5A3F]" />
                  )}
                </button>
              );
            })}
          </nav>

          {/* Zone 3: 1 primary action */}
          <button
            type="button"
            onClick={() => openNewWalkModal()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#1F5A3F] px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-[#174631] sm:text-sm whitespace-nowrap shrink-0"
          >
            <Plus className="h-4 w-4" />
            <span>Organise walk</span>
          </button>
        </div>

        {/* Compact mobile navigation strip */}
        <nav
          aria-label="Mobile navigation"
          className="flex items-center gap-4 overflow-x-auto border-t border-[#ECEFE9] px-5 py-2 text-xs font-medium sm:hidden"
        >
          {navItems.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                setOpenUploadOnRoutes(false);
                setActiveTab(item.id);
              }}
              className={`whitespace-nowrap shrink-0 py-0.5 ${
                activeTab === item.id ? 'font-semibold text-[#1F5A3F]' : 'text-[#526058]'
              }`}
            >
              {item.label}
            </button>
          ))}
        </nav>
      </header>

      {serverError && (
        <div
          role="alert"
          className="border-b border-[#EBC7C2] bg-[#FBECEB] px-5 py-2.5 text-center text-xs text-[#8E2B1E] sm:text-sm"
        >
          <span>{serverError}</span>{' '}
          <button
            type="button"
            onClick={() => void fetchBootstrap()}
            className="ml-2 font-semibold underline"
          >
            Retry
          </button>
        </div>
      )}

      {activeTab === 'walks' && (
        <main className="mx-auto max-w-[1280px] px-5 py-8 sm:px-8">
          <section className="grid items-stretch gap-8 overflow-hidden rounded-2xl border border-[#DCE1DA] bg-white lg:grid-cols-12">
            <div className="flex flex-col justify-between p-7 sm:p-10 lg:col-span-6">
              <div>
                <h1 className="balance text-3xl font-semibold tracking-tight text-[#17201B] sm:text-4xl lg:text-[2.65rem] lg:leading-[1.12]">
                  Plan group walks and share the routes worth repeating.
                </h1>
                <p className="mt-4 max-w-lg text-[15px] leading-relaxed text-[#526058]">
                  Set the date, time, leader, and meeting point. Members can register interest in one click, and upload GPX files so everyone can inspect the track and elevation profile before lacing up.
                </p>

                <div className="mt-6 flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    onClick={() => openNewWalkModal()}
                    className="inline-flex items-center gap-2 rounded-lg bg-[#1F5A3F] px-5 py-2.5 text-sm font-medium text-white transition-colors hover:bg-[#174631] whitespace-nowrap shrink-0"
                  >
                    <Plus className="h-4 w-4" />
                    <span>Organise a walk</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setOpenUploadOnRoutes(true);
                      setActiveTab('routes');
                    }}
                    className="inline-flex items-center gap-2 rounded-lg border border-[#D4DAD2] bg-white px-4 py-2.5 text-sm font-medium text-[#17201B] transition-colors hover:bg-[#F3F5F1] whitespace-nowrap shrink-0"
                  >
                    <Upload className="h-4 w-4 text-[#1F5A3F]" />
                    <span>Upload GPX route</span>
                  </button>
                </div>
              </div>

              <div className="mt-8 border-t border-[#EAECE7] pt-4 text-xs text-[#64736A]">
                {editingName ? (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      updateWalkerName(draftName);
                    }}
                    className="flex flex-wrap items-center gap-2"
                  >
                    <label htmlFor="quick-walker-name" className="text-[#526058]">
                      Acting as:
                    </label>
                    <input
                      id="quick-walker-name"
                      type="text"
                      autoFocus
                      value={draftName}
                      onChange={(e) => setDraftName(e.target.value)}
                      className="w-44 rounded-md border border-[#CBD3C9] bg-white px-2.5 py-1 text-xs text-[#17201B] focus:border-[#1F5A3F] focus:outline-none"
                    />
                    <button
                      type="submit"
                      className="rounded-md bg-[#1F5A3F] px-2.5 py-1 text-xs font-medium text-white"
                    >
                      Save
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setDraftName(walkerName);
                        setEditingName(false);
                      }}
                      className="px-2 py-1 text-xs text-[#526058] hover:text-[#17201B]"
                    >
                      Cancel
                    </button>
                  </form>
                ) : (
                  <div className="flex flex-wrap items-center gap-2">
                    <span>
                      Walking as <strong className="font-medium text-[#17201B]">{walkerName}</strong>
                    </span>
                    <span aria-hidden="true">·</span>
                    <button
                      type="button"
                      onClick={() => {
                        setDraftName(walkerName);
                        setEditingName(true);
                      }}
                      className="font-medium text-[#1F5A3F] hover:underline"
                    >
                      Change name
                    </button>
                    <span aria-hidden="true">·</span>
                    <button
                      type="button"
                      onClick={() => setUnitSystem((u) => (u === 'km' ? 'mi' : 'km'))}
                      className="hover:text-[#17201B]"
                    >
                      Units: {unitSystem}
                    </button>
                  </div>
                )}
              </div>
            </div>

            <div className="relative min-h-[260px] lg:col-span-6">
              <FallbackImage
                src={COVER_IMAGES.ridge}
                alt="Walking group ascending a misty ridge trail"
                className="h-full w-full object-cover lg:h-full"
              />
            </div>
          </section>

          <section
            aria-label="Walking group summary"
            className="mt-6 grid grid-cols-2 divide-y divide-[#DCE1DA] rounded-xl border border-[#DCE1DA] bg-white sm:grid-cols-4 sm:divide-x sm:divide-y-0"
          >
            <div className="px-5 py-4">
              <p className="text-xs text-[#64736A]">Upcoming walks</p>
              <p className="mt-1 font-mono text-2xl font-medium tabular-nums text-[#17201B]">
                {loading ? '—' : walks.length}
              </p>
            </div>
            <div className="px-5 py-4">
              <p className="text-xs text-[#64736A]">Members interested</p>
              <p className="mt-1 font-mono text-2xl font-medium tabular-nums text-[#17201B]">
                {loading ? '—' : totalInterest}
              </p>
            </div>
            <div className="px-5 py-4">
              <p className="text-xs text-[#64736A]">Shared GPX routes</p>
              <p className="mt-1 font-mono text-2xl font-medium tabular-nums text-[#17201B]">
                {loading ? '—' : routes.length}
              </p>
            </div>
            <div className="px-5 py-4">
              <p className="text-xs text-[#64736A]">Mapped distance</p>
              <p className="mt-1 font-mono text-2xl font-medium tabular-nums text-[#17201B]">
                {loading ? '—' : formatDistance(totalRouteKm, unitSystem)}
              </p>
            </div>
          </section>

          <section className="mt-10">
            <div className="mb-5 flex flex-wrap items-end justify-between gap-4">
              <div>
                <h2 className="text-2xl font-semibold tracking-tight text-[#17201B]">
                  Upcoming walks
                </h2>
                <p className="mt-1 text-sm text-[#526058]">
                  Select any walk to inspect the map, meeting notes, and GPX elevation profile.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search title, place, leader…"
                  className="w-56 rounded-lg border border-[#D4DAD2] bg-white px-3 py-2 text-sm text-[#17201B] placeholder:text-[#7A877F] focus:border-[#1F5A3F] focus:outline-none focus:ring-2 focus:ring-[#1F5A3F]/15"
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
                <select
                  aria-label="Sort walks"
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value as 'soonest' | 'popular' | 'distance')}
                  className="rounded-lg border border-[#D4DAD2] bg-white px-3 py-2 text-xs font-medium text-[#17201B] focus:border-[#1F5A3F] focus:outline-none"
                >
                  <option value="soonest">Sort: Soonest</option>
                  <option value="popular">Sort: Most interested</option>
                  <option value="distance">Sort: Longest</option>
                </select>
              </div>
            </div>

            {loading ? (
              <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-3">
                {[1, 2, 3].map((i) => (
                  <div key={i} className="h-80 animate-pulse rounded-xl border border-[#DCE1DA] bg-white" />
                ))}
              </div>
            ) : filteredWalks.length === 0 ? (
              <div className="rounded-xl border border-[#DCE1DA] bg-white px-6 py-16 text-center">
                <p className="text-base font-medium text-[#17201B]">No walks match your filters</p>
                <p className="mt-1 text-sm text-[#526058]">
                  Adjust your search or organise a new group walk.
                </p>
                <button
                  type="button"
                  onClick={() => openNewWalkModal()}
                  className="mt-5 inline-flex items-center gap-1.5 rounded-lg bg-[#1F5A3F] px-4 py-2 text-sm font-medium text-white hover:bg-[#174631]"
                >
                  <Plus className="h-4 w-4" />
                  <span>Organise walk</span>
                </button>
              </div>
            ) : (
              <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-3">
                {filteredWalks.map((walk) => {
                  const isInterested = walk.interestedMembers.includes(walkerName);
                  const linkedRoute = walk.routeId
                    ? routes.find((r) => r.id === walk.routeId)
                    : null;

                  return (
                    <article
                      key={walk.id}
                      className="group flex flex-col overflow-hidden rounded-xl border border-[#DCE1DA] bg-white transition-colors hover:border-[#B6C2B5]"
                    >
                      <button
                        type="button"
                        onClick={() => setDetailWalkId(walk.id)}
                        className="relative h-44 w-full overflow-hidden bg-[#E7ECE6] text-left"
                      >
                        <FallbackImage
                          src={walk.coverImage}
                          alt={walk.title}
                          className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                        />
                      </button>

                      <div className="flex flex-1 flex-col p-5">
                        <p className="text-xs text-[#64736A]">
                          <span>{formatWalkDate(walk.date)}</span>
                          <span aria-hidden="true"> · </span>
                          <span className="tabular-nums">{walk.time}</span>
                          <span aria-hidden="true"> · </span>
                          <span>{walk.difficulty}</span>
                        </p>

                        <button
                          type="button"
                          onClick={() => setDetailWalkId(walk.id)}
                          className="mt-1.5 text-left"
                        >
                          <h3 className="text-lg font-semibold leading-snug text-[#17201B] transition-colors group-hover:text-[#1F5A3F]">
                            {walk.title}
                          </h3>
                        </button>

                        <div className="mt-2.5 space-y-1 text-xs text-[#526058]">
                          <p className="flex items-center gap-1.5 truncate">
                            <MapPin className="h-3.5 w-3.5 shrink-0 text-[#64736A]" />
                            <span className="truncate">{walk.locationName}</span>
                          </p>
                          <p className="flex items-center gap-1.5 truncate">
                            <Calendar className="h-3.5 w-3.5 shrink-0 text-[#64736A]" />
                            <span className="truncate">Leader: {walk.leader}</span>
                          </p>
                          {linkedRoute && (
                            <p className="flex items-center gap-1.5 truncate text-[#1F5A3F]">
                              <Route className="h-3.5 w-3.5 shrink-0" />
                              <span className="truncate">GPX attached: {linkedRoute.name}</span>
                            </p>
                          )}
                        </div>

                        <p className="mt-3 font-mono text-xs tabular-nums text-[#3B4941]">
                          {formatDistance(walk.distanceKm, unitSystem)} · +{formatElevation(walk.elevationGainM, unitSystem)} · {formatDuration(walk.estimatedMinutes)}
                        </p>

                        <div className="mt-auto flex items-center justify-between gap-2 border-t border-[#EAECE7] pt-4">
                          <span className="text-xs text-[#526058] tabular-nums">
                            {walk.interestedMembers.length} interested
                          </span>
                          <button
                            type="button"
                            onClick={() => void handleToggleInterest(walk.id)}
                            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                              isInterested
                                ? 'bg-[#E5EFE9] text-[#1F5A3F] hover:bg-[#D5E6DC]'
                                : 'bg-[#1F5A3F] text-white hover:bg-[#174631]'
                            }`}
                          >
                            {isInterested ? (
                              <Check className="h-3.5 w-3.5" strokeWidth={2.5} />
                            ) : (
                              <Users className="h-3.5 w-3.5" />
                            )}
                            <span>{isInterested ? 'Interested' : "I'm interested"}</span>
                          </button>
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        </main>
      )}

      {activeTab === 'routes' && (
        <RoutesView
          routes={routes}
          walkerName={walkerName}
          unit={unitSystem}
          apiAvailable={apiAvailable}
          initialShowUpload={openUploadOnRoutes}
          onAddRoute={(r) => void handleAddRoute(r)}
          onDeleteRoute={(id) => void handleDeleteRoute(id)}
          onOrganiseWithRoute={(routeId) => openNewWalkModal(routeId)}
        />
      )}

      {activeTab === 'map' && (
        <MapAtlasView
          walks={walks}
          routes={routes}
          walkerName={walkerName}
          unit={unitSystem}
          apiAvailable={apiAvailable}
          onOpenWalk={(walk) => setDetailWalkId(walk.id)}
          onToggleInterest={(id) => void handleToggleInterest(id)}
        />
      )}

      {activeTab === 'my-walks' && (
        <MyWalksView
          clubData={clubData}
          members={members}
          onUpdateWalkerName={updateWalkerName}
          onUpdateUnit={setUnitSystem}
          onOpenWalk={(walk) => setDetailWalkId(walk.id)}
          onToggleInterest={(id) => void handleToggleInterest(id)}
        />
      )}

      {activeTab === 'admin' && (
        <AdminView
          walks={walks}
          routes={routes}
          unitSystem={unitSystem}
          walkerName={walkerName}
          adminToken={adminToken}
          onAdminTokenChange={setAdminToken}
          onMembersChanged={setMembers}
          onDataReplaced={(nextWalks, nextRoutes, nextMembers) => {
            setWalks(nextWalks);
            setRoutes(nextRoutes);
            setMembers(nextMembers);
          }}
        />
      )}

      {activeTab !== 'map' && (
        <footer className="mt-14 border-t border-[#DCE1DA] bg-white">
          <div className="mx-auto flex max-w-[1280px] flex-wrap items-center justify-between gap-4 px-5 py-6 text-xs text-[#64736A] sm:px-8">
            <span>Waypost · Walking group planner & GPX route atlas</span>
            <span>Walks, routes, and members are saved server-side as JSON files.</span>
          </div>
        </footer>
      )}

      <OrganiseWalkModal
        open={organiseOpen}
        onClose={() => {
          setOrganiseOpen(false);
          setEditingWalk(null);
          setPreselectedRouteId(null);
        }}
        walkerName={walkerName}
        routes={routes}
        editingWalk={editingWalk}
        preselectedRouteId={preselectedRouteId}
        unit={unitSystem}
        apiAvailable={apiAvailable}
        onSaveWalk={(w, r) => void handleSaveWalk(w, r)}
      />

      <WalkDetailModal
        walk={detailWalk}
        route={detailRoute}
        walkerName={walkerName}
        unit={unitSystem}
        apiAvailable={apiAvailable}
        onClose={() => setDetailWalkId(null)}
        onToggleInterest={(id) => void handleToggleInterest(id)}
        onEdit={(walk) => {
          setDetailWalkId(null);
          setEditingWalk(walk);
          setOrganiseOpen(true);
        }}
        onDelete={(id) => void handleDeleteWalk(id)}
      />
    </div>
  );

  if (!MAPS_API_KEY) {
    return appShell;
  }

  return (
    <APIProvider apiKey={MAPS_API_KEY} language="en" region="GB">
      {appShell}
    </APIProvider>
  );
}

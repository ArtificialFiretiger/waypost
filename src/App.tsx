import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Calendar, Check, Mail, MapPin, Plus, Route, Upload, Users, X } from 'lucide-react';
import { COVER_IMAGES } from './data/seed';
import { AdminView } from './components/AdminView';
import { FallbackImage } from './components/FallbackImage';
import { MapAtlasView } from './components/MapAtlasView';
import { MemberLoginModal } from './components/MemberLoginModal';
import { MyWalksView } from './components/MyWalksView';
import { OrganiseWalkModal } from './components/OrganiseWalkModal';
import { RoutesView } from './components/RoutesView';
import { WalkDetailModal } from './components/WalkDetailModal';
import type { ClubData, Difficulty, GpxRoute, MemberPublic, NavTab, Walk, WalkStatus } from './types';
import { api } from './utils/api';
import { formatDistance, formatDuration, formatElevation, formatWalkDate } from './utils/gpx';

const PREFS_KEY = 'waypost-ui-prefs-v1';

function loadUiPrefs(): { unitSystem: 'km' | 'mi' } {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return { unitSystem: 'km' };
    const parsed = JSON.parse(raw) as { unitSystem?: string };
    return {
      unitSystem: parsed.unitSystem === 'mi' ? 'mi' : 'km',
    };
  } catch {
    return { unitSystem: 'km' };
  }
}

function getWalkTimestampMs(walk: Walk): number | null {
  const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(walk.date.trim());
  if (!dateMatch) return null;
  const year = Number(dateMatch[1]);
  const month = Number(dateMatch[2]);
  const day = Number(dateMatch[3]);
  const timeMatch = /^(\d{1,2}):(\d{2})/.exec(walk.time.trim());
  const hour = timeMatch ? Math.min(23, Math.max(0, Number(timeMatch[1]))) : 23;
  const minute = timeMatch ? Math.min(59, Math.max(0, Number(timeMatch[2]))) : 59;
  const ts = new Date(year, month - 1, day, hour, minute, 0, 0).getTime();
  return Number.isNaN(ts) ? null : ts;
}

function isWalkInPast(walk: Walk, nowMs: number): boolean {
  const ts = getWalkTimestampMs(walk);
  return ts !== null && ts < nowMs;
}

export default function App() {
  const initialPrefs = useMemo(() => loadUiPrefs(), []);

  const [walks, setWalks] = useState<Walk[]>([]);
  const [routes, setRoutes] = useState<GpxRoute[]>([]);
  const [, setMembers] = useState<MemberPublic[]>([]);
  const [loading, setLoading] = useState(true);
  const [serverError, setServerError] = useState<string | null>(null);
  const [statusFeedback, setStatusFeedback] = useState<{
    message: string;
    mailtoHref?: string;
    isError?: boolean;
  } | null>(null);

  const [unitSystem, setUnitSystem] = useState<'km' | 'mi'>(initialPrefs.unitSystem);

  // Auth session tokens held strictly in React memory (never persisted to localStorage)
  const [adminToken, setAdminToken] = useState<string | null>(null);
  const [memberToken, setMemberToken] = useState<string | null>(null);
  const [currentMember, setCurrentMember] = useState<MemberPublic | null>(null);

  const [activeTab, setActiveTab] = useState<NavTab>('walks');
  const [openUploadOnRoutes, setOpenUploadOnRoutes] = useState(false);

  // Filters on Walks home view
  const [searchQuery, setSearchQuery] = useState('');
  const [difficultyFilter, setDifficultyFilter] = useState<'All' | Difficulty>('All');
  const [sortBy, setSortBy] = useState<'soonest' | 'popular' | 'distance'>('soonest');
  const [nowMs, setNowMs] = useState(() => Date.now());

  // Modals
  const [loginOpen, setLoginOpen] = useState(false);
  const [loginReason, setLoginReason] = useState<string | null>(null);
  const [organiseOpen, setOrganiseOpen] = useState(false);
  const [editingWalk, setEditingWalk] = useState<Walk | null>(null);
  const [preselectedRouteId, setPreselectedRouteId] = useState<string | null>(null);
  const [detailWalkId, setDetailWalkId] = useState<string | null>(null);
  const [editorRouteToLoad, setEditorRouteToLoad] = useState<{ route: GpxRoute; nonce: number } | null>(null);
  const [editorStartSeed, setEditorStartSeed] = useState<{
    lat: number;
    lng: number;
    name: string;
    region?: string;
    description?: string;
    nonce: number;
  } | null>(null);
  const pendingWalkIdRef = useRef<string | null>(
    typeof window !== 'undefined'
      ? new URLSearchParams(window.location.search).get('walk')?.trim() || null
      : null
  );

  const isAdmin = Boolean(adminToken);
  const activeToken = adminToken ?? memberToken;
  const walkerName = currentMember?.name ?? (isAdmin ? 'Admin' : '');

  const canManageWalk = useCallback(
    (walk: Walk): boolean => {
      if (isAdmin) return true;
      if (!currentMember) return false;
      const memberNameLower = currentMember.name.trim().toLowerCase();
      if (walk.createdById && walk.createdById === currentMember.id) return true;
      if (walk.createdBy.trim().toLowerCase() === memberNameLower) return true;
      if (walk.leader.trim().toLowerCase() === memberNameLower) return true;
      return false;
    },
    [isAdmin, currentMember]
  );

  const canManageRoute = useCallback(
    (route: GpxRoute): boolean => {
      if (isAdmin) return true;
      if (!currentMember) return false;
      if (route.uploadedById && route.uploadedById === currentMember.id) return true;
      return route.uploadedBy.trim().toLowerCase() === currentMember.name.trim().toLowerCase();
    },
    [isAdmin, currentMember]
  );

  const openSignIn = useCallback((reason?: string) => {
    setLoginReason(reason ?? null);
    setLoginOpen(true);
  }, []);

  const requireSignedIn = useCallback(
    (reason: string): boolean => {
      if (activeToken) return true;
      openSignIn(reason);
      return false;
    },
    [activeToken, openSignIn]
  );

  const handleSignOut = useCallback(async () => {
    const prevAdmin = adminToken;
    const prevMember = memberToken;
    setAdminToken(null);
    setMemberToken(null);
    setCurrentMember(null);
    try {
      if (prevAdmin) await api.adminLogout(prevAdmin);
    } catch {
      // Ignore logout network error
    }
    try {
      if (prevMember) await api.authLogout(prevMember);
    } catch {
      // Ignore logout network error
    }
  }, [adminToken, memberToken]);

  useEffect(() => {
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify({ unitSystem }));
    } catch {
      // Ignore storage failures
    }
  }, [unitSystem]);

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 60_000);
    return () => window.clearInterval(id);
  }, []);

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

  useEffect(() => {
    if (loading || !pendingWalkIdRef.current) return;
    const targetId = pendingWalkIdRef.current;
    pendingWalkIdRef.current = null;
    const match = walks.find((w) => w.id === targetId);
    if (match) {
      setActiveTab('walks');
      setDetailWalkId(match.id);
    }
  }, [loading, walks]);

  const handleToggleInterest = useCallback(
    async (walkId: string) => {
      if (!requireSignedIn('Sign in with your member email and ID to mark interest in a walk.')) {
        return;
      }
      setServerError(null);
      try {
        const res = await api.toggleInterest(walkId, walkerName, activeToken);
        const { emailNotification, ...updated } = res;
        setWalks((prev) => prev.map((w) => (w.id === walkId ? updated : w)));
        if (emailNotification && emailNotification.requested && emailNotification.message) {
          const mailto =
            emailNotification.mailtoHref && emailNotification.mailtoHref.startsWith('mailto:')
              ? emailNotification.mailtoHref
              : undefined;
          setStatusFeedback({
            message: emailNotification.message,
            mailtoHref: mailto,
            isError: false,
          });
        }
      } catch (err) {
        setServerError(err instanceof Error ? err.message : 'Could not update interest on server.');
      }
    },
    [activeToken, requireSignedIn, walkerName]
  );

  const handleUpdateWalkStatus = useCallback(
    async (walkId: string, status: WalkStatus, note: string, notifyInterested: boolean) => {
      if (!requireSignedIn('Sign in to update the status of a walk.')) {
        return;
      }
      setServerError(null);
      setStatusFeedback(null);
      try {
        const res = await api.updateWalkStatus(
          walkId,
          { status, note, notifyInterested },
          activeToken
        );
        setWalks((prev) => prev.map((w) => (w.id === walkId ? res.walk : w)));
        const label = status === 'cancelled' ? 'cancelled' : 'scheduled';
        const mailto =
          res.emailNotification?.mailtoHref &&
          res.emailNotification.mailtoHref.startsWith('mailto:')
            ? res.emailNotification.mailtoHref
            : undefined;
        setStatusFeedback({
          message: res.emailNotification?.message
            ? `Walk marked ${label}. ${res.emailNotification.message}`
            : `Walk marked ${label}.`,
          mailtoHref: mailto,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Could not update walk status.';
        setStatusFeedback({ message: msg, isError: true });
      }
    },
    [activeToken, requireSignedIn]
  );

  const handleSaveWalk = useCallback(
    async (
      saved: Walk,
      newlyUploadedRoute?: GpxRoute,
      editNotifyOption?: { notifyInterested: boolean; note: string }
    ) => {
      if (!requireSignedIn('Sign in with your member email and ID to save a walk.')) {
        return;
      }
      setServerError(null);
      setStatusFeedback(null);
      try {
        if (newlyUploadedRoute) {
          const savedRoute = await api.createRoute(newlyUploadedRoute);
          setRoutes((prev) => [savedRoute, ...prev.filter((r) => r.id !== savedRoute.id)]);
        }
        const exists = walks.some((w) => w.id === saved.id);
        let persisted: Walk;

        if (exists) {
          const res = await api.updateWalk(saved, activeToken, {
            notifyInterested: editNotifyOption?.notifyInterested ?? false,
            updateNote: editNotifyOption?.note ?? '',
          });
          persisted = res.walk;
          if (res.emailNotification) {
            const mailto =
              res.emailNotification.mailtoHref &&
              res.emailNotification.mailtoHref.startsWith('mailto:')
                ? res.emailNotification.mailtoHref
                : undefined;
            setStatusFeedback({
              message: `Walk updated. ${res.emailNotification.message}`,
              mailtoHref: mailto,
            });
          } else {
            setStatusFeedback({ message: 'Walk changes saved to the schedule and update trail.' });
          }
        } else {
          persisted = await api.createWalk(saved, activeToken);
        }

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
    [activeToken, requireSignedIn, walks]
  );

  const handleDeleteWalk = useCallback(
    async (walkId: string) => {
      if (!requireSignedIn('Sign in to delete a walk.')) {
        return;
      }
      setServerError(null);
      try {
        await api.deleteWalk(walkId, activeToken);
        setWalks((prev) => prev.filter((w) => w.id !== walkId));
        setDetailWalkId((cur) => (cur === walkId ? null : cur));
      } catch (err) {
        setServerError(err instanceof Error ? err.message : 'Could not delete walk.');
      }
    },
    [activeToken, requireSignedIn]
  );

  const handleAddComment = useCallback(
    async (walkId: string, body: string) => {
      if (!requireSignedIn('Sign in with your member email and ID to post a comment.')) {
        return;
      }
      const updated = await api.addWalkComment(walkId, body, activeToken);
      setWalks((prev) => prev.map((w) => (w.id === walkId ? updated : w)));
    },
    [activeToken, requireSignedIn]
  );

  const handleDeleteComment = useCallback(
    async (walkId: string, commentId: string) => {
      if (!requireSignedIn('Sign in to delete a comment.')) {
        return;
      }
      const updated = await api.deleteWalkComment(walkId, commentId, activeToken);
      setWalks((prev) => prev.map((w) => (w.id === walkId ? updated : w)));
    },
    [activeToken, requireSignedIn]
  );

  const handleAddRoute = useCallback(
    async (route: GpxRoute): Promise<GpxRoute | null> => {
      setServerError(null);
      try {
        const saved = await api.createRoute(route, activeToken);
        setRoutes((prev) => [saved, ...prev.filter((r) => r.id !== saved.id)]);
        return saved;
      } catch (err) {
        setServerError(err instanceof Error ? err.message : 'Could not save GPX route.');
        return null;
      }
    },
    [activeToken]
  );

  const handleUpdateRoute = useCallback(
    async (route: GpxRoute): Promise<GpxRoute | null> => {
      if (!requireSignedIn('Sign in to save changes over this GPX route.')) {
        return null;
      }
      setServerError(null);
      try {
        const saved = await api.updateRoute(route, activeToken);
        setRoutes((prev) => prev.map((r) => (r.id === saved.id ? saved : r)));
        return saved;
      } catch (err) {
        setServerError(err instanceof Error ? err.message : 'Could not update GPX route.');
        return null;
      }
    },
    [activeToken, requireSignedIn]
  );

  const handleEditRouteFromView = useCallback((route: GpxRoute) => {
    setEditorStartSeed(null);
    setEditorRouteToLoad({ route, nonce: Date.now() });
    setActiveTab('map');
  }, []);

  const handleOpenGpxEditorFromStart = useCallback(
    (start: { lat: number; lng: number; name: string; region: string; description: string }) => {
      setEditorRouteToLoad(null);
      setEditorStartSeed({ ...start, nonce: Date.now() });
      setOrganiseOpen(false);
      setEditingWalk(null);
      setPreselectedRouteId(null);
      setDetailWalkId(null);
      setActiveTab('map');
    },
    []
  );

  const handleCreateWalkFromRoute = useCallback(
    async (route: GpxRoute) => {
      if (!requireSignedIn('Sign in with your member email and ID to turn this GPX route into a walk.')) {
        return;
      }
      const saved = await handleAddRoute(route);
      if (saved) {
        setEditingWalk(null);
        setPreselectedRouteId(saved.id);
        setOrganiseOpen(true);
      }
    },
    [handleAddRoute, requireSignedIn]
  );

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

  const matchingWalks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return walks.filter((w) => {
      if (difficultyFilter !== 'All' && w.difficulty !== difficultyFilter) return false;
      if (!q) return true;
      return (
        w.title.toLowerCase().includes(q) ||
        w.locationName.toLowerCase().includes(q) ||
        w.leader.toLowerCase().includes(q)
      );
    });
  }, [walks, searchQuery, difficultyFilter]);

  const upcomingWalks = useMemo(() => {
    const list = matchingWalks.filter((w) => !isWalkInPast(w, nowMs));
    return [...list].sort((a, b) => {
      if (sortBy === 'popular') return b.interestedMembers.length - a.interestedMembers.length;
      if (sortBy === 'distance') return b.distanceKm - a.distanceKm;
      return `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`);
    });
  }, [matchingWalks, sortBy, nowMs]);

  const previousWalks = useMemo(() => {
    const list = matchingWalks.filter((w) => isWalkInPast(w, nowMs));
    return [...list].sort((a, b) => {
      if (sortBy === 'popular') return b.interestedMembers.length - a.interestedMembers.length;
      if (sortBy === 'distance') return b.distanceKm - a.distanceKm;
      return `${b.date} ${b.time}`.localeCompare(`${a.date} ${a.time}`);
    });
  }, [matchingWalks, sortBy, nowMs]);

  const allUpcomingWalks = useMemo(
    () => walks.filter((w) => !isWalkInPast(w, nowMs)),
    [walks, nowMs]
  );

  const upcomingInterest = useMemo(
    () => allUpcomingWalks.reduce((acc, w) => acc + w.interestedMembers.length, 0),
    [allUpcomingWalks]
  );

  const renderWalkCard = (walk: Walk, isPast: boolean) => {
    const isInterested = Boolean(walkerName && walk.interestedMembers.includes(walkerName));
    const isCancelled = walk.status === 'cancelled';
    const linkedRoute = walk.routeId ? routes.find((r) => r.id === walk.routeId) : null;

    return (
      <article
        key={walk.id}
        className={`group flex flex-col overflow-hidden rounded-xl border transition-colors ${
          isCancelled
            ? 'border-[#E8CFCB] bg-[#FDF5F4] hover:border-[#D9ABA4]'
            : isPast
              ? 'border-[#DCE1DA] bg-[#FAFBF9] hover:border-[#B6C2B5]'
              : 'border-[#DCE1DA] bg-white hover:border-[#B6C2B5]'
        }`}
      >
        <button
          type="button"
          onClick={() => setDetailWalkId(walk.id)}
          className="relative h-44 w-full overflow-hidden bg-[#E7ECE6] text-left"
        >
          <FallbackImage
            src={walk.coverImage}
            alt={walk.title}
            className={`h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03] ${
              isCancelled ? 'opacity-65 grayscale-[35%]' : isPast ? 'opacity-90' : ''
            }`}
          />
        </button>

        <div className="flex flex-1 flex-col p-5">
          <p className="text-xs text-[#64736A]">
            <span>{formatWalkDate(walk.date)}</span>
            <span aria-hidden="true"> · </span>
            <span className="tabular-nums">{walk.time}</span>
            <span aria-hidden="true"> · </span>
            <span>{walk.difficulty}</span>
            {isCancelled && (
              <>
                <span aria-hidden="true"> · </span>
                <span className="font-medium text-[#A63A2B]">Cancelled</span>
              </>
            )}
          </p>

          <button
            type="button"
            onClick={() => setDetailWalkId(walk.id)}
            className="mt-1.5 text-left"
          >
            <h3
              className={`text-lg font-semibold leading-snug transition-colors ${
                isCancelled
                  ? 'text-[#6D4742] line-through decoration-[#A63A2B]/60'
                  : 'text-[#17201B] group-hover:text-[#1F5A3F]'
              }`}
            >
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
            {formatDistance(walk.distanceKm, unitSystem)} · +
            {formatElevation(walk.elevationGainM, unitSystem)} · {formatDuration(walk.estimatedMinutes)}
          </p>

          <div className="mt-auto flex items-center justify-between gap-2 border-t border-[#EAECE7] pt-4">
            <span className="text-xs text-[#526058] tabular-nums">
              {walk.interestedMembers.length} interested
              {(walk.comments?.length ?? 0) > 0 && (
                <>
                  <span aria-hidden="true"> · </span>
                  <button
                    type="button"
                    onClick={() => setDetailWalkId(walk.id)}
                    className="hover:text-[#1F5A3F] hover:underline"
                  >
                    {walk.comments!.length} comment{walk.comments!.length === 1 ? '' : 's'}
                  </button>
                </>
              )}
            </span>
            {isPast ? (
              <button
                type="button"
                onClick={() => setDetailWalkId(walk.id)}
                className="inline-flex items-center rounded-lg border border-[#D4DAD2] bg-white px-3 py-1.5 text-xs font-medium text-[#3B4941] transition-colors hover:bg-[#F3F5F1] whitespace-nowrap shrink-0"
              >
                View details
              </button>
            ) : (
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
            )}
          </div>
        </div>
      </article>
    );
  };

  const clubData: ClubData = useMemo(
    () => ({ walkerName, walks, routes, unitSystem }),
    [walkerName, walks, routes, unitSystem]
  );

  const detailWalk = walks.find((w) => w.id === detailWalkId) ?? null;
  const detailRoute = detailWalk?.routeId
    ? routes.find((r) => r.id === detailWalk.routeId) ?? null
    : null;

  const openNewWalkModal = (routeId?: string) => {
    if (!requireSignedIn('Sign in with your member email and ID to organise a walk.')) {
      return;
    }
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

  return (
    <div className="min-h-screen bg-[#F6F7F4] text-[#17201B]">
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

      {statusFeedback && (
        <div
          role={statusFeedback.isError ? 'alert' : 'status'}
          className={`flex flex-wrap items-center justify-center gap-3 border-b px-5 py-2.5 text-center text-xs sm:text-sm ${
            statusFeedback.isError
              ? 'border-[#EBC7C2] bg-[#FBECEB] text-[#8E2B1E]'
              : 'border-[#CFE0D5] bg-[#EDF5F0] text-[#1D4E38]'
          }`}
        >
          <span>{statusFeedback.message}</span>
          {statusFeedback.mailtoHref && (
            <a
              href={statusFeedback.mailtoHref}
              className="inline-flex items-center gap-1 font-semibold underline hover:opacity-80"
            >
              <Mail className="h-3.5 w-3.5" />
              <span>Open email draft</span>
            </a>
          )}
          <button
            type="button"
            onClick={() => setStatusFeedback(null)}
            aria-label="Dismiss notification"
            className="rounded p-0.5 hover:bg-black/5"
          >
            <X className="h-3.5 w-3.5" />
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
                <div className="flex flex-wrap items-center gap-2">
                  {isAdmin ? (
                    <>
                      <span>
                        Signed in as <strong className="font-medium text-[#17201B]">Admin</strong>
                      </span>
                      <span aria-hidden="true">·</span>
                      <button
                        type="button"
                        onClick={() => void handleSignOut()}
                        className="font-medium text-[#1F5A3F] hover:underline"
                      >
                        Sign out
                      </button>
                    </>
                  ) : currentMember ? (
                    <>
                      <span>
                        Signed in as{' '}
                        <strong className="font-medium text-[#17201B]">{currentMember.name}</strong>{' '}
                        <span className="font-mono text-[#526058]">(ID {currentMember.id})</span>
                      </span>
                      <span aria-hidden="true">·</span>
                      <button
                        type="button"
                        onClick={() => void handleSignOut()}
                        className="font-medium text-[#1F5A3F] hover:underline"
                      >
                        Sign out
                      </button>
                    </>
                  ) : (
                    <>
                      <span>Browsing as guest</span>
                      <span aria-hidden="true">·</span>
                      <button
                        type="button"
                        onClick={() => openSignIn()}
                        className="font-medium text-[#1F5A3F] hover:underline"
                      >
                        Sign in
                      </button>
                    </>
                  )}
                  <span aria-hidden="true">·</span>
                  <button
                    type="button"
                    onClick={() => setUnitSystem((u) => (u === 'km' ? 'mi' : 'km'))}
                    className="hover:text-[#17201B]"
                  >
                    Units: {unitSystem}
                  </button>
                </div>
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
            className="mt-6 grid grid-cols-2 divide-x divide-[#DCE1DA] rounded-xl border border-[#DCE1DA] bg-white"
          >
            <div className="px-5 py-4">
              <p className="text-xs text-[#64736A]">Upcoming walks</p>
              <p className="mt-1 font-mono text-2xl font-medium tabular-nums text-[#17201B]">
                {loading ? '—' : allUpcomingWalks.length}
              </p>
            </div>
            <div className="px-5 py-4">
              <p className="text-xs text-[#64736A]">Members interested</p>
              <p className="mt-1 font-mono text-2xl font-medium tabular-nums text-[#17201B]">
                {loading ? '—' : upcomingInterest}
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
            ) : upcomingWalks.length === 0 ? (
              <div className="rounded-xl border border-[#DCE1DA] bg-white px-6 py-16 text-center">
                <p className="text-base font-medium text-[#17201B]">
                  {allUpcomingWalks.length === 0 ? 'No upcoming walks scheduled' : 'No upcoming walks match your filters'}
                </p>
                <p className="mt-1 text-sm text-[#526058]">
                  {allUpcomingWalks.length === 0
                    ? 'Organise a new group walk to get started.'
                    : 'Adjust your search or organise a new group walk.'}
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
                {upcomingWalks.map((walk) => renderWalkCard(walk, false))}
              </div>
            )}
          </section>

          {!loading && (
            <section className="mt-12 border-t border-[#DCE1DA] pt-10">
              <div className="mb-5 flex flex-wrap items-end justify-between gap-4">
                <div>
                  <h2 className="text-2xl font-semibold tracking-tight text-[#17201B]">
                    Previous walks
                  </h2>
                  <p className="mt-1 text-sm text-[#526058]">
                    Past group walks remain here so members can review routes, notes, and comments.
                  </p>
                </div>
                <span className="text-xs text-[#64736A] tabular-nums">
                  {previousWalks.length} {previousWalks.length === 1 ? 'walk' : 'walks'}
                </span>
              </div>

              {previousWalks.length === 0 ? (
                <div className="rounded-xl border border-[#DCE1DA] bg-white px-5 py-6 text-sm text-[#64736A]">
                  {searchQuery.trim() || difficultyFilter !== 'All'
                    ? 'No previous walks match your current search or difficulty filter.'
                    : 'No previous walks yet — walks automatically move here once their scheduled date and time pass.'}
                </div>
              ) : (
                <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-3">
                  {previousWalks.map((walk) => renderWalkCard(walk, true))}
                </div>
              )}
            </section>
          )}
        </main>
      )}

      {activeTab === 'routes' && (
        <RoutesView
          routes={routes}
          walkerName={walkerName}
          unit={unitSystem}
          initialShowUpload={openUploadOnRoutes}
          canManageRoute={canManageRoute}
          onAddRoute={(r) => void handleAddRoute(r)}
          onEditRoute={handleEditRouteFromView}
          onDeleteRoute={(id) => void handleDeleteRoute(id)}
          onOrganiseWithRoute={(routeId) => openNewWalkModal(routeId)}
        />
      )}

      {activeTab === 'map' && (
        <MapAtlasView
          walks={walks}
          routes={routes}
          walkerName={walkerName}
          authToken={activeToken}
          unit={unitSystem}
          canManageRoute={canManageRoute}
          initialEditRoute={editorRouteToLoad}
          initialStartPoint={editorStartSeed}
          onOpenWalk={(walk) => setDetailWalkId(walk.id)}
          onToggleInterest={(id) => void handleToggleInterest(id)}
          onSaveRoute={handleAddRoute}
          onUpdateRoute={handleUpdateRoute}
          onCreateWalkFromRoute={handleCreateWalkFromRoute}
        />
      )}

      {activeTab === 'my-walks' && (
        <MyWalksView
          clubData={clubData}
          currentMember={currentMember}
          isAdmin={isAdmin}
          canManageWalk={canManageWalk}
          onOpenSignIn={() => openSignIn()}
          onSignOut={() => void handleSignOut()}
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

      <MemberLoginModal
        open={loginOpen}
        reason={loginReason}
        onClose={() => {
          setLoginOpen(false);
          setLoginReason(null);
        }}
        onSignedIn={({ token, member }) => {
          setMemberToken(token);
          setCurrentMember(member);
          setLoginReason(null);
        }}
        onOpenAdmin={() => {
          setLoginOpen(false);
          setLoginReason(null);
          setDetailWalkId(null);
          setOrganiseOpen(false);
          setActiveTab('admin');
        }}
      />

      <OrganiseWalkModal
        open={organiseOpen}
        onClose={() => {
          setOrganiseOpen(false);
          setEditingWalk(null);
          setPreselectedRouteId(null);
        }}
        walkerName={walkerName}
        authToken={activeToken}
        routes={routes}
        editingWalk={editingWalk}
        preselectedRouteId={preselectedRouteId}
        unit={unitSystem}
        onSaveWalk={(w, r, statusEmailOption) => void handleSaveWalk(w, r, statusEmailOption)}
        onAddGpxWaypointsFromStart={handleOpenGpxEditorFromStart}
      />

      <WalkDetailModal
        walk={detailWalk}
        route={detailRoute}
        walkerName={walkerName}
        currentMemberId={currentMember?.id ?? null}
        isSignedIn={Boolean(activeToken)}
        unit={unitSystem}
        canManage={detailWalk ? canManageWalk(detailWalk) : false}
        isAdmin={isAdmin}
        onClose={() => {
          setDetailWalkId(null);
          if (typeof window !== 'undefined' && window.location.search.includes('walk=')) {
            const url = new URL(window.location.href);
            url.searchParams.delete('walk');
            window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
          }
        }}
        onOpenSignIn={(reason) => openSignIn(reason)}
        onToggleInterest={(id) => void handleToggleInterest(id)}
        onEdit={(walk) => {
          if (!canManageWalk(walk)) return;
          setDetailWalkId(null);
          setEditingWalk(walk);
          setOrganiseOpen(true);
        }}
        onDelete={(id) => void handleDeleteWalk(id)}
        onUpdateStatus={(id, status, note, notifyInterested) =>
          handleUpdateWalkStatus(id, status, note, notifyInterested)
        }
        onAddComment={handleAddComment}
        onDeleteComment={handleDeleteComment}
      />
    </div>
  );
}

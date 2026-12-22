import { useEffect, useRef, useState } from 'react';
import {
  Ban,
  Calendar,
  Check,
  Clock,
  Download,
  ExternalLink,
  History,
  LogIn,
  Mail,
  MapPin,
  MessageSquare,
  Pencil,
  RotateCcw,
  Share2,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import type { GpxRoute, Walk, WalkComment, WalkHistoryEntry, WalkStatus } from '../types';
import {
  buildGoogleMapsUrl,
  formatCoordinates,
  formatDistance,
  formatDuration,
  formatElevation,
  formatWalkDate,
  triggerGpxDownload,
} from '../utils/gpx';
import { ElevationChart } from './ElevationChart';
import { FallbackImage } from './FallbackImage';
import { RouteMap } from './RouteMap';

interface WalkDetailModalProps {
  walk: Walk | null;
  route: GpxRoute | null;
  walkerName: string;
  currentMemberId?: string | null;
  isSignedIn: boolean;
  unit: 'km' | 'mi';
  canManage: boolean;
  isAdmin: boolean;
  onClose: () => void;
  onOpenSignIn: (reason?: string) => void;
  onToggleInterest: (walkId: string) => void;
  onEdit: (walk: Walk) => void;
  onDelete: (walkId: string) => void;
  onUpdateStatus: (
    walkId: string,
    status: WalkStatus,
    note: string,
    notifyInterested: boolean
  ) => Promise<void> | void;
  onAddComment: (walkId: string, body: string) => Promise<void>;
  onDeleteComment: (walkId: string, commentId: string) => Promise<void>;
}

function formatCommentTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('en-GB', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function WalkDetailModal({
  walk,
  route,
  walkerName,
  currentMemberId,
  isSignedIn,
  unit,
  canManage,
  isAdmin,
  onClose,
  onOpenSignIn,
  onToggleInterest,
  onEdit,
  onDelete,
  onUpdateStatus,
  onAddComment,
  onDeleteComment,
}: WalkDetailModalProps) {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const [copied, setCopied] = useState(false);
  const [statusEditorOpen, setStatusEditorOpen] = useState(false);
  const [statusNote, setStatusNote] = useState('');
  const [notifyInterested, setNotifyInterested] = useState(true);
  const [updatingStatus, setUpdatingStatus] = useState(false);
  const [commentText, setCommentText] = useState('');
  const [commentBusy, setCommentBusy] = useState(false);
  const [commentError, setCommentError] = useState<string | null>(null);
  const [deletingCommentId, setDeletingCommentId] = useState<string | null>(null);
  const [showAllHistory, setShowAllHistory] = useState(false);
  const pointerDownOnBackdropRef = useRef(false);

  useEffect(() => {
    setStatusEditorOpen(false);
    setStatusNote(walk?.statusNote ?? '');
    setNotifyInterested(true);
    setCommentError(null);
  }, [walk?.id, walk?.status, walk?.statusNote]);

  useEffect(() => {
    setCommentText('');
    setCommentError(null);
    setShowAllHistory(false);
  }, [walk?.id]);

  if (!walk) return null;

  const isInterested = walk.interestedMembers.includes(walkerName);
  const status: WalkStatus = walk.status === 'cancelled' ? 'cancelled' : 'scheduled';
  const nextStatus: WalkStatus = status === 'cancelled' ? 'scheduled' : 'cancelled';
  const comments: WalkComment[] = Array.isArray(walk.comments) ? walk.comments : [];

  const storedHistory: WalkHistoryEntry[] = Array.isArray(walk.history) ? walk.history : [];
  const hasCreatedEntry = storedHistory.some((h) => h.type === 'created');
  const fullHistory: WalkHistoryEntry[] = [
    ...storedHistory.slice().reverse(),
    ...(!hasCreatedEntry
      ? [
          {
            id: `origin-${walk.id}`,
            type: 'created' as const,
            actorName: walk.createdBy || walk.leader,
            at: walk.createdAt,
            summary: 'Walk published',
          },
        ]
      : []),
  ];
  const visibleHistory = showAllHistory ? fullHistory : fullHistory.slice(0, 3);

  const handleSubmitComment = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = commentText.trim();
    if (!cleaned || commentBusy) return;
    setCommentBusy(true);
    setCommentError(null);
    try {
      await onAddComment(walk.id, cleaned);
      setCommentText('');
    } catch (err) {
      setCommentError(err instanceof Error ? err.message : 'Could not post comment.');
    } finally {
      setCommentBusy(false);
    }
  };

  const handleDeleteCommentClick = async (commentId: string) => {
    if (deletingCommentId) return;
    setDeletingCommentId(commentId);
    setCommentError(null);
    try {
      await onDeleteComment(walk.id, commentId);
    } catch (err) {
      setCommentError(err instanceof Error ? err.message : 'Could not delete comment.');
    } finally {
      setDeletingCommentId(null);
    }
  };

  const handleShare = async () => {
    const statusLabel = status === 'cancelled' ? 'CANCELLED' : 'Scheduled';
    const summary = `${walk.title} (${statusLabel})\n${formatWalkDate(walk.date)} at ${walk.time}\nLeader: ${walk.leader}\nMeeting point: ${walk.locationName}${
      walk.meetingPoint ? ` (${walk.meetingPoint})` : ''
    }\nDistance: ${formatDistance(walk.distanceKm, unit)} · Climb: +${formatElevation(walk.elevationGainM, unit)}`;
    try {
      await navigator.clipboard.writeText(summary);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard blocked in restricted iframe
    }
  };

  const handleConfirmStatus = async (e: React.FormEvent) => {
    e.preventDefault();
    setUpdatingStatus(true);
    try {
      await onUpdateStatus(walk.id, nextStatus, statusNote.trim(), notifyInterested);
      setStatusEditorOpen(false);
    } finally {
      setUpdatingStatus(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[1100] flex items-center justify-center bg-[#121915]/50 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="walk-detail-title"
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
        <div className="relative h-48 w-full shrink-0 overflow-hidden bg-[#E5EAE3]">
          <FallbackImage
            src={walk.coverImage}
            alt={walk.title}
            className="h-full w-full object-cover"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-black/75 via-black/30 to-transparent" />
          <button
            type="button"
            onClick={onClose}
            aria-label="Close walk details"
            className="absolute top-4 right-4 flex h-9 w-9 items-center justify-center rounded-full bg-white/90 text-[#17201B] transition-colors hover:bg-white"
          >
            <X className="h-5 w-5" />
          </button>
          <div className="absolute right-6 bottom-4 left-6 text-white">
            <p className="text-xs font-medium text-white/90">
              {formatWalkDate(walk.date)} · {walk.time} · {walk.difficulty} ·{' '}
              <span className={status === 'cancelled' ? 'font-semibold text-[#FFC5BE]' : 'text-[#BCE8CF]'}>
                {status === 'cancelled' ? 'Cancelled' : 'Scheduled'}
              </span>
            </p>
            <h2 id="walk-detail-title" className="mt-1 text-2xl font-semibold leading-tight text-white">
              {walk.title}
            </h2>
          </div>
        </div>

        <div className="overflow-y-auto px-6 py-5">
          {status === 'cancelled' && (
            <div
              role="status"
              className="mb-4 rounded-xl border border-[#EBC7C2] bg-[#FBECEB] px-4 py-3 text-sm text-[#8E2B1E]"
            >
              <p className="font-semibold">This walk has been cancelled.</p>
              {walk.statusNote && <p className="mt-0.5 text-xs text-[#8E2B1E]/90">{walk.statusNote}</p>}
            </div>
          )}
          {status === 'scheduled' && walk.statusNote && (
            <div className="mb-4 rounded-xl border border-[#CFE0D5] bg-[#EEF5F0] px-4 py-2.5 text-xs text-[#1F5A3F]">
              <strong className="font-semibold">Status update:</strong> {walk.statusNote}
            </div>
          )}

          {/* Primary action bar */}
          <div className="mb-5 flex flex-wrap items-center justify-between gap-3 border-b border-[#EAECE7] pb-4">
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() => onToggleInterest(walk.id)}
                className={`inline-flex items-center gap-2 rounded-lg px-4 py-2.5 text-sm font-medium transition-colors whitespace-nowrap shrink-0 ${
                  isInterested
                    ? 'bg-[#E6F0EA] text-[#1F5A3F] hover:bg-[#D7E6DC]'
                    : 'bg-[#1F5A3F] text-white hover:bg-[#174631]'
                }`}
              >
                {isInterested ? <Check className="h-4 w-4" strokeWidth={2.5} /> : <Users className="h-4 w-4" />}
                <span>{isInterested ? 'Interested (you are on the list)' : "I'm interested"}</span>
              </button>

              {route && (
                <button
                  type="button"
                  onClick={() => triggerGpxDownload(route)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#D4DAD2] px-3.5 py-2.5 text-sm font-medium text-[#17201B] transition-colors hover:bg-[#F3F5F1] whitespace-nowrap shrink-0"
                >
                  <Download className="h-4 w-4 text-[#1F5A3F]" />
                  <span>Download .gpx</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => void handleShare()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#D4DAD2] px-3.5 py-2.5 text-sm font-medium text-[#17201B] transition-colors hover:bg-[#F3F5F1] whitespace-nowrap shrink-0"
              >
                <Share2 className="h-4 w-4 text-[#526058]" />
                <span>{copied ? 'Copied' : 'Copy details'}</span>
              </button>
            </div>

            {canManage ? (
              <div className="flex flex-wrap items-center gap-1">
                {isAdmin && (
                  <span className="mr-1.5 text-[11px] font-medium text-[#64736A]">Admin</span>
                )}
                <button
                  type="button"
                  onClick={() => setStatusEditorOpen((o) => !o)}
                  className={`inline-flex items-center gap-1 rounded-lg px-3 py-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    status === 'cancelled'
                      ? 'text-[#1F5A3F] hover:bg-[#E8F0EB]'
                      : 'text-[#8E2B1E] hover:bg-[#FBECEB]'
                  }`}
                >
                  {status === 'cancelled' ? (
                    <>
                      <RotateCcw className="h-3.5 w-3.5" />
                      <span>Mark scheduled</span>
                    </>
                  ) : (
                    <>
                      <Ban className="h-3.5 w-3.5" />
                      <span>Cancel walk</span>
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => onEdit(walk)}
                  className="inline-flex items-center gap-1 rounded-lg px-3 py-2 text-xs font-medium text-[#526058] hover:bg-[#F3F5F1] hover:text-[#17201B]"
                >
                  <Pencil className="h-3.5 w-3.5" />
                  <span>Edit</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onDelete(walk.id);
                    onClose();
                  }}
                  className="inline-flex items-center gap-1 rounded-lg px-3 py-2 text-xs font-medium text-[#A63A2B] hover:bg-[#FBECEB]"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>Delete</span>
                </button>
              </div>
            ) : (
              <span className="text-xs text-[#7A877F]">
                Only the owner, leader, or an admin can edit this walk.
              </span>
            )}
          </div>

          {canManage && statusEditorOpen && (
            <form
              onSubmit={(e) => void handleConfirmStatus(e)}
              className="mb-6 space-y-3 rounded-xl border border-[#DCE1DA] bg-[#F8FAF7] p-4"
            >
              <p className="text-sm font-medium text-[#17201B]">
                {nextStatus === 'cancelled'
                  ? 'Cancel this walk?'
                  : 'Restore this walk to scheduled?'}
              </p>
              <input
                type="text"
                value={statusNote}
                onChange={(e) => setStatusNote(e.target.value)}
                placeholder="Optional note for walkers (e.g. weather warning or new info)"
                className="w-full rounded-lg border border-[#D4DAD2] bg-white px-3 py-2 text-sm text-[#17201B] placeholder:text-[#86938B] focus:border-[#1F5A3F] focus:outline-none focus:ring-2 focus:ring-[#1F5A3F]/15"
              />
              <label className="flex items-start gap-2 text-xs text-[#3B4941] cursor-pointer">
                <input
                  type="checkbox"
                  checked={notifyInterested}
                  onChange={(e) => setNotifyInterested(e.target.checked)}
                  className="mt-0.5 rounded border-[#CBD3C9] text-[#1F5A3F] focus:ring-[#1F5A3F]"
                />
                <span className="inline-flex items-center gap-1">
                  <Mail className="h-3.5 w-3.5 text-[#1F5A3F]" />
                  Email {walk.interestedMembers.length} interested walker
                  {walk.interestedMembers.length === 1 ? '' : 's'} about this status change
                </span>
              </label>
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setStatusEditorOpen(false)}
                  className="rounded-lg px-3 py-1.5 text-xs font-medium text-[#526058] hover:text-[#17201B]"
                >
                  Close
                </button>
                <button
                  type="submit"
                  disabled={updatingStatus}
                  className={`rounded-lg px-4 py-1.5 text-xs font-medium text-white disabled:opacity-60 ${
                    nextStatus === 'cancelled'
                      ? 'bg-[#A63A2B] hover:bg-[#8C2F23]'
                      : 'bg-[#1F5A3F] hover:bg-[#174631]'
                  }`}
                >
                  {updatingStatus
                    ? 'Updating…'
                    : nextStatus === 'cancelled'
                      ? 'Confirm cancellation'
                      : 'Mark scheduled'}
                </button>
              </div>
            </form>
          )}

          <div className="grid gap-6 lg:grid-cols-12">
            <div className="space-y-5 lg:col-span-5">
              <div className="grid grid-cols-3 gap-3 border-b border-[#EAECE7] pb-4">
                <div>
                  <p className="text-xs text-[#64736A]">Distance</p>
                  <p className="mt-0.5 font-mono text-base font-medium tabular-nums text-[#17201B]">
                    {formatDistance(walk.distanceKm, unit)}
                  </p>
                </div>
                <div>
                  <p className="text-xs text-[#64736A]">Climb</p>
                  <p className="mt-0.5 font-mono text-base font-medium tabular-nums text-[#17201B]">
                    +{formatElevation(walk.elevationGainM, unit)}
                  </p>
                </div>
                <div>
                  <p className="text-xs text-[#64736A]">Duration</p>
                  <p className="mt-0.5 font-mono text-base font-medium tabular-nums text-[#17201B]">
                    {formatDuration(walk.estimatedMinutes)}
                  </p>
                </div>
              </div>

              <div className="space-y-3 text-sm">
                <div className="flex items-start gap-2.5">
                  <Calendar className="mt-0.5 h-4 w-4 shrink-0 text-[#526058]" />
                  <div>
                    <p className="font-medium text-[#17201B]">{formatWalkDate(walk.date)} at {walk.time}</p>
                    <p className="text-xs text-[#64736A]">Led by {walk.leader}</p>
                  </div>
                </div>
                <div className="flex items-start gap-2.5">
                  <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-[#526058]" />
                  <div className="min-w-0">
                    <p className="font-medium text-[#17201B]">{walk.locationName}</p>
                    {walk.meetingPoint && <p className="text-xs text-[#526058]">{walk.meetingPoint}</p>}
                    <p className="mt-0.5 font-mono text-[11px] tabular-nums text-[#7A877F]">
                      {formatCoordinates(walk.coordinates.lat, walk.coordinates.lng)}
                    </p>
                    <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                      <a
                        href={buildGoogleMapsUrl(walk.coordinates.lat, walk.coordinates.lng)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 font-medium text-[#1F5A3F] hover:underline"
                      >
                        <span>Google Maps</span>
                        <ExternalLink className="h-3 w-3 shrink-0" />
                      </a>
                    </div>
                  </div>
                </div>
                {route && (
                  <div className="flex items-start gap-2.5">
                    <Clock className="mt-0.5 h-4 w-4 shrink-0 text-[#526058]" />
                    <div>
                      <p className="font-medium text-[#17201B]">Route: {route.name}</p>
                      <p className="text-xs text-[#64736A]">
                        {route.isLoop ? 'Circular loop' : 'Linear route'} · uploaded by {route.uploadedBy}
                      </p>
                    </div>
                  </div>
                )}
              </div>

              {walk.description && (
                <div className="border-t border-[#EAECE7] pt-4">
                  <h3 className="text-xs font-medium text-[#64736A]">About this walk</h3>
                  <p className="mt-1.5 text-sm leading-relaxed text-[#2C3731]">{walk.description}</p>
                </div>
              )}

              <div className="border-t border-[#EAECE7] pt-4">
                <h3 className="text-xs font-medium text-[#64736A] tabular-nums">
                  Interested walkers ({walk.interestedMembers.length})
                </h3>
                {walk.interestedMembers.length === 0 ? (
                  <p className="mt-1.5 text-sm text-[#64736A]">
                    No one has marked interest yet. Be the first to join.
                  </p>
                ) : (
                  <p className="mt-1.5 text-sm leading-relaxed text-[#17201B]">
                    {walk.interestedMembers.join(', ')}
                  </p>
                )}
              </div>
            </div>

            <div className="space-y-4 lg:col-span-7">
              <RouteMap
                walks={route ? [] : [walk]}
                selectedWalkId={walk.id}
                activeRoute={route}
                hoveredPointIndex={hoveredIdx}
                heightClassName="h-[300px]"
                unit={unit}
                defaultCenter={walk.coordinates}
                defaultZoom={12}
                compactControls
              />
              {route && (
                <ElevationChart
                  points={route.points}
                  unit={unit}
                  hoveredIndex={hoveredIdx}
                  onHoverIndex={setHoveredIdx}
                />
              )}
            </div>
          </div>

          <section
            aria-labelledby="walk-history-heading"
            className="mt-7 border-t border-[#EAECE7] pt-5"
          >
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h3
                id="walk-history-heading"
                className="inline-flex items-center gap-2 text-sm font-semibold text-[#17201B] tabular-nums"
              >
                <History className="h-4 w-4 text-[#1F5A3F]" />
                <span>Update history ({fullHistory.length})</span>
              </h3>
              {fullHistory.length > 3 && (
                <button
                  type="button"
                  onClick={() => setShowAllHistory((s) => !s)}
                  className="text-xs font-medium text-[#1F5A3F] hover:underline"
                >
                  {showAllHistory ? 'Show recent only' : `Show all ${fullHistory.length} updates`}
                </button>
              )}
            </div>

            <ol className="space-y-2.5">
              {visibleHistory.map((entry) => {
                const when = formatCommentTime(entry.at);
                return (
                  <li
                    key={entry.id}
                    className="rounded-xl border border-[#E3E7E1] bg-[#FAFBF9] px-4 py-3 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                        <span
                          className={`font-semibold ${
                            entry.type === 'status' &&
                            entry.changes?.some((c) => c.field === 'status' && c.to === 'cancelled')
                              ? 'text-[#A63A2B]'
                              : 'text-[#17201B]'
                          }`}
                        >
                          {entry.summary}
                        </span>
                        <span className="text-[#64736A]">
                          by <strong className="font-medium text-[#3B4941]">{entry.actorName}</strong>
                        </span>
                        {entry.notifiedCount && entry.notifiedCount > 0 ? (
                          <span className="inline-flex items-center gap-1 text-[#1F5A3F]">
                            <Mail className="h-3 w-3" />
                            <span>
                              Emailed {entry.notifiedCount} walker{entry.notifiedCount === 1 ? '' : 's'}
                            </span>
                          </span>
                        ) : entry.emailRequested ? (
                          <span className="inline-flex items-center gap-1 text-[#526058]">
                            <Mail className="h-3 w-3" />
                            <span>Email notification requested</span>
                          </span>
                        ) : null}
                      </div>
                      {when && (
                        <time dateTime={entry.at} className="text-[#64736A] tabular-nums">
                          {when}
                        </time>
                      )}
                    </div>

                    {entry.note && (
                      <p className="mt-1.5 text-sm text-[#2C3731]">{entry.note}</p>
                    )}

                    {entry.changes && entry.changes.length > 0 && (
                      <ul className="mt-2 space-y-1 border-t border-[#ECEFE9] pt-2 text-xs text-[#526058]">
                        {entry.changes.map((ch, idx) => (
                          <li key={`${entry.id}-${ch.field}-${idx}`} className="flex flex-wrap gap-x-1.5">
                            <span className="font-medium text-[#3B4941]">{ch.label}:</span>
                            <span className="line-through decoration-[#8E2B1E]/50 text-[#7A877F]">
                              {ch.from}
                            </span>
                            <span aria-hidden="true">→</span>
                            <span className="font-medium text-[#17201B]">{ch.to}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </li>
                );
              })}
            </ol>
          </section>

          <section
            aria-labelledby="walk-comments-heading"
            className="mt-7 border-t border-[#EAECE7] pt-5"
          >
            <div className="mb-4 flex items-center justify-between gap-2">
              <h3
                id="walk-comments-heading"
                className="inline-flex items-center gap-2 text-sm font-semibold text-[#17201B] tabular-nums"
              >
                <MessageSquare className="h-4 w-4 text-[#1F5A3F]" />
                <span>Comments ({comments.length})</span>
              </h3>
            </div>

            {comments.length === 0 ? (
              <p className="mb-4 rounded-xl border border-dashed border-[#D4DAD2] bg-[#F8FAF7] px-4 py-4 text-sm text-[#64736A]">
                No comments yet. Ask about parking, pace, lifts, or trail conditions.
              </p>
            ) : (
              <ul className="mb-4 space-y-3">
                {comments.map((comment) => {
                  const isLeader =
                    !comment.isAdmin &&
                    comment.authorName.trim().toLowerCase() === walk.leader.trim().toLowerCase();
                  const canDeleteComment =
                    canManage ||
                    (Boolean(currentMemberId) &&
                      Boolean(comment.authorId) &&
                      comment.authorId === currentMemberId);
                  const timestamp = formatCommentTime(comment.createdAt);

                  return (
                    <li
                      key={comment.id}
                      className="rounded-xl border border-[#E3E7E1] bg-[#FAFBF9] px-4 py-3"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                          <span className="font-semibold text-[#17201B]">{comment.authorName}</span>
                          {comment.isAdmin && (
                            <span className="font-medium text-[#1F5A3F]">Admin</span>
                          )}
                          {isLeader && (
                            <span className="font-medium text-[#1F5A3F]">Leader</span>
                          )}
                          {timestamp && (
                            <>
                              <span aria-hidden="true" className="text-[#9BA69E]">·</span>
                              <time dateTime={comment.createdAt} className="text-[#64736A] tabular-nums">
                                {timestamp}
                              </time>
                            </>
                          )}
                        </div>
                        {canDeleteComment && (
                          <button
                            type="button"
                            disabled={deletingCommentId === comment.id}
                            onClick={() => void handleDeleteCommentClick(comment.id)}
                            className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-medium text-[#8E2B1E] transition-colors hover:bg-[#FBECEB] disabled:opacity-50"
                          >
                            <Trash2 className="h-3 w-3" />
                            <span>{deletingCommentId === comment.id ? 'Removing…' : 'Delete'}</span>
                          </button>
                        )}
                      </div>
                      <p className="mt-1.5 whitespace-pre-wrap break-words text-sm leading-relaxed text-[#2C3731]">
                        {comment.body}
                      </p>
                    </li>
                  );
                })}
              </ul>
            )}

            {commentError && (
              <p
                role="alert"
                className="mb-3 rounded-lg border border-[#EBC7C2] bg-[#FBECEB] px-3 py-2 text-xs text-[#8E2B1E]"
              >
                {commentError}
              </p>
            )}

            {isSignedIn ? (
              <form onSubmit={(e) => void handleSubmitComment(e)} className="space-y-2">
                <label htmlFor="walk-comment-input" className="sr-only">
                  Add a comment
                </label>
                <textarea
                  id="walk-comment-input"
                  rows={2}
                  maxLength={1000}
                  value={commentText}
                  onChange={(e) => setCommentText(e.target.value)}
                  onKeyDown={(e) => {
                    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                      e.preventDefault();
                      void handleSubmitComment(e);
                    }
                  }}
                  placeholder={`Write a comment as ${walkerName || 'member'}…`}
                  className="w-full resize-y rounded-xl border border-[#D4DAD2] bg-white px-3.5 py-2.5 text-sm text-[#17201B] placeholder:text-[#7A877F] focus:border-[#1F5A3F] focus:outline-none focus:ring-2 focus:ring-[#1F5A3F]/15"
                />
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs text-[#7A877F] tabular-nums">
                    {commentText.length >= 800
                      ? `${1000 - commentText.length} characters left`
                      : 'Tip: Ctrl+Enter to post'}
                  </span>
                  <button
                    type="submit"
                    disabled={commentBusy || !commentText.trim()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#1F5A3F] px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-[#174631] disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <span>{commentBusy ? 'Posting…' : 'Post comment'}</span>
                  </button>
                </div>
              </form>
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#DCE1DA] bg-[#F8FAF7] px-4 py-3 text-sm text-[#526058]">
                <span>Sign in with your member email and ID to join the discussion.</span>
                <button
                  type="button"
                  onClick={() => onOpenSignIn('Sign in with your member email and ID to post a comment.')}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#1F5A3F] px-3.5 py-1.5 text-xs font-medium text-white transition-colors hover:bg-[#174631] whitespace-nowrap shrink-0"
                >
                  <LogIn className="h-3.5 w-3.5" />
                  <span>Sign in to comment</span>
                </button>
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}

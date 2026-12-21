import { useState } from 'react';
import {
  Calendar,
  Check,
  Clock,
  Download,
  MapPin,
  Pencil,
  Share2,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import type { GpxRoute, Walk } from '../types';
import {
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
  unit: 'km' | 'mi';
  apiAvailable: boolean;
  onClose: () => void;
  onToggleInterest: (walkId: string) => void;
  onEdit: (walk: Walk) => void;
  onDelete: (walkId: string) => void;
}

export function WalkDetailModal({
  walk,
  route,
  walkerName,
  unit,
  apiAvailable,
  onClose,
  onToggleInterest,
  onEdit,
  onDelete,
}: WalkDetailModalProps) {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const [copied, setCopied] = useState(false);

  if (!walk) return null;

  const isInterested = walk.interestedMembers.includes(walkerName);

  const handleShare = async () => {
    const summary = `${walk.title}\n${formatWalkDate(walk.date)} at ${walk.time}\nLeader: ${walk.leader}\nMeeting point: ${walk.locationName}${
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

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#121915]/50 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="walk-detail-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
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
            <p className="text-xs font-medium text-white/85">
              {formatWalkDate(walk.date)} · {walk.time} · {walk.difficulty}
            </p>
            <h2 id="walk-detail-title" className="mt-1 text-2xl font-semibold leading-tight text-white">
              {walk.title}
            </h2>
          </div>
        </div>

        <div className="overflow-y-auto px-6 py-5">
          {/* Primary action bar */}
          <div className="mb-6 flex flex-wrap items-center justify-between gap-3 border-b border-[#EAECE7] pb-4">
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

            <div className="flex items-center gap-1">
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
          </div>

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
                  <div>
                    <p className="font-medium text-[#17201B]">{walk.locationName}</p>
                    {walk.meetingPoint && <p className="text-xs text-[#526058]">{walk.meetingPoint}</p>}
                    <p className="mt-0.5 font-mono text-[11px] tabular-nums text-[#7A877F]">
                      {formatCoordinates(walk.coordinates.lat, walk.coordinates.lng)}
                    </p>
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
                apiAvailable={apiAvailable}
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
        </div>
      </div>
    </div>
  );
}

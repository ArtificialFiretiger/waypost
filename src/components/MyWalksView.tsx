import { Download, LogIn, LogOut } from 'lucide-react';
import type { ClubData, MemberPublic, Walk } from '../types';
import { formatDistance, formatWalkDate } from '../utils/gpx';
import { exportClubJson } from '../utils/storage';

interface MyWalksViewProps {
  clubData: ClubData;
  currentMember: MemberPublic | null;
  isAdmin: boolean;
  canManageWalk: (walk: Walk) => boolean;
  onOpenSignIn: () => void;
  onSignOut: () => void;
  onUpdateUnit: (unit: 'km' | 'mi') => void;
  onOpenWalk: (walk: Walk) => void;
  onToggleInterest: (walkId: string) => void;
}

function formatUpdatedDate(iso?: string): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}

export function MyWalksView({
  clubData,
  currentMember,
  isAdmin,
  canManageWalk,
  onOpenSignIn,
  onSignOut,
  onUpdateUnit,
  onOpenWalk,
  onToggleInterest,
}: MyWalksViewProps) {
  const activeName = currentMember?.name ?? (isAdmin ? 'Admin' : '');

  const interestedWalks = activeName
    ? clubData.walks.filter((w) => w.interestedMembers.includes(activeName))
    : [];

  const leadingWalks = currentMember
    ? clubData.walks.filter(
        (w) =>
          w.leader.toLowerCase() === currentMember.name.toLowerCase() ||
          w.createdById === currentMember.id ||
          w.createdBy.toLowerCase() === currentMember.name.toLowerCase()
      )
    : isAdmin
      ? clubData.walks
      : [];

  return (
    <main className="mx-auto max-w-[1040px] px-5 py-8 sm:px-8">
      <div className="mb-8 border-b border-[#DCE1DA] pb-6">
        <h1 className="text-3xl font-semibold tracking-tight text-[#17201B]">My walks</h1>
        <p className="mt-1.5 text-sm text-[#526058]">
          Check the latest status of walks you have marked interest in, manage walks you own or lead, and export the schedule.
        </p>
      </div>

      {/* Account & unit preferences */}
      <section className="mb-8 rounded-xl border border-[#DCE1DA] bg-white p-6">
        <div className="grid gap-6 md:grid-cols-2">
          <div>
            <span className="block text-sm font-medium text-[#17201B]">Signed-in account</span>
            {isAdmin ? (
              <div className="mt-2 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#CFE0D5] bg-[#EEF5F0] px-4 py-3">
                <div>
                  <p className="text-sm font-semibold text-[#1F5A3F]">Admin</p>
                  <p className="text-xs text-[#3B5948]">Full permission to edit, cancel, or delete any walk.</p>
                </div>
                <button
                  type="button"
                  onClick={onSignOut}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#C6D8CC] bg-white px-3 py-1.5 text-xs font-medium text-[#17201B] hover:bg-[#F3F5F1] whitespace-nowrap shrink-0"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  <span>Sign out</span>
                </button>
              </div>
            ) : currentMember ? (
              <div className="mt-2 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#DCE1DA] bg-[#F8FAF7] px-4 py-3">
                <div>
                  <p className="text-sm font-semibold text-[#17201B]">{currentMember.name}</p>
                  <p className="font-mono text-xs text-[#64736A]">Member ID: {currentMember.id}</p>
                </div>
                <button
                  type="button"
                  onClick={onSignOut}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#D4DAD2] bg-white px-3 py-1.5 text-xs font-medium text-[#526058] hover:bg-[#F3F5F1] hover:text-[#17201B] whitespace-nowrap shrink-0"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  <span>Sign out</span>
                </button>
              </div>
            ) : (
              <div className="mt-2 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#DCE1DA] bg-[#F8FAF7] px-4 py-3">
                <p className="text-xs text-[#526058]">
                  Sign in with your email and member ID to track interested walks and status updates.
                </p>
                <button
                  type="button"
                  onClick={onOpenSignIn}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#1F5A3F] px-3.5 py-2 text-xs font-medium text-white hover:bg-[#174631] whitespace-nowrap shrink-0"
                >
                  <LogIn className="h-3.5 w-3.5" />
                  <span>Sign in</span>
                </button>
              </div>
            )}
          </div>

          <div>
            <span className="block text-sm font-medium text-[#17201B]">Distance & elevation units</span>
            <p className="mt-0.5 text-xs text-[#64736A]">
              Applies across walk cards, GPX routes, and elevation profiles.
            </p>
            <div className="mt-3 inline-flex items-center gap-1 rounded-lg bg-[#EAEEE8] p-1">
              <button
                type="button"
                onClick={() => onUpdateUnit('km')}
                className={`rounded-md px-4 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                  clubData.unitSystem === 'km'
                    ? 'bg-white text-[#17201B] shadow-xs'
                    : 'text-[#526058] hover:text-[#17201B]'
                }`}
              >
                Kilometres & metres
              </button>
              <button
                type="button"
                onClick={() => onUpdateUnit('mi')}
                className={`rounded-md px-4 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                  clubData.unitSystem === 'mi'
                    ? 'bg-white text-[#17201B] shadow-xs'
                    : 'text-[#526058] hover:text-[#17201B]'
                }`}
              >
                Miles & feet
              </button>
            </div>
          </div>
        </div>
      </section>

      <div className="grid gap-8 md:grid-cols-2">
        <section>
          <h2 className="mb-3 text-lg font-semibold text-[#17201B] tabular-nums">
            Marked interested ({interestedWalks.length})
          </h2>
          {!currentMember && !isAdmin ? (
            <div className="rounded-xl border border-[#DCE1DA] bg-white p-6 text-sm text-[#64736A]">
              Sign in above to view walks you have marked interest in and any status updates.
            </div>
          ) : interestedWalks.length === 0 ? (
            <div className="rounded-xl border border-[#DCE1DA] bg-white p-6 text-sm text-[#64736A]">
              You have not indicated interest in any walks yet.
            </div>
          ) : (
            <div className="divide-y divide-[#EAECE7] overflow-hidden rounded-xl border border-[#DCE1DA] bg-white">
              {interestedWalks.map((walk) => {
                const isCancelled = walk.status === 'cancelled';
                const updatedLabel = formatUpdatedDate(walk.statusUpdatedAt);
                return (
                  <div
                    key={walk.id}
                    className={`flex items-start justify-between gap-3 px-4 py-3.5 ${
                      isCancelled ? 'bg-[#FDF5F4]' : ''
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => onOpenWalk(walk)}
                      className="min-w-0 flex-1 text-left"
                    >
                      <p className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-[#64736A]">
                        <span>
                          {formatWalkDate(walk.date)} · {walk.time}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span
                          className={`font-semibold ${
                            isCancelled ? 'text-[#A63A2B]' : 'text-[#1F5A3F]'
                          }`}
                        >
                          {isCancelled ? 'Cancelled' : 'Scheduled'}
                        </span>
                        {updatedLabel && (
                          <span className="text-[#7A877F]">(updated {updatedLabel})</span>
                        )}
                      </p>
                      <p
                        className={`mt-0.5 truncate text-sm font-semibold hover:text-[#1F5A3F] ${
                          isCancelled ? 'text-[#7A2A20] line-through decoration-[#A63A2B]/60' : 'text-[#17201B]'
                        }`}
                      >
                        {walk.title}
                      </p>
                      <p className="mt-0.5 font-mono text-xs tabular-nums text-[#526058]">
                        {formatDistance(walk.distanceKm, clubData.unitSystem)} · Leader: {walk.leader}
                      </p>
                      {walk.statusNote && (
                        <p
                          className={`mt-1 text-xs leading-snug ${
                            isCancelled ? 'text-[#8E2B1E]' : 'text-[#3B5948]'
                          }`}
                        >
                          {walk.statusNote}
                        </p>
                      )}
                    </button>
                    <div className="flex flex-col items-end gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => onToggleInterest(walk.id)}
                        className="rounded-lg border border-[#D4DAD2] bg-white px-2.5 py-1.5 text-xs font-medium text-[#526058] hover:bg-[#F3F5F1] hover:text-[#17201B] whitespace-nowrap"
                      >
                        Remove
                      </button>
                      {canManageWalk(walk) && (
                        <button
                          type="button"
                          onClick={() => onOpenWalk(walk)}
                          className="text-[11px] font-medium text-[#1F5A3F] hover:underline whitespace-nowrap"
                        >
                          Update status
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        <section>
          <h2 className="mb-3 text-lg font-semibold text-[#17201B] tabular-nums">
            {isAdmin ? `All walks (${leadingWalks.length})` : `Walks you own or lead (${leadingWalks.length})`}
          </h2>
          {!currentMember && !isAdmin ? (
            <div className="rounded-xl border border-[#DCE1DA] bg-white p-6 text-sm text-[#64736A]">
              Sign in above to manage walks you own or lead.
            </div>
          ) : leadingWalks.length === 0 ? (
            <div className="rounded-xl border border-[#DCE1DA] bg-white p-6 text-sm text-[#64736A]">
              You do not own or lead any walks yet.
            </div>
          ) : (
            <div className="divide-y divide-[#EAECE7] overflow-hidden rounded-xl border border-[#DCE1DA] bg-white">
              {leadingWalks.map((walk) => {
                const isCancelled = walk.status === 'cancelled';
                return (
                  <button
                    key={walk.id}
                    type="button"
                    onClick={() => onOpenWalk(walk)}
                    className="block w-full px-4 py-3.5 text-left transition-colors hover:bg-[#F8FAF7]"
                  >
                    <p className="text-xs text-[#64736A]">
                      {formatWalkDate(walk.date)} · {walk.time} · {walk.difficulty} ·{' '}
                      <span
                        className={`font-semibold ${
                          isCancelled ? 'text-[#A63A2B]' : 'text-[#1F5A3F]'
                        }`}
                      >
                        {isCancelled ? 'Cancelled' : 'Scheduled'}
                      </span>
                    </p>
                    <p className="mt-0.5 text-sm font-semibold text-[#17201B]">{walk.title}</p>
                    <p className="mt-0.5 font-mono text-xs tabular-nums text-[#526058]">
                      {walk.interestedMembers.length} interested · {walk.locationName}
                    </p>
                  </button>
                );
              })}
            </div>
          )}
        </section>
      </div>

      <section className="mt-8 rounded-xl border border-[#DCE1DA] bg-white p-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-[#17201B]">Download schedule copy</h2>
            <p className="mt-1 text-xs text-[#526058]">
              Walks and GPX routes are saved on the server in JSON files. Use the Admin tab to import backups or add members.
            </p>
          </div>
          <button
            type="button"
            onClick={() => exportClubJson(clubData)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#D4DAD2] px-3.5 py-2 text-xs font-medium text-[#17201B] hover:bg-[#F3F5F1] whitespace-nowrap shrink-0"
          >
            <Download className="h-3.5 w-3.5 text-[#1F5A3F]" />
            <span>Export JSON</span>
          </button>
        </div>
      </section>
    </main>
  );
}

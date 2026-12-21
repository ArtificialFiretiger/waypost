import { useState } from 'react';
import { Check, Download } from 'lucide-react';
import type { ClubData, MemberPublic, Walk } from '../types';
import { formatDistance, formatWalkDate } from '../utils/gpx';
import { exportClubJson } from '../utils/storage';

interface MyWalksViewProps {
  clubData: ClubData;
  members: MemberPublic[];
  onUpdateWalkerName: (name: string) => void;
  onUpdateUnit: (unit: 'km' | 'mi') => void;
  onOpenWalk: (walk: Walk) => void;
  onToggleInterest: (walkId: string) => void;
}

export function MyWalksView({
  clubData,
  members,
  onUpdateWalkerName,
  onUpdateUnit,
  onOpenWalk,
  onToggleInterest,
}: MyWalksViewProps) {
  const [nameInput, setNameInput] = useState(clubData.walkerName);
  const [savedNotice, setSavedNotice] = useState(false);

  const interestedWalks = clubData.walks.filter((w) =>
    w.interestedMembers.includes(clubData.walkerName)
  );
  const leadingWalks = clubData.walks.filter(
    (w) => w.leader.toLowerCase() === clubData.walkerName.toLowerCase()
  );

  const handleSaveName = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = nameInput.trim();
    if (!cleaned) return;
    onUpdateWalkerName(cleaned);
    setSavedNotice(true);
    window.setTimeout(() => setSavedNotice(false), 1800);
  };

  return (
    <main className="mx-auto max-w-[1040px] px-5 py-8 sm:px-8">
      <div className="mb-8 border-b border-[#DCE1DA] pb-6">
        <h1 className="text-3xl font-semibold tracking-tight text-[#17201B]">My walks</h1>
        <p className="mt-1.5 text-sm text-[#526058]">
          Pick your walker profile, review walks you have marked interest in, and export the club schedule.
        </p>
      </div>

      {/* Profile & preferences */}
      <section className="mb-8 rounded-xl border border-[#DCE1DA] bg-white p-6">
        <div className="grid gap-6 md:grid-cols-2">
          <form onSubmit={handleSaveName}>
            <label htmlFor="my-walker-name" className="block text-sm font-medium text-[#17201B]">
              Your walker name
            </label>
            <p className="mt-0.5 text-xs text-[#64736A]">
              Used when marking interest in walks, leading walks, or sharing GPX routes.
            </p>
            <div className="mt-3 flex items-center gap-2">
              <input
                id="my-walker-name"
                type="text"
                value={nameInput}
                onChange={(e) => setNameInput(e.target.value)}
                className="flex-1 rounded-lg border border-[#D4DAD2] bg-white px-3 py-2 text-sm text-[#17201B] focus:border-[#1F5A3F] focus:outline-none focus:ring-2 focus:ring-[#1F5A3F]/15"
              />
              <button
                type="submit"
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#1F5A3F] px-4 py-2 text-sm font-medium text-white hover:bg-[#174631] whitespace-nowrap shrink-0"
              >
                {savedNotice && <Check className="h-4 w-4" />}
                <span>{savedNotice ? 'Saved' : 'Save'}</span>
              </button>
            </div>
            {members.length > 0 && (
              <div className="mt-3 flex flex-wrap items-center gap-1.5 text-xs text-[#64736A]">
                <span>Switch member:</span>
                {members.slice(0, 6).map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => {
                      setNameInput(m.name);
                      onUpdateWalkerName(m.name);
                    }}
                    className={`rounded-md px-2 py-0.5 transition-colors ${
                      clubData.walkerName === m.name
                        ? 'bg-[#E5EFE9] font-medium text-[#1F5A3F]'
                        : 'hover:bg-[#F1F4F0] hover:text-[#17201B]'
                    }`}
                  >
                    {m.name}
                  </button>
                ))}
              </div>
            )}
          </form>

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
          {interestedWalks.length === 0 ? (
            <div className="rounded-xl border border-[#DCE1DA] bg-white p-6 text-sm text-[#64736A]">
              You have not indicated interest in any walks yet.
            </div>
          ) : (
            <div className="divide-y divide-[#EAECE7] overflow-hidden rounded-xl border border-[#DCE1DA] bg-white">
              {interestedWalks.map((walk) => (
                <div key={walk.id} className="flex items-center justify-between gap-3 px-4 py-3.5">
                  <button
                    type="button"
                    onClick={() => onOpenWalk(walk)}
                    className="min-w-0 flex-1 text-left"
                  >
                    <p className="text-xs text-[#64736A]">
                      {formatWalkDate(walk.date)} · {walk.time}
                    </p>
                    <p className="truncate text-sm font-semibold text-[#17201B] hover:text-[#1F5A3F]">
                      {walk.title}
                    </p>
                    <p className="mt-0.5 font-mono text-xs tabular-nums text-[#526058]">
                      {formatDistance(walk.distanceKm, clubData.unitSystem)} · Leader: {walk.leader}
                    </p>
                  </button>
                  <button
                    type="button"
                    onClick={() => onToggleInterest(walk.id)}
                    className="rounded-lg border border-[#D4DAD2] px-2.5 py-1.5 text-xs font-medium text-[#526058] hover:bg-[#F3F5F1] hover:text-[#17201B] whitespace-nowrap shrink-0"
                  >
                    Remove
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>

        <section>
          <h2 className="mb-3 text-lg font-semibold text-[#17201B] tabular-nums">
            Walks you lead ({leadingWalks.length})
          </h2>
          {leadingWalks.length === 0 ? (
            <div className="rounded-xl border border-[#DCE1DA] bg-white p-6 text-sm text-[#64736A]">
              You are not currently listed as the leader for any walks.
            </div>
          ) : (
            <div className="divide-y divide-[#EAECE7] overflow-hidden rounded-xl border border-[#DCE1DA] bg-white">
              {leadingWalks.map((walk) => (
                <button
                  key={walk.id}
                  type="button"
                  onClick={() => onOpenWalk(walk)}
                  className="block w-full px-4 py-3.5 text-left transition-colors hover:bg-[#F8FAF7]"
                >
                  <p className="text-xs text-[#64736A]">
                    {formatWalkDate(walk.date)} · {walk.time} · {walk.difficulty}
                  </p>
                  <p className="text-sm font-semibold text-[#17201B]">{walk.title}</p>
                  <p className="mt-0.5 font-mono text-xs tabular-nums text-[#526058]">
                    {walk.interestedMembers.length} interested · {walk.locationName}
                  </p>
                </button>
              ))}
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

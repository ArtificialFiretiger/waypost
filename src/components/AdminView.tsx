import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Download,
  Lock,
  LogOut,
  RotateCcw,
  ShieldCheck,
  Trash2,
  Upload,
  UserPlus,
} from 'lucide-react';
import type { ClubData, GpxRoute, Member, MemberPublic, Walk } from '../types';
import { api, type AdminStatusResponse } from '../utils/api';
import { exportClubJson } from '../utils/storage';

interface AdminViewProps {
  walks: Walk[];
  routes: GpxRoute[];
  unitSystem: 'km' | 'mi';
  walkerName: string;
  adminToken: string | null;
  onAdminTokenChange: (token: string | null) => void;
  onMembersChanged: (members: MemberPublic[]) => void;
  onDataReplaced: (walks: Walk[], routes: GpxRoute[], members: MemberPublic[]) => void;
}

export function AdminView({
  walks,
  routes,
  unitSystem,
  walkerName,
  adminToken,
  onAdminTokenChange,
  onMembersChanged,
  onDataReplaced,
}: AdminViewProps) {
  const [status, setStatus] = useState<AdminStatusResponse | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(true);

  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [authBusy, setAuthBusy] = useState(false);

  const [members, setMembers] = useState<Member[]>([]);
  const [loadingMembers, setLoadingMembers] = useState(false);
  const [memberQuery, setMemberQuery] = useState('');

  const [newName, setNewName] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [newId, setNewId] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [formSuccess, setFormSuccess] = useState<string | null>(null);
  const [savingMember, setSavingMember] = useState(false);

  const [adminMessage, setAdminMessage] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const refreshStatus = useCallback(async () => {
    setLoadingStatus(true);
    setAuthError(null);
    try {
      const next = await api.adminStatus(adminToken);
      setStatus(next);
      if (adminToken && !next.authenticated) {
        onAdminTokenChange(null);
      }
    } catch (err) {
      setStatus({ configured: true, envOverride: false, authenticated: false });
      setAuthError(
        err instanceof Error ? err.message : 'Unable to reach the admin API on the server.'
      );
    } finally {
      setLoadingStatus(false);
    }
  }, [adminToken, onAdminTokenChange]);

  const loadMembers = useCallback(
    async (token: string) => {
      setLoadingMembers(true);
      try {
        const list = await api.adminListMembers(token);
        setMembers(list);
        onMembersChanged(list.map((m) => ({ id: m.id, name: m.name })));
      } catch (err) {
        setAuthError(err instanceof Error ? err.message : 'Unable to load members.');
        onAdminTokenChange(null);
      } finally {
        setLoadingMembers(false);
      }
    },
    [onAdminTokenChange, onMembersChanged]
  );

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus]);

  useEffect(() => {
    if (adminToken && status?.authenticated) {
      void loadMembers(adminToken);
    }
  }, [adminToken, status?.authenticated, loadMembers]);

  const handleSetup = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    if (password.length < 6) {
      setAuthError('Choose a password of at least 6 characters.');
      return;
    }
    if (password !== confirmPassword) {
      setAuthError('Passwords do not match.');
      return;
    }
    setAuthBusy(true);
    try {
      const { token } = await api.adminSetup(password);
      setPassword('');
      setConfirmPassword('');
      onAdminTokenChange(token);
      setStatus({ configured: true, envOverride: false, authenticated: true });
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Could not set admin password.');
    } finally {
      setAuthBusy(false);
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    setAuthBusy(true);
    try {
      const { token } = await api.adminLogin(password);
      setPassword('');
      onAdminTokenChange(token);
      setStatus((prev) =>
        prev ? { ...prev, authenticated: true } : { configured: true, envOverride: false, authenticated: true }
      );
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Sign-in failed.');
    } finally {
      setAuthBusy(false);
    }
  };

  const handleLogout = async () => {
    if (adminToken) {
      try {
        await api.adminLogout(adminToken);
      } catch {
        // Ignore network error on logout
      }
    }
    setMembers([]);
    onAdminTokenChange(null);
    setStatus((prev) => (prev ? { ...prev, authenticated: false } : null));
  };

  const handleAddMember = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adminToken) return;
    setFormError(null);
    setFormSuccess(null);

    setSavingMember(true);
    try {
      const created = await api.adminAddMember(adminToken, {
        name: newName.trim(),
        email: newEmail.trim(),
        ...(newId.trim() ? { id: newId.trim() } : {}),
      });
      const updated = [...members, created];
      setMembers(updated);
      onMembersChanged(updated.map((m) => ({ id: m.id, name: m.name })));
      setNewName('');
      setNewEmail('');
      setNewId('');
      setFormSuccess(`Added ${created.name} (ID ${created.id}).`);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Could not add member.');
    } finally {
      setSavingMember(false);
    }
  };

  const handleDeleteMember = async (id: string) => {
    if (!adminToken) return;
    setFormError(null);
    try {
      await api.adminDeleteMember(adminToken, id);
      const updated = members.filter((m) => m.id !== id);
      setMembers(updated);
      onMembersChanged(updated.map((m) => ({ id: m.id, name: m.name })));
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Could not remove member.');
    }
  };

  const handleImport = async (file: File) => {
    if (!adminToken) return;
    setAdminMessage(null);
    try {
      const raw = await file.text();
      const parsed = JSON.parse(raw) as Partial<ClubData>;
      if (!Array.isArray(parsed.walks) || !Array.isArray(parsed.routes)) {
        throw new Error('Backup JSON must include walks and routes arrays.');
      }
      const res = await api.adminImportBackup(adminToken, {
        walks: parsed.walks,
        routes: parsed.routes,
      });
      onDataReplaced(
        res.walks,
        res.routes,
        members.map((m) => ({ id: m.id, name: m.name }))
      );
      setAdminMessage(`Imported ${res.walks.length} walks and ${res.routes.length} routes to server storage.`);
    } catch (err) {
      setAdminMessage(err instanceof Error ? err.message : 'Could not import JSON backup.');
    }
  };

  const handleReset = async () => {
    if (!adminToken) return;
    setAdminMessage(null);
    try {
      const res = await api.adminResetSamples(adminToken);
      onDataReplaced(res.walks, res.routes, res.members);
      await loadMembers(adminToken);
      setAdminMessage('Restored sample walks, routes, and members (including Mike Griffin, ID 3833).');
    } catch (err) {
      setAdminMessage(err instanceof Error ? err.message : 'Could not reset sample data.');
    }
  };

  const filteredMembers = useMemo(() => {
    const q = memberQuery.trim().toLowerCase();
    if (!q) return members;
    return members.filter(
      (m) =>
        m.name.toLowerCase().includes(q) ||
        m.email.toLowerCase().includes(q) ||
        m.id.toLowerCase().includes(q)
    );
  }, [members, memberQuery]);

  if (loadingStatus) {
    return (
      <main className="mx-auto max-w-[1040px] px-5 py-12 sm:px-8">
        <div className="h-40 animate-pulse rounded-xl border border-[#DCE1DA] bg-white" />
      </main>
    );
  }

  if (!adminToken || !status?.authenticated) {
    const needsSetup = !status?.configured;
    return (
      <main className="mx-auto max-w-[520px] px-5 py-14 sm:px-8">
        <div className="rounded-2xl border border-[#DCE1DA] bg-white p-8">
          <div className="mb-5 flex h-11 w-11 items-center justify-center rounded-xl bg-[#E8F0EB] text-[#1F5A3F]">
            <Lock className="h-5 w-5" />
          </div>
          <h1 className="text-2xl font-semibold tracking-tight text-[#17201B]">
            {needsSetup ? 'Set up admin access' : 'Admin sign-in'}
          </h1>
          <p className="mt-2 text-sm leading-relaxed text-[#526058]">
            {needsSetup
              ? 'No admin password has been configured yet. Create one now to manage club members and server-side JSON backups.'
              : 'Enter the admin password to view member email addresses, add new members, and manage server data.'}
          </p>

          <form onSubmit={needsSetup ? handleSetup : handleLogin} className="mt-6 space-y-4">
            <div>
              <label htmlFor="admin-password" className="mb-1 block text-xs font-medium text-[#3B4941]">
                {needsSetup ? 'New admin password' : 'Admin password'}
              </label>
              <input
                id="admin-password"
                type="password"
                required
                minLength={needsSetup ? 6 : 1}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={needsSetup ? 'At least 6 characters' : 'Enter password'}
                className="w-full rounded-lg border border-[#D4DAD2] bg-white px-3 py-2.5 text-sm text-[#17201B] focus:border-[#1F5A3F] focus:outline-none focus:ring-2 focus:ring-[#1F5A3F]/15"
              />
            </div>

            {needsSetup && (
              <div>
                <label htmlFor="admin-password-confirm" className="mb-1 block text-xs font-medium text-[#3B4941]">
                  Confirm password
                </label>
                <input
                  id="admin-password-confirm"
                  type="password"
                  required
                  minLength={6}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Re-enter password"
                  className="w-full rounded-lg border border-[#D4DAD2] bg-white px-3 py-2.5 text-sm text-[#17201B] focus:border-[#1F5A3F] focus:outline-none focus:ring-2 focus:ring-[#1F5A3F]/15"
                />
              </div>
            )}

            {authError && (
              <p role="alert" className="text-sm text-[#A63A2B]">
                {authError}
              </p>
            )}

            <button
              type="submit"
              disabled={authBusy}
              className="w-full rounded-lg bg-[#1F5A3F] px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-[#174631] disabled:opacity-60"
            >
              {authBusy ? 'Please wait…' : needsSetup ? 'Create admin password' : 'Sign in to Admin'}
            </button>
          </form>

          <p className="mt-5 text-xs text-[#64736A]">
            Member records and walks are persisted server-side in JSON files inside <span className="font-mono text-[11px]">/data</span>.
          </p>
        </div>
      </main>
    );
  }

  return (
    <main className="mx-auto max-w-[1140px] px-5 py-8 sm:px-8">
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4 border-b border-[#DCE1DA] pb-6">
        <div>
          <div className="mb-1 flex items-center gap-1.5 text-xs font-medium text-[#1F5A3F]">
            <ShieldCheck className="h-4 w-4" />
            <span>Admin access active</span>
          </div>
          <h1 className="text-3xl font-semibold tracking-tight text-[#17201B]">
            Club administration
          </h1>
          <p className="mt-1 text-sm text-[#526058]">
            Add or remove club members stored in <span className="font-mono text-xs text-[#17201B]">data/members.json</span> and manage server backups.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void handleLogout()}
          className="inline-flex items-center gap-1.5 rounded-lg border border-[#D4DAD2] bg-white px-3.5 py-2 text-xs font-medium text-[#17201B] hover:bg-[#F3F5F1] whitespace-nowrap shrink-0"
        >
          <LogOut className="h-3.5 w-3.5 text-[#526058]" />
          <span>Sign out</span>
        </button>
      </div>

      {/* Add member form */}
      <section className="mb-8 rounded-xl border border-[#DCE1DA] bg-white p-6">
        <div className="mb-4 flex items-center gap-2">
          <UserPlus className="h-4 w-4 text-[#1F5A3F]" />
          <h2 className="text-lg font-semibold text-[#17201B]">Add new member</h2>
        </div>

        <form onSubmit={handleAddMember} className="grid gap-4 md:grid-cols-12 md:items-end">
          <div className="md:col-span-4">
            <label htmlFor="member-name" className="mb-1 block text-xs font-medium text-[#3B4941]">
              Full name
            </label>
            <input
              id="member-name"
              type="text"
              required
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="e.g. Sarah Jenkins"
              className="w-full rounded-lg border border-[#D4DAD2] bg-white px-3 py-2 text-sm text-[#17201B] placeholder:text-[#86938B] focus:border-[#1F5A3F] focus:outline-none focus:ring-2 focus:ring-[#1F5A3F]/15"
            />
          </div>

          <div className="md:col-span-4">
            <label htmlFor="member-email" className="mb-1 block text-xs font-medium text-[#3B4941]">
              Email address
            </label>
            <input
              id="member-email"
              type="email"
              required
              value={newEmail}
              onChange={(e) => setNewEmail(e.target.value)}
              placeholder="sarah.jenkins@email.com"
              className="w-full rounded-lg border border-[#D4DAD2] bg-white px-3 py-2 text-sm text-[#17201B] placeholder:text-[#86938B] focus:border-[#1F5A3F] focus:outline-none focus:ring-2 focus:ring-[#1F5A3F]/15"
            />
          </div>

          <div className="md:col-span-2">
            <label htmlFor="member-id" className="mb-1 block text-xs font-medium text-[#3B4941]">
              Member ID <span className="font-normal text-[#7A877F]">(optional)</span>
            </label>
            <input
              id="member-id"
              type="text"
              value={newId}
              onChange={(e) => setNewId(e.target.value)}
              placeholder="Auto"
              className="w-full rounded-lg border border-[#D4DAD2] bg-white px-3 py-2 font-mono text-sm tabular-nums text-[#17201B] placeholder:text-[#86938B] focus:border-[#1F5A3F] focus:outline-none focus:ring-2 focus:ring-[#1F5A3F]/15"
            />
          </div>

          <div className="md:col-span-2">
            <button
              type="submit"
              disabled={savingMember}
              className="w-full rounded-lg bg-[#1F5A3F] px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-[#174631] disabled:opacity-60 whitespace-nowrap"
            >
              {savingMember ? 'Adding…' : 'Add member'}
            </button>
          </div>
        </form>

        {formError && (
          <p role="alert" className="mt-3 text-sm text-[#A63A2B]">
            {formError}
          </p>
        )}
        {formSuccess && (
          <p role="status" className="mt-3 text-sm text-[#1F5A3F]">
            {formSuccess}
          </p>
        )}
      </section>

      {/* Members table */}
      <section className="mb-8 rounded-xl border border-[#DCE1DA] bg-white">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#EAECE7] px-6 py-4">
          <h2 className="text-lg font-semibold text-[#17201B] tabular-nums">
            Members directory ({members.length})
          </h2>
          <input
            type="search"
            value={memberQuery}
            onChange={(e) => setMemberQuery(e.target.value)}
            placeholder="Filter by name, email, or ID…"
            className="w-64 rounded-lg border border-[#D4DAD2] bg-white px-3 py-1.5 text-sm text-[#17201B] placeholder:text-[#7A877F] focus:border-[#1F5A3F] focus:outline-none focus:ring-2 focus:ring-[#1F5A3F]/15"
          />
        </div>

        {loadingMembers ? (
          <div className="p-6 text-sm text-[#64736A]">Loading members…</div>
        ) : filteredMembers.length === 0 ? (
          <div className="p-8 text-center text-sm text-[#64736A]">
            No members match your search.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-[#EAECE7] bg-[#FAFBF9] text-xs font-medium text-[#526058]">
                  <th className="px-6 py-3">ID</th>
                  <th className="px-6 py-3">Name</th>
                  <th className="px-6 py-3">Email</th>
                  <th className="px-6 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EAECE7]">
                {filteredMembers.map((member) => (
                  <tr key={member.id} className="transition-colors hover:bg-[#F9FAF8]">
                    <td className="px-6 py-3 font-mono text-xs tabular-nums text-[#3B4941]">
                      {member.id}
                    </td>
                    <td className="px-6 py-3 font-medium text-[#17201B]">{member.name}</td>
                    <td className="px-6 py-3 text-[#526058]">{member.email}</td>
                    <td className="px-6 py-3 text-right">
                      <button
                        type="button"
                        onClick={() => void handleDeleteMember(member.id)}
                        className="inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium text-[#A63A2B] hover:bg-[#FBECEB]"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        <span>Remove</span>
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Server JSON Backup & Restore */}
      <section className="rounded-xl border border-[#DCE1DA] bg-white p-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-[#17201B]">Server-side JSON data</h2>
            <p className="mt-1 text-xs text-[#526058] tabular-nums">
              Stored in <span className="font-mono text-[11px]">data/walks.json</span> ({walks.length}),{' '}
              <span className="font-mono text-[11px]">data/routes.json</span> ({routes.length}), and{' '}
              <span className="font-mono text-[11px]">data/members.json</span> ({members.length}).
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => exportClubJson({ walkerName, walks, routes, unitSystem })}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#D4DAD2] px-3.5 py-2 text-xs font-medium text-[#17201B] hover:bg-[#F3F5F1] whitespace-nowrap shrink-0"
            >
              <Download className="h-3.5 w-3.5 text-[#1F5A3F]" />
              <span>Export backup</span>
            </button>
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#D4DAD2] px-3.5 py-2 text-xs font-medium text-[#17201B] hover:bg-[#F3F5F1] whitespace-nowrap shrink-0"
            >
              <Upload className="h-3.5 w-3.5 text-[#1F5A3F]" />
              <span>Import backup</span>
            </button>
            <input
              ref={fileRef}
              type="file"
              accept=".json,application/json"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void handleImport(file);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              onClick={() => void handleReset()}
              className="inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-medium text-[#526058] hover:bg-[#F3F5F1] hover:text-[#17201B] whitespace-nowrap shrink-0"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>Reset samples</span>
            </button>
          </div>
        </div>
        {adminMessage && (
          <p role="status" className="mt-3 text-sm text-[#1F5A3F]">
            {adminMessage}
          </p>
        )}
      </section>
    </main>
  );
}

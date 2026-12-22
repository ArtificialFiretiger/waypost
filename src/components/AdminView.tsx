import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Download,
  Lock,
  LogOut,
  Mail,
  Pencil,
  RotateCcw,
  Send,
  ShieldCheck,
  Trash2,
  Upload,
  UserPlus,
  X,
} from 'lucide-react';
import type {
  ClubBackupData,
  GpxRoute,
  MailSettingsView,
  MailTestResult,
  Member,
  MemberPublic,
  SmtpSecurityMode,
  Walk,
} from '../types';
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

  const [editingMemberId, setEditingMemberId] = useState<string | null>(null);
  const [editId, setEditId] = useState('');
  const [editName, setEditName] = useState('');
  const [editEmail, setEditEmail] = useState('');
  const [updatingMember, setUpdatingMember] = useState(false);
  const [directoryError, setDirectoryError] = useState<string | null>(null);
  const [directorySuccess, setDirectorySuccess] = useState<string | null>(null);

  const [adminMessage, setAdminMessage] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  // Email delivery / SMTP settings
  const [mailEnvOverride, setMailEnvOverride] = useState(false);
  const [smtpEnabled, setSmtpEnabled] = useState(false);
  const [smtpHost, setSmtpHost] = useState('');
  const [smtpPort, setSmtpPort] = useState<number>(465);
  const [smtpSecure, setSmtpSecure] = useState<SmtpSecurityMode>('tls');
  const [smtpUser, setSmtpUser] = useState('');
  const [smtpPassword, setSmtpPassword] = useState('');
  const [smtpHasPassword, setSmtpHasPassword] = useState(false);
  const [mailFromAddress, setMailFromAddress] = useState('');
  const [mailFromName, setMailFromName] = useState('Waypost Walking Group');
  const [mailReplyTo, setMailReplyTo] = useState('');
  const [savingMail, setSavingMail] = useState(false);
  const [mailSaveMessage, setMailSaveMessage] = useState<string | null>(null);
  const [mailSaveError, setMailSaveError] = useState<string | null>(null);
  const [testEmailTo, setTestEmailTo] = useState('');
  const [sendingTestEmail, setSendingTestEmail] = useState(false);
  const [testEmailResult, setTestEmailResult] = useState<MailTestResult | null>(null);
  const [testEmailError, setTestEmailError] = useState<string | null>(null);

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

  const applyMailView = useCallback((view: MailSettingsView) => {
    setMailEnvOverride(view.envOverride);
    setSmtpEnabled(view.smtp.enabled);
    setSmtpHost(view.smtp.host);
    setSmtpPort(view.smtp.port);
    setSmtpSecure(view.smtp.secure);
    setSmtpUser(view.smtp.user);
    setSmtpHasPassword(view.smtp.hasPassword);
    setMailFromAddress(view.smtp.fromAddress);
    setMailFromName(view.smtp.fromName);
    setMailReplyTo(view.smtp.replyTo);
    setSmtpPassword('');
  }, []);

  const loadMailSettings = useCallback(
    async (token: string) => {
      try {
        const view = await api.adminGetMailSettings(token);
        applyMailView(view);
      } catch {
        // Non-blocking if mail config endpoint is unavailable
      }
    },
    [applyMailView]
  );

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus]);

  useEffect(() => {
    if (adminToken && status?.authenticated) {
      void loadMembers(adminToken);
      void loadMailSettings(adminToken);
    }
  }, [adminToken, status?.authenticated, loadMembers, loadMailSettings]);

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

  const handleSaveMailSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adminToken) return;
    setMailSaveMessage(null);
    setMailSaveError(null);
    setSavingMail(true);
    try {
      const updated = await api.adminSaveMailSettings(adminToken, {
        enabled: smtpEnabled,
        host: smtpHost.trim(),
        port: smtpPort,
        secure: smtpSecure,
        user: smtpUser.trim(),
        ...(smtpPassword ? { password: smtpPassword } : {}),
        fromAddress: mailFromAddress.trim(),
        fromName: mailFromName.trim(),
        replyTo: mailReplyTo.trim(),
      });
      applyMailView(updated);
      setMailSaveMessage(
        updated.mode === 'smtp'
          ? 'Saved authenticated SMTP settings.'
          : 'Saved PHP mail() sender settings.'
      );
    } catch (err) {
      setMailSaveError(err instanceof Error ? err.message : 'Could not save email settings.');
    } finally {
      setSavingMail(false);
    }
  };

  const handleClearSmtpPassword = async () => {
    if (!adminToken) return;
    setMailSaveMessage(null);
    setMailSaveError(null);
    setSavingMail(true);
    try {
      const updated = await api.adminSaveMailSettings(adminToken, {
        enabled: smtpEnabled,
        host: smtpHost.trim(),
        port: smtpPort,
        secure: smtpSecure,
        user: smtpUser.trim(),
        clearPassword: true,
        fromAddress: mailFromAddress.trim(),
        fromName: mailFromName.trim(),
        replyTo: mailReplyTo.trim(),
      });
      applyMailView(updated);
      setMailSaveMessage('Cleared saved SMTP password.');
    } catch (err) {
      setMailSaveError(err instanceof Error ? err.message : 'Could not clear SMTP password.');
    } finally {
      setSavingMail(false);
    }
  };

  const handleSendTestEmail = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adminToken) return;
    setTestEmailError(null);
    setTestEmailResult(null);
    setSendingTestEmail(true);
    try {
      const res = await api.adminTestMail(adminToken, testEmailTo.trim());
      setTestEmailResult(res);
    } catch (err) {
      setTestEmailError(err instanceof Error ? err.message : 'Could not run email test.');
    } finally {
      setSendingTestEmail(false);
    }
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

  const handleStartEdit = (member: Member) => {
    setDirectoryError(null);
    setDirectorySuccess(null);
    setEditingMemberId(member.id);
    setEditId(member.id);
    setEditName(member.name);
    setEditEmail(member.email);
  };

  const handleCancelEdit = () => {
    setEditingMemberId(null);
    setEditId('');
    setEditName('');
    setEditEmail('');
    setDirectoryError(null);
  };

  const handleSaveEdit = async (originalId: string) => {
    if (!adminToken) return;
    setDirectoryError(null);
    setDirectorySuccess(null);
    const trimmedId = editId.trim();
    const trimmedName = editName.trim();
    const trimmedEmail = editEmail.trim().toLowerCase();

    if (!trimmedId) {
      setDirectoryError('Member ID cannot be empty.');
      return;
    }
    if (trimmedName.length < 2) {
      setDirectoryError('Please enter the member name.');
      return;
    }
    if (!trimmedEmail) {
      setDirectoryError('Please enter a valid email address.');
      return;
    }

    const prevMember = members.find((m) => m.id === originalId);
    setUpdatingMember(true);
    try {
      const updated = await api.adminUpdateMember(adminToken, originalId, {
        id: trimmedId,
        name: trimmedName,
        email: trimmedEmail,
      });
      const nextMembers = members.map((m) => (m.id === originalId ? updated : m));
      setMembers(nextMembers);
      onMembersChanged(nextMembers.map((m) => ({ id: m.id, name: m.name })));
      setEditingMemberId(null);
      setDirectorySuccess(`Updated ${updated.name} (ID ${updated.id}).`);

      if (prevMember && (prevMember.id !== updated.id || prevMember.name !== updated.name)) {
        try {
          const boot = await api.bootstrap();
          onDataReplaced(boot.walks, boot.routes, boot.members);
        } catch {
          // Keep updated member list even if optional walk refresh fails
        }
      }
    } catch (err) {
      setDirectoryError(err instanceof Error ? err.message : 'Could not update member.');
    } finally {
      setUpdatingMember(false);
    }
  };

  const handleDeleteMember = async (id: string) => {
    if (!adminToken) return;
    setFormError(null);
    setDirectoryError(null);
    setDirectorySuccess(null);
    try {
      await api.adminDeleteMember(adminToken, id);
      if (editingMemberId === id) {
        setEditingMemberId(null);
      }
      const updated = members.filter((m) => m.id !== id);
      setMembers(updated);
      onMembersChanged(updated.map((m) => ({ id: m.id, name: m.name })));
    } catch (err) {
      setDirectoryError(err instanceof Error ? err.message : 'Could not remove member.');
    }
  };

  const handleExport = async () => {
    if (!adminToken) return;
    setAdminMessage(null);
    try {
      const exportMembers =
        members.length > 0 || !loadingMembers ? members : await api.adminListMembers(adminToken);
      exportClubJson({
        walkerName,
        walks,
        routes,
        members: exportMembers,
        unitSystem,
      });
    } catch (err) {
      setAdminMessage(err instanceof Error ? err.message : 'Could not export JSON backup.');
    }
  };

  const handleImport = async (file: File) => {
    if (!adminToken) return;
    setAdminMessage(null);
    try {
      const raw = await file.text();
      const parsed = JSON.parse(raw) as Partial<ClubBackupData>;
      if (!Array.isArray(parsed.walks) || !Array.isArray(parsed.routes)) {
        throw new Error('Backup JSON must include walks and routes arrays.');
      }
      if (parsed.members !== undefined && !Array.isArray(parsed.members)) {
        throw new Error('Backup members field must be an array when included.');
      }
      const hasMembers = Array.isArray(parsed.members);
      const res = await api.adminImportBackup(adminToken, {
        walks: parsed.walks,
        routes: parsed.routes,
        ...(hasMembers ? { members: parsed.members } : {}),
      });
      setMembers(res.members);
      onDataReplaced(
        res.walks,
        res.routes,
        res.members.map((m) => ({ id: m.id, name: m.name }))
      );
      setAdminMessage(
        hasMembers
          ? `Imported ${res.walks.length} walks, ${res.routes.length} routes, and ${res.members.length} members to server storage.`
          : `Imported ${res.walks.length} walks and ${res.routes.length} routes to server storage.`
      );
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

        {(directoryError || directorySuccess) && (
          <div className="border-b border-[#EAECE7] px-6 py-3">
            {directoryError && (
              <p role="alert" className="text-sm text-[#A63A2B]">
                {directoryError}
              </p>
            )}
            {directorySuccess && (
              <p role="status" className="text-sm text-[#1F5A3F]">
                {directorySuccess}
              </p>
            )}
          </div>
        )}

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
                {filteredMembers.map((member) => {
                  const isEditing = editingMemberId === member.id;
                  return (
                    <tr
                      key={member.id}
                      className={`transition-colors ${
                        isEditing ? 'bg-[#F4F8F5]' : 'hover:bg-[#F9FAF8]'
                      }`}
                    >
                      <td className="px-6 py-3 font-mono text-xs tabular-nums text-[#3B4941]">
                        {isEditing ? (
                          <input
                            type="text"
                            aria-label="Edit member ID"
                            value={editId}
                            onChange={(e) => setEditId(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                void handleSaveEdit(member.id);
                              } else if (e.key === 'Escape') {
                                handleCancelEdit();
                              }
                            }}
                            className="w-28 rounded-md border border-[#B8C4BA] bg-white px-2.5 py-1.5 font-mono text-xs tabular-nums text-[#17201B] focus:border-[#1F5A3F] focus:outline-none focus:ring-2 focus:ring-[#1F5A3F]/15"
                          />
                        ) : (
                          member.id
                        )}
                      </td>
                      <td className="px-6 py-3 font-medium text-[#17201B]">
                        {isEditing ? (
                          <input
                            type="text"
                            aria-label="Edit member name"
                            value={editName}
                            onChange={(e) => setEditName(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                void handleSaveEdit(member.id);
                              } else if (e.key === 'Escape') {
                                handleCancelEdit();
                              }
                            }}
                            className="w-full min-w-[140px] rounded-md border border-[#B8C4BA] bg-white px-2.5 py-1.5 text-sm font-normal text-[#17201B] focus:border-[#1F5A3F] focus:outline-none focus:ring-2 focus:ring-[#1F5A3F]/15"
                          />
                        ) : (
                          member.name
                        )}
                      </td>
                      <td className="px-6 py-3 text-[#526058]">
                        {isEditing ? (
                          <input
                            type="email"
                            aria-label="Edit member email"
                            value={editEmail}
                            onChange={(e) => setEditEmail(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                void handleSaveEdit(member.id);
                              } else if (e.key === 'Escape') {
                                handleCancelEdit();
                              }
                            }}
                            className="w-full min-w-[190px] rounded-md border border-[#B8C4BA] bg-white px-2.5 py-1.5 text-sm text-[#17201B] focus:border-[#1F5A3F] focus:outline-none focus:ring-2 focus:ring-[#1F5A3F]/15"
                          />
                        ) : (
                          member.email
                        )}
                      </td>
                      <td className="px-6 py-3 text-right">
                        {isEditing ? (
                          <div className="inline-flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              disabled={updatingMember}
                              onClick={() => void handleSaveEdit(member.id)}
                              className="inline-flex items-center gap-1 rounded-md bg-[#1F5A3F] px-2.5 py-1.5 text-xs font-medium text-white hover:bg-[#174631] disabled:opacity-60 whitespace-nowrap"
                            >
                              <Check className="h-3.5 w-3.5" />
                              <span>{updatingMember ? 'Saving…' : 'Save'}</span>
                            </button>
                            <button
                              type="button"
                              disabled={updatingMember}
                              onClick={handleCancelEdit}
                              className="inline-flex items-center gap-1 rounded-md border border-[#D4DAD2] bg-white px-2.5 py-1.5 text-xs font-medium text-[#526058] hover:bg-[#F3F5F1] hover:text-[#17201B] disabled:opacity-60 whitespace-nowrap"
                            >
                              <X className="h-3.5 w-3.5" />
                              <span>Cancel</span>
                            </button>
                          </div>
                        ) : (
                          <div className="inline-flex items-center justify-end gap-1">
                            <button
                              type="button"
                              onClick={() => handleStartEdit(member)}
                              className="inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium text-[#1F5A3F] hover:bg-[#EAF2ED] whitespace-nowrap"
                            >
                              <Pencil className="h-3.5 w-3.5" />
                              <span>Edit</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleDeleteMember(member.id)}
                              className="inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium text-[#A63A2B] hover:bg-[#FBECEB] whitespace-nowrap"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              <span>Remove</span>
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Email Delivery Settings */}
      <section className="rounded-xl border border-[#DCE1DA] bg-white p-6">
        <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-base font-semibold text-[#17201B]">
              <Mail className="h-4 w-4 text-[#1F5A3F]" />
              <span>Email delivery (walk updates &amp; cancellations)</span>
            </h2>
            <p className="mt-1 text-xs leading-relaxed text-[#526058]">
              Shared PHP hosts often drop unauthenticated <span className="font-mono text-[11px]">mail()</span> messages
              or reject a missing <span className="font-mono text-[11px]">From</span> mailbox. Use authenticated SMTP
              (recommended for Gmail/Outlook) or set a valid mailbox on your domain for PHP <span className="font-mono text-[11px]">mail()</span>.
            </p>
          </div>
          <span className="rounded-md bg-[#EEF5F0] px-2.5 py-1 text-xs font-medium text-[#1F5A3F]">
            {smtpEnabled && smtpHost ? 'SMTP active' : 'Using PHP mail()'}
          </span>
        </div>

        {mailEnvOverride && (
          <p className="mb-4 rounded-lg border border-[#C6DEC9] bg-[#EEF6F0] px-3 py-2 text-xs text-[#1F5A3F]">
            SMTP is configured via server environment variables (<span className="font-mono">SMTP_HOST</span>).
          </p>
        )}

        <form onSubmit={(e) => void handleSaveMailSettings(e)} className="space-y-4">
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <button
              type="button"
              disabled={mailEnvOverride}
              onClick={() => setSmtpEnabled(true)}
              className={`rounded-lg border px-3.5 py-2.5 text-left transition-colors ${
                smtpEnabled
                  ? 'border-[#1F5A3F] bg-[#EEF5F0] text-[#17201B]'
                  : 'border-[#DCE1DA] bg-white text-[#526058] hover:bg-[#F7F8F5]'
              } disabled:opacity-60`}
            >
              <p className="text-xs font-semibold">Authenticated SMTP (recommended)</p>
              <p className="mt-0.5 text-[11px] text-[#526058]">
                Connects with your cPanel mailbox, Gmail App Password, or mail relay.
              </p>
            </button>
            <button
              type="button"
              disabled={mailEnvOverride}
              onClick={() => setSmtpEnabled(false)}
              className={`rounded-lg border px-3.5 py-2.5 text-left transition-colors ${
                !smtpEnabled
                  ? 'border-[#1F5A3F] bg-[#EEF5F0] text-[#17201B]'
                  : 'border-[#DCE1DA] bg-white text-[#526058] hover:bg-[#F7F8F5]'
              } disabled:opacity-60`}
            >
              <p className="text-xs font-semibold">Server PHP mail()</p>
              <p className="mt-0.5 text-[11px] text-[#526058]">
                Uses local server sendmail with your domain mailbox as the envelope sender.
              </p>
            </button>
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <label htmlFor="mail-from-address" className="block text-xs font-medium text-[#3B4941]">
                From email address
              </label>
              <input
                id="mail-from-address"
                type="email"
                disabled={mailEnvOverride}
                value={mailFromAddress}
                onChange={(e) => setMailFromAddress(e.target.value)}
                placeholder="walks@artificialfiretiger.com"
                className="mt-1 w-full rounded-lg border border-[#D4DAD2] px-3 py-2 text-sm text-[#17201B] focus:border-[#1F5A3F] focus:outline-none focus:ring-2 focus:ring-[#1F5A3F]/15 disabled:bg-[#F4F6F3]"
              />
            </div>
            <div>
              <label htmlFor="mail-from-name" className="block text-xs font-medium text-[#3B4941]">
                Sender display name
              </label>
              <input
                id="mail-from-name"
                type="text"
                disabled={mailEnvOverride}
                value={mailFromName}
                onChange={(e) => setMailFromName(e.target.value)}
                placeholder="Waypost Walking Group"
                className="mt-1 w-full rounded-lg border border-[#D4DAD2] px-3 py-2 text-sm text-[#17201B] focus:border-[#1F5A3F] focus:outline-none focus:ring-2 focus:ring-[#1F5A3F]/15 disabled:bg-[#F4F6F3]"
              />
            </div>
            <div>
              <label htmlFor="mail-reply-to" className="block text-xs font-medium text-[#3B4941]">
                Reply-To (optional)
              </label>
              <input
                id="mail-reply-to"
                type="email"
                disabled={mailEnvOverride}
                value={mailReplyTo}
                onChange={(e) => setMailReplyTo(e.target.value)}
                placeholder="organiser@example.com"
                className="mt-1 w-full rounded-lg border border-[#D4DAD2] px-3 py-2 text-sm text-[#17201B] focus:border-[#1F5A3F] focus:outline-none focus:ring-2 focus:ring-[#1F5A3F]/15 disabled:bg-[#F4F6F3]"
              />
            </div>
          </div>

          {smtpEnabled && (
            <div className="grid gap-3 rounded-lg border border-[#E3E7E0] bg-[#F8FAF7] p-4 sm:grid-cols-2">
              <div>
                <label htmlFor="smtp-host" className="block text-xs font-medium text-[#3B4941]">
                  SMTP server hostname
                </label>
                <input
                  id="smtp-host"
                  type="text"
                  disabled={mailEnvOverride}
                  value={smtpHost}
                  onChange={(e) => setSmtpHost(e.target.value)}
                  placeholder="mail.artificialfiretiger.com or smtp.gmail.com"
                  className="mt-1 w-full rounded-lg border border-[#D4DAD2] bg-white px-3 py-2 text-sm text-[#17201B] focus:border-[#1F5A3F] focus:outline-none focus:ring-2 focus:ring-[#1F5A3F]/15 disabled:bg-[#F4F6F3]"
                />
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label htmlFor="smtp-port" className="block text-xs font-medium text-[#3B4941]">
                    Port
                  </label>
                  <select
                    id="smtp-port"
                    disabled={mailEnvOverride}
                    value={smtpPort}
                    onChange={(e) => {
                      const nextPort = Number(e.target.value);
                      setSmtpPort(nextPort);
                      if (nextPort === 465) setSmtpSecure('tls');
                      else if (nextPort === 587 || nextPort === 2525) setSmtpSecure('starttls');
                    }}
                    className="mt-1 w-full rounded-lg border border-[#D4DAD2] bg-white px-2.5 py-2 text-sm text-[#17201B] focus:border-[#1F5A3F] focus:outline-none focus:ring-2 focus:ring-[#1F5A3F]/15 disabled:bg-[#F4F6F3]"
                  >
                    <option value={465}>465 (SSL/TLS)</option>
                    <option value={587}>587 (STARTTLS)</option>
                    <option value={2525}>2525 (STARTTLS)</option>
                    <option value={25}>25</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="smtp-secure" className="block text-xs font-medium text-[#3B4941]">
                    Encryption
                  </label>
                  <select
                    id="smtp-secure"
                    disabled={mailEnvOverride}
                    value={smtpSecure}
                    onChange={(e) => setSmtpSecure(e.target.value as SmtpSecurityMode)}
                    className="mt-1 w-full rounded-lg border border-[#D4DAD2] bg-white px-2.5 py-2 text-sm text-[#17201B] focus:border-[#1F5A3F] focus:outline-none focus:ring-2 focus:ring-[#1F5A3F]/15 disabled:bg-[#F4F6F3]"
                  >
                    <option value="tls">SSL / TLS</option>
                    <option value="starttls">STARTTLS</option>
                    <option value="none">None</option>
                  </select>
                </div>
              </div>
              <div>
                <label htmlFor="smtp-user" className="block text-xs font-medium text-[#3B4941]">
                  SMTP username
                </label>
                <input
                  id="smtp-user"
                  type="text"
                  autoComplete="username"
                  disabled={mailEnvOverride}
                  value={smtpUser}
                  onChange={(e) => setSmtpUser(e.target.value)}
                  placeholder="your-mailbox@artificialfiretiger.com"
                  className="mt-1 w-full rounded-lg border border-[#D4DAD2] bg-white px-3 py-2 text-sm text-[#17201B] focus:border-[#1F5A3F] focus:outline-none focus:ring-2 focus:ring-[#1F5A3F]/15 disabled:bg-[#F4F6F3]"
                />
              </div>
              <div>
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor="smtp-password" className="block text-xs font-medium text-[#3B4941]">
                    SMTP password / App password
                  </label>
                  {smtpHasPassword && !mailEnvOverride && (
                    <button
                      type="button"
                      onClick={() => void handleClearSmtpPassword()}
                      className="text-[11px] font-medium text-[#A63A2B] hover:underline"
                    >
                      Clear saved
                    </button>
                  )}
                </div>
                <input
                  id="smtp-password"
                  type="password"
                  autoComplete="new-password"
                  disabled={mailEnvOverride}
                  value={smtpPassword}
                  onChange={(e) => setSmtpPassword(e.target.value)}
                  placeholder={smtpHasPassword ? 'Saved (leave blank to keep)' : 'Enter SMTP password'}
                  className="mt-1 w-full rounded-lg border border-[#D4DAD2] bg-white px-3 py-2 text-sm text-[#17201B] focus:border-[#1F5A3F] focus:outline-none focus:ring-2 focus:ring-[#1F5A3F]/15 disabled:bg-[#F4F6F3]"
                />
              </div>
            </div>
          )}

          {mailSaveError && (
            <p className="text-sm text-[#A63A2B]">{mailSaveError}</p>
          )}
          {mailSaveMessage && (
            <p className="text-sm text-[#1F5A3F]">{mailSaveMessage}</p>
          )}

          {!mailEnvOverride && (
            <div className="flex justify-end">
              <button
                type="submit"
                disabled={savingMail}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#1F5A3F] px-4 py-2 text-xs font-medium text-white hover:bg-[#174631] disabled:opacity-60"
              >
                <Check className="h-3.5 w-3.5" />
                <span>{savingMail ? 'Saving…' : 'Save email settings'}</span>
              </button>
            </div>
          )}
        </form>

        <form
          onSubmit={(e) => void handleSendTestEmail(e)}
          className="mt-5 border-t border-[#EAECE7] pt-4"
        >
          <p className="text-xs font-medium text-[#3B4941]">Test email delivery</p>
          <div className="mt-1.5 flex flex-col gap-2 sm:flex-row">
            <input
              type="email"
              required
              value={testEmailTo}
              onChange={(e) => setTestEmailTo(e.target.value)}
              placeholder="Enter an email address to send a test message"
              className="flex-1 rounded-lg border border-[#D4DAD2] px-3 py-2 text-sm text-[#17201B] placeholder:text-[#86938B] focus:border-[#1F5A3F] focus:outline-none focus:ring-2 focus:ring-[#1F5A3F]/15"
            />
            <button
              type="submit"
              disabled={sendingTestEmail}
              className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-[#1F5A3F] bg-[#EEF5F0] px-4 py-2 text-xs font-medium text-[#1F5A3F] hover:bg-[#E1EFE6] disabled:opacity-60 whitespace-nowrap shrink-0"
            >
              <Send className="h-3.5 w-3.5" />
              <span>{sendingTestEmail ? 'Sending…' : 'Send test email'}</span>
            </button>
          </div>
          {testEmailError && (
            <p className="mt-2 text-sm text-[#A63A2B]">{testEmailError}</p>
          )}
          {testEmailResult && (
            <div
              role="status"
              className={`mt-2 rounded-lg border px-3 py-2 text-xs ${
                testEmailResult.ok
                  ? 'border-[#C6DEC9] bg-[#EEF6F0] text-[#1F5A3F]'
                  : 'border-[#EBC6C3] bg-[#FDF3F2] text-[#8C2F2B]'
              }`}
            >
              <p className="font-medium">{testEmailResult.message}</p>
              {testEmailResult.detail && (
                <p className="mt-1 font-mono text-[11px]">{testEmailResult.detail}</p>
              )}
            </div>
          )}
        </form>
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
              onClick={() => void handleExport()}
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

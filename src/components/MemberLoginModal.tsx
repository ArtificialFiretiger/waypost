import { useEffect, useRef, useState } from 'react';
import { LogIn, X } from 'lucide-react';
import type { MemberPublic } from '../types';
import { api } from '../utils/api';

interface MemberLoginModalProps {
  open: boolean;
  reason?: string | null;
  onClose: () => void;
  onSignedIn: (session: { token: string; member: MemberPublic }) => void;
  onOpenAdmin: () => void;
}

export function MemberLoginModal({
  open,
  reason,
  onClose,
  onSignedIn,
  onOpenAdmin,
}: MemberLoginModalProps) {
  const [email, setEmail] = useState('');
  const [memberId, setMemberId] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const pointerDownOnBackdropRef = useRef(false);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setBusy(false);
    pointerDownOnBackdropRef.current = false;
  }, [open]);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const res = await api.authLogin(email.trim(), memberId.trim());
      setEmail('');
      setMemberId('');
      onSignedIn({ token: res.token, member: res.member });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to sign in.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[1200] flex items-center justify-center bg-[#121915]/50 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="member-login-title"
      onMouseDown={(e) => {
        pointerDownOnBackdropRef.current = e.target === e.currentTarget;
      }}
      onClick={(e) => {
        const shouldClose = pointerDownOnBackdropRef.current && e.target === e.currentTarget;
        pointerDownOnBackdropRef.current = false;
        if (shouldClose) onClose();
      }}
    >
      <div className="w-full max-w-md overflow-hidden rounded-2xl border border-[#DCE1DA] bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-[#EAECE7] px-6 py-4">
          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#E8F0EB] text-[#1F5A3F]">
              <LogIn className="h-4 w-4" />
            </span>
            <h2 id="member-login-title" className="text-lg font-semibold text-[#17201B]">
              Member sign-in
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close sign-in modal"
            className="flex h-8 w-8 items-center justify-center rounded-lg text-[#526058] hover:bg-[#F3F5F1] hover:text-[#17201B]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4 px-6 py-5">
          <p className="text-sm leading-relaxed text-[#526058]">
            {reason ||
              'Sign in with your registered club email and member ID to organise walks, mark interest, or edit walks you own or lead.'}
          </p>

          <div>
            <label htmlFor="login-email" className="mb-1 block text-xs font-medium text-[#3B4941]">
              Email address
            </label>
            <input
              id="login-email"
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="name@example.com"
              className="w-full rounded-lg border border-[#D4DAD2] bg-white px-3 py-2.5 text-sm text-[#17201B] placeholder:text-[#86938B] focus:border-[#1F5A3F] focus:outline-none focus:ring-2 focus:ring-[#1F5A3F]/15"
            />
          </div>

          <div>
            <label htmlFor="login-member-id" className="mb-1 block text-xs font-medium text-[#3B4941]">
              Member ID
            </label>
            <input
              id="login-member-id"
              type="text"
              required
              value={memberId}
              onChange={(e) => setMemberId(e.target.value)}
              placeholder="e.g. 3833"
              className="w-full rounded-lg border border-[#D4DAD2] bg-white px-3 py-2.5 font-mono text-sm text-[#17201B] placeholder:text-[#86938B] focus:border-[#1F5A3F] focus:outline-none focus:ring-2 focus:ring-[#1F5A3F]/15"
            />
          </div>

          {error && (
            <p role="alert" className="text-xs text-[#A63A2B]">
              {error}
            </p>
          )}

          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg px-4 py-2 text-sm font-medium text-[#526058] hover:text-[#17201B]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy}
              className="rounded-lg bg-[#1F5A3F] px-5 py-2.5 text-sm font-medium text-white transition-colors hover:bg-[#174631] disabled:opacity-60 whitespace-nowrap shrink-0"
            >
              {busy ? 'Signing in…' : 'Sign in'}
            </button>
          </div>

          <div className="border-t border-[#EAECE7] pt-3 text-center text-xs text-[#64736A]">
            Need full group access?{' '}
            <button
              type="button"
              onClick={() => {
                onClose();
                onOpenAdmin();
              }}
              className="font-medium text-[#1F5A3F] hover:underline"
            >
              Sign in as Admin
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

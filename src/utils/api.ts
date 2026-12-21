import type { GpxRoute, Member, MemberPublic, Walk } from '../types';

export interface BootstrapResponse {
  walks: Walk[];
  routes: GpxRoute[];
  members: MemberPublic[];
  memberCount: number;
}

export interface AdminStatusResponse {
  configured: boolean;
  envOverride: boolean;
  authenticated: boolean;
}

async function requestJson<T>(
  path: string,
  options: RequestInit = {},
  token?: string | null
): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((options.headers as Record<string, string>) ?? {}),
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const res = await fetch(path, { ...options, headers });
  const text = await res.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }

  if (!res.ok) {
    const errMsg =
      data && typeof data === 'object' && 'error' in data && typeof (data as { error: unknown }).error === 'string'
        ? (data as { error: string }).error
        : `Request failed (${res.status})`;
    throw new Error(errMsg);
  }
  return data as T;
}

export const api = {
  bootstrap: () => requestJson<BootstrapResponse>('/api/bootstrap'),

  createWalk: (walk: Walk) =>
    requestJson<Walk>('/api/walks', {
      method: 'POST',
      body: JSON.stringify(walk),
    }),

  updateWalk: (walk: Walk) =>
    requestJson<Walk>(`/api/walks/${encodeURIComponent(walk.id)}`, {
      method: 'PUT',
      body: JSON.stringify(walk),
    }),

  deleteWalk: (walkId: string) =>
    requestJson<{ ok: boolean }>(`/api/walks/${encodeURIComponent(walkId)}`, {
      method: 'DELETE',
    }),

  toggleInterest: (walkId: string, memberName: string) =>
    requestJson<Walk>(`/api/walks/${encodeURIComponent(walkId)}/interest`, {
      method: 'POST',
      body: JSON.stringify({ memberName }),
    }),

  createRoute: (route: GpxRoute) =>
    requestJson<GpxRoute>('/api/routes', {
      method: 'POST',
      body: JSON.stringify(route),
    }),

  deleteRoute: (routeId: string) =>
    requestJson<{ ok: boolean }>(`/api/routes/${encodeURIComponent(routeId)}`, {
      method: 'DELETE',
    }),

  adminStatus: (token?: string | null) =>
    requestJson<AdminStatusResponse>('/api/admin/status', {}, token),

  adminSetup: (password: string) =>
    requestJson<{ token: string }>('/api/admin/setup', {
      method: 'POST',
      body: JSON.stringify({ password }),
    }),

  adminLogin: (password: string) =>
    requestJson<{ token: string }>('/api/admin/login', {
      method: 'POST',
      body: JSON.stringify({ password }),
    }),

  adminLogout: (token: string) =>
    requestJson<{ ok: boolean }>('/api/admin/logout', { method: 'POST' }, token),

  adminListMembers: (token: string) =>
    requestJson<Member[]>('/api/admin/members', {}, token),

  adminAddMember: (token: string, input: { name: string; email: string; id?: string }) =>
    requestJson<Member>(
      '/api/admin/members',
      {
        method: 'POST',
        body: JSON.stringify(input),
      },
      token
    ),

  adminDeleteMember: (token: string, id: string) =>
    requestJson<{ ok: boolean }>(
      `/api/admin/members/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
      token
    ),

  adminImportBackup: (token: string, payload: { walks: Walk[]; routes: GpxRoute[] }) =>
    requestJson<{ walks: Walk[]; routes: GpxRoute[] }>(
      '/api/import',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
      token
    ),

  adminResetSamples: (token: string) =>
    requestJson<BootstrapResponse>('/api/admin/reset-samples', { method: 'POST' }, token),
};

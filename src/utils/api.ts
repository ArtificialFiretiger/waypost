import type {
  AuthSession,
  EmailNotificationResult,
  GpxImportRef,
  GpxRoute,
  GpxSearchResponse,
  MailSettingsUpdate,
  MailSettingsView,
  MailTestResult,
  Member,
  MemberPublic,
  PlaceSuggestion,
  RouteSnapProfile,
  RouteSnapResponse,
  StatusUpdateResponse,
  Walk,
  WalkStatus,
} from '../types';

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

export interface MemberLoginResponse {
  token: string;
  role: 'member';
  member: MemberPublic;
}

function getAppBasePath(): string {
  if (typeof window === 'undefined') return '';
  const path = window.location.pathname;
  if (path === '/' || path === '') return '';
  // If path ends in a file (e.g. /waypost/index.html), strip the filename
  if (/\/[^/]+\.[a-zA-Z0-9]+$/.test(path)) {
    const dir = path.replace(/\/[^/]+$/, '');
    return dir === '/' ? '' : dir;
  }
  return path.replace(/\/+$/, '');
}

function resolveApiUrl(apiPath: string): string {
  const configured = (import.meta.env.VITE_API_BASE as string | undefined)?.trim();
  if (configured) {
    if (configured.includes('=')) {
      return `${configured}${encodeURIComponent(apiPath)}`;
    }
    return `${configured.replace(/\/+$/, '')}${apiPath}`;
  }
  return `${getAppBasePath()}${apiPath}`;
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

  const url = resolveApiUrl(path);
  const res = await fetch(url, { ...options, headers });
  const text = await res.text();
  const contentType = res.headers.get('content-type') ?? '';
  let data: unknown = null;
  let parsedOk = false;
  if (text) {
    try {
      data = JSON.parse(text);
      parsedOk = true;
    } catch {
      data = null;
      parsedOk = false;
    }
  }

  if (!res.ok) {
    const errMsg =
      data && typeof data === 'object' && 'error' in data && typeof (data as { error: unknown }).error === 'string'
        ? (data as { error: string }).error
        : `Request failed (${res.status}) at ${url}`;
    throw new Error(errMsg);
  }

  if (!parsedOk || data === null) {
    const looksHtml =
      contentType.includes('text/html') || /^\s*<!doctype html|^\s*<html/i.test(text);
    throw new Error(
      looksHtml
        ? `Server returned an HTML page instead of JSON at ${url}. Ensure php/api.php is deployed and reachable.`
        : `Server returned an empty or invalid JSON response at ${url}.`
    );
  }

  return data as T;
}

export const api = {
  bootstrap: () => requestJson<BootstrapResponse>('/api/bootstrap'),

  authLogin: (email: string, id: string) =>
    requestJson<MemberLoginResponse>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, id }),
    }),

  authMe: (token: string) => requestJson<AuthSession>('/api/auth/me', {}, token),

  authLogout: (token: string) =>
    requestJson<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }, token),

  createWalk: (walk: Walk, token?: string | null) =>
    requestJson<Walk>(
      '/api/walks',
      {
        method: 'POST',
        body: JSON.stringify(walk),
      },
      token
    ),

  updateWalk: (
    walk: Walk,
    token?: string | null,
    options?: { notifyInterested?: boolean; updateNote?: string }
  ) =>
    requestJson<StatusUpdateResponse>(
      `/api/walks/${encodeURIComponent(walk.id)}`,
      {
        method: 'PUT',
        body: JSON.stringify({
          ...walk,
          ...(options?.notifyInterested !== undefined ? { notifyInterested: options.notifyInterested } : {}),
          ...(options?.updateNote ? { updateNote: options.updateNote } : {}),
        }),
      },
      token
    ),

  updateWalkStatus: (
    walkId: string,
    payload: { status: WalkStatus; note?: string; notifyInterested?: boolean },
    token?: string | null
  ) =>
    requestJson<StatusUpdateResponse>(
      `/api/walks/${encodeURIComponent(walkId)}/status`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
      token
    ),

  deleteWalk: (walkId: string, token?: string | null) =>
    requestJson<{ ok: boolean }>(
      `/api/walks/${encodeURIComponent(walkId)}`,
      { method: 'DELETE' },
      token
    ),

  toggleInterest: (walkId: string, memberName: string, token?: string | null) =>
    requestJson<Walk & { emailNotification?: EmailNotificationResult | null }>(
      `/api/walks/${encodeURIComponent(walkId)}/interest`,
      {
        method: 'POST',
        body: JSON.stringify({ memberName, basePath: getAppBasePath() }),
      },
      token
    ),

  addWalkComment: (walkId: string, body: string, token?: string | null) =>
    requestJson<Walk>(
      `/api/walks/${encodeURIComponent(walkId)}/comments`,
      {
        method: 'POST',
        body: JSON.stringify({ body }),
      },
      token
    ),

  deleteWalkComment: (walkId: string, commentId: string, token?: string | null) =>
    requestJson<Walk>(
      `/api/walks/${encodeURIComponent(walkId)}/comments/${encodeURIComponent(commentId)}`,
      {
        method: 'DELETE',
      },
      token
    ),

  searchGpxRoutes: (
    params: {
      lat: number;
      lng: number;
      q?: string;
      radiusKm?: number;
      gpsLat?: number;
      gpsLng?: number;
    },
    token?: string | null
  ) => {
    const qs = new URLSearchParams({
      lat: String(params.lat),
      lng: String(params.lng),
      ...(params.q ? { q: params.q } : {}),
      ...(params.radiusKm ? { radiusKm: String(params.radiusKm) } : {}),
      ...(typeof params.gpsLat === 'number' && typeof params.gpsLng === 'number'
        ? { gpsLat: String(params.gpsLat), gpsLng: String(params.gpsLng) }
        : {}),
    });
    return requestJson<GpxSearchResponse>(`/api/gpx/search?${qs.toString()}`, {}, token);
  },

  importExternalGpx: (
    payload: {
      importRef: GpxImportRef;
      regionHint?: string;
      nameHint?: string;
    },
    token?: string | null
  ) =>
    requestJson<GpxRoute>(
      '/api/gpx/import',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
      token
    ),

  searchPlaces: (
    params: { q: string; lat?: number; lng?: number },
    token?: string | null,
    signal?: AbortSignal
  ) => {
    const qs = new URLSearchParams({
      q: params.q,
      ...(typeof params.lat === 'number' && typeof params.lng === 'number'
        ? { lat: String(params.lat), lng: String(params.lng) }
        : {}),
    });
    return requestJson<{ suggestions: PlaceSuggestion[] }>(
      `/api/places/search?${qs.toString()}`,
      { signal },
      token
    );
  },

  reverseGeocode: (coords: { lat: number; lng: number }, token?: string | null) => {
    const qs = new URLSearchParams({
      lat: String(coords.lat),
      lng: String(coords.lng),
    });
    return requestJson<Omit<PlaceSuggestion, 'id'>>(`/api/places/reverse?${qs.toString()}`, {}, token);
  },

  createRoute: (route: GpxRoute, token?: string | null) =>
    requestJson<GpxRoute>(
      '/api/routes',
      {
        method: 'POST',
        body: JSON.stringify(route),
      },
      token
    ),

  updateRoute: (route: GpxRoute, token?: string | null) =>
    requestJson<GpxRoute>(
      `/api/routes/${encodeURIComponent(route.id)}`,
      {
        method: 'PUT',
        body: JSON.stringify(route),
      },
      token
    ),

  snapRoutePoints: (
    payload: {
      profile: Exclude<RouteSnapProfile, 'straight'>;
      points: Array<{ lat: number; lng: number }>;
    },
    signal?: AbortSignal
  ) =>
    requestJson<RouteSnapResponse>('/api/routes/snap', {
      method: 'POST',
      body: JSON.stringify(payload),
      signal,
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

  adminUpdateMember: (
    token: string,
    currentId: string,
    input: { id: string; name: string; email: string }
  ) =>
    requestJson<Member>(
      `/api/admin/members/${encodeURIComponent(currentId)}`,
      {
        method: 'PUT',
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

  adminImportBackup: (
    token: string,
    payload: { walks: Walk[]; routes: GpxRoute[]; members?: Member[] }
  ) =>
    requestJson<{ walks: Walk[]; routes: GpxRoute[]; members: Member[] }>(
      '/api/import',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
      token
    ),

  adminResetSamples: (token: string) =>
    requestJson<BootstrapResponse>('/api/admin/reset-samples', { method: 'POST' }, token),

  adminGetMailSettings: (token: string) =>
    requestJson<MailSettingsView>('/api/admin/mail', {}, token),

  adminSaveMailSettings: (token: string, input: MailSettingsUpdate) =>
    requestJson<MailSettingsView>(
      '/api/admin/mail',
      {
        method: 'PUT',
        body: JSON.stringify(input),
      },
      token
    ),

  adminTestMail: (token: string, toEmail: string) =>
    requestJson<MailTestResult>(
      '/api/admin/mail/test',
      {
        method: 'POST',
        body: JSON.stringify({ toEmail }),
      },
      token
    ),
};

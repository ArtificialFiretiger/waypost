import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import tls from 'node:tls';
import dotenv from 'dotenv';
import express, { type NextFunction, type Request, type Response } from 'express';

dotenv.config();

type Difficulty = 'Easy' | 'Moderate' | 'Strenuous';

interface GpxPoint {
  lat: number;
  lng: number;
  ele?: number;
  distKm: number;
}

interface GpxWaypoint {
  lat: number;
  lng: number;
  name: string;
  desc?: string;
  ele?: number;
}

interface GpxBounds {
  north: number;
  south: number;
  east: number;
  west: number;
}

interface GpxRoute {
  id: string;
  name: string;
  region: string;
  description: string;
  difficulty: Difficulty;
  uploadedBy: string;
  uploadedById?: string;
  uploadedAt: string;
  sourceFileName: string;
  points: GpxPoint[];
  waypoints: GpxWaypoint[];
  distanceKm: number;
  elevationGainM: number;
  elevationLossM: number;
  minElevationM: number | null;
  maxElevationM: number | null;
  estimatedMinutes: number;
  isLoop: boolean;
  bounds: GpxBounds;
  coverImage?: string;
  isSample?: boolean;
}

export type WalkStatus = 'scheduled' | 'cancelled';

interface WalkComment {
  id: string;
  authorName: string;
  authorId?: string;
  isAdmin?: boolean;
  body: string;
  createdAt: string;
}

interface WalkChangeItem {
  field: string;
  label: string;
  from: string;
  to: string;
}

interface WalkHistoryEntry {
  id: string;
  type: 'created' | 'edited' | 'status';
  actorName: string;
  actorId?: string;
  isAdmin?: boolean;
  at: string;
  summary: string;
  note?: string;
  changes?: WalkChangeItem[];
  notifiedCount?: number;
  emailRequested?: boolean;
}

interface Walk {
  id: string;
  title: string;
  date: string;
  time: string;
  leader: string;
  locationName: string;
  meetingPoint: string;
  coordinates: { lat: number; lng: number };
  difficulty: Difficulty;
  distanceKm: number;
  elevationGainM: number;
  estimatedMinutes: number;
  description: string;
  routeId?: string;
  interestedMembers: string[];
  comments?: WalkComment[];
  history?: WalkHistoryEntry[];
  coverImage?: string;
  createdBy: string;
  createdById?: string;
  createdAt: string;
  status?: WalkStatus;
  statusNote?: string;
  statusUpdatedAt?: string;
  isSample?: boolean;
}

interface Member {
  id: string;
  name: string;
  email: string;
  createdAt: string;
}

interface AdminCredential {
  salt: string;
  hash: string;
  claimedAt: string;
}

const PORT = Number(process.env.PORT || 3000);
const DATA_DIR = path.resolve(process.cwd(), 'data');
const ALLOWED_FILES = new Set(['walks.json', 'routes.json', 'members.json', 'admin.json', 'mail.json']);
const DIFFICULTIES = new Set<Difficulty>(['Easy', 'Moderate', 'Strenuous']);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^\d{2}:\d{2}$/;
const ID_RE = /^[a-zA-Z0-9_-]{1,48}$/;
const COVER_PATHS = new Set([
  '/src/assets/images/hero_ridge_trail_1797848376850.jpg',
  '/src/assets/images/walk_coastal_path_1797848376740.jpg',
  '/src/assets/images/walk_pine_forest_1797848378642.jpg',
  '/src/assets/images/walk_valley_loop_1797848377192.jpg',
]);

// --- Safe file confinement & atomic JSON persistence ---

function resolveDataFile(fileName: string): string {
  if (!ALLOWED_FILES.has(fileName)) {
    throw new Error('Disallowed data file');
  }
  const resolved = path.resolve(DATA_DIR, fileName);
  if (!resolved.startsWith(DATA_DIR + path.sep)) {
    throw new Error('Invalid data file path');
  }
  return resolved;
}

let writeChain: Promise<void> = Promise.resolve();

function withWriteLock<T>(fn: () => T): Promise<T> {
  const next = writeChain.then(() => fn());
  writeChain = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

function readJsonFile<T>(fileName: string, fallback: T): T {
  const filePath = resolveDataFile(fileName);
  if (!fs.existsSync(filePath)) return fallback;
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(fileName: string, data: unknown): void {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const target = resolveDataFile(fileName);
  const tmp = path.resolve(DATA_DIR, `${fileName}.${process.pid}.${Date.now()}.tmp`);
  if (!tmp.startsWith(DATA_DIR + path.sep)) {
    throw new Error('Invalid temporary file path');
  }
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, target);
}

// --- Seed helpers (pure Node, no browser APIs) ---

function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function buildSampleRoute(params: {
  id: string;
  name: string;
  region: string;
  description: string;
  difficulty: Difficulty;
  uploadedBy: string;
  uploadedAt: string;
  sourceFileName: string;
  centerLat: number;
  centerLng: number;
  radiusLat: number;
  radiusLng: number;
  baseEle: number;
  peakGain: number;
  steps: number;
  wobble: number;
  waypoints: GpxWaypoint[];
  coverImage: string;
}): GpxRoute {
  const raw: Array<{ lat: number; lng: number; ele: number }> = [];
  for (let i = 0; i <= params.steps; i++) {
    const t = (i / params.steps) * Math.PI * 2;
    const rScale =
      1 + params.wobble * Math.sin(t * 2 + 0.5) + params.wobble * 0.45 * Math.cos(t * 3);
    const lat = params.centerLat + Math.sin(t) * params.radiusLat * rScale;
    const lng = params.centerLng + Math.cos(t) * params.radiusLng * rScale;
    const ridgeCurve = Math.pow(Math.sin(t / 2), 1.6);
    const undulation = 0.14 * Math.sin(t * 4) + 0.06 * Math.cos(t * 6);
    const ele = params.baseEle + params.peakGain * Math.max(0, ridgeCurve + undulation);
    raw.push({ lat, lng, ele });
  }

  let distKm = 0;
  let gain = 0;
  let loss = 0;
  let minEle = Infinity;
  let maxEle = -Infinity;
  let north = -90;
  let south = 90;
  let east = -180;
  let west = 180;
  let prevEle = raw[0].ele;
  const points: GpxPoint[] = raw.map((pt, idx) => {
    if (idx > 0) distKm += haversineKm(raw[idx - 1].lat, raw[idx - 1].lng, pt.lat, pt.lng);
    const ele = Math.round(pt.ele * 10) / 10;
    if (ele < minEle) minEle = ele;
    if (ele > maxEle) maxEle = ele;
    const delta = ele - prevEle;
    if (Math.abs(delta) >= 2.5) {
      if (delta > 0) gain += delta;
      else loss += Math.abs(delta);
      prevEle = ele;
    }
    const lat = Math.round(pt.lat * 1e6) / 1e6;
    const lng = Math.round(pt.lng * 1e6) / 1e6;
    if (lat > north) north = lat;
    if (lat < south) south = lat;
    if (lng > east) east = lng;
    if (lng < west) west = lng;
    return { lat, lng, ele, distKm: Math.round(distKm * 1000) / 1000 };
  });

  const distanceKm = Math.round(distKm * 100) / 100;
  const elevationGainM = Math.round(gain);
  const estimatedMinutes = Math.max(
    15,
    Math.round(((distanceKm / 5 + elevationGainM / 600) * 60) / 5) * 5
  );

  return {
    id: params.id,
    name: params.name,
    region: params.region,
    description: params.description,
    difficulty: params.difficulty,
    uploadedBy: params.uploadedBy,
    uploadedAt: params.uploadedAt,
    sourceFileName: params.sourceFileName,
    points,
    waypoints: params.waypoints,
    distanceKm,
    elevationGainM,
    elevationLossM: Math.round(loss),
    minElevationM: Math.round(minEle),
    maxElevationM: Math.round(maxEle),
    estimatedMinutes,
    isLoop: true,
    bounds: { north, south, east, west },
    coverImage: params.coverImage,
    isSample: true,
  };
}

function addDaysIso(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
    d.getDate()
  ).padStart(2, '0')}`;
}

function defaultMembers(): Member[] {
  return [
    {
      id: '3833',
      name: 'Mike Griffin',
      email: 'mike_griffin@email.com',
      createdAt: '2026-12-01T09:00:00.000Z',
    },
    {
      id: '4012',
      name: 'Clara Hughes',
      email: 'clara.hughes@example.com',
      createdAt: '2026-12-02T10:30:00.000Z',
    },
    {
      id: '4019',
      name: 'Martin Hale',
      email: 'martin.hale@example.com',
      createdAt: '2026-12-03T14:15:00.000Z',
    },
    {
      id: '4025',
      name: 'Priya Patel',
      email: 'priya.patel@example.com',
      createdAt: '2026-12-04T11:45:00.000Z',
    },
    {
      id: '4031',
      name: 'Hannah Reed',
      email: 'hannah.reed@example.com',
      createdAt: '2026-12-05T16:20:00.000Z',
    },
  ];
}

function defaultSeedWalksAndRoutes(): { routes: GpxRoute[]; walks: Walk[] } {
  const routeRidge = buildSampleRoute({
    id: 'route-ridge-loop',
    name: 'Grisedale Crest Circular',
    region: 'Lake District (Sample)',
    description:
      'Steady climb along the drystone ridge track with sweeping valley views, descending past the tarn footpath back to the village lane.',
    difficulty: 'Strenuous',
    uploadedBy: 'Martin Hale',
    uploadedAt: '2026-12-10T09:15:00.000Z',
    sourceFileName: 'grisedale-crest-sample.gpx',
    centerLat: 54.516,
    centerLng: -2.965,
    radiusLat: 0.024,
    radiusLng: 0.036,
    baseEle: 175,
    peakGain: 490,
    steps: 56,
    wobble: 0.18,
    waypoints: [
      { lat: 54.516, lng: -2.923, name: 'Valley Footbridge', desc: 'Trailhead turn-off beside the beck', ele: 180 },
      { lat: 54.539, lng: -2.967, name: 'North Saddle', desc: 'Exposed viewpoint, ideal coffee stop', ele: 615 },
      { lat: 54.496, lng: -2.989, name: 'Tarn Shelter', desc: 'Stone windbreak on descent', ele: 340 },
    ],
    coverImage: '/src/assets/images/hero_ridge_trail_1797848376850.jpg',
  });

  const routeCoast = buildSampleRoute({
    id: 'route-coastal-headland',
    name: 'Headland & Cove Cliff Path',
    region: 'North Cornwall (Sample)',
    description:
      'Undulating clifftop track bordered by heather and thrift, dropping briefly into the sheltered cove before looping back across farmland.',
    difficulty: 'Moderate',
    uploadedBy: 'Clara Hughes',
    uploadedAt: '2026-12-12T17:40:00.000Z',
    sourceFileName: 'headland-cove-sample.gpx',
    centerLat: 50.642,
    centerLng: -4.775,
    radiusLat: 0.017,
    radiusLng: 0.025,
    baseEle: 28,
    peakGain: 165,
    steps: 48,
    wobble: 0.24,
    waypoints: [
      { lat: 50.659, lng: -4.773, name: 'Lookout Cairn', desc: 'Panoramic view across the bay', ele: 142 },
      { lat: 50.631, lng: -4.792, name: 'Cove Steps', desc: 'Short steep descent to pebbles', ele: 35 },
    ],
    coverImage: '/src/assets/images/walk_coastal_path_1797848376740.jpg',
  });

  const routeForest = buildSampleRoute({
    id: 'route-pine-hollow',
    name: 'Old Pine Track & Fern Hollow',
    region: 'Peak District (Sample)',
    description:
      'Sheltered woodland paths beneath mature conifers with gentle gradients and firm gravel tracks suited to damp winter mornings.',
    difficulty: 'Easy',
    uploadedBy: 'Priya Patel',
    uploadedAt: '2026-12-15T11:05:00.000Z',
    sourceFileName: 'old-pine-track-sample.gpx',
    centerLat: 53.394,
    centerLng: -1.732,
    radiusLat: 0.012,
    radiusLng: 0.019,
    baseEle: 210,
    peakGain: 95,
    steps: 42,
    wobble: 0.16,
    waypoints: [
      { lat: 53.404, lng: -1.724, name: 'Timber Gate', desc: 'Keep left onto the mossy bridleway', ele: 268 },
    ],
    coverImage: '/src/assets/images/walk_pine_forest_1797848378642.jpg',
  });

  const routeValley = buildSampleRoute({
    id: 'route-valley-bridge',
    name: 'Packhorse Bridge Valley Loop',
    region: 'Yorkshire Dales (Sample)',
    description:
      'Classic riverside meadow walk crossing an arched stone footbridge and climbing softly along drystone-walled pasture lanes.',
    difficulty: 'Moderate',
    uploadedBy: 'Hannah Reed',
    uploadedAt: '2026-12-17T14:20:00.000Z',
    sourceFileName: 'packhorse-bridge-sample.gpx',
    centerLat: 54.185,
    centerLng: -2.082,
    radiusLat: 0.016,
    radiusLng: 0.024,
    baseEle: 240,
    peakGain: 190,
    steps: 48,
    wobble: 0.2,
    waypoints: [
      { lat: 54.186, lng: -2.054, name: 'Stone Footbridge', desc: 'Meet near the western arch', ele: 245 },
      { lat: 54.202, lng: -2.085, name: 'Moorland Stile', desc: 'Clear view down the dale', ele: 398 },
    ],
    coverImage: '/src/assets/images/walk_valley_loop_1797848377192.jpg',
  });

  const walks: Walk[] = [
    {
      id: 'walk-1',
      title: 'Boxing Day Ridge Ramble',
      date: addDaysIso(5),
      time: '09:30',
      leader: 'Martin Hale',
      locationName: 'Grisedale Valley Trailhead',
      meetingPoint: 'Opposite the wooden footpath signpost by the bridge (bring warm layers & flask).',
      coordinates: { lat: routeRidge.points[0].lat, lng: routeRidge.points[0].lng },
      difficulty: 'Strenuous',
      distanceKm: routeRidge.distanceKm,
      elevationGainM: routeRidge.elevationGainM,
      estimatedMinutes: routeRidge.estimatedMinutes,
      description:
        'A crisp post-holiday ridge walk climbing steadily to the saddle for morning views before dropping gently back down the tarn path. Waterproof boots recommended.',
      routeId: routeRidge.id,
      interestedMembers: ['Martin Hale', 'Mike Griffin', 'Clara Hughes', 'Priya Patel'],
      coverImage: '/src/assets/images/hero_ridge_trail_1797848376850.jpg',
      createdBy: 'Martin Hale',
      createdAt: '2026-12-18T10:00:00.000Z',
      isSample: true,
    },
    {
      id: 'walk-2',
      title: 'Winter Pine & Fern Morning',
      date: addDaysIso(8),
      time: '10:00',
      leader: 'Priya Patel',
      locationName: 'Pine Track Forestry Layby',
      meetingPoint: 'Gravel layby near the green timber barrier.',
      coordinates: { lat: routeForest.points[0].lat, lng: routeForest.points[0].lng },
      difficulty: 'Easy',
      distanceKm: routeForest.distanceKm,
      elevationGainM: routeForest.elevationGainM,
      estimatedMinutes: routeForest.estimatedMinutes,
      description:
        'Relaxed social pace under evergreen cover — good option if weather is blustery. We usually stop at the village tea room afterwards.',
      routeId: routeForest.id,
      interestedMembers: ['Priya Patel', 'Hannah Reed', 'Mike Griffin'],
      coverImage: '/src/assets/images/walk_pine_forest_1797848378642.jpg',
      createdBy: 'Priya Patel',
      createdAt: '2026-12-18T15:30:00.000Z',
      isSample: true,
    },
    {
      id: 'walk-3',
      title: 'Headland & Cove Breeze Walk',
      date: addDaysIso(12),
      time: '09:45',
      leader: 'Clara Hughes',
      locationName: 'Headland Coast Path Gate',
      meetingPoint: 'Coastal path noticeboard overlooking the slipway.',
      coordinates: { lat: routeCoast.points[0].lat, lng: routeCoast.points[0].lng },
      difficulty: 'Moderate',
      distanceKm: routeCoast.distanceKm,
      elevationGainM: routeCoast.elevationGainM,
      estimatedMinutes: routeCoast.estimatedMinutes,
      description:
        'Brisk sea-air circular with short punchy steps into the cove and wide coastal horizons along the return path.',
      routeId: routeCoast.id,
      interestedMembers: ['Clara Hughes', 'Martin Hale'],
      coverImage: '/src/assets/images/walk_coastal_path_1797848376740.jpg',
      createdBy: 'Clara Hughes',
      createdAt: '2026-12-19T08:15:00.000Z',
      isSample: true,
    },
    {
      id: 'walk-4',
      title: 'Packhorse Bridge & Dale Loop',
      date: addDaysIso(16),
      time: '10:15',
      leader: 'Hannah Reed',
      locationName: 'Old Packhorse Bridge',
      meetingPoint: 'Western approach next to the drystone sheepfold.',
      coordinates: { lat: routeValley.points[0].lat, lng: routeValley.points[0].lng },
      difficulty: 'Moderate',
      distanceKm: routeValley.distanceKm,
      elevationGainM: routeValley.elevationGainM,
      estimatedMinutes: routeValley.estimatedMinutes,
      description:
        'Gentle river flats paired with an open moorland contour path. Dogs on leads welcome through the sheep pasture.',
      routeId: routeValley.id,
      interestedMembers: ['Hannah Reed', 'Mike Griffin'],
      coverImage: '/src/assets/images/walk_valley_loop_1797848377192.jpg',
      createdBy: 'Hannah Reed',
      createdAt: '2026-12-20T12:00:00.000Z',
      isSample: true,
    },
  ];

  return { routes: [routeRidge, routeCoast, routeForest, routeValley], walks };
}

function ensureDataFiles(): void {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(resolveDataFile('members.json'))) {
    writeJsonAtomic('members.json', defaultMembers());
  }
  const hasWalks = fs.existsSync(resolveDataFile('walks.json'));
  const hasRoutes = fs.existsSync(resolveDataFile('routes.json'));
  if (!hasWalks || !hasRoutes) {
    const seed = defaultSeedWalksAndRoutes();
    if (!hasRoutes) writeJsonAtomic('routes.json', seed.routes);
    if (!hasWalks) writeJsonAtomic('walks.json', seed.walks);
  }
}

ensureDataFiles();

// --- Role-based authentication (admin scrypt + member email/ID, in-memory Bearer sessions) ---

interface SessionInfo {
  role: 'admin' | 'member';
  memberId?: string;
  memberName?: string;
  expiresAt: number;
}

const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const sessions = new Map<string, SessionInfo>();

function getEnvPasscode(): string {
  return (process.env.ADMIN_PASSCODE ?? '').trim();
}

function getClaimedAdmin(): AdminCredential | null {
  const cred = readJsonFile<AdminCredential | null>('admin.json', null);
  if (cred && typeof cred.salt === 'string' && typeof cred.hash === 'string') {
    return cred;
  }
  return null;
}

function hashSecret(password: string, saltHex: string): string {
  return crypto.scryptSync(password, Buffer.from(saltHex, 'hex'), 64).toString('hex');
}

function verifySecretEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function issueSession(role: 'admin' | 'member' = 'admin', member?: { id: string; name: string }): string {
  const token = crypto.randomBytes(32).toString('hex');
  sessions.set(token, {
    role,
    ...(member ? { memberId: member.id, memberName: member.name } : {}),
    expiresAt: Date.now() + SESSION_TTL_MS,
  });
  return token;
}

function getSessionFromReq(req: Request): SessionInfo | null {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return null;
  const token = header.slice('Bearer '.length).trim();
  if (!token) return null;
  const info = sessions.get(token);
  if (!info) return null;
  if (Date.now() > info.expiresAt) {
    sessions.delete(token);
    return null;
  }
  return info;
}

function isTokenValid(req: Request): boolean {
  return getSessionFromReq(req)?.role === 'admin';
}

function requireAdmin(req: Request, res: Response, next: NextFunction): void {
  if (!isTokenValid(req)) {
    res.status(401).json({ error: 'Admin sign-in required.' });
    return;
  }
  next();
}

function canManageWalk(actor: SessionInfo, walk: Walk): boolean {
  if (actor.role === 'admin') return true;
  if (actor.role !== 'member') return false;
  if (walk.createdById && actor.memberId && walk.createdById === actor.memberId) return true;
  const actorName = (actor.memberName ?? '').trim().toLowerCase();
  if (!actorName) return false;
  return (
    walk.createdBy.trim().toLowerCase() === actorName ||
    walk.leader.trim().toLowerCase() === actorName
  );
}

function canManageRoute(actor: SessionInfo, route: GpxRoute): boolean {
  if (actor.role === 'admin') return true;
  if (actor.role !== 'member') return false;
  if (route.uploadedById && actor.memberId && route.uploadedById === actor.memberId) return true;
  const actorName = (actor.memberName ?? '').trim().toLowerCase();
  if (!actorName) return false;
  return route.uploadedBy.trim().toLowerCase() === actorName;
}

function normalizeWalk(walk: Walk): Walk {
  return {
    ...walk,
    status: walk.status === 'cancelled' ? 'cancelled' : 'scheduled',
    comments: Array.isArray(walk.comments) ? walk.comments : [],
    history: Array.isArray(walk.history) ? walk.history : [],
  };
}

function cleanCommentBody(value: unknown, maxLen = 1000): string {
  if (typeof value !== 'string') return '';
  return value
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/[\x00-\x09\x0B-\x1F\x7F]/g, '')
    .trim()
    .slice(0, maxLen);
}

function stripHeaderBreaks(val: string): string {
  return val.replace(/[\r\n\0]+/g, ' ').trim();
}

function truncateChangeVal(val: string, maxLen = 120): string {
  const cleaned = val.trim();
  if (!cleaned) return '(none)';
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen - 1)}…` : cleaned;
}

function computeWalkChanges(prev: Walk, next: Walk, routes: GpxRoute[]): WalkChangeItem[] {
  const changes: WalkChangeItem[] = [];
  const routeName = (id?: string) => {
    if (!id) return '(none)';
    const found = routes.find((r) => r.id === id);
    return found ? found.name : id;
  };
  const pushIfChanged = (field: string, label: string, fromVal: string, toVal: string) => {
    if (fromVal !== toVal) {
      changes.push({
        field,
        label,
        from: truncateChangeVal(fromVal),
        to: truncateChangeVal(toVal),
      });
    }
  };

  const prevStatus: WalkStatus = prev.status === 'cancelled' ? 'cancelled' : 'scheduled';
  const nextStatus: WalkStatus = next.status === 'cancelled' ? 'cancelled' : 'scheduled';
  pushIfChanged('status', 'Status', prevStatus, nextStatus);
  pushIfChanged('title', 'Title', prev.title, next.title);
  pushIfChanged('date', 'Date', prev.date, next.date);
  pushIfChanged('time', 'Start time', prev.time, next.time);
  pushIfChanged('leader', 'Leader', prev.leader, next.leader);
  pushIfChanged('difficulty', 'Difficulty', prev.difficulty, next.difficulty);
  pushIfChanged('locationName', 'Location', prev.locationName, next.locationName);
  pushIfChanged('meetingPoint', 'Meeting point', prev.meetingPoint ?? '', next.meetingPoint ?? '');

  if (
    Math.abs(prev.coordinates.lat - next.coordinates.lat) > 0.00001 ||
    Math.abs(prev.coordinates.lng - next.coordinates.lng) > 0.00001
  ) {
    pushIfChanged(
      'coordinates',
      'Start pin',
      `${prev.coordinates.lat.toFixed(5)}, ${prev.coordinates.lng.toFixed(5)}`,
      `${next.coordinates.lat.toFixed(5)}, ${next.coordinates.lng.toFixed(5)}`
    );
  }

  if (prev.distanceKm !== next.distanceKm) {
    pushIfChanged('distanceKm', 'Distance', `${prev.distanceKm} km`, `${next.distanceKm} km`);
  }
  if (prev.elevationGainM !== next.elevationGainM) {
    pushIfChanged('elevationGainM', 'Elevation gain', `${prev.elevationGainM} m`, `${next.elevationGainM} m`);
  }
  pushIfChanged('description', 'Description', prev.description ?? '', next.description ?? '');
  pushIfChanged('routeId', 'GPX route', routeName(prev.routeId), routeName(next.routeId));
  pushIfChanged('statusNote', 'Status note', prev.statusNote ?? '', next.statusNote ?? '');

  return changes;
}

function buildWalkHistoryEntry(
  actor: SessionInfo,
  type: 'created' | 'edited' | 'status',
  summary: string,
  options?: {
    note?: string;
    changes?: WalkChangeItem[];
    notifiedCount?: number;
    emailRequested?: boolean;
  }
): WalkHistoryEntry {
  const actorName = actor.role === 'admin' ? 'Admin' : (actor.memberName ?? '').trim() || 'Member';
  return {
    id: `hist-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
    type,
    actorName,
    ...(actor.role === 'member' && actor.memberId ? { actorId: actor.memberId } : {}),
    ...(actor.role === 'admin' ? { isAdmin: true } : {}),
    at: new Date().toISOString(),
    summary,
    ...(options?.note ? { note: options.note } : {}),
    ...(options?.changes && options.changes.length > 0 ? { changes: options.changes } : {}),
    ...(typeof options?.notifiedCount === 'number' && options.notifiedCount > 0
      ? { notifiedCount: options.notifiedCount }
      : {}),
    ...(options?.emailRequested ? { emailRequested: true } : {}),
  };
}

async function buildInterestedEmailNotification(
  walk: Walk,
  actor: SessionInfo,
  note: string,
  changes: WalkChangeItem[] = []
): Promise<{
  requested: true;
  recipientCount: number;
  sentCount: number;
  skippedNames: string[];
  method: 'smtp' | 'none' | 'unavailable';
  message: string;
  mailtoHref?: string;
}> {
  const members = readJsonFile<Member[]>('members.json', []);
  const byName = new Map<string, string>();
  for (const m of members) {
    const safeEmail = stripHeaderBreaks(m.email).toLowerCase();
    if (EMAIL_RE.test(safeEmail)) {
      byName.set(m.name.trim().toLowerCase(), safeEmail);
    }
  }

  const emails: string[] = [];
  const skippedNames: string[] = [];
  for (const name of walk.interestedMembers) {
    const found = byName.get(name.trim().toLowerCase());
    if (found) {
      if (!emails.includes(found)) emails.push(found);
    } else {
      skippedNames.push(name);
    }
  }

  if (emails.length === 0) {
    return {
      requested: true,
      recipientCount: 0,
      sentCount: 0,
      skippedNames,
      method: 'none',
      message: 'No matching member email addresses were found for the interested walkers.',
    };
  }

  const statusChanged = changes.some((c) => c.field === 'status');
  const statusLabel = walk.status === 'cancelled' ? 'CANCELLED' : 'SCHEDULED';
  const subject = statusChanged
    ? stripHeaderBreaks(`Waypost update: ${walk.title} is now ${statusLabel}`)
    : stripHeaderBreaks(`Waypost update: Changes to "${walk.title}"`);

  const changeLines =
    changes.length > 0
      ? [
          ``,
          `What changed:`,
          ...changes.map((c) => `- ${c.label}: ${c.from} -> ${c.to}`),
        ]
      : [];

  const lines = [
    `Hi everyone,`,
    ``,
    statusChanged
      ? `The walk "${walk.title}" on ${walk.date} at ${walk.time} (Leader: ${walk.leader}) is now marked as ${statusLabel}.`
      : `Details for the walk "${walk.title}" on ${walk.date} at ${walk.time} (Leader: ${walk.leader}) have been updated.`,
    `Status: ${statusLabel}`,
    `Meeting point: ${walk.locationName}${walk.meetingPoint ? ` — ${walk.meetingPoint}` : ''}`,
    ...changeLines,
    ...(note ? [``, `Note: ${note}`] : []),
    ``,
    `— Waypost Walking Group`,
  ];
  const bodyText = lines.join('\n');

  // Check if SMTP is configured in env or data/mail.json
  const effective = getEffectiveMailConfigNode();
  if (effective.mode === 'smtp') {
    const dispatch = await dispatchNodeSmtpEmails(effective.smtp, emails, subject, bodyText);
    if (dispatch.sentCount > 0) {
      return {
        requested: true,
        recipientCount: emails.length,
        sentCount: dispatch.sentCount,
        skippedNames,
        method: 'smtp',
        message: `Email update sent to ${dispatch.sentCount} of ${emails.length} interested walker${emails.length === 1 ? '' : 's'} via SMTP.`,
      };
    }
  }

  // Only include mailto draft for admins to keep member email addresses private from other members.
  const mailtoHref =
    actor.role === 'admin'
      ? `mailto:?bcc=${encodeURIComponent(emails.join(','))}&subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(bodyText)}`
      : undefined;

  return {
    requested: true,
    recipientCount: emails.length,
    sentCount: 0,
    skippedNames,
    method: 'unavailable',
    message:
      actor.role === 'admin'
        ? `Saved. Preview server cannot send local mail directly (${emails.length} recipient${emails.length === 1 ? '' : 's'} matched). On your PHP host, php/api.php sends emails automatically (configure SMTP in Admin -> Email delivery if needed) — or open a draft in your email app.`
        : `Saved. Preview server cannot send email directly; on your PHP host, php/api.php emails interested walkers automatically.`,
    ...(mailtoHref ? { mailtoHref } : {}),
  };
}

interface StoredMailConfig {
  enabled: boolean;
  host: string;
  port: number;
  secure: 'tls' | 'starttls' | 'none';
  user: string;
  password: string;
  fromAddress: string;
  fromName: string;
  replyTo: string;
}

const VALID_SMTP_PORTS = new Set([25, 465, 587, 2525]);

function sanitizeSmtpHostNode(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  let host = stripHeaderBreaks(raw).toLowerCase().trim();
  host = host.replace(/^https?:\/\//, '').split('/')[0] ?? '';
  host = host.replace(/:\d+$/, '').trim();
  if (!host || net.isIP(host) !== 0) return '';
  if (!/^(?=.{3,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host)) {
    return '';
  }
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    return '';
  }
  return host;
}

function sanitizeMailAddressNode(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const addr = stripHeaderBreaks(raw).toLowerCase().trim();
  return EMAIL_RE.test(addr) ? addr : '';
}

function getStoredMailConfigNode(): StoredMailConfig {
  const saved = readJsonFile<Partial<StoredMailConfig>>('mail.json', {});
  const port = VALID_SMTP_PORTS.has(Number(saved.port)) ? Number(saved.port) : 465;
  const secure =
    saved.secure === 'tls' || saved.secure === 'starttls' || saved.secure === 'none'
      ? saved.secure
      : port === 465
        ? 'tls'
        : 'starttls';
  const user = stripHeaderBreaks(String(saved.user ?? ''));
  const defaultFrom = sanitizeMailAddressNode(user) || 'noreply@artificialfiretiger.com';
  return {
    enabled: Boolean(saved.enabled),
    host: sanitizeSmtpHostNode(saved.host ?? ''),
    port,
    secure,
    user,
    password: typeof saved.password === 'string' ? saved.password : '',
    fromAddress: sanitizeMailAddressNode(saved.fromAddress ?? '') || defaultFrom,
    fromName: stripHeaderBreaks(String(saved.fromName ?? '')) || 'Waypost Walking Group',
    replyTo: sanitizeMailAddressNode(saved.replyTo ?? ''),
  };
}

function getEffectiveMailConfigNode(): {
  mode: 'smtp' | 'php-mail';
  envOverride: boolean;
  smtp: StoredMailConfig;
} {
  const envHost = sanitizeSmtpHostNode(process.env.SMTP_HOST ?? '');
  if (envHost) {
    const portRaw = Number(process.env.SMTP_PORT || 465);
    const port = VALID_SMTP_PORTS.has(portRaw) ? portRaw : 465;
    const rawSec = String(process.env.SMTP_SECURE || (port === 465 ? 'tls' : 'starttls')).toLowerCase();
    const secure: 'tls' | 'starttls' | 'none' =
      rawSec === 'tls' || rawSec === 'starttls' || rawSec === 'none'
        ? rawSec
        : port === 465
          ? 'tls'
          : 'starttls';
    const user = stripHeaderBreaks(String(process.env.SMTP_USER ?? ''));
    const fromAddr =
      sanitizeMailAddressNode(process.env.SMTP_FROM ?? '') ||
      sanitizeMailAddressNode(user) ||
      'noreply@artificialfiretiger.com';
    return {
      mode: 'smtp',
      envOverride: true,
      smtp: {
        enabled: true,
        host: envHost,
        port,
        secure,
        user,
        password: String(process.env.SMTP_PASS ?? ''),
        fromAddress: fromAddr,
        fromName: stripHeaderBreaks(String(process.env.SMTP_FROM_NAME ?? '')) || 'Waypost Walking Group',
        replyTo: sanitizeMailAddressNode(process.env.MAIL_REPLY_TO ?? ''),
      },
    };
  }
  const stored = getStoredMailConfigNode();
  return {
    mode: stored.enabled && stored.host ? 'smtp' : 'php-mail',
    envOverride: false,
    smtp: stored,
  };
}

function formatMailConfigViewNode(effective: ReturnType<typeof getEffectiveMailConfigNode>) {
  const { smtp, mode, envOverride } = effective;
  return {
    mode,
    envOverride,
    smtp: {
      enabled: smtp.enabled,
      host: smtp.host,
      port: smtp.port,
      secure: smtp.secure,
      user: smtp.user,
      hasPassword: smtp.password.length > 0,
      fromAddress: smtp.fromAddress,
      fromName: smtp.fromName,
      replyTo: smtp.replyTo,
    },
  };
}

async function sendSingleSmtpNode(
  smtpCfg: StoredMailConfig,
  toAddr: string,
  bccList: string[],
  subject: string,
  bodyText: string
): Promise<{ ok: boolean; error?: string }> {
  if (!smtpCfg.host) return { ok: false, error: 'SMTP host is not configured.' };

  return new Promise((resolve) => {
    let settled = false;
    const finish = (res: { ok: boolean; error?: string }) => {
      if (settled) return;
      settled = true;
      resolve(res);
    };

    const socketTimeoutMs = 7000;
    let sock: net.Socket | tls.TLSSocket =
      smtpCfg.secure === 'tls'
        ? tls.connect({ host: smtpCfg.host, port: smtpCfg.port, servername: smtpCfg.host })
        : net.connect({ host: smtpCfg.host, port: smtpCfg.port });

    sock.setTimeout(socketTimeoutMs);
    sock.on('timeout', () => {
      sock.destroy();
      finish({ ok: false, error: `Timed out connecting to SMTP server ${smtpCfg.host}:${smtpCfg.port}` });
    });
    sock.on('error', (err) => {
      finish({ ok: false, error: err.message || 'SMTP connection error' });
    });

    let buffer = '';
    let multiLines: string[] = [];
    let waiter: ((reply: { code: number; text: string }) => void) | null = null;

    const attachDataHandler = (s: net.Socket | tls.TLSSocket) => {
      s.on('data', (chunk: Buffer) => {
        buffer += chunk.toString('utf8');
        while (true) {
          const idx = buffer.indexOf('\n');
          if (idx === -1) break;
          const line = buffer.slice(0, idx).replace(/\r$/, '');
          buffer = buffer.slice(idx + 1);
          const m = /^(\d{3})([ -])(.*)$/.exec(line);
          if (m) {
            multiLines.push(line);
            if (m[2] === ' ') {
              const reply = { code: Number(m[1]), text: multiLines.join(' | ') };
              multiLines = [];
              const cb = waiter;
              waiter = null;
              if (cb) cb(reply);
            }
          }
        }
      });
    };

    const readReply = () =>
      new Promise<{ code: number; text: string }>((res) => {
        waiter = res;
      });

    const cmd = async (line: string, expected: number[]) => {
      sock.write(`${line}\r\n`);
      const r = await readReply();
      if (!expected.includes(r.code)) {
        throw new Error(r.text || `Unexpected SMTP status ${r.code}`);
      }
      return r;
    };

    attachDataHandler(sock);
    sock.once(smtpCfg.secure === 'tls' ? 'secureConnect' : 'connect', () => {
      void (async () => {
        try {
          const greet = await readReply();
          if (greet.code !== 220) throw new Error(greet.text || 'SMTP greeting failed');
          const ehloDomain = smtpCfg.fromAddress.split('@')[1] || 'artificialfiretiger.com';
          await cmd(`EHLO ${ehloDomain}`, [250]);

          if (smtpCfg.secure === 'starttls') {
            await cmd('STARTTLS', [220]);
            sock.removeAllListeners('data');
            sock = tls.connect({
              socket: sock,
              servername: smtpCfg.host,
            });
            sock.setTimeout(socketTimeoutMs);
            sock.on('timeout', () => {
              sock.destroy();
              finish({ ok: false, error: 'SMTP TLS timeout' });
            });
            sock.on('error', (err) => finish({ ok: false, error: err.message }));
            attachDataHandler(sock);
            await new Promise<void>((res) => sock.once('secureConnect', res));
            await cmd(`EHLO ${ehloDomain}`, [250]);
          }

          if (smtpCfg.user || smtpCfg.password) {
            try {
              await cmd('AUTH LOGIN', [334]);
              await cmd(Buffer.from(smtpCfg.user, 'utf8').toString('base64'), [334]);
              await cmd(Buffer.from(smtpCfg.password, 'utf8').toString('base64'), [235]);
            } catch {
              const token = Buffer.from(`\0${smtpCfg.user}\0${smtpCfg.password}`, 'utf8').toString('base64');
              await cmd(`AUTH PLAIN ${token}`, [235]);
            }
          }

          await cmd(`MAIL FROM:<${smtpCfg.fromAddress}>`, [250]);
          const rcpts = Array.from(new Set([toAddr, ...bccList].map(sanitizeMailAddressNode).filter(Boolean)));
          for (const rcpt of rcpts) {
            await cmd(`RCPT TO:<${rcpt}>`, [250, 251]);
          }
          await cmd('DATA', [354]);

          const domainPart = smtpCfg.fromAddress.split('@')[1] || ehloDomain;
          const headers = [
            `From: ${stripHeaderBreaks(smtpCfg.fromName)} <${smtpCfg.fromAddress}>`,
            `To: <${toAddr}>`,
            `Subject: ${stripHeaderBreaks(subject)}`,
            `Date: ${new Date().toUTCString()}`,
            `Message-ID: <${crypto.randomBytes(12).toString('hex')}@${domainPart}>`,
            `MIME-Version: 1.0`,
            `Content-Type: text/plain; charset=UTF-8`,
            `Content-Transfer-Encoding: 8bit`,
            ...(smtpCfg.replyTo ? [`Reply-To: <${smtpCfg.replyTo}>`] : []),
          ];
          const norm = bodyText.replace(/\r\n|\r/g, '\n').replace(/\n/g, '\r\n');
          const raw = `${headers.join('\r\n')}\r\n\r\n${norm}`.replace(/^\./gm, '..');
          await cmd(`${raw}\r\n.`, [250]);
          sock.write('QUIT\r\n');
          sock.end();
          finish({ ok: true });
        } catch (err) {
          sock.destroy();
          finish({ ok: false, error: err instanceof Error ? err.message : 'SMTP delivery failed' });
        }
      })();
    });
  });
}

async function dispatchNodeSmtpEmails(
  smtpCfg: StoredMailConfig,
  emails: string[],
  subject: string,
  bodyText: string
): Promise<{ sentCount: number; error: string }> {
  let sentCount = 0;
  let lastErr = '';
  for (const recipient of emails.slice(0, 25)) {
    const res = await sendSingleSmtpNode(smtpCfg, recipient, [], subject, bodyText);
    if (res.ok) {
      sentCount += 1;
    } else if (!lastErr && res.error) {
      lastErr = res.error;
    }
  }
  return { sentCount, error: lastErr };
}

function sanitizeBasePathNode(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed || trimmed === '/') return '';
  if (!/^\/[a-zA-Z0-9._/-]*$/.test(trimmed)) return '';
  if (trimmed.includes('..') || trimmed.includes('//')) return '';
  return trimmed.replace(/\/+$/, '');
}

function buildSafeWalkUrlNode(req: Request, walkId: string, rawBasePath?: unknown): string {
  const safeBasePath = sanitizeBasePathNode(rawBasePath);
  const envAppUrl = (process.env.APP_URL ?? '').trim();
  if (envAppUrl && envAppUrl !== 'MY_APP_URL') {
    try {
      const parsed = new URL(envAppUrl);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        const envPath = parsed.pathname && parsed.pathname !== '/' ? sanitizeBasePathNode(parsed.pathname) : '';
        const finalPath = safeBasePath || envPath;
        return `${parsed.origin}${finalPath}/?walk=${encodeURIComponent(walkId)}`;
      }
    } catch {
      // Fall back to request host
    }
  }

  const forwardedHost = stripHeaderBreaks(String(req.headers['x-forwarded-host'] ?? '')).split(',')[0]?.trim() ?? '';
  const rawHost = forwardedHost || stripHeaderBreaks(String(req.headers.host ?? '')).trim();
  const safeHost = /^[a-zA-Z0-9.-]+(?::\d{1,5})?$/.test(rawHost)
    ? rawHost
    : 'artificialfiretiger.com';
  const fwdProto = stripHeaderBreaks(String(req.headers['x-forwarded-proto'] ?? '')).split(',')[0]?.trim().toLowerCase();
  const isLocal = /^localhost(?::\d+)?$|^127\.0\.0\.1(?::\d+)?$/i.test(safeHost);
  const proto = fwdProto === 'http' || fwdProto === 'https'
    ? fwdProto
    : req.secure
      ? 'https'
      : isLocal
        ? 'http'
        : 'https';
  return `${proto}://${safeHost}${safeBasePath}/?walk=${encodeURIComponent(walkId)}`;
}

function formatEmailDurationNode(minutes: number): string {
  const total = Math.max(0, Math.round(minutes || 0));
  const hrs = Math.floor(total / 60);
  const mins = total % 60;
  if (hrs === 0) return `${mins} min`;
  return mins === 0 ? `${hrs} hr` : `${hrs} hr ${mins} min`;
}

async function sendInterestConfirmationEmailNode(
  req: Request,
  walk: Walk,
  actor: SessionInfo,
  memberName: string,
  rawBasePath?: unknown
): Promise<{
  requested: true;
  recipientCount: number;
  sentCount: number;
  skippedNames: string[];
  method: 'smtp' | 'none' | 'unavailable';
  message: string;
  mailtoHref?: string;
}> {
  const members = readJsonFile<Member[]>('members.json', []);
  let recipientEmail = '';
  const targetName = memberName.trim().toLowerCase();
  for (const m of members) {
    const safeEmail = sanitizeMailAddressNode(m.email);
    if (!safeEmail) continue;
    if (actor.role === 'member' && actor.memberId && m.id === actor.memberId) {
      recipientEmail = safeEmail;
      break;
    }
    if (m.name.trim().toLowerCase() === targetName) {
      recipientEmail = safeEmail;
      if (actor.role !== 'member') break;
    }
  }

  if (!recipientEmail) {
    return {
      requested: true,
      recipientCount: 0,
      sentCount: 0,
      skippedNames: [memberName],
      method: 'none',
      message: 'Marked as interested. No matching member email address was found for confirmation.',
    };
  }

  const walkUrl = buildSafeWalkUrlNode(req, walk.id, rawBasePath);
  const statusLabel = walk.status === 'cancelled' ? 'CANCELLED' : 'SCHEDULED';
  const subject = stripHeaderBreaks(`Waypost walk details: ${walk.title}`);
  const coordsText = `${walk.coordinates.lat.toFixed(5)}, ${walk.coordinates.lng.toFixed(5)}`;
  const osmUrl = `https://www.openstreetmap.org/?mlat=${walk.coordinates.lat.toFixed(6)}&mlon=${walk.coordinates.lng.toFixed(6)}#map=14/${walk.coordinates.lat.toFixed(5)}/${walk.coordinates.lng.toFixed(5)}`;

  const lines = [
    `Hi ${memberName},`,
    ``,
    `You are marked as interested in the walk "${walk.title}".`,
    ``,
    `View this walk: ${walkUrl}`,
    ``,
    `Walk details:`,
    `- Status: ${statusLabel}${walk.statusNote ? ` (${walk.statusNote})` : ''}`,
    `- Date: ${walk.date} at ${walk.time}`,
    `- Leader: ${walk.leader}`,
    `- Meeting point: ${walk.locationName}${walk.meetingPoint ? ` — ${walk.meetingPoint}` : ''}`,
    `- Coordinates: ${coordsText}`,
    `- Map pin: ${osmUrl}`,
    `- Distance: ${walk.distanceKm.toFixed(1)} km`,
    `- Elevation gain: +${Math.round(walk.elevationGainM)} m`,
    `- Est. duration: ${formatEmailDurationNode(walk.estimatedMinutes)}`,
    `- Difficulty: ${walk.difficulty}`,
    ...(walk.description ? [``, `Notes:`, walk.description] : []),
    ``,
    `— Waypost Walking Group`,
  ];
  const bodyText = lines.join('\n');

  const effective = getEffectiveMailConfigNode();
  if (effective.mode === 'smtp') {
    const dispatch = await dispatchNodeSmtpEmails(effective.smtp, [recipientEmail], subject, bodyText);
    if (dispatch.sentCount > 0) {
      return {
        requested: true,
        recipientCount: 1,
        sentCount: 1,
        skippedNames: [],
        method: 'smtp',
        message: `Marked as interested. Walk details email sent to ${recipientEmail}.`,
      };
    }
    return {
      requested: true,
      recipientCount: 1,
      sentCount: 0,
      skippedNames: [],
      method: 'unavailable',
      message: `Marked as interested, but the server could not send email (${dispatch.error || 'SMTP error'}).`,
      ...(actor.role === 'admin'
        ? {
            mailtoHref: `mailto:${encodeURIComponent(recipientEmail)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(bodyText)}`,
          }
        : {}),
    };
  }

  return {
    requested: true,
    recipientCount: 1,
    sentCount: 0,
    skippedNames: [],
    method: 'unavailable',
    message:
      actor.role === 'admin'
        ? 'Marked as interested. Preview server cannot send local mail directly — configure SMTP in Admin -> Email delivery, or open a draft in your email app.'
        : 'Marked as interested. Confirmation email is sent on the deployed server once Email delivery is configured.',
    ...(actor.role === 'admin'
      ? {
          mailtoHref: `mailto:${encodeURIComponent(recipientEmail)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(bodyText)}`,
        }
      : {}),
  };
}

// --- Input sanitization & validators ---

function cleanString(value: unknown, maxLen: number): string {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLen);
}

function sanitizeCoverImage(value: unknown): string | undefined {
  if (typeof value === 'string' && COVER_PATHS.has(value)) return value;
  return undefined;
}

function sanitizeDifficulty(value: unknown): Difficulty {
  if (typeof value === 'string' && DIFFICULTIES.has(value as Difficulty)) {
    return value as Difficulty;
  }
  return 'Moderate';
}

function sanitizeWalkPayload(body: unknown, existingId?: string): Walk | null {
  if (!body || typeof body !== 'object') return null;
  const obj = body as Record<string, unknown>;

  const title = cleanString(obj.title, 120);
  const date = cleanString(obj.date, 10);
  const time = cleanString(obj.time, 5);
  const leader = cleanString(obj.leader, 80);
  const locationName = cleanString(obj.locationName, 140);
  if (!title || !DATE_RE.test(date) || !TIME_RE.test(time) || !leader || !locationName) {
    return null;
  }

  const coordsObj = (obj.coordinates ?? {}) as Record<string, unknown>;
  const lat = Number(coordsObj.lat);
  const lng = Number(coordsObj.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    return null;
  }

  const rawDist = Number(obj.distanceKm);
  const distanceKm = Number.isFinite(rawDist) && rawDist >= 0 ? rawDist : 5;
  const rawEle = Number(obj.elevationGainM);
  const elevationGainM = Number.isFinite(rawEle) && rawEle >= 0 ? rawEle : 0;
  const estimatedMinutes = Math.max(
    15,
    Math.min(1440, Math.round(Number(obj.estimatedMinutes) || (distanceKm / 5 + elevationGainM / 600) * 60))
  );

  const rawInterested = Array.isArray(obj.interestedMembers) ? obj.interestedMembers : [leader];
  const interestedMembers = Array.from(
    new Set(rawInterested.map((m) => cleanString(m, 80)).filter(Boolean))
  ).slice(0, 200);

  const idCandidate = existingId ?? cleanString(obj.id, 48);
  const id = idCandidate && ID_RE.test(idCandidate) ? idCandidate : `walk-${Date.now()}`;
  const routeIdRaw = cleanString(obj.routeId, 48);

  const status: WalkStatus = obj.status === 'cancelled' ? 'cancelled' : 'scheduled';
  const statusNote = cleanString(obj.statusNote, 400);
  const statusUpdatedAt = cleanString(obj.statusUpdatedAt, 40);
  const createdById = cleanString(obj.createdById, 48);

  return {
    id,
    title,
    date,
    time,
    leader,
    locationName,
    meetingPoint: cleanString(obj.meetingPoint, 240),
    coordinates: { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) },
    difficulty: sanitizeDifficulty(obj.difficulty),
    distanceKm,
    elevationGainM,
    estimatedMinutes,
    description: cleanString(obj.description, 1000),
    ...(routeIdRaw && ID_RE.test(routeIdRaw) ? { routeId: routeIdRaw } : {}),
    interestedMembers,
    ...(sanitizeCoverImage(obj.coverImage) ? { coverImage: sanitizeCoverImage(obj.coverImage) } : {}),
    createdBy: cleanString(obj.createdBy, 80) || leader,
    ...(createdById && ID_RE.test(createdById) ? { createdById } : {}),
    createdAt: cleanString(obj.createdAt, 40) || new Date().toISOString(),
    status,
    ...(statusNote ? { statusNote } : {}),
    ...(statusUpdatedAt ? { statusUpdatedAt } : {}),
  };
}

function sanitizeRoutePayload(body: unknown): GpxRoute | null {
  if (!body || typeof body !== 'object') return null;
  const obj = body as Record<string, unknown>;

  const name = cleanString(obj.name, 120);
  if (!name || !Array.isArray(obj.points) || obj.points.length < 2) return null;

  const points: GpxPoint[] = [];
  for (const rawPt of obj.points.slice(0, 600)) {
    if (!rawPt || typeof rawPt !== 'object') continue;
    const p = rawPt as Record<string, unknown>;
    const lat = Number(p.lat);
    const lng = Number(p.lng);
    const distKm = Number(p.distKm);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
      continue;
    }
    const ele = typeof p.ele === 'number' && Number.isFinite(p.ele) ? Math.round(p.ele * 10) / 10 : undefined;
    points.push({
      lat: Number(lat.toFixed(6)),
      lng: Number(lng.toFixed(6)),
      distKm: Number.isFinite(distKm) && distKm >= 0 ? Math.round(distKm * 1000) / 1000 : 0,
      ...(ele !== undefined ? { ele } : {}),
    });
  }
  if (points.length < 2) return null;

  const waypoints: GpxWaypoint[] = [];
  if (Array.isArray(obj.waypoints)) {
    for (const rawWp of obj.waypoints.slice(0, 60)) {
      if (!rawWp || typeof rawWp !== 'object') continue;
      const wp = rawWp as Record<string, unknown>;
      const lat = Number(wp.lat);
      const lng = Number(wp.lng);
      const wpName = cleanString(wp.name, 80);
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || !wpName) continue;
      const ele = typeof wp.ele === 'number' && Number.isFinite(wp.ele) ? Math.round(wp.ele) : undefined;
      const desc = cleanString(wp.desc, 200);
      waypoints.push({
        lat: Number(lat.toFixed(6)),
        lng: Number(lng.toFixed(6)),
        name: wpName,
        ...(desc ? { desc } : {}),
        ...(ele !== undefined ? { ele } : {}),
      });
    }
  }

  let north = -90;
  let south = 90;
  let east = -180;
  let west = 180;
  for (const pt of points) {
    if (pt.lat > north) north = pt.lat;
    if (pt.lat < south) south = pt.lat;
    if (pt.lng > east) east = pt.lng;
    if (pt.lng < west) west = pt.lng;
  }

  const idCandidate = cleanString(obj.id, 48);
  const id = idCandidate && ID_RE.test(idCandidate) ? idCandidate : `route-${Date.now()}`;
  const rawDist = Number(obj.distanceKm);
  const distanceKm =
    Number.isFinite(rawDist) && rawDist >= 0 ? rawDist : points[points.length - 1].distKm || 1;
  const rawEle = Number(obj.elevationGainM);
  const elevationGainM = Number.isFinite(rawEle) && rawEle >= 0 ? rawEle : 0;
  const elevationLossM = Math.max(0, Math.min(15000, Math.round(Number(obj.elevationLossM) || 0)));

  const uploadedByIdRaw = cleanString(obj.uploadedById, 48);
  const uploadedById = uploadedByIdRaw && ID_RE.test(uploadedByIdRaw) ? uploadedByIdRaw : undefined;

  return {
    id,
    name,
    region: cleanString(obj.region, 80) || 'Shared club route',
    description: cleanString(obj.description, 800),
    difficulty: sanitizeDifficulty(obj.difficulty),
    uploadedBy: cleanString(obj.uploadedBy, 80) || 'Club Member',
    ...(uploadedById ? { uploadedById } : {}),
    uploadedAt: cleanString(obj.uploadedAt, 40) || new Date().toISOString(),
    sourceFileName: cleanString(obj.sourceFileName, 120) || 'uploaded-route.gpx',
    points,
    waypoints,
    distanceKm,
    elevationGainM,
    elevationLossM,
    minElevationM:
      typeof obj.minElevationM === 'number' && Number.isFinite(obj.minElevationM)
        ? Math.round(obj.minElevationM)
        : null,
    maxElevationM:
      typeof obj.maxElevationM === 'number' && Number.isFinite(obj.maxElevationM)
        ? Math.round(obj.maxElevationM)
        : null,
    estimatedMinutes: Math.max(15, Math.min(1440, Math.round(Number(obj.estimatedMinutes) || 60))),
    isLoop: Boolean(obj.isLoop),
    bounds: { north, south, east, west },
    ...(sanitizeCoverImage(obj.coverImage) ? { coverImage: sanitizeCoverImage(obj.coverImage) } : {}),
  };
}

// --- External GPX Search & Import (allowlisted keyless sources) ---

type ExternalProvider = 'waymarked-trails' | 'osm-traces' | 'visugpx' | 'hiking-republic' | 'overpass' | 'club';

interface RawTrackPoint {
  lat: number;
  lng: number;
  ele?: number;
}

interface OsmCachedTrace {
  id: string;
  name: string;
  description: string;
  points: RawTrackPoint[];
  distanceKm: number;
  elevationGainM: number;
  isLoop: boolean;
  expiresAt: number;
}

interface HikingRepublicItem {
  id: string;
  name: string;
  region: string;
  from: string;
  to: string;
  teaser: string;
  loop: boolean;
  km: number;
  ascent: number | null;
  start: { lat: number; lng: number } | null;
  gpx: string;
  url: string;
}

interface WmtCachedDetail {
  id: string;
  name: string;
  description: string;
  group: string;
  linearOverride: boolean | undefined;
  distanceKm: number | null;
  points: RawTrackPoint[];
  expiresAt: number;
}

const ALLOWED_GPX_HOSTS = new Set([
  'hiking.waymarkedtrails.org',
  'api.openstreetmap.org',
  'www.visugpx.com',
  'hikingrepublic.org',
  'overpass-api.de',
  'api.opentopodata.org',
  'photon.komoot.io',
  'nominatim.openstreetmap.org',
  'routing.openstreetmap.de',
  'brouter.de',
  'router.project-osrm.org',
]);

const VISUGPX_FETCH_HEADERS = {
  userAgent:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  referer: 'https://www.visugpx.com/bibliotheque/',
};

const OSM_TRACE_CACHE_TTL_MS = 20 * 60 * 1000;
const WMT_DETAIL_CACHE_TTL_MS = 30 * 60 * 1000;
const HIKING_REPUBLIC_TTL_MS = 30 * 60 * 1000;
const osmTraceCache = new Map<string, OsmCachedTrace>();
const wmtDetailCache = new Map<string, WmtCachedDetail>();
let hikingRepublicCache: { items: HikingRepublicItem[]; expiresAt: number } | null = null;

function pruneOsmTraceCache(): void {
  const now = Date.now();
  for (const [k, v] of osmTraceCache.entries()) {
    if (v.expiresAt <= now) osmTraceCache.delete(k);
  }
  while (osmTraceCache.size > 160) {
    const oldest = osmTraceCache.keys().next().value;
    if (!oldest) break;
    osmTraceCache.delete(oldest);
  }
}

function pruneWmtDetailCache(): void {
  const now = Date.now();
  for (const [k, v] of wmtDetailCache.entries()) {
    if (v.expiresAt <= now) wmtDetailCache.delete(k);
  }
  while (wmtDetailCache.size > 250) {
    const oldest = wmtDetailCache.keys().next().value;
    if (!oldest) break;
    wmtDetailCache.delete(oldest);
  }
}

function minDistanceToTrackKm(
  points: ReadonlyArray<{ lat: number; lng: number }>,
  targetLat: number,
  targetLng: number
): { distKm: number; closestPt: { lat: number; lng: number } } | null {
  if (!points || points.length === 0) return null;
  const step = Math.max(1, Math.floor(points.length / 80));
  let bestDist = Infinity;
  let bestPt = { lat: points[0].lat, lng: points[0].lng };
  for (let i = 0; i < points.length; i += step) {
    const pt = points[i];
    const d = haversineKm(targetLat, targetLng, pt.lat, pt.lng);
    if (d < bestDist) {
      bestDist = d;
      bestPt = { lat: pt.lat, lng: pt.lng };
    }
  }
  const last = points[points.length - 1];
  const dLast = haversineKm(targetLat, targetLng, last.lat, last.lng);
  if (dLast < bestDist) {
    bestDist = dLast;
    bestPt = { lat: last.lat, lng: last.lng };
  }
  return { distKm: bestDist, closestPt: bestPt };
}

async function fetchAllowlistedText(
  rawUrl: string,
  options: {
    method?: 'GET' | 'POST';
    body?: string;
    contentType?: string;
    timeoutMs?: number;
    accept?: string;
    userAgent?: string;
    referer?: string;
  } = {}
): Promise<string> {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'https:' || !ALLOWED_GPX_HOSTS.has(parsed.hostname)) {
    throw new Error('Disallowed external host');
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 6000);
  try {
    const headers: Record<string, string> = {
      'User-Agent':
        options.userAgent ?? 'WaypostWalkingClub/1.0 (+https://artificialfiretiger.com/waypost)',
      Accept: options.accept ?? 'application/json, application/gpx+xml, application/xml, text/xml;q=0.9',
    };
    if (options.contentType) {
      headers['Content-Type'] = options.contentType;
    }
    if (options.referer) {
      headers.Referer = options.referer;
    }
    const res = await fetch(parsed.toString(), {
      method: options.method ?? 'GET',
      body: options.body,
      headers,
      redirect: 'error',
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const text = await res.text();
    if (text.length > 2_500_000) {
      throw new Error('External route response too large');
    }
    return text;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchAllowlistedJson<T>(
  rawUrl: string,
  options: {
    method?: 'GET' | 'POST';
    body?: string;
    contentType?: string;
    timeoutMs?: number;
    userAgent?: string;
    referer?: string;
  } = {}
): Promise<T> {
  const raw = await fetchAllowlistedText(rawUrl, { ...options, accept: 'application/json, */*;q=0.8' });
  return JSON.parse(raw) as T;
}

const MERCATOR_RADIUS = 6378137;

function lonLatToMercator(lng: number, lat: number): [number, number] {
  const clampedLat = Math.max(-85.05112878, Math.min(85.05112878, lat));
  const x = ((lng * Math.PI) / 180) * MERCATOR_RADIUS;
  const latRad = (clampedLat * Math.PI) / 180;
  const y = Math.log(Math.tan(Math.PI / 4 + latRad / 2)) * MERCATOR_RADIUS;
  return [x, y];
}

function mercatorToLonLat(x: number, y: number): { lat: number; lng: number } {
  const lng = (x / MERCATOR_RADIUS) * (180 / Math.PI);
  const lat = (2 * Math.atan(Math.exp(y / MERCATOR_RADIUS)) - Math.PI / 2) * (180 / Math.PI);
  return { lat, lng };
}

function decodeXmlEntities(str: string): string {
  return str
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .trim();
}

function extractXmlTag(block: string, tag: string): string {
  const m = block.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'i'));
  return m ? decodeXmlEntities(m[1]).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() : '';
}

function parseXmlAttrPoints(block: string, tag: 'trkpt' | 'rtept' | 'wpt'): Array<RawTrackPoint & { name?: string; desc?: string }> {
  const out: Array<RawTrackPoint & { name?: string; desc?: string }> = [];
  const re = new RegExp(`<${tag}\\s+([^>]*?)(?:/>|>([\\s\\S]*?)</${tag}>)`, 'gi');
  let match: RegExpExecArray | null;
  while ((match = re.exec(block)) !== null) {
    const attrs = match[1];
    const inner = match[2] ?? '';
    const latM = attrs.match(/\blat\s*=\s*["']([^"']+)["']/i);
    const lonM = attrs.match(/\blon\s*=\s*["']([^"']+)["']/i);
    if (!latM || !lonM) continue;
    const lat = Number.parseFloat(latM[1]);
    const lng = Number.parseFloat(lonM[1]);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
      continue;
    }
    const eleStr = inner ? extractXmlTag(inner, 'ele') : '';
    const eleNum = eleStr ? Number.parseFloat(eleStr) : NaN;
    const pt: RawTrackPoint & { name?: string; desc?: string } = {
      lat,
      lng,
      ...(Number.isFinite(eleNum) && eleNum > -500 && eleNum < 9000 ? { ele: eleNum } : {}),
    };
    if (tag === 'wpt' && inner) {
      pt.name = extractXmlTag(inner, 'name').slice(0, 80) || 'Waypoint';
      const d = extractXmlTag(inner, 'desc').slice(0, 200);
      if (d) pt.desc = d;
    }
    out.push(pt);
    if (out.length >= 12000) break;
  }
  return out;
}

function parseGpxXmlDocument(xml: string): {
  tracks: Array<{ name: string; description: string; points: RawTrackPoint[] }>;
  waypoints: GpxWaypoint[];
  metaName: string;
  metaDesc: string;
} {
  const metaMatch = xml.match(/<metadata\b[^>]*>([\s\S]*?)<\/metadata>/i);
  const metaBlock = metaMatch ? metaMatch[1] : '';
  const metaName = extractXmlTag(metaBlock, 'name');
  const metaDesc = extractXmlTag(metaBlock, 'desc');

  const tracks: Array<{ name: string; description: string; points: RawTrackPoint[] }> = [];
  const trkRe = /<trk\b[^>]*>([\s\S]*?)<\/trk>/gi;
  let m: RegExpExecArray | null;
  while ((m = trkRe.exec(xml)) !== null) {
    const trkBlock = m[1];
    const pts = parseXmlAttrPoints(trkBlock, 'trkpt');
    if (pts.length >= 2) {
      tracks.push({
        name: extractXmlTag(trkBlock, 'name'),
        description: extractXmlTag(trkBlock, 'desc'),
        points: pts.map(({ lat, lng, ele }) => ({ lat, lng, ...(ele !== undefined ? { ele } : {}) })),
      });
    }
    if (tracks.length >= 40) break;
  }

  if (tracks.length === 0) {
    const rteRe = /<rte\b[^>]*>([\s\S]*?)<\/rte>/gi;
    while ((m = rteRe.exec(xml)) !== null) {
      const rteBlock = m[1];
      const pts = parseXmlAttrPoints(rteBlock, 'rtept');
      if (pts.length >= 2) {
        tracks.push({
          name: extractXmlTag(rteBlock, 'name'),
          description: extractXmlTag(rteBlock, 'desc'),
          points: pts.map(({ lat, lng, ele }) => ({ lat, lng, ...(ele !== undefined ? { ele } : {}) })),
        });
      }
      if (tracks.length >= 20) break;
    }
  }

  const waypoints: GpxWaypoint[] = parseXmlAttrPoints(xml, 'wpt')
    .slice(0, 40)
    .map((w) => ({
      lat: Math.round(w.lat * 1e6) / 1e6,
      lng: Math.round(w.lng * 1e6) / 1e6,
      name: w.name || 'Waypoint',
      ...(w.desc ? { desc: w.desc } : {}),
      ...(w.ele !== undefined ? { ele: Math.round(w.ele) } : {}),
    }));

  return { tracks, waypoints, metaName, metaDesc };
}

function perpendicularDistanceServer(
  pt: { lat: number; lng: number },
  start: { lat: number; lng: number },
  end: { lat: number; lng: number }
): number {
  const dx = end.lng - start.lng;
  const dy = end.lat - start.lat;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(pt.lng - start.lng, pt.lat - start.lat);
  const t = Math.max(0, Math.min(1, ((pt.lng - start.lng) * dx + (pt.lat - start.lat) * dy) / lenSq));
  return Math.hypot(pt.lng - (start.lng + t * dx), pt.lat - (start.lat + t * dy));
}

function simplifyTrackServer<T extends { lat: number; lng: number }>(points: T[], maxPoints = 420): T[] {
  if (points.length <= maxPoints) return points;
  const step = points.length / maxPoints;
  const result: T[] = [];
  let lastIdx = -1;
  for (let i = 0; i < points.length; i++) {
    if (i === 0 || i === points.length - 1 || Math.floor(i / step) !== Math.floor(lastIdx / step)) {
      result.push(points[i]);
      lastIdx = i;
    } else if (i > 0 && i < points.length - 1 && result.length > 0) {
      const dist = perpendicularDistanceServer(
        points[i],
        result[result.length - 1],
        points[Math.min(points.length - 1, i + 1)]
      );
      if (dist > 0.0012 && result.length < maxPoints + 40) {
        result.push(points[i]);
        lastIdx = i;
      }
    }
  }
  return result.slice(0, 560);
}

function inferDifficultyServer(distanceKm: number, elevationGainM: number): Difficulty {
  const score = distanceKm + elevationGainM / 120;
  if (score >= 16 || elevationGainM >= 650) return 'Strenuous';
  if (score >= 8 || elevationGainM >= 250) return 'Moderate';
  return 'Easy';
}

function computeTrackMetricsServer(rawPoints: RawTrackPoint[]): {
  points: GpxPoint[];
  distanceKm: number;
  elevationGainM: number;
  elevationLossM: number;
  minElevationM: number | null;
  maxElevationM: number | null;
  estimatedMinutes: number;
  isLoop: boolean;
  bounds: GpxBounds;
} {
  let distKm = 0;
  let gain = 0;
  let loss = 0;
  let minEle: number | null = null;
  let maxEle: number | null = null;
  let hasEle = false;
  let prevSmoothedEle: number | undefined;
  const withDist: GpxPoint[] = [];

  for (let i = 0; i < rawPoints.length; i++) {
    const pt = rawPoints[i];
    if (i > 0) {
      distKm += haversineKm(rawPoints[i - 1].lat, rawPoints[i - 1].lng, pt.lat, pt.lng);
    }
    let ele = pt.ele;
    if (typeof ele === 'number' && Number.isFinite(ele)) {
      hasEle = true;
      ele = Math.round(ele * 10) / 10;
      if (minEle === null || ele < minEle) minEle = ele;
      if (maxEle === null || ele > maxEle) maxEle = ele;
      if (prevSmoothedEle === undefined) {
        prevSmoothedEle = ele;
      } else {
        const delta = ele - prevSmoothedEle;
        if (Math.abs(delta) >= 2.5) {
          if (delta > 0) gain += delta;
          else loss += Math.abs(delta);
          prevSmoothedEle = ele;
        }
      }
    }
    withDist.push({
      lat: Math.round(pt.lat * 1e6) / 1e6,
      lng: Math.round(pt.lng * 1e6) / 1e6,
      ...(ele !== undefined ? { ele } : {}),
      distKm: Math.round(distKm * 1000) / 1000,
    });
  }

  const start = withDist[0];
  const end = withDist[withDist.length - 1];
  const gapKm = haversineKm(start.lat, start.lng, end.lat, end.lng);
  const isLoop = withDist.length > 4 && gapKm < Math.max(0.35, distKm * 0.08);
  const simplified = simplifyTrackServer(withDist, 420);

  let north = -90;
  let south = 90;
  let east = -180;
  let west = 180;
  for (const p of simplified) {
    if (p.lat > north) north = p.lat;
    if (p.lat < south) south = p.lat;
    if (p.lng > east) east = p.lng;
    if (p.lng < west) west = p.lng;
  }

  const distanceKm = Math.round(distKm * 100) / 100;
  const elevationGainM = hasEle ? Math.round(gain) : 0;
  const elevationLossM = hasEle ? Math.round(loss) : 0;
  const estimatedMinutes = Math.max(
    15,
    Math.round(((distanceKm / 5 + elevationGainM / 600) * 60) / 5) * 5
  );

  return {
    points: simplified,
    distanceKm,
    elevationGainM,
    elevationLossM,
    minElevationM: minEle !== null ? Math.round(minEle) : null,
    maxElevationM: maxEle !== null ? Math.round(maxEle) : null,
    estimatedMinutes,
    isLoop,
    bounds: { north, south, east, west },
  };
}

async function enrichPointsWithOpenTopoData(rawPoints: RawTrackPoint[]): Promise<RawTrackPoint[]> {
  if (rawPoints.length < 2) return rawPoints;
  const withEleCount = rawPoints.filter((p) => typeof p.ele === 'number' && Number.isFinite(p.ele)).length;
  if (withEleCount >= Math.max(2, Math.floor(rawPoints.length * 0.2))) {
    return rawPoints;
  }

  const maxSamples = 60;
  const sampleIndices: number[] = [];
  if (rawPoints.length <= maxSamples) {
    for (let i = 0; i < rawPoints.length; i++) sampleIndices.push(i);
  } else {
    for (let k = 0; k < maxSamples; k++) {
      const idx = Math.round((k * (rawPoints.length - 1)) / (maxSamples - 1));
      if (sampleIndices[sampleIndices.length - 1] !== idx) sampleIndices.push(idx);
    }
  }

  try {
    const locations = sampleIndices
      .map((idx) => `${rawPoints[idx].lat.toFixed(5)},${rawPoints[idx].lng.toFixed(5)}`)
      .join('|');
    const data = await fetchAllowlistedJson<{
      status?: string;
      results?: Array<{ elevation?: number | null }>;
    }>(`https://api.opentopodata.org/v1/srtm90m?locations=${encodeURIComponent(locations)}`, {
      timeoutMs: 4200,
    });
    const results = Array.isArray(data.results) ? data.results : [];
    const sampledElevs: Array<{ idx: number; ele: number }> = [];
    for (let k = 0; k < sampleIndices.length; k++) {
      const ele = results[k]?.elevation;
      if (typeof ele === 'number' && Number.isFinite(ele)) {
        sampledElevs.push({ idx: sampleIndices[k], ele });
      }
    }
    if (sampledElevs.length < 2) return rawPoints;

    const enriched = rawPoints.map((pt) => ({ ...pt }));
    for (let s = 0; s < sampledElevs.length; s++) {
      const curr = sampledElevs[s];
      enriched[curr.idx].ele = curr.ele;
      if (s === 0 && curr.idx > 0) {
        for (let i = 0; i < curr.idx; i++) enriched[i].ele = curr.ele;
      }
      if (s + 1 < sampledElevs.length) {
        const next = sampledElevs[s + 1];
        const span = next.idx - curr.idx;
        for (let i = curr.idx + 1; i < next.idx; i++) {
          const t = (i - curr.idx) / span;
          enriched[i].ele = curr.ele + (next.ele - curr.ele) * t;
        }
      } else if (curr.idx < enriched.length - 1) {
        for (let i = curr.idx + 1; i < enriched.length; i++) enriched[i].ele = curr.ele;
      }
    }
    return enriched;
  } catch {
    return rawPoints;
  }
}

function extractWaymarkedPoints(routeNode: unknown): RawTrackPoint[] {
  const pts: RawTrackPoint[] = [];

  const pushCoordList = (coords: unknown, reverse: boolean) => {
    if (!Array.isArray(coords)) return;
    const list = reverse ? [...coords].reverse() : coords;
    for (const pair of list) {
      if (!Array.isArray(pair) || pair.length < 2) continue;
      const x = Number(pair[0]);
      const y = Number(pair[1]);
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      const { lat, lng } = mercatorToLonLat(x, y);
      if (lat < -90 || lat > 90 || lng < -180 || lng > 180) continue;
      const prev = pts[pts.length - 1];
      if (!prev || Math.abs(prev.lat - lat) > 1e-6 || Math.abs(prev.lng - lng) > 1e-6) {
        pts.push({ lat, lng });
      }
    }
  };

  const walk = (node: unknown) => {
    if (!node) return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    if (typeof node !== 'object') return;
    const obj = node as Record<string, unknown>;
    const dir = obj.direction === -1;
    const geom = obj.geometry as Record<string, unknown> | undefined;
    if (geom && geom.type === 'LineString' && Array.isArray(geom.coordinates)) {
      pushCoordList(geom.coordinates, dir);
    } else if (geom && geom.type === 'MultiLineString' && Array.isArray(geom.coordinates)) {
      const lines = dir ? [...geom.coordinates].reverse() : geom.coordinates;
      for (const line of lines) pushCoordList(line, dir);
    }
    if (Array.isArray(obj.ways)) walk(obj.ways);
    if (Array.isArray(obj.main)) walk(obj.main);
    if (Array.isArray(obj.branches)) walk(obj.branches);
    if (Array.isArray(obj.subroutes)) walk(obj.subroutes);
  };

  walk(routeNode);
  return pts;
}

function stitchWaySegments(segments: Array<RawTrackPoint[]>): RawTrackPoint[] {
  const remaining = segments.filter((seg) => seg.length >= 2);
  if (remaining.length === 0) return [];
  const merged: RawTrackPoint[] = [...remaining.shift()!];

  while (remaining.length > 0 && merged.length < 25000) {
    const head = merged[0];
    const tail = merged[merged.length - 1];
    let bestIdx = 0;
    let bestMode: 'append-fwd' | 'append-rev' | 'prepend-fwd' | 'prepend-rev' = 'append-fwd';
    let bestDist = Infinity;

    for (let i = 0; i < remaining.length; i++) {
      const seg = remaining[i];
      const sStart = seg[0];
      const sEnd = seg[seg.length - 1];
      const d1 = haversineKm(tail.lat, tail.lng, sStart.lat, sStart.lng);
      if (d1 < bestDist) {
        bestDist = d1;
        bestIdx = i;
        bestMode = 'append-fwd';
      }
      const d2 = haversineKm(tail.lat, tail.lng, sEnd.lat, sEnd.lng);
      if (d2 < bestDist) {
        bestDist = d2;
        bestIdx = i;
        bestMode = 'append-rev';
      }
      const d3 = haversineKm(sEnd.lat, sEnd.lng, head.lat, head.lng);
      if (d3 < bestDist) {
        bestDist = d3;
        bestIdx = i;
        bestMode = 'prepend-fwd';
      }
      const d4 = haversineKm(sStart.lat, sStart.lng, head.lat, head.lng);
      if (d4 < bestDist) {
        bestDist = d4;
        bestIdx = i;
        bestMode = 'prepend-rev';
      }
    }

    const [chosen] = remaining.splice(bestIdx, 1);
    if (bestMode === 'append-fwd') {
      merged.push(...chosen);
    } else if (bestMode === 'append-rev') {
      merged.push(...[...chosen].reverse());
    } else if (bestMode === 'prepend-fwd') {
      merged.unshift(...chosen);
    } else {
      merged.unshift(...[...chosen].reverse());
    }
  }
  return merged;
}

async function getHikingRepublicHikes(): Promise<HikingRepublicItem[]> {
  if (hikingRepublicCache && hikingRepublicCache.expiresAt > Date.now()) {
    return hikingRepublicCache.items;
  }
  const raw = await fetchAllowlistedJson<Array<Record<string, unknown>>>(
    'https://hikingrepublic.org/api/hikes.json',
    { timeoutMs: 5000 }
  );
  const items: HikingRepublicItem[] = [];
  for (const row of Array.isArray(raw) ? raw : []) {
    const id = cleanString(row.id, 64);
    const name = cleanString(row.name, 120);
    const gpx = cleanString(row.gpx, 240);
    if (!id || !/^[a-zA-Z0-9_-]{1,64}$/.test(id) || !name) continue;
    if (!gpx.startsWith('https://hikingrepublic.org/gpx/')) continue;
    const startObj = (row.start && typeof row.start === 'object' ? row.start : null) as Record<
      string,
      unknown
    > | null;
    const startLat = startObj ? Number(startObj.lat) : NaN;
    const startLng = startObj ? Number(startObj.lon ?? startObj.lng) : NaN;
    const start =
      Number.isFinite(startLat) && Number.isFinite(startLng)
        ? { lat: startLat, lng: startLng }
        : null;
    const km = Number(row.km);
    const ascent = Number(row.ascent);
    const rawUrl = cleanString(row.url, 240);
    items.push({
      id,
      name,
      region: cleanString(row.region, 100),
      from: cleanString(row.from, 80),
      to: cleanString(row.to, 80),
      teaser: cleanString(row.teaser, 300),
      loop: Boolean(row.loop),
      km: Number.isFinite(km) && km > 0 ? Math.round(km * 10) / 10 : 0,
      ascent: Number.isFinite(ascent) && ascent >= 0 ? Math.round(ascent) : null,
      start,
      gpx,
      url: rawUrl.startsWith('https://hikingrepublic.org/')
        ? rawUrl
        : `https://hikingrepublic.org/`,
    });
  }
  hikingRepublicCache = { items, expiresAt: Date.now() + HIKING_REPUBLIC_TTL_MS };
  return items;
}

// --- Express App ---

async function startServer() {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '2mb' }));

  // Health & bootstrap (public member fields exclude emails)
  app.get('/api/bootstrap', (_req, res) => {
    const walks = readJsonFile<Walk[]>('walks.json', []).map(normalizeWalk);
    const routes = readJsonFile<GpxRoute[]>('routes.json', []);
    const members = readJsonFile<Member[]>('members.json', []);
    res.json({
      walks,
      routes,
      members: members.map((m) => ({ id: m.id, name: m.name })),
      memberCount: members.length,
    });
  });

  // --- Member login (email + member ID) ---
  app.post('/api/auth/login', (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const email = cleanString(body.email, 140).toLowerCase();
    const id = cleanString(body.id, 48);
    if (!EMAIL_RE.test(email) || !id) {
      res.status(400).json({ error: 'Please enter both your email address and member ID.' });
      return;
    }
    const members = readJsonFile<Member[]>('members.json', []);
    let matched: Member | null = null;
    for (const m of members) {
      const emailMatch = verifySecretEqual(m.email.trim().toLowerCase(), email);
      const idMatch = verifySecretEqual(String(m.id).trim().toLowerCase(), id.toLowerCase());
      if (emailMatch && idMatch) {
        matched = m;
      }
    }
    if (!matched) {
      res.status(401).json({ error: 'No matching member found for that email and member ID.' });
      return;
    }
    const token = issueSession('member', { id: matched.id, name: matched.name });
    res.json({ token, role: 'member', member: { id: matched.id, name: matched.name } });
  });

  app.get('/api/auth/me', (req, res) => {
    const session = getSessionFromReq(req);
    if (!session) {
      res.status(401).json({ error: 'Not signed in.' });
      return;
    }
    res.json({
      role: session.role,
      member:
        session.role === 'member' && session.memberId && session.memberName
          ? { id: session.memberId, name: session.memberName }
          : null,
    });
  });

  app.post('/api/auth/logout', (req, res) => {
    const header = req.headers.authorization;
    if (header && header.startsWith('Bearer ')) {
      sessions.delete(header.slice('Bearer '.length).trim());
    }
    res.json({ ok: true });
  });

  // --- Walks CRUD ---
  app.get('/api/walks', (_req, res) => {
    res.json(readJsonFile<Walk[]>('walks.json', []).map(normalizeWalk));
  });

  app.post('/api/walks', async (req, res) => {
    const actor = getSessionFromReq(req);
    if (!actor) {
      res.status(401).json({ error: 'Please sign in with your email and member ID (or as Admin) to organise a walk.' });
      return;
    }
    const walk = sanitizeWalkPayload(req.body);
    if (!walk) {
      res.status(400).json({ error: 'Invalid walk details. Check title, date, time, leader, and location.' });
      return;
    }
    if (actor.role === 'member' && actor.memberName && actor.memberId) {
      walk.createdBy = actor.memberName;
      walk.createdById = actor.memberId;
    }
    walk.comments = [];
    walk.history = [buildWalkHistoryEntry(actor, 'created', 'Walk published')];
    const saved = await withWriteLock(() => {
      const walks = readJsonFile<Walk[]>('walks.json', []);
      const next = [walk, ...walks.filter((w) => w.id !== walk.id)];
      writeJsonAtomic('walks.json', next);
      return normalizeWalk(walk);
    });
    res.status(201).json(saved);
  });

  app.put('/api/walks/:id', async (req, res) => {
    const actor = getSessionFromReq(req);
    if (!actor) {
      res.status(401).json({ error: 'Please sign in to edit this walk.' });
      return;
    }
    const id = req.params.id;
    if (!ID_RE.test(id)) {
      res.status(400).json({ error: 'Invalid walk ID.' });
      return;
    }
    const walk = sanitizeWalkPayload(req.body, id);
    if (!walk) {
      res.status(400).json({ error: 'Invalid walk details.' });
      return;
    }
    const reqBody = (req.body ?? {}) as Record<string, unknown>;
    const notifyInterested = Boolean(reqBody.notifyInterested);
    const updateNote = cleanCommentBody(reqBody.updateNote, 400);

    const outcome = await withWriteLock(
      (): { status: number; error?: string; walk?: Walk; changes?: WalkChangeItem[] } => {
        const walks = readJsonFile<Walk[]>('walks.json', []);
        const routes = readJsonFile<GpxRoute[]>('routes.json', []);
        const idx = walks.findIndex((w) => w.id === id);
        if (idx === -1) return { status: 404, error: 'Walk not found.' };
        const existing = normalizeWalk(walks[idx]);
        if (!canManageWalk(actor, existing)) {
          return {
            status: 403,
            error: 'Only the walk owner, the walk leader, or an admin can edit this walk.',
          };
        }
        const nextStatus = walk.status ?? existing.status ?? 'scheduled';
        const statusChanged = nextStatus !== (existing.status ?? 'scheduled');
        const nextWalkCandidate: Walk = {
          ...walk,
          createdBy: existing.createdBy,
          ...(existing.createdById ? { createdById: existing.createdById } : {}),
          createdAt: existing.createdAt,
          interestedMembers: actor.role === 'admin' ? walk.interestedMembers : existing.interestedMembers,
          comments: Array.isArray(existing.comments) ? existing.comments : [],
          status: nextStatus,
          statusUpdatedAt: statusChanged ? new Date().toISOString() : existing.statusUpdatedAt,
          statusNote: walk.statusNote ?? (statusChanged ? '' : existing.statusNote),
        };

        const changes = computeWalkChanges(existing, nextWalkCandidate, routes);
        const existingHistory = Array.isArray(existing.history) ? existing.history : [];
        let nextHistory = existingHistory;

        if (changes.length > 0 || updateNote || notifyInterested) {
          const labels = changes.map((c) => c.label.toLowerCase());
          const summary =
            changes.length === 1 && changes[0].field === 'status'
              ? `Marked walk as ${nextStatus}`
              : labels.length > 0
                ? `Updated ${labels.slice(0, 3).join(', ')}${labels.length > 3 ? ` +${labels.length - 3} more` : ''}`
                : 'Sent update to interested walkers';

          const entry = buildWalkHistoryEntry(actor, statusChanged && changes.length === 1 ? 'status' : 'edited', summary, {
            note: updateNote || undefined,
            changes,
            emailRequested: notifyInterested,
          });
          nextHistory = [...existingHistory, entry].slice(-200);
        }

        const updatedWalk: Walk = {
          ...nextWalkCandidate,
          history: nextHistory,
        };

        walks[idx] = normalizeWalk(updatedWalk);
        writeJsonAtomic('walks.json', walks);
        return { status: 200, walk: walks[idx], changes };
      }
    );
    if (outcome.error || !outcome.walk) {
      res.status(outcome.status).json({ error: outcome.error ?? 'Could not save walk.' });
      return;
    }

    const emailNotification = notifyInterested
      ? await buildInterestedEmailNotification(
          outcome.walk,
          actor,
          updateNote || (outcome.changes?.some((c) => c.field === 'status') ? outcome.walk.statusNote ?? '' : ''),
          outcome.changes ?? []
        )
      : null;

    res.json({ walk: outcome.walk, emailNotification });
  });

  app.post('/api/walks/:id/status', async (req, res) => {
    const actor = getSessionFromReq(req);
    if (!actor) {
      res.status(401).json({ error: 'Please sign in to update walk status.' });
      return;
    }
    const id = req.params.id;
    if (!ID_RE.test(id)) {
      res.status(400).json({ error: 'Invalid walk ID.' });
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const nextStatus: WalkStatus | null =
      body.status === 'scheduled' || body.status === 'cancelled' ? body.status : null;
    if (!nextStatus) {
      res.status(400).json({ error: 'Status must be "scheduled" or "cancelled".' });
      return;
    }
    const note = cleanString(body.note, 400);
    const notifyInterested = Boolean(body.notifyInterested);

    const outcome = await withWriteLock((): { status: number; error?: string; walk?: Walk; changes?: WalkChangeItem[] } => {
      const walks = readJsonFile<Walk[]>('walks.json', []);
      const idx = walks.findIndex((w) => w.id === id);
      if (idx === -1) return { status: 404, error: 'Walk not found.' };
      const existing = normalizeWalk(walks[idx]);
      if (!canManageWalk(actor, existing)) {
        return {
          status: 403,
          error: 'Only the walk owner, the walk leader, or an admin can update walk status.',
        };
      }
      const prevStatus: WalkStatus = existing.status === 'cancelled' ? 'cancelled' : 'scheduled';
      const changes: WalkChangeItem[] =
        prevStatus !== nextStatus
          ? [{ field: 'status', label: 'Status', from: prevStatus, to: nextStatus }]
          : [];
      const existingHistory = Array.isArray(existing.history) ? existing.history : [];
      const entry = buildWalkHistoryEntry(
        actor,
        'status',
        prevStatus !== nextStatus
          ? `Marked walk as ${nextStatus}`
          : `Updated ${nextStatus} status note`,
        {
          note: note || undefined,
          changes,
          emailRequested: notifyInterested,
        }
      );

      const updatedWalk: Walk = {
        ...existing,
        status: nextStatus,
        statusNote: note,
        statusUpdatedAt: new Date().toISOString(),
        history: [...existingHistory, entry].slice(-200),
      };
      walks[idx] = normalizeWalk(updatedWalk);
      writeJsonAtomic('walks.json', walks);
      return { status: 200, walk: walks[idx], changes };
    });

    if (outcome.error || !outcome.walk) {
      res.status(outcome.status).json({ error: outcome.error ?? 'Could not update status.' });
      return;
    }

    const emailNotification = notifyInterested
      ? await buildInterestedEmailNotification(outcome.walk, actor, note, outcome.changes ?? [])
      : null;

    res.json({ walk: outcome.walk, emailNotification });
  });

  app.delete('/api/walks/:id', async (req, res) => {
    const actor = getSessionFromReq(req);
    if (!actor) {
      res.status(401).json({ error: 'Please sign in to delete this walk.' });
      return;
    }
    const id = req.params.id;
    if (!ID_RE.test(id)) {
      res.status(400).json({ error: 'Invalid walk ID.' });
      return;
    }
    const outcome = await withWriteLock((): { status: number; error?: string } => {
      const walks = readJsonFile<Walk[]>('walks.json', []);
      const existing = walks.find((w) => w.id === id);
      if (!existing) return { status: 404, error: 'Walk not found.' };
      if (!canManageWalk(actor, existing)) {
        return {
          status: 403,
          error: 'Only the walk owner, the walk leader, or an admin can delete this walk.',
        };
      }
      writeJsonAtomic('walks.json', walks.filter((w) => w.id !== id));
      return { status: 200 };
    });
    if (outcome.error) {
      res.status(outcome.status).json({ error: outcome.error });
      return;
    }
    res.json({ ok: true });
  });

  app.post('/api/walks/:id/interest', async (req, res) => {
    const actor = getSessionFromReq(req);
    if (!actor) {
      res.status(401).json({ error: 'Please sign in with your email and member ID to mark interest.' });
      return;
    }
    const id = req.params.id;
    const reqBody = (req.body ?? {}) as Record<string, unknown>;
    const requestedName = cleanString(reqBody.memberName, 80);
    const memberName =
      actor.role === 'admin' ? requestedName || 'Admin' : (actor.memberName ?? '').trim();
    if (!ID_RE.test(id) || !memberName) {
      res.status(400).json({ error: 'Walk ID and member name are required.' });
      return;
    }
    const outcome = await withWriteLock((): { walk: Walk; added: boolean } | null => {
      const walks = readJsonFile<Walk[]>('walks.json', []);
      const target = walks.find((w) => w.id === id);
      if (!target) return null;
      const already = target.interestedMembers.includes(memberName);
      target.interestedMembers = already
        ? target.interestedMembers.filter((m) => m !== memberName)
        : [...target.interestedMembers, memberName];
      writeJsonAtomic('walks.json', walks);
      return { walk: normalizeWalk(target), added: !already };
    });
    if (!outcome) {
      res.status(404).json({ error: 'Walk not found.' });
      return;
    }
    const emailNotification = outcome.added
      ? await sendInterestConfirmationEmailNode(req, outcome.walk, actor, memberName, reqBody.basePath)
      : null;
    res.json({
      ...outcome.walk,
      ...(emailNotification ? { emailNotification } : {}),
    });
  });

  app.post('/api/walks/:id/comments', async (req, res) => {
    const actor = getSessionFromReq(req);
    if (!actor) {
      res.status(401).json({ error: 'Please sign in with your email and member ID to post a comment.' });
      return;
    }
    const id = req.params.id;
    if (!ID_RE.test(id)) {
      res.status(400).json({ error: 'Invalid walk ID.' });
      return;
    }
    const body = cleanCommentBody((req.body as Record<string, unknown>)?.body, 1000);
    if (!body) {
      res.status(400).json({ error: 'Please write a comment before posting.' });
      return;
    }
    const authorName =
      actor.role === 'admin' ? 'Admin' : (actor.memberName ?? '').trim();
    if (!authorName) {
      res.status(400).json({ error: 'Unable to determine comment author.' });
      return;
    }
    const outcome = await withWriteLock((): { status: number; error?: string; walk?: Walk } => {
      const walks = readJsonFile<Walk[]>('walks.json', []);
      const target = walks.find((w) => w.id === id);
      if (!target) return { status: 404, error: 'Walk not found.' };
      const existingComments = Array.isArray(target.comments) ? target.comments : [];
      if (existingComments.length >= 200) {
        return { status: 400, error: 'This walk has reached the maximum of 200 comments.' };
      }
      const comment: WalkComment = {
        id: `cmt-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`,
        authorName,
        ...(actor.role === 'member' && actor.memberId ? { authorId: actor.memberId } : {}),
        ...(actor.role === 'admin' ? { isAdmin: true } : {}),
        body,
        createdAt: new Date().toISOString(),
      };
      target.comments = [...existingComments, comment];
      writeJsonAtomic('walks.json', walks);
      return { status: 201, walk: normalizeWalk(target) };
    });
    if (outcome.error) {
      res.status(outcome.status).json({ error: outcome.error });
      return;
    }
    res.status(201).json(outcome.walk);
  });

  app.delete('/api/walks/:id/comments/:commentId', async (req, res) => {
    const actor = getSessionFromReq(req);
    if (!actor) {
      res.status(401).json({ error: 'Please sign in to delete a comment.' });
      return;
    }
    const id = req.params.id;
    const commentId = req.params.commentId;
    if (!ID_RE.test(id) || !ID_RE.test(commentId)) {
      res.status(400).json({ error: 'Invalid walk or comment ID.' });
      return;
    }
    const outcome = await withWriteLock((): { status: number; error?: string; walk?: Walk } => {
      const walks = readJsonFile<Walk[]>('walks.json', []);
      const target = walks.find((w) => w.id === id);
      if (!target) return { status: 404, error: 'Walk not found.' };
      const existingComments = Array.isArray(target.comments) ? target.comments : [];
      const comment = existingComments.find((c) => c.id === commentId);
      if (!comment) return { status: 404, error: 'Comment not found.' };
      const isAuthor =
        actor.role === 'member' &&
        Boolean(comment.authorId) &&
        Boolean(actor.memberId) &&
        comment.authorId === actor.memberId;
      if (!isAuthor && !canManageWalk(actor, target)) {
        return {
          status: 403,
          error: 'Only the comment author, walk owner, walk leader, or an admin can delete this comment.',
        };
      }
      target.comments = existingComments.filter((c) => c.id !== commentId);
      writeJsonAtomic('walks.json', walks);
      return { status: 200, walk: normalizeWalk(target) };
    });
    if (outcome.error) {
      res.status(outcome.status).json({ error: outcome.error });
      return;
    }
    res.json(outcome.walk);
  });

  // --- GPX Routes CRUD ---
  app.get('/api/routes', (_req, res) => {
    res.json(readJsonFile<GpxRoute[]>('routes.json', []));
  });

  app.post('/api/routes', async (req, res) => {
    const actor = getSessionFromReq(req);
    const route = sanitizeRoutePayload(req.body);
    if (!route) {
      res.status(400).json({ error: 'Invalid GPX route payload.' });
      return;
    }
    if (actor?.role === 'member' && actor.memberName && actor.memberId) {
      route.uploadedBy = actor.memberName;
      route.uploadedById = actor.memberId;
    }
    const saved = await withWriteLock(() => {
      const routes = readJsonFile<GpxRoute[]>('routes.json', []);
      const next = [route, ...routes.filter((r) => r.id !== route.id)];
      writeJsonAtomic('routes.json', next);
      return route;
    });
    res.status(201).json(saved);
  });

  app.put('/api/routes/:id', async (req, res) => {
    const actor = getSessionFromReq(req);
    if (!actor) {
      res.status(401).json({ error: 'Please sign in to edit this GPX route.' });
      return;
    }
    const id = req.params.id;
    if (!ID_RE.test(id)) {
      res.status(400).json({ error: 'Invalid route ID.' });
      return;
    }
    const candidate = sanitizeRoutePayload({ ...(req.body as Record<string, unknown>), id });
    if (!candidate) {
      res.status(400).json({ error: 'Invalid GPX route payload.' });
      return;
    }

    const outcome = await withWriteLock((): { status: number; error?: string; route?: GpxRoute } => {
      const routes = readJsonFile<GpxRoute[]>('routes.json', []);
      const idx = routes.findIndex((r) => r.id === id);
      if (idx === -1) return { status: 404, error: 'Route not found.' };
      const existing = routes[idx];
      if (!canManageRoute(actor, existing)) {
        return {
          status: 403,
          error: 'Only the GPX route owner or an admin can edit and overwrite this route.',
        };
      }
      const updated: GpxRoute = {
        ...candidate,
        id: existing.id,
        uploadedBy: existing.uploadedBy,
        ...(existing.uploadedById ? { uploadedById: existing.uploadedById } : {}),
        uploadedAt: existing.uploadedAt,
        ...(existing.coverImage && !candidate.coverImage ? { coverImage: existing.coverImage } : {}),
      };
      routes[idx] = updated;
      writeJsonAtomic('routes.json', routes);
      return { status: 200, route: updated };
    });

    if (outcome.error || !outcome.route) {
      res.status(outcome.status).json({ error: outcome.error || 'Could not update GPX route.' });
      return;
    }
    res.json(outcome.route);
  });

  app.delete('/api/routes/:id', async (req, res) => {
    const id = req.params.id;
    if (!ID_RE.test(id)) {
      res.status(400).json({ error: 'Invalid route ID.' });
      return;
    }
    const removed = await withWriteLock(() => {
      const routes = readJsonFile<GpxRoute[]>('routes.json', []);
      const nextRoutes = routes.filter((r) => r.id !== id);
      if (nextRoutes.length === routes.length) return false;
      writeJsonAtomic('routes.json', nextRoutes);

      const walks = readJsonFile<Walk[]>('walks.json', []);
      const nextWalks = walks.map((w) => (w.routeId === id ? { ...w, routeId: undefined } : w));
      writeJsonAtomic('walks.json', nextWalks);
      return true;
    });
    if (!removed) {
      res.status(404).json({ error: 'Route not found.' });
      return;
    }
    res.json({ ok: true });
  });

  // --- Free OpenStreetMap Place Autocomplete & Reverse Geocoding ---
  interface NormalizedPlaceSuggestion {
    id: string;
    name: string;
    address: string;
    coordinates: { lat: number; lng: number };
  }

  function buildOsmPlaceParts(parts: Array<string | undefined | null>): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const raw of parts) {
      const cleaned = cleanString(raw ?? '', 120);
      if (!cleaned) continue;
      const key = cleaned.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(cleaned);
    }
    return out;
  }

  app.get('/api/places/search', async (req, res) => {
    const actor = getSessionFromReq(req);
    if (!actor) {
      res.status(401).json({ error: 'Please sign in to search map places.' });
      return;
    }

    const q = cleanString(typeof req.query.q === 'string' ? req.query.q : '', 120);
    if (q.length < 2) {
      res.json({ suggestions: [] });
      return;
    }

    const rawLat = req.query.lat !== undefined ? Number(req.query.lat) : NaN;
    const rawLng = req.query.lng !== undefined ? Number(req.query.lng) : NaN;
    const hasBias =
      Number.isFinite(rawLat) &&
      Number.isFinite(rawLng) &&
      rawLat >= -90 &&
      rawLat <= 90 &&
      rawLng >= -180 &&
      rawLng <= 180;

    const suggestions: NormalizedPlaceSuggestion[] = [];
    const seenKeys = new Set<string>();

    const pushSuggestion = (item: NormalizedPlaceSuggestion) => {
      const dedupeKey = `${item.name.toLowerCase()}::${item.coordinates.lat.toFixed(3)},${item.coordinates.lng.toFixed(3)}`;
      if (seenKeys.has(dedupeKey)) return;
      seenKeys.add(dedupeKey);
      suggestions.push(item);
    };

    try {
      const photonParams = new URLSearchParams({
        q,
        limit: '6',
        lang: 'en',
      });
      if (hasBias) {
        photonParams.set('lat', rawLat.toFixed(5));
        photonParams.set('lon', rawLng.toFixed(5));
      }
      const photonData = await fetchAllowlistedJson<{
        features?: Array<{
          geometry?: { coordinates?: unknown[] };
          properties?: Record<string, unknown>;
        }>;
      }>(`https://photon.komoot.io/api/?${photonParams.toString()}`, { timeoutMs: 4500 });

      for (const feature of photonData.features ?? []) {
        const coords = feature.geometry?.coordinates;
        if (!Array.isArray(coords) || coords.length < 2) continue;
        const lng = Number(coords[0]);
        const lat = Number(coords[1]);
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;

        const props = feature.properties ?? {};
        const streetLine = [cleanString(props.housenumber, 20), cleanString(props.street, 80)]
          .filter(Boolean)
          .join(' ');
        const primary =
          cleanString(props.name, 100) ||
          streetLine ||
          cleanString(props.locality, 80) ||
          cleanString(props.city, 80) ||
          cleanString(props.county, 80);
        if (!primary) continue;

        const contextParts = buildOsmPlaceParts([
          primary,
          streetLine && streetLine !== primary ? streetLine : undefined,
          cleanString(props.locality, 80),
          cleanString(props.district, 80),
          cleanString(props.city, 80),
          cleanString(props.county, 80),
          cleanString(props.state, 80),
          cleanString(props.country, 80),
        ]);
        const address = contextParts.join(', ');
        const osmType = cleanString(props.osm_type, 8) || 'p';
        const osmId = cleanString(String(props.osm_id ?? suggestions.length), 32);

        pushSuggestion({
          id: `photon-${osmType}-${osmId}`,
          name: contextParts.length >= 2 ? `${contextParts[0]}, ${contextParts[1]}` : primary,
          address,
          coordinates: { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) },
        });
      }
    } catch {
      // Fall back to Nominatim below
    }

    if (suggestions.length === 0) {
      try {
        const nomParams = new URLSearchParams({
          format: 'jsonv2',
          q,
          limit: '6',
          addressdetails: '1',
          'accept-language': 'en',
        });
        if (hasBias) {
          const delta = 1.2;
          const viewbox = [
            Math.max(-180, rawLng - delta).toFixed(4),
            Math.min(90, rawLat + delta).toFixed(4),
            Math.min(180, rawLng + delta).toFixed(4),
            Math.max(-90, rawLat - delta).toFixed(4),
          ].join(',');
          nomParams.set('viewbox', viewbox);
        }
        const nomList = await fetchAllowlistedJson<
          Array<{
            place_id?: number | string;
            lat?: string;
            lon?: string;
            name?: string;
            display_name?: string;
            address?: Record<string, string>;
          }>
        >(`https://nominatim.openstreetmap.org/search?${nomParams.toString()}`, { timeoutMs: 5000 });

        for (const item of Array.isArray(nomList) ? nomList : []) {
          const lat = Number(item.lat);
          const lng = Number(item.lon);
          if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
          const displayParts = String(item.display_name ?? '')
            .split(',')
            .map((s) => cleanString(s, 100))
            .filter(Boolean);
          const addrObj = item.address ?? {};
          const primary =
            cleanString(item.name, 100) ||
            displayParts[0] ||
            cleanString(addrObj.village ?? addrObj.town ?? addrObj.city, 100);
          if (!primary) continue;

          const locality =
            cleanString(addrObj.village, 80) ||
            cleanString(addrObj.town, 80) ||
            cleanString(addrObj.city, 80) ||
            cleanString(addrObj.county, 80) ||
            displayParts[1] ||
            '';
          const shortName =
            locality && locality.toLowerCase() !== primary.toLowerCase()
              ? `${primary}, ${locality}`
              : primary;

          pushSuggestion({
            id: `nom-${cleanString(String(item.place_id ?? suggestions.length), 32)}`,
            name: shortName,
            address: cleanString(item.display_name, 220) || shortName,
            coordinates: { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) },
          });
        }
      } catch {
        if (suggestions.length === 0) {
          res.status(502).json({ error: 'Place search is temporarily unavailable.' });
          return;
        }
      }
    }

    res.json({ suggestions: suggestions.slice(0, 6) });
  });

  app.get('/api/places/reverse', async (req, res) => {
    const actor = getSessionFromReq(req);
    if (!actor) {
      res.status(401).json({ error: 'Please sign in to resolve map coordinates.' });
      return;
    }

    const lat = Number(req.query.lat);
    const lng = Number(req.query.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
      res.status(400).json({ error: 'Valid coordinates (lat, lng) are required.' });
      return;
    }

    const fallbackName = `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
    const coordsOut = { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) };

    try {
      const nomParams = new URLSearchParams({
        format: 'jsonv2',
        lat: lat.toFixed(6),
        lon: lng.toFixed(6),
        zoom: '16',
        addressdetails: '1',
        'accept-language': 'en',
      });
      const data = await fetchAllowlistedJson<{
        name?: string;
        display_name?: string;
        address?: Record<string, string>;
      }>(`https://nominatim.openstreetmap.org/reverse?${nomParams.toString()}`, { timeoutMs: 4500 });

      const addr = data.address ?? {};
      const displaySegments = String(data.display_name ?? '')
        .split(',')
        .map((s) => cleanString(s, 100))
        .filter(Boolean);

      const primary =
        cleanString(data.name, 100) ||
        cleanString(addr.tourism, 100) ||
        cleanString(addr.natural, 100) ||
        cleanString(addr.peak, 100) ||
        cleanString(addr.park, 100) ||
        cleanString(addr.leisure, 100) ||
        cleanString(addr.amenity, 100) ||
        cleanString(addr.road, 100) ||
        cleanString(addr.hamlet, 100) ||
        cleanString(addr.village, 100) ||
        cleanString(addr.suburb, 100) ||
        cleanString(addr.town, 100) ||
        cleanString(addr.city, 100) ||
        displaySegments[0] ||
        '';

      const secondary =
        cleanString(addr.hamlet, 80) ||
        cleanString(addr.village, 80) ||
        cleanString(addr.suburb, 80) ||
        cleanString(addr.town, 80) ||
        cleanString(addr.city, 80) ||
        cleanString(addr.county, 80) ||
        displaySegments[1] ||
        '';

      const parts = buildOsmPlaceParts([primary, secondary]);
      if (parts.length > 0) {
        res.json({
          name: parts.join(', '),
          address: cleanString(data.display_name, 220) || parts.join(', '),
          coordinates: coordsOut,
        });
        return;
      }
    } catch {
      // Fall back to Photon reverse below
    }

    try {
      const photonParams = new URLSearchParams({
        lat: lat.toFixed(6),
        lon: lng.toFixed(6),
        lang: 'en',
      });
      const photonData = await fetchAllowlistedJson<{
        features?: Array<{ properties?: Record<string, unknown> }>;
      }>(`https://photon.komoot.io/reverse?${photonParams.toString()}`, { timeoutMs: 4500 });

      const props = photonData.features?.[0]?.properties ?? {};
      const parts = buildOsmPlaceParts([
        cleanString(props.name, 100),
        cleanString(props.street, 80),
        cleanString(props.locality, 80) || cleanString(props.city, 80) || cleanString(props.county, 80),
      ]);
      if (parts.length > 0) {
        res.json({
          name: parts.slice(0, 2).join(', '),
          address: parts.join(', '),
          coordinates: coordsOut,
        });
        return;
      }
    } catch {
      // Return coordinate label fallback
    }

    res.json({
      name: fallbackName,
      address: '',
      coordinates: coordsOut,
    });
  });

  // --- OpenStreetMap Trail, Path & Road Snap Routing (GPX Editor) ---
  const snapRateBuckets = new Map<string, number[]>();

  function checkSnapRateLimit(ip: string): boolean {
    const now = Date.now();
    const cutoff = now - 60_000;
    const prev = (snapRateBuckets.get(ip) ?? []).filter((ts) => ts > cutoff);
    if (prev.length >= 90) {
      snapRateBuckets.set(ip, prev);
      return false;
    }
    prev.push(now);
    snapRateBuckets.set(ip, prev);
    if (snapRateBuckets.size > 500) {
      for (const [k, stamps] of snapRateBuckets.entries()) {
        if (stamps.every((ts) => ts <= cutoff)) {
          snapRateBuckets.delete(k);
        }
      }
    }
    return true;
  }

  function downsampleSnapPoints<T>(pts: T[], maxPts = 900): T[] {
    if (pts.length <= maxPts) return pts;
    const out: T[] = [];
    const step = (pts.length - 1) / (maxPts - 1);
    for (let i = 0; i < maxPts; i++) {
      out.push(pts[Math.round(i * step)]);
    }
    return out;
  }

  interface SnapPointOut {
    lat: number;
    lng: number;
    ele?: number;
  }

  async function snapWithBrouter(
    pts: Array<{ lat: number; lng: number }>,
    brouterProfile: 'hiking-beta' | 'trekking'
  ): Promise<{ points: SnapPointOut[]; provider: string; hasElevation: boolean } | null> {
    const lonlats = pts.map((p) => `${p.lng.toFixed(6)},${p.lat.toFixed(6)}`).join('|');
    const url = `https://brouter.de/brouter?lonlats=${encodeURIComponent(lonlats)}&profile=${brouterProfile}&alternativeidx=0&format=geojson`;
    const data = await fetchAllowlistedJson<{
      features?: Array<{
        geometry?: { coordinates?: unknown[] };
      }>;
    }>(url, { timeoutMs: 3200 });

    const coords = data.features?.[0]?.geometry?.coordinates;
    if (!Array.isArray(coords) || coords.length < 2) return null;

    const out: SnapPointOut[] = [];
    let hasElevation = false;
    for (const c of coords) {
      if (!Array.isArray(c) || c.length < 2) continue;
      const lng = Number(c[0]);
      const lat = Number(c[1]);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
      const eleRaw = c.length >= 3 ? Number(c[2]) : NaN;
      const ele = Number.isFinite(eleRaw) ? Math.round(eleRaw * 10) / 10 : undefined;
      if (ele !== undefined) hasElevation = true;
      out.push({
        lat: Number(lat.toFixed(6)),
        lng: Number(lng.toFixed(6)),
        ...(ele !== undefined ? { ele } : {}),
      });
    }
    if (out.length < 2) return null;
    return {
      points: downsampleSnapPoints(out),
      provider: `brouter-${brouterProfile}`,
      hasElevation,
    };
  }

  async function snapWithOsrm(
    urlPrefix: string,
    providerLabel: string,
    pts: Array<{ lat: number; lng: number }>
  ): Promise<{ points: SnapPointOut[]; provider: string; hasElevation: boolean } | null> {
    const coordsSegment = pts.map((p) => `${p.lng.toFixed(6)},${p.lat.toFixed(6)}`).join(';');
    const url = `${urlPrefix}${coordsSegment}?overview=full&geometries=geojson&steps=false`;
    const data = await fetchAllowlistedJson<{
      code?: string;
      routes?: Array<{
        geometry?: { coordinates?: unknown[] };
      }>;
    }>(url, { timeoutMs: 7500 });

    if (data.code !== 'Ok') return null;
    const coords = data.routes?.[0]?.geometry?.coordinates;
    if (!Array.isArray(coords) || coords.length < 2) return null;

    const out: SnapPointOut[] = [];
    for (const c of coords) {
      if (!Array.isArray(c) || c.length < 2) continue;
      const lng = Number(c[0]);
      const lat = Number(c[1]);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
      out.push({
        lat: Number(lat.toFixed(6)),
        lng: Number(lng.toFixed(6)),
      });
    }
    if (out.length < 2) return null;
    return {
      points: downsampleSnapPoints(out),
      provider: providerLabel,
      hasElevation: false,
    };
  }

  app.post('/api/routes/snap', async (req, res) => {
    const clientIp = req.ip || 'unknown';
    if (!checkSnapRateLimit(clientIp)) {
      res.status(429).json({ error: 'Too many path snapping requests. Please wait a moment.' });
      return;
    }

    const body = req.body as Record<string, unknown> | null;
    if (!body || typeof body !== 'object') {
      res.status(400).json({ error: 'Invalid request body.' });
      return;
    }

    const rawProfile = typeof body.profile === 'string' ? body.profile : 'trail';
    if (rawProfile !== 'trail' && rawProfile !== 'cycle' && rawProfile !== 'road') {
      res.status(400).json({ error: 'Profile must be trail, cycle, or road.' });
      return;
    }

    const rawPoints = body.points;
    if (!Array.isArray(rawPoints) || rawPoints.length < 2 || rawPoints.length > 25) {
      res.status(400).json({ error: 'Between 2 and 25 waypoint coordinates are required.' });
      return;
    }

    const points: Array<{ lat: number; lng: number }> = [];
    for (const item of rawPoints) {
      if (!item || typeof item !== 'object') {
        res.status(400).json({ error: 'Each waypoint must include valid lat and lng.' });
        return;
      }
      const p = item as Record<string, unknown>;
      const lat = Number(p.lat);
      const lng = Number(p.lng);
      if (
        !Number.isFinite(lat) ||
        !Number.isFinite(lng) ||
        lat < -90 ||
        lat > 90 ||
        lng < -180 ||
        lng > 180
      ) {
        res.status(400).json({ error: 'Waypoint coordinates are out of range.' });
        return;
      }
      points.push({ lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) });
    }

    let spanKm = 0;
    for (let i = 1; i < points.length; i++) {
      spanKm += haversineKm(points[i - 1].lat, points[i - 1].lng, points[i].lat, points[i].lng);
    }
    if (spanKm > 500) {
      res.status(400).json({ error: 'Waypoints span too far (max 500 km per snap request).' });
      return;
    }

    let snappedResult: { points: SnapPointOut[]; provider: string; hasElevation: boolean } | null =
      null;

    if (rawProfile === 'trail') {
      try {
        snappedResult = await snapWithBrouter(points, 'hiking-beta');
      } catch {
        // Fall through to OSRM foot router
      }
      if (!snappedResult) {
        try {
          snappedResult = await snapWithOsrm(
            'https://routing.openstreetmap.de/routed-foot/route/v1/foot/',
            'osrm-foot',
            points
          );
        } catch {
          // Fall back to direct
        }
      }
    } else if (rawProfile === 'cycle') {
      try {
        snappedResult = await snapWithBrouter(points, 'trekking');
      } catch {
        // Fall through to OSRM bike router
      }
      if (!snappedResult) {
        try {
          snappedResult = await snapWithOsrm(
            'https://routing.openstreetmap.de/routed-bike/route/v1/bicycle/',
            'osrm-bike',
            points
          );
        } catch {
          // Fall back to direct
        }
      }
    } else {
      try {
        snappedResult = await snapWithOsrm(
          'https://routing.openstreetmap.de/routed-car/route/v1/driving/',
          'osrm-car',
          points
        );
      } catch {
        // Fall through to OSRM demo server
      }
      if (!snappedResult) {
        try {
          snappedResult = await snapWithOsrm(
            'https://router.project-osrm.org/route/v1/driving/',
            'osrm-driving',
            points
          );
        } catch {
          // Fall back to direct
        }
      }
    }

    if (snappedResult) {
      res.json({
        snapped: true,
        profile: rawProfile,
        provider: snappedResult.provider,
        hasElevation: snappedResult.hasElevation,
        points: snappedResult.points,
      });
      return;
    }

    res.json({
      snapped: false,
      profile: rawProfile,
      provider: 'direct',
      hasElevation: false,
      points,
    });
  });

  // --- Free External & Club GPX Search / Import ---
  app.get('/api/gpx/search', async (req, res) => {
    const actor = getSessionFromReq(req);
    if (!actor) {
      res.status(401).json({ error: 'Please sign in to search GPX routes.' });
      return;
    }

    const lat = Number(req.query.lat);
    const lng = Number(req.query.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
      res.status(400).json({ error: 'Valid coordinates (lat, lng) are required to search GPX sources.' });
      return;
    }

    const rawQ = cleanString(typeof req.query.q === 'string' ? req.query.q : '', 100);
    const primaryPlaceQ = rawQ.split(',')[0]?.trim() || rawQ;
    const rawRadius = Number(req.query.radiusKm);
    const radiusKm = Number.isFinite(rawRadius) ? Math.max(1, Math.min(50, rawRadius)) : 15;

    const rawGpsLat = req.query.gpsLat !== undefined ? Number(req.query.gpsLat) : NaN;
    const rawGpsLng = req.query.gpsLng !== undefined ? Number(req.query.gpsLng) : NaN;
    const gpsCenter =
      Number.isFinite(rawGpsLat) &&
      Number.isFinite(rawGpsLng) &&
      rawGpsLat >= -90 &&
      rawGpsLat <= 90 &&
      rawGpsLng >= -180 &&
      rawGpsLng <= 180
        ? { lat: rawGpsLat, lng: rawGpsLng }
        : null;

    interface SearchHit {
      id: string;
      source: ExternalProvider;
      sourceLabel: string;
      name: string;
      region: string;
      description: string;
      distanceKm: number | null;
      elevationGainM: number | null;
      isLoop: boolean | null;
      start: { lat: number; lng: number } | null;
      distanceFromPinKm: number | null;
      distanceFromGpsKm: number | null;
      difficulty?: Difficulty;
      externalUrl?: string;
      importRef: { provider: ExternalProvider; id: string };
      score: number;
    }

    interface SourceOutcome {
      source: ExternalProvider;
      label: string;
      status: 'ok' | 'empty' | 'unavailable';
      items: SearchHit[];
    }

    const fetchWmtDetailCached = async (relId: string): Promise<WmtCachedDetail | null> => {
      pruneWmtDetailCache();
      const existing = wmtDetailCache.get(relId);
      if (existing) return existing;
      try {
        const detail = await fetchAllowlistedJson<{
          name?: string;
          description?: string;
          group?: string;
          linear?: string;
          official_length?: number;
          route?: { length?: number; main?: unknown[]; appendices?: unknown[] };
        }>(`https://hiking.waymarkedtrails.org/api/v1/details/relation/${relId}`, { timeoutMs: 4500 });

        let rawPoints = extractWaymarkedPoints(detail.route?.main);
        if (rawPoints.length < 2) {
          rawPoints = extractWaymarkedPoints(detail.route?.appendices);
        }
        if (rawPoints.length < 2) return null;

        let trackKm = 0;
        for (let i = 1; i < rawPoints.length; i++) {
          trackKm += haversineKm(rawPoints[i - 1].lat, rawPoints[i - 1].lng, rawPoints[i].lat, rawPoints[i].lng);
        }
        const officialKm =
          typeof detail.official_length === 'number' && detail.official_length > 0
            ? detail.official_length / 1000
            : typeof detail.route?.length === 'number' && detail.route.length > 0
              ? detail.route.length / 1000
              : trackKm;
        const distanceKm = Math.round((trackKm > 0 ? trackKm : officialKm) * 100) / 100;
        const linearOverride = detail.linear === 'yes' ? true : detail.linear === 'no' ? false : undefined;

        const entry: WmtCachedDetail = {
          id: relId,
          name: cleanString(detail.name, 120),
          description: cleanString(detail.description, 800),
          group: cleanString(detail.group, 16),
          linearOverride,
          distanceKm: distanceKm > 0 ? distanceKm : null,
          points: rawPoints,
          expiresAt: Date.now() + WMT_DETAIL_CACHE_TTL_MS,
        };
        wmtDetailCache.set(relId, entry);
        return entry;
      } catch {
        return null;
      }
    };

    const wmtTask = async (): Promise<SourceOutcome> => {
      const label = 'Waymarked Trails';
      try {
        const dLat = radiusKm / 111;
        const cosLat = Math.max(0.25, Math.cos((lat * Math.PI) / 180));
        const dLng = radiusKm / (111 * cosLat);
        const [minX, minY] = lonLatToMercator(Math.max(-179.9, lng - dLng), Math.max(-85, lat - dLat));
        const [maxX, maxY] = lonLatToMercator(Math.min(179.9, lng + dLng), Math.min(85, lat + dLat));
        const areaUrl = `https://hiking.waymarkedtrails.org/api/v1/list/by_area?bbox=${minX.toFixed(0)},${minY.toFixed(0)},${maxX.toFixed(0)},${maxY.toFixed(0)}&limit=14`;

        const areaRes = await fetchAllowlistedJson<{ results?: Array<Record<string, unknown>> }>(areaUrl, {
          timeoutMs: 5500,
        });

        // Area candidates are already inside the pin bounding box; keep up to 12 to measure exact distances
        const byId = new Map<string, { item: Record<string, unknown>; fromArea: boolean }>();
        for (const item of Array.isArray(areaRes.results) ? areaRes.results : []) {
          const relId = String(item.id ?? '');
          if (/^\d{1,12}$/.test(relId) && !byId.has(relId)) {
            byId.set(relId, { item, fromArea: true });
          }
        }

        // Only query text search as a supplement and strictly filter candidates by pin distance after loading geometry
        if (primaryPlaceQ.length >= 2 && byId.size < 10) {
          try {
            const searchRes = await fetchAllowlistedJson<{ results?: Array<Record<string, unknown>> }>(
              `https://hiking.waymarkedtrails.org/api/v1/list/search?query=${encodeURIComponent(primaryPlaceQ)}&limit=6`,
              { timeoutMs: 4000 }
            );
            for (const item of Array.isArray(searchRes.results) ? searchRes.results : []) {
              const relId = String(item.id ?? '');
              if (/^\d{1,12}$/.test(relId) && !byId.has(relId)) {
                byId.set(relId, { item, fromArea: false });
              }
            }
          } catch {
            // Area results still succeed cleanly
          }
        }

        const candidateEntries = Array.from(byId.entries()).slice(0, 12);
        const detailResults = await Promise.allSettled(
          candidateEntries.map(([relId]) => fetchWmtDetailCached(relId))
        );

        const items: SearchHit[] = [];
        for (let i = 0; i < candidateEntries.length; i++) {
          const [relId, { item, fromArea }] = candidateEntries[i];
          const settledDetail = detailResults[i];
          const detail = settledDetail.status === 'fulfilled' ? settledDetail.value : null;

          // Global text hits MUST have verified track distance within radiusKm; drop if geometry unavailable or outside radius
          if (!detail && !fromArea) continue;

          let closestPt: { lat: number; lng: number } | null = null;
          let distPin: number | null = null;
          let distGps: number | null = null;

          if (detail) {
            const pinProx = minDistanceToTrackKm(detail.points, lat, lng);
            if (!pinProx) continue;
            if (pinProx.distKm > radiusKm) continue;
            closestPt = pinProx.closestPt;
            distPin = Math.round(pinProx.distKm * 10) / 10;

            if (gpsCenter) {
              const gpsProx = minDistanceToTrackKm(detail.points, gpsCenter.lat, gpsCenter.lng);
              if (gpsProx) distGps = Math.round(gpsProx.distKm * 10) / 10;
            }
          }

          const name = detail?.name || cleanString(item.name, 120) || `Trail #${relId}`;
          const group = detail?.group || cleanString(item.group, 16);
          const ref = cleanString(item.ref, 24);
          const linearFlag = detail?.linearOverride !== undefined ? detail.linearOverride : item.linear === 'yes';
          const tierLabel =
            group === 'LOC'
              ? 'Local hiking route'
              : group === 'REG'
                ? 'Regional hiking trail'
                : group === 'NAT'
                  ? 'National trail'
                  : 'Waymarked OSM trail';
          const region = [tierLabel, ref ? `Ref ${ref}` : ''].filter(Boolean).join(' · ');

          items.push({
            id: `wmt-${relId}`,
            source: 'waymarked-trails',
            sourceLabel: label,
            name,
            region,
            description: detail?.description || 'Curated OpenStreetMap waymarked hiking route',
            distanceKm: detail?.distanceKm ?? null,
            elevationGainM: null,
            isLoop: !linearFlag,
            start: closestPt ?? (detail?.points[0] ? { lat: detail.points[0].lat, lng: detail.points[0].lng } : null),
            distanceFromPinKm: distPin,
            distanceFromGpsKm: distGps,
            externalUrl: `https://hiking.waymarkedtrails.org/#route?id=${relId}`,
            importRef: { provider: 'waymarked-trails', id: relId },
            score: distPin !== null ? distPin : radiusKm,
          });
        }

        items.sort((a, b) => (a.distanceFromPinKm ?? 999) - (b.distanceFromPinKm ?? 999));
        return {
          source: 'waymarked-trails',
          label,
          status: items.length > 0 ? 'ok' : 'empty',
          items,
        };
      } catch {
        return { source: 'waymarked-trails', label, status: 'unavailable', items: [] };
      }
    };

    const osmTracesTask = async (): Promise<SourceOutcome> => {
      const label = 'OSM GPS Traces';
      try {
        const dLat = Math.min(0.09, Math.max(0.02, radiusKm / 140));
        const cosLat = Math.max(0.25, Math.cos((lat * Math.PI) / 180));
        const dLng = Math.min(0.10, dLat / cosLat);
        const minLng = Math.max(-180, lng - dLng);
        const maxLng = Math.min(180, lng + dLng);
        const minLat = Math.max(-90, lat - dLat);
        const maxLat = Math.min(90, lat + dLat);
        const bboxParam = `${minLng.toFixed(4)},${minLat.toFixed(4)},${maxLng.toFixed(4)},${maxLat.toFixed(4)}`;

        const xml = await fetchAllowlistedText(
          `https://api.openstreetmap.org/api/0.6/trackpoints?bbox=${bboxParam}&page=0`,
          { timeoutMs: 6500, accept: 'application/gpx+xml, application/xml, text/xml' }
        );
        const parsed = parseGpxXmlDocument(xml);
        pruneOsmTraceCache();

        const items: SearchHit[] = [];
        parsed.tracks.forEach((trk, idx) => {
          if (trk.points.length < 12) return;
          const pinProx = minDistanceToTrackKm(trk.points, lat, lng);
          if (!pinProx || pinProx.distKm > radiusKm) return;

          const metrics = computeTrackMetricsServer(trk.points);
          if (metrics.distanceKm < 0.4 || metrics.distanceKm > 220) return;

          const traceKey = crypto
            .createHash('sha256')
            .update(`${bboxParam}:${idx}:${trk.points.length}`)
            .digest('hex')
            .slice(0, 16);

          const startPt = { lat: trk.points[0].lat, lng: trk.points[0].lng };
          const distPin = Math.round(pinProx.distKm * 10) / 10;
          const gpsProx = gpsCenter ? minDistanceToTrackKm(trk.points, gpsCenter.lat, gpsCenter.lng) : null;
          const distGps = gpsProx ? Math.round(gpsProx.distKm * 10) / 10 : null;
          const cleanName =
            cleanString(trk.name, 110) ||
            `${primaryPlaceQ || 'Nearby'} GPS Trace #${idx + 1}`;
          const description =
            cleanString(trk.description, 200) ||
            `Recorded OpenStreetMap public GPS track (${trk.points.length} raw points)`;

          osmTraceCache.set(traceKey, {
            id: traceKey,
            name: cleanName,
            description,
            points: trk.points,
            distanceKm: metrics.distanceKm,
            elevationGainM: metrics.elevationGainM,
            isLoop: metrics.isLoop,
            expiresAt: Date.now() + OSM_TRACE_CACHE_TTL_MS,
          });

          items.push({
            id: `osm-${traceKey}`,
            source: 'osm-traces',
            sourceLabel: label,
            name: cleanName,
            region: primaryPlaceQ ? `Near ${primaryPlaceQ}` : 'Near map pin',
            description,
            distanceKm: metrics.distanceKm,
            elevationGainM: metrics.elevationGainM > 0 ? metrics.elevationGainM : null,
            isLoop: metrics.isLoop,
            start: startPt,
            distanceFromPinKm: distPin,
            distanceFromGpsKm: distGps,
            difficulty: inferDifficultyServer(metrics.distanceKm, metrics.elevationGainM),
            importRef: { provider: 'osm-traces', id: traceKey },
            score: distPin,
          });
        });

        items.sort((a, b) => (a.distanceFromPinKm ?? 999) - (b.distanceFromPinKm ?? 999));
        return {
          source: 'osm-traces',
          label,
          status: items.length > 0 ? 'ok' : 'empty',
          items: items.slice(0, 10),
        };
      } catch {
        return { source: 'osm-traces', label, status: 'unavailable', items: [] };
      }
    };

    const hikingRepublicTask = async (): Promise<SourceOutcome> => {
      const label = 'Hiking Republic';
      try {
        const all = await getHikingRepublicHikes();
        const matched: SearchHit[] = [];
        for (const h of all) {
          if (!h.start) continue;
          const exactPin = haversineKm(lat, lng, h.start.lat, h.start.lng);
          if (exactPin > radiusKm) continue;
          const distPin = Math.round(exactPin * 10) / 10;
          const distGps = gpsCenter
            ? Math.round(haversineKm(gpsCenter.lat, gpsCenter.lng, h.start.lat, h.start.lng) * 10) / 10
            : null;

          matched.push({
            id: `hr-${h.id}`,
            source: 'hiking-republic',
            sourceLabel: label,
            name: h.name,
            region: h.region || `${h.from} to ${h.to}`,
            description: h.teaser || `${h.from} to ${h.to}`,
            distanceKm: h.km || null,
            elevationGainM: h.ascent,
            isLoop: h.loop,
            start: h.start,
            distanceFromPinKm: distPin,
            distanceFromGpsKm: distGps,
            difficulty: inferDifficultyServer(h.km || 8, h.ascent ?? 200),
            externalUrl: h.url,
            importRef: { provider: 'hiking-republic', id: h.id },
            score: distPin,
          });
        }
        matched.sort((a, b) => (a.distanceFromPinKm ?? 999) - (b.distanceFromPinKm ?? 999));
        return {
          source: 'hiking-republic',
          label,
          status: matched.length > 0 ? 'ok' : 'empty',
          items: matched.slice(0, 8),
        };
      } catch {
        return { source: 'hiking-republic', label, status: 'unavailable', items: [] };
      }
    };

    const overpassTask = async (): Promise<SourceOutcome> => {
      const label = 'OpenStreetMap';
      try {
        const radiusM = Math.round(Math.min(radiusKm, 25) * 1000);
        const query = `[out:json][timeout:4];relation["type"="route"]["route"~"^(hiking|foot|walking)$"](around:${radiusM},${lat.toFixed(5)},${lng.toFixed(5)});out tags center 12;`;
        const data = await fetchAllowlistedJson<{
          elements?: Array<{
            id?: number;
            center?: { lat?: number; lon?: number };
            tags?: Record<string, string>;
          }>;
        }>('https://overpass-api.de/api/interpreter', {
          method: 'POST',
          body: `data=${encodeURIComponent(query)}`,
          contentType: 'application/x-www-form-urlencoded',
          timeoutMs: 4200,
        });

        const items: SearchHit[] = [];
        for (const el of Array.isArray(data.elements) ? data.elements : []) {
          const relId = String(el.id ?? '');
          if (!/^\d{1,12}$/.test(relId)) continue;
          const tags = el.tags ?? {};
          const name = cleanString(tags.name || tags.ref, 120);
          if (!name) continue;
          const start =
            el.center && Number.isFinite(el.center.lat) && Number.isFinite(el.center.lon)
              ? { lat: Number(el.center.lat), lng: Number(el.center.lon) }
              : null;
          const rawPin = start ? haversineKm(lat, lng, start.lat, start.lng) : null;
          if (rawPin !== null && rawPin > radiusKm) continue;
          const distPin = rawPin !== null ? Math.round(rawPin * 10) / 10 : null;
          const distGps =
            start && gpsCenter
              ? Math.round(haversineKm(gpsCenter.lat, gpsCenter.lng, start.lat, start.lng) * 10) / 10
              : null;
          const distTag = tags.distance ? Number.parseFloat(tags.distance.replace(/[^\d.]/g, '')) : NaN;
          const distKm = Number.isFinite(distTag) && distTag > 0 && distTag < 5000 ? distTag : null;
          const isRoundtrip = tags.roundtrip === 'yes';

          items.push({
            id: `ovp-${relId}`,
            source: 'overpass',
            sourceLabel: label,
            name,
            region: cleanString(tags.network || tags.operator, 60) || 'OSM Hiking Relation',
            description: cleanString(tags.description || tags.note, 200) || 'OpenStreetMap hiking route relation',
            distanceKm: distKm,
            elevationGainM: null,
            isLoop: isRoundtrip,
            start,
            distanceFromPinKm: distPin,
            distanceFromGpsKm: distGps,
            externalUrl: `https://www.openstreetmap.org/relation/${relId}`,
            importRef: { provider: 'overpass', id: relId },
            score: distPin ?? radiusKm,
          });
        }

        items.sort((a, b) => (a.distanceFromPinKm ?? 999) - (b.distanceFromPinKm ?? 999));
        return {
          source: 'overpass',
          label,
          status: items.length > 0 ? 'ok' : 'empty',
          items: items.slice(0, 10),
        };
      } catch {
        return { source: 'overpass', label, status: 'unavailable', items: [] };
      }
    };

    const clubTask = async (): Promise<SourceOutcome> => {
      const label = 'Club Library';
      const routes = readJsonFile<GpxRoute[]>('routes.json', []);
      const items: SearchHit[] = [];
      for (const r of routes) {
        if (!Array.isArray(r.points) || r.points.length === 0) continue;
        const pinProx = minDistanceToTrackKm(r.points, lat, lng);
        if (!pinProx || pinProx.distKm > radiusKm) continue;
        const distPin = Math.round(pinProx.distKm * 10) / 10;
        const gpsProx = gpsCenter ? minDistanceToTrackKm(r.points, gpsCenter.lat, gpsCenter.lng) : null;
        const distGps = gpsProx ? Math.round(gpsProx.distKm * 10) / 10 : null;
        const startPt = { lat: r.points[0].lat, lng: r.points[0].lng };

        items.push({
          id: `club-${r.id}`,
          source: 'club',
          sourceLabel: label,
          name: r.name,
          region: r.region,
          description: r.description || `Uploaded by ${r.uploadedBy}`,
          distanceKm: r.distanceKm,
          elevationGainM: r.elevationGainM,
          isLoop: r.isLoop,
          start: startPt,
          distanceFromPinKm: distPin,
          distanceFromGpsKm: distGps,
          difficulty: r.difficulty,
          importRef: { provider: 'club', id: r.id },
          score: distPin,
        });
      }
      items.sort((a, b) => (a.distanceFromPinKm ?? 999) - (b.distanceFromPinKm ?? 999));
      return {
        source: 'club',
        label,
        status: items.length > 0 ? 'ok' : 'empty',
        items: items.slice(0, 8),
      };
    };

    const visugpxTask = async (): Promise<SourceOutcome> => {
      const label = 'VisuGPX';
      try {
        const searchRadius = Math.max(1, Math.min(50, Math.ceil(radiusKm)));
        const url = `https://www.visugpx.com/bibliotheque/charge.php?latlng=${lat.toFixed(3)},${lng.toFixed(3)}&rayon=${searchRadius}&item=ma,rp,mn`;
        const raw = await fetchAllowlistedJson<
          Array<Record<string, unknown>> | Record<string, Record<string, unknown>>
        >(url, {
          timeoutMs: 6500,
          userAgent: VISUGPX_FETCH_HEADERS.userAgent,
          referer: VISUGPX_FETCH_HEADERS.referer,
        });

        const rows = Array.isArray(raw) ? raw : raw && typeof raw === 'object' ? Object.values(raw) : [];
        const items: SearchHit[] = [];

        for (const row of rows) {
          if (!row || typeof row !== 'object') continue;
          const nom = cleanString(row.nom, 32);
          if (!/^[a-zA-Z0-9_-]{3,32}$/.test(nom)) continue;

          const startLat = Number(row.lat);
          const startLng = Number(row.lon ?? row.lng);
          if (
            !Number.isFinite(startLat) ||
            !Number.isFinite(startLng) ||
            startLat < -90 ||
            startLat > 90 ||
            startLng < -180 ||
            startLng > 180
          ) {
            continue;
          }

          const exactPin = haversineKm(lat, lng, startLat, startLng);
          if (exactPin > radiusKm) continue;

          const distPin = Math.round(exactPin * 10) / 10;
          const distGps = gpsCenter
            ? Math.round(haversineKm(gpsCenter.lat, gpsCenter.lng, startLat, startLng) * 10) / 10
            : null;

          const distMeters = Number(row.dist);
          const distanceKm =
            Number.isFinite(distMeters) && distMeters > 0 && distMeters < 5000000
              ? Math.round((distMeters / 1000) * 100) / 100
              : null;
          const rawDen = Number(row.den);
          const elevationGainM =
            Number.isFinite(rawDen) && rawDen >= 0 && rawDen < 50000 ? Math.round(rawDen) : null;

          const titleText = decodeXmlEntities(cleanString(row.titre, 140))
            .replace(/<[^>]+>/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
          const descText = decodeXmlEntities(cleanString(row.descr, 320))
            .replace(/<[^>]+>/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
          const pseudo = cleanString(row.pseudo, 60);
          const actCode = cleanString(row.activite, 12);
          const actLabel =
            actCode === 'ma'
              ? 'Walking'
              : actCode === 'mn'
                ? 'Nordic walking'
                : actCode === 'rp'
                  ? 'Hiking'
                  : 'Trail';
          const region = [actLabel, pseudo ? `by ${pseudo}` : 'VisuGPX library'].filter(Boolean).join(' · ');

          items.push({
            id: `vgp-${nom}`,
            source: 'visugpx',
            sourceLabel: label,
            name: titleText || `VisuGPX #${nom}`,
            region,
            description: descText || 'Community GPX route from VisuGPX library',
            distanceKm,
            elevationGainM,
            isLoop: null,
            start: { lat: startLat, lng: startLng },
            distanceFromPinKm: distPin,
            distanceFromGpsKm: distGps,
            difficulty: inferDifficultyServer(distanceKm ?? 8, elevationGainM ?? 200),
            externalUrl: `https://www.visugpx.com/${encodeURIComponent(nom)}`,
            importRef: { provider: 'visugpx', id: nom },
            score: distPin,
          });
        }

        items.sort((a, b) => (a.distanceFromPinKm ?? 999) - (b.distanceFromPinKm ?? 999));
        return {
          source: 'visugpx',
          label,
          status: items.length > 0 ? 'ok' : 'empty',
          items: items.slice(0, 12),
        };
      } catch {
        return { source: 'visugpx', label, status: 'unavailable', items: [] };
      }
    };

    const outcomes = await Promise.all([
      clubTask(),
      wmtTask(),
      visugpxTask(),
      osmTracesTask(),
      hikingRepublicTask(),
      overpassTask(),
    ]);

    const seenWmtIds = new Set(
      outcomes
        .find((o) => o.source === 'waymarked-trails')
        ?.items.map((item) => item.importRef.id) ?? []
    );

    const combined: SearchHit[] = [];
    const sources = outcomes.map((o) => {
      const filteredItems =
        o.source === 'overpass'
          ? o.items.filter((item) => !seenWmtIds.has(item.importRef.id))
          : o.items;
      combined.push(...filteredItems);
      return {
        source: o.source,
        label: o.label,
        count: filteredItems.length,
        status: o.status,
      };
    });

    const qLower = primaryPlaceQ.toLowerCase();
    combined.sort((a, b) => {
      const da = a.distanceFromPinKm ?? 99999;
      const db = b.distanceFromPinKm ?? 99999;
      if (Math.abs(da - db) > 0.05) return da - db;
      if (qLower.length >= 2) {
        const aMatch = a.name.toLowerCase().includes(qLower) ? 1 : 0;
        const bMatch = b.name.toLowerCase().includes(qLower) ? 1 : 0;
        if (aMatch !== bMatch) return bMatch - aMatch;
      }
      return da - db;
    });

    res.json({
      results: combined.slice(0, 32).map(({ score: _score, ...rest }) => rest),
      sources,
      searchCenter: { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) },
      gpsCenter: gpsCenter ? { lat: Number(gpsCenter.lat.toFixed(6)), lng: Number(gpsCenter.lng.toFixed(6)) } : null,
      radiusKm,
    });
  });

  app.post('/api/gpx/import', async (req, res) => {
    const actor = getSessionFromReq(req);
    if (!actor) {
      res.status(401).json({ error: 'Please sign in to import a GPX route.' });
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const refObj = (body.importRef && typeof body.importRef === 'object' ? body.importRef : null) as Record<
      string,
      unknown
    > | null;
    const provider = cleanString(refObj?.provider, 32) as ExternalProvider;
    const id = cleanString(refObj?.id, 64);
    const regionHint = cleanString(body.regionHint, 80);
    const nameHint = cleanString(body.nameHint, 120);
    const uploaderName =
      actor.role === 'admin' ? 'Admin' : (actor.memberName ?? '').trim() || 'Club Member';

    if (provider === 'club') {
      if (!ID_RE.test(id)) {
        res.status(400).json({ error: 'Invalid club route ID.' });
        return;
      }
      const routes = readJsonFile<GpxRoute[]>('routes.json', []);
      const found = routes.find((r) => r.id === id);
      if (!found) {
        res.status(404).json({ error: 'Club route not found.' });
        return;
      }
      res.json(found);
      return;
    }

    try {
      let routeName = nameHint || 'Imported Trail';
      let routeRegion = regionHint || 'Imported GPX route';
      let routeDescription = '';
      let rawPoints: RawTrackPoint[] = [];
      let waypoints: GpxWaypoint[] = [];
      let sourceFileName = `${provider}-${id}.gpx`;
      let linearOverride: boolean | undefined;

      if (provider === 'waymarked-trails') {
        if (!/^\d{1,12}$/.test(id)) {
          res.status(400).json({ error: 'Invalid Waymarked Trails relation ID.' });
          return;
        }
        pruneWmtDetailCache();
        const cachedWmt = wmtDetailCache.get(id);
        if (cachedWmt) {
          routeName = cachedWmt.name || routeName;
          routeDescription = cachedWmt.description;
          if (!regionHint && cachedWmt.group) {
            routeRegion = `Waymarked Trails (${cachedWmt.group})`;
          }
          linearOverride = cachedWmt.linearOverride;
          rawPoints = cachedWmt.points;
        } else {
          const detail = await fetchAllowlistedJson<{
            name?: string;
            description?: string;
            group?: string;
            linear?: string;
            itinerary?: unknown[];
            route?: { main?: unknown[]; appendices?: unknown[] };
          }>(`https://hiking.waymarkedtrails.org/api/v1/details/relation/${id}`, { timeoutMs: 8000 });

          routeName = cleanString(detail.name, 120) || routeName;
          routeDescription = cleanString(detail.description, 800);
          if (!regionHint && detail.group) {
            routeRegion = `Waymarked Trails (${cleanString(detail.group, 16)})`;
          }
          linearOverride = detail.linear === 'yes' ? true : detail.linear === 'no' ? false : undefined;
          rawPoints = extractWaymarkedPoints(detail.route?.main);
          if (rawPoints.length < 2) {
            rawPoints = extractWaymarkedPoints(detail.route?.appendices);
          }
        }
        sourceFileName = `waymarked-${id}.gpx`;
      } else if (provider === 'osm-traces') {
        if (!/^[a-f0-9]{16}$/.test(id)) {
          res.status(400).json({ error: 'Invalid OSM trace key.' });
          return;
        }
        pruneOsmTraceCache();
        const cached = osmTraceCache.get(id);
        if (!cached) {
          res.status(404).json({ error: 'This OSM GPS trace preview expired. Click Search again to refresh.' });
          return;
        }
        routeName = cached.name || routeName;
        routeDescription = cached.description;
        rawPoints = cached.points;
        sourceFileName = `osm-trace-${id.slice(0, 8)}.gpx`;
      } else if (provider === 'hiking-republic') {
        if (!/^[a-zA-Z0-9_-]{1,64}$/.test(id)) {
          res.status(400).json({ error: 'Invalid Hiking Republic route ID.' });
          return;
        }
        const items = await getHikingRepublicHikes();
        const match = items.find((h) => h.id === id);
        if (!match) {
          res.status(404).json({ error: 'Hiking Republic route not found.' });
          return;
        }
        const xml = await fetchAllowlistedText(match.gpx, {
          timeoutMs: 7000,
          accept: 'application/gpx+xml, application/xml, text/xml',
        });
        const parsed = parseGpxXmlDocument(xml);
        const primaryTrack = parsed.tracks[0];
        routeName = match.name || cleanString(primaryTrack?.name || parsed.metaName, 120) || routeName;
        routeRegion = match.region || routeRegion;
        routeDescription = match.teaser || cleanString(primaryTrack?.description || parsed.metaDesc, 800);
        rawPoints = primaryTrack?.points ?? [];
        waypoints = parsed.waypoints;
        linearOverride = !match.loop;
        sourceFileName = `${id}.gpx`;
      } else if (provider === 'visugpx') {
        if (!/^[a-zA-Z0-9_-]{3,32}$/.test(id)) {
          res.status(400).json({ error: 'Invalid VisuGPX trace ID.' });
          return;
        }
        const xml = await fetchAllowlistedText(
          `https://www.visugpx.com/download.php?id=${encodeURIComponent(id)}`,
          {
            timeoutMs: 8000,
            accept: 'application/gpx+xml, application/xml, text/xml, */*;q=0.8',
            userAgent: VISUGPX_FETCH_HEADERS.userAgent,
            referer: VISUGPX_FETCH_HEADERS.referer,
          }
        );
        const parsed = parseGpxXmlDocument(xml);
        const primaryTrack = parsed.tracks[0];
        if (!primaryTrack || primaryTrack.points.length < 2) {
          res.status(422).json({
            error: 'Could not download GPX coordinates for this VisuGPX trace (it may be private or download-locked).',
          });
          return;
        }
        routeName = nameHint || cleanString(primaryTrack.name || parsed.metaName, 120) || routeName;
        if (!regionHint) {
          routeRegion = 'VisuGPX Library';
        }
        routeDescription = cleanString(primaryTrack.description || parsed.metaDesc, 800);
        rawPoints = primaryTrack.points;
        waypoints = parsed.waypoints;
        sourceFileName = `visugpx-${id}.gpx`;
      } else if (provider === 'overpass') {
        if (!/^\d{1,12}$/.test(id)) {
          res.status(400).json({ error: 'Invalid OpenStreetMap relation ID.' });
          return;
        }
        const ql = `[out:json][timeout:8];relation(${id});out tags;way(r:${id});out geom;`;
        const data = await fetchAllowlistedJson<{
          elements?: Array<{
            type?: string;
            tags?: Record<string, string>;
            geometry?: Array<{ lat?: number; lon?: number }>;
          }>;
        }>('https://overpass-api.de/api/interpreter', {
          method: 'POST',
          body: `data=${encodeURIComponent(ql)}`,
          contentType: 'application/x-www-form-urlencoded',
          timeoutMs: 8500,
        });
        const segments: Array<RawTrackPoint[]> = [];
        for (const el of Array.isArray(data.elements) ? data.elements : []) {
          if (el.type === 'relation' && el.tags) {
            routeName = cleanString(el.tags.name || el.tags.ref, 120) || routeName;
            routeDescription = cleanString(el.tags.description || el.tags.note, 800) || routeDescription;
            if (!regionHint && el.tags.network) routeRegion = cleanString(el.tags.network, 80);
          } else if (el.type === 'way' && Array.isArray(el.geometry)) {
            const seg: RawTrackPoint[] = [];
            for (const g of el.geometry) {
              if (typeof g.lat === 'number' && typeof g.lon === 'number') {
                seg.push({ lat: g.lat, lng: g.lon });
              }
            }
            if (seg.length >= 2) segments.push(seg);
          }
        }
        rawPoints = stitchWaySegments(segments);
        sourceFileName = `osm-relation-${id}.gpx`;
      } else {
        res.status(400).json({ error: 'Unsupported GPX source provider.' });
        return;
      }

      if (rawPoints.length < 2) {
        res.status(422).json({ error: 'This external trail did not contain enough track coordinates to import.' });
        return;
      }

      const enriched = await enrichPointsWithOpenTopoData(rawPoints);
      const metrics = computeTrackMetricsServer(enriched);

      const importedRoute: GpxRoute = {
        id: `route-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`,
        name: routeName.slice(0, 120),
        region: routeRegion.slice(0, 80),
        description: routeDescription.slice(0, 800),
        difficulty: inferDifficultyServer(metrics.distanceKm, metrics.elevationGainM),
        uploadedBy: uploaderName,
        uploadedAt: new Date().toISOString(),
        sourceFileName: sourceFileName.slice(0, 120),
        points: metrics.points,
        waypoints,
        distanceKm: metrics.distanceKm,
        elevationGainM: metrics.elevationGainM,
        elevationLossM: metrics.elevationLossM,
        minElevationM: metrics.minElevationM,
        maxElevationM: metrics.maxElevationM,
        estimatedMinutes: metrics.estimatedMinutes,
        isLoop: linearOverride !== undefined ? !linearOverride : metrics.isLoop,
        bounds: metrics.bounds,
      };

      res.json(importedRoute);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to import GPX route.';
      res.status(502).json({ error: `Could not import route from ${provider}: ${msg}` });
    }
  });

  // --- Admin auth & Member management ---
  app.get('/api/admin/status', (req, res) => {
    const envConfigured = getEnvPasscode().length > 0;
    const claimed = Boolean(getClaimedAdmin());
    res.json({
      configured: envConfigured || claimed,
      envOverride: envConfigured,
      authenticated: isTokenValid(req),
    });
  });

  app.post('/api/admin/setup', async (req, res) => {
    if (getEnvPasscode().length > 0) {
      res.status(409).json({ error: 'Admin passcode is already configured via environment variable.' });
      return;
    }
    const password = cleanString((req.body as Record<string, unknown>)?.password, 128);
    if (password.length < 6) {
      res.status(400).json({ error: 'Choose an admin password of at least 6 characters.' });
      return;
    }
    const created = await withWriteLock(() => {
      if (getClaimedAdmin()) return false;
      const salt = crypto.randomBytes(16).toString('hex');
      const hash = hashSecret(password, salt);
      const cred: AdminCredential = { salt, hash, claimedAt: new Date().toISOString() };
      writeJsonAtomic('admin.json', cred);
      return true;
    });
    if (!created) {
      res.status(409).json({ error: 'Admin password has already been claimed. Please sign in.' });
      return;
    }
    const token = issueSession();
    res.status(201).json({ token });
  });

  app.post('/api/admin/login', (req, res) => {
    const password = cleanString((req.body as Record<string, unknown>)?.password, 128);
    if (!password) {
      res.status(400).json({ error: 'Password is required.' });
      return;
    }
    const envPass = getEnvPasscode();
    let valid = false;
    if (envPass.length > 0) {
      valid = verifySecretEqual(password, envPass);
    } else {
      const cred = getClaimedAdmin();
      if (!cred) {
        res.status(409).json({ error: 'No admin password has been set yet.' });
        return;
      }
      const computed = hashSecret(password, cred.salt);
      valid = verifySecretEqual(computed, cred.hash);
    }
    if (!valid) {
      res.status(401).json({ error: 'Incorrect admin password.' });
      return;
    }
    res.json({ token: issueSession() });
  });

  app.post('/api/admin/logout', (req, res) => {
    const header = req.headers.authorization;
    if (header && header.startsWith('Bearer ')) {
      sessions.delete(header.slice('Bearer '.length).trim());
    }
    res.json({ ok: true });
  });

  app.get('/api/admin/mail', requireAdmin, (_req, res) => {
    res.json(formatMailConfigViewNode(getEffectiveMailConfigNode()));
  });

  app.put('/api/admin/mail', requireAdmin, async (req, res) => {
    const current = getEffectiveMailConfigNode();
    if (current.envOverride) {
      res.status(409).json({
        error: 'Email SMTP settings are controlled by server environment variables (SMTP_HOST).',
      });
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const existing = getStoredMailConfigNode();
    const enabled = Boolean(body.enabled);
    const rawHost = typeof body.host === 'string' ? body.host.trim() : '';
    const host = rawHost ? sanitizeSmtpHostNode(rawHost) : '';
    if (enabled && !host) {
      res.status(400).json({
        error: 'Enter a valid SMTP server hostname (for example mail.artificialfiretiger.com or smtp.gmail.com).',
      });
      return;
    }
    if (rawHost && !host) {
      res.status(400).json({
        error: 'SMTP hostname must be a valid public domain name (no IP addresses or URLs).',
      });
      return;
    }
    const port = Number(body.port ?? existing.port);
    if (!VALID_SMTP_PORTS.has(port)) {
      res.status(400).json({ error: 'SMTP port must be 465 (SSL/TLS), 587 (STARTTLS), 2525, or 25.' });
      return;
    }
    const secureRaw = cleanString(body.secure ?? existing.secure, 16);
    if (secureRaw !== 'tls' && secureRaw !== 'starttls' && secureRaw !== 'none') {
      res.status(400).json({ error: 'SMTP security mode must be tls, starttls, or none.' });
      return;
    }
    const user = stripHeaderBreaks(cleanString(body.user ?? '', 140));
    const fromInput = typeof body.fromAddress === 'string' ? body.fromAddress.trim() : '';
    const fromAddress = fromInput
      ? sanitizeMailAddressNode(fromInput)
      : sanitizeMailAddressNode(user) || 'noreply@artificialfiretiger.com';
    if (fromInput && !fromAddress) {
      res.status(400).json({ error: 'Enter a valid From email address.' });
      return;
    }
    const fromName = stripHeaderBreaks(cleanString(body.fromName ?? '', 80)) || 'Waypost Walking Group';
    const replyToInput = typeof body.replyTo === 'string' ? body.replyTo.trim() : '';
    const replyTo = replyToInput ? sanitizeMailAddressNode(replyToInput) : '';
    if (replyToInput && !replyTo) {
      res.status(400).json({ error: 'Enter a valid Reply-To email address or leave it blank.' });
      return;
    }

    let nextPassword = existing.password;
    if (body.clearPassword) {
      nextPassword = '';
    } else if (typeof body.password === 'string' && body.password.length > 0) {
      nextPassword = body.password.slice(0, 256);
    }

    const stored: StoredMailConfig = {
      enabled,
      host,
      port,
      secure: secureRaw,
      user,
      password: nextPassword,
      fromAddress,
      fromName,
      replyTo,
    };
    await withWriteLock(() => {
      writeJsonAtomic('mail.json', stored);
    });
    res.json(formatMailConfigViewNode(getEffectiveMailConfigNode()));
  });

  app.post('/api/admin/mail/test', requireAdmin, async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const toEmail = sanitizeMailAddressNode(body.toEmail ?? '');
    if (!toEmail) {
      res.status(400).json({ error: 'Enter a valid recipient email address for the test email.' });
      return;
    }
    const effective = getEffectiveMailConfigNode();
    if (effective.mode !== 'smtp') {
      res.json({
        ok: false,
        method: 'unavailable',
        message: 'PHP mail() is only available when deployed on your PHP server. Configure SMTP below to send from any environment, or test after deploying to your PHP host.',
      });
      return;
    }

    const dispatch = await dispatchNodeSmtpEmails(
      effective.smtp,
      [toEmail],
      'Waypost test email',
      `Hello,\n\nThis is a test email from Waypost via SMTP (${effective.smtp.host}:${effective.smtp.port}).\nSent at: ${new Date().toISOString()}\n\n— Waypost Walking Group`
    );
    const ok = dispatch.sentCount > 0;
    res.json({
      ok,
      method: ok ? 'smtp' : 'unavailable',
      message: ok
        ? `Test email accepted for delivery to ${toEmail} via SMTP.`
        : `Could not send test email to ${toEmail}.`,
      ...(dispatch.error ? { detail: dispatch.error } : {}),
    });
  });

  app.get('/api/admin/members', requireAdmin, (_req, res) => {
    const members = readJsonFile<Member[]>('members.json', []);
    res.json(members);
  });

  app.post('/api/admin/members', requireAdmin, async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const name = cleanString(body.name, 80);
    const email = cleanString(body.email, 140).toLowerCase();
    const requestedId = cleanString(body.id, 32);

    if (!name || name.length < 2) {
      res.status(400).json({ error: 'Please enter the member name.' });
      return;
    }
    if (!EMAIL_RE.test(email)) {
      res.status(400).json({ error: 'Please enter a valid email address.' });
      return;
    }
    if (requestedId && !ID_RE.test(requestedId)) {
      res.status(400).json({ error: 'Member ID can only contain letters, numbers, hyphens, or underscores.' });
      return;
    }

    const result = await withWriteLock((): { error?: string; member?: Member } => {
      const members = readJsonFile<Member[]>('members.json', []);
      if (members.some((m) => m.email.toLowerCase() === email)) {
        return { error: 'A member with this email already exists.' };
      }

      let id = requestedId;
      if (!id) {
        do {
          id = String(Math.floor(1000 + Math.random() * 9000));
        } while (members.some((m) => m.id === id));
      } else if (members.some((m) => m.id.toLowerCase() === id.toLowerCase())) {
        return { error: `Member ID "${id}" is already in use.` };
      }

      const member: Member = {
        id,
        name,
        email,
        createdAt: new Date().toISOString(),
      };
      writeJsonAtomic('members.json', [...members, member]);
      return { member };
    });

    if (result.error) {
      res.status(409).json({ error: result.error });
      return;
    }
    res.status(201).json(result.member);
  });

  app.put('/api/admin/members/:id', requireAdmin, async (req, res) => {
    const currentId = cleanString(req.params.id, 48);
    if (!ID_RE.test(currentId)) {
      res.status(400).json({ error: 'Invalid member ID.' });
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const nextId = cleanString(body.id, 32);
    const name = cleanString(body.name, 80);
    const email = cleanString(body.email, 140).toLowerCase();

    if (!nextId || !ID_RE.test(nextId)) {
      res.status(400).json({ error: 'Member ID can only contain letters, numbers, hyphens, or underscores.' });
      return;
    }
    if (!name || name.length < 2) {
      res.status(400).json({ error: 'Please enter the member name.' });
      return;
    }
    if (!EMAIL_RE.test(email)) {
      res.status(400).json({ error: 'Please enter a valid email address.' });
      return;
    }

    const result = await withWriteLock((): { status: number; error?: string; member?: Member } => {
      const members = readJsonFile<Member[]>('members.json', []);
      const targetIdx = members.findIndex((m) => m.id === currentId);
      if (targetIdx === -1) {
        return { status: 404, error: 'Member not found.' };
      }

      if (members.some((m, i) => i !== targetIdx && m.email.toLowerCase() === email)) {
        return { status: 409, error: 'A member with this email already exists.' };
      }
      if (members.some((m, i) => i !== targetIdx && m.id.toLowerCase() === nextId.toLowerCase())) {
        return { status: 409, error: `Member ID "${nextId}" is already in use.` };
      }

      const prevMember = members[targetIdx];
      const updatedMember: Member = {
        ...prevMember,
        id: nextId,
        name,
        email,
      };
      const nextMembers = members.map((m, i) => (i === targetIdx ? updatedMember : m));
      writeJsonAtomic('members.json', nextMembers);

      if (prevMember.id !== nextId || prevMember.name !== name) {
        for (const sess of sessions.values()) {
          if (sess.role === 'member' && sess.memberId === prevMember.id) {
            sess.memberId = nextId;
            sess.memberName = name;
          }
        }

        const walks = readJsonFile<Walk[]>('walks.json', []);
        let walksChanged = false;
        const nextWalks = walks.map((walk) => {
          let changed = false;
          let updatedWalk = walk;
          if (walk.createdById === prevMember.id) {
            changed = true;
            updatedWalk = {
              ...updatedWalk,
              createdById: nextId,
              ...(prevMember.name !== name && updatedWalk.createdBy === prevMember.name
                ? { createdBy: name }
                : {}),
            };
          }
          if (Array.isArray(walk.comments)) {
            const nextComments = walk.comments.map((c) => {
              if (c.authorId === prevMember.id) {
                changed = true;
                return {
                  ...c,
                  authorId: nextId,
                  ...(prevMember.name !== name && c.authorName === prevMember.name
                    ? { authorName: name }
                    : {}),
                };
              }
              return c;
            });
            if (changed) {
              updatedWalk = { ...updatedWalk, comments: nextComments };
            }
          }
          if (Array.isArray(walk.history)) {
            const nextHistory = walk.history.map((h) => {
              if (h.actorId === prevMember.id) {
                changed = true;
                return {
                  ...h,
                  actorId: nextId,
                  ...(prevMember.name !== name && h.actorName === prevMember.name
                    ? { actorName: name }
                    : {}),
                };
              }
              return h;
            });
            if (changed) {
              updatedWalk = { ...updatedWalk, history: nextHistory };
            }
          }
          if (changed) walksChanged = true;
          return updatedWalk;
        });
        if (walksChanged) {
          writeJsonAtomic('walks.json', nextWalks);
        }
      }

      return { status: 200, member: updatedMember };
    });

    if (result.error) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    res.json(result.member);
  });

  app.delete('/api/admin/members/:id', requireAdmin, async (req, res) => {
    const id = req.params.id;
    if (!ID_RE.test(id)) {
      res.status(400).json({ error: 'Invalid member ID.' });
      return;
    }
    const removed = await withWriteLock(() => {
      const members = readJsonFile<Member[]>('members.json', []);
      const next = members.filter((m) => m.id !== id);
      if (next.length === members.length) return false;
      writeJsonAtomic('members.json', next);
      return true;
    });
    if (!removed) {
      res.status(404).json({ error: 'Member not found.' });
      return;
    }
    res.json({ ok: true });
  });

  app.post('/api/admin/reset-samples', requireAdmin, async (_req, res) => {
    const payload = await withWriteLock(() => {
      const seed = defaultSeedWalksAndRoutes();
      const members = defaultMembers();
      writeJsonAtomic('walks.json', seed.walks);
      writeJsonAtomic('routes.json', seed.routes);
      writeJsonAtomic('members.json', members);
      return {
        walks: seed.walks,
        routes: seed.routes,
        members: members.map((m) => ({ id: m.id, name: m.name })),
      };
    });
    res.json(payload);
  });

  function sanitizeImportedMembers(rawList: unknown[]): Member[] {
    const out: Member[] = [];
    const seenIds = new Set<string>();
    const seenEmails = new Set<string>();
    for (const raw of rawList) {
      if (!raw || typeof raw !== 'object') continue;
      const obj = raw as Record<string, unknown>;
      const id = cleanString(obj.id, 32);
      const name = cleanString(obj.name, 80);
      const email = cleanString(obj.email, 140).toLowerCase();
      if (!id || !ID_RE.test(id) || name.length < 2 || !EMAIL_RE.test(email)) continue;
      const idKey = id.toLowerCase();
      if (seenIds.has(idKey) || seenEmails.has(email)) continue;
      seenIds.add(idKey);
      seenEmails.add(email);
      const rawCreatedAt = cleanString(obj.createdAt, 40);
      const parsedDate = rawCreatedAt ? new Date(rawCreatedAt) : null;
      const createdAt =
        parsedDate && !Number.isNaN(parsedDate.getTime())
          ? parsedDate.toISOString()
          : new Date().toISOString();
      out.push({ id, name, email, createdAt });
    }
    return out;
  }

  app.post('/api/import', requireAdmin, async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    if (!Array.isArray(body.walks) || !Array.isArray(body.routes)) {
      res.status(400).json({ error: 'Backup JSON must include walks and routes arrays.' });
      return;
    }
    if (body.members !== undefined && !Array.isArray(body.members)) {
      res.status(400).json({ error: 'Backup members field must be an array when provided.' });
      return;
    }

    const walks = body.walks
      .map((w) => sanitizeWalkPayload(w))
      .filter((w): w is Walk => w !== null);
    const routes = body.routes
      .map((r) => sanitizeRoutePayload(r))
      .filter((r): r is GpxRoute => r !== null);
    const importedMembers = Array.isArray(body.members)
      ? sanitizeImportedMembers(body.members)
      : null;

    const finalMembers = await withWriteLock(() => {
      writeJsonAtomic('walks.json', walks);
      writeJsonAtomic('routes.json', routes);
      if (importedMembers !== null) {
        writeJsonAtomic('members.json', importedMembers);
        return importedMembers;
      }
      return readJsonFile<Member[]>('members.json', []);
    });
    res.json({ walks, routes, members: finalMembers });
  });

  // Never expose server-side data or php directories directly
  app.use(['/data', '/php'], (_req, res) => {
    res.status(403).json({ error: 'Forbidden' });
  });

  // Vite dev middleware vs static production build
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Waypost server listening on http://localhost:${PORT}`);
  });
}

void startServer();

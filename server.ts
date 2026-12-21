import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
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
  coverImage?: string;
  createdBy: string;
  createdAt: string;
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
const ALLOWED_FILES = new Set(['walks.json', 'routes.json', 'members.json', 'admin.json']);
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

// --- Admin authentication (scrypt + in-memory Bearer sessions) ---

const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const sessions = new Map<string, number>();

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

function issueSession(): string {
  const token = crypto.randomBytes(32).toString('hex');
  sessions.set(token, Date.now() + SESSION_TTL_MS);
  return token;
}

function isTokenValid(req: Request): boolean {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return false;
  const token = header.slice('Bearer '.length).trim();
  if (!token) return false;
  const exp = sessions.get(token);
  if (!exp) return false;
  if (Date.now() > exp) {
    sessions.delete(token);
    return false;
  }
  return true;
}

function requireAdmin(req: Request, res: Response, next: NextFunction): void {
  if (!isTokenValid(req)) {
    res.status(401).json({ error: 'Admin sign-in required.' });
    return;
  }
  next();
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

  const distanceKm = Math.max(0.1, Math.min(500, Number(obj.distanceKm) || 5));
  const elevationGainM = Math.max(0, Math.min(15000, Math.round(Number(obj.elevationGainM) || 0)));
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
    distanceKm: Math.round(distanceKm * 100) / 100,
    elevationGainM,
    estimatedMinutes,
    description: cleanString(obj.description, 1000),
    ...(routeIdRaw && ID_RE.test(routeIdRaw) ? { routeId: routeIdRaw } : {}),
    interestedMembers,
    ...(sanitizeCoverImage(obj.coverImage) ? { coverImage: sanitizeCoverImage(obj.coverImage) } : {}),
    createdBy: cleanString(obj.createdBy, 80) || leader,
    createdAt: cleanString(obj.createdAt, 40) || new Date().toISOString(),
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
  const distanceKm = Math.max(0.1, Math.min(500, Number(obj.distanceKm) || points[points.length - 1].distKm || 1));
  const elevationGainM = Math.max(0, Math.min(15000, Math.round(Number(obj.elevationGainM) || 0)));
  const elevationLossM = Math.max(0, Math.min(15000, Math.round(Number(obj.elevationLossM) || 0)));

  return {
    id,
    name,
    region: cleanString(obj.region, 80) || 'Shared club route',
    description: cleanString(obj.description, 800),
    difficulty: sanitizeDifficulty(obj.difficulty),
    uploadedBy: cleanString(obj.uploadedBy, 80) || 'Club Member',
    uploadedAt: cleanString(obj.uploadedAt, 40) || new Date().toISOString(),
    sourceFileName: cleanString(obj.sourceFileName, 120) || 'uploaded-route.gpx',
    points,
    waypoints,
    distanceKm: Math.round(distanceKm * 100) / 100,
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

// --- Express App ---

async function startServer() {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '2mb' }));

  // Health & bootstrap (public member fields exclude emails)
  app.get('/api/bootstrap', (_req, res) => {
    const walks = readJsonFile<Walk[]>('walks.json', []);
    const routes = readJsonFile<GpxRoute[]>('routes.json', []);
    const members = readJsonFile<Member[]>('members.json', []);
    res.json({
      walks,
      routes,
      members: members.map((m) => ({ id: m.id, name: m.name })),
      memberCount: members.length,
    });
  });

  // --- Walks CRUD ---
  app.get('/api/walks', (_req, res) => {
    res.json(readJsonFile<Walk[]>('walks.json', []));
  });

  app.post('/api/walks', async (req, res) => {
    const walk = sanitizeWalkPayload(req.body);
    if (!walk) {
      res.status(400).json({ error: 'Invalid walk details. Check title, date, time, leader, and location.' });
      return;
    }
    const saved = await withWriteLock(() => {
      const walks = readJsonFile<Walk[]>('walks.json', []);
      const next = [walk, ...walks.filter((w) => w.id !== walk.id)];
      writeJsonAtomic('walks.json', next);
      return walk;
    });
    res.status(201).json(saved);
  });

  app.put('/api/walks/:id', async (req, res) => {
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
    const updated = await withWriteLock(() => {
      const walks = readJsonFile<Walk[]>('walks.json', []);
      const idx = walks.findIndex((w) => w.id === id);
      if (idx === -1) return null;
      walks[idx] = walk;
      writeJsonAtomic('walks.json', walks);
      return walk;
    });
    if (!updated) {
      res.status(404).json({ error: 'Walk not found.' });
      return;
    }
    res.json(updated);
  });

  app.delete('/api/walks/:id', async (req, res) => {
    const id = req.params.id;
    if (!ID_RE.test(id)) {
      res.status(400).json({ error: 'Invalid walk ID.' });
      return;
    }
    const removed = await withWriteLock(() => {
      const walks = readJsonFile<Walk[]>('walks.json', []);
      const next = walks.filter((w) => w.id !== id);
      if (next.length === walks.length) return false;
      writeJsonAtomic('walks.json', next);
      return true;
    });
    if (!removed) {
      res.status(404).json({ error: 'Walk not found.' });
      return;
    }
    res.json({ ok: true });
  });

  app.post('/api/walks/:id/interest', async (req, res) => {
    const id = req.params.id;
    const memberName = cleanString((req.body as Record<string, unknown>)?.memberName, 80);
    if (!ID_RE.test(id) || !memberName) {
      res.status(400).json({ error: 'Walk ID and member name are required.' });
      return;
    }
    const updated = await withWriteLock(() => {
      const walks = readJsonFile<Walk[]>('walks.json', []);
      const target = walks.find((w) => w.id === id);
      if (!target) return null;
      const already = target.interestedMembers.includes(memberName);
      target.interestedMembers = already
        ? target.interestedMembers.filter((m) => m !== memberName)
        : [...target.interestedMembers, memberName];
      writeJsonAtomic('walks.json', walks);
      return target;
    });
    if (!updated) {
      res.status(404).json({ error: 'Walk not found.' });
      return;
    }
    res.json(updated);
  });

  // --- GPX Routes CRUD ---
  app.get('/api/routes', (_req, res) => {
    res.json(readJsonFile<GpxRoute[]>('routes.json', []));
  });

  app.post('/api/routes', async (req, res) => {
    const route = sanitizeRoutePayload(req.body);
    if (!route) {
      res.status(400).json({ error: 'Invalid GPX route payload.' });
      return;
    }
    const saved = await withWriteLock(() => {
      const routes = readJsonFile<GpxRoute[]>('routes.json', []);
      const next = [route, ...routes.filter((r) => r.id !== route.id)];
      writeJsonAtomic('routes.json', next);
      return route;
    });
    res.status(201).json(saved);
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

  app.post('/api/import', requireAdmin, async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    if (!Array.isArray(body.walks) || !Array.isArray(body.routes)) {
      res.status(400).json({ error: 'Backup JSON must include walks and routes arrays.' });
      return;
    }
    const walks = body.walks
      .map((w) => sanitizeWalkPayload(w))
      .filter((w): w is Walk => w !== null);
    const routes = body.routes
      .map((r) => sanitizeRoutePayload(r))
      .filter((r): r is GpxRoute => r !== null);

    await withWriteLock(() => {
      writeJsonAtomic('walks.json', walks);
      writeJsonAtomic('routes.json', routes);
    });
    res.json({ walks, routes });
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

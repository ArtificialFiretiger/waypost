export type Difficulty = 'Easy' | 'Moderate' | 'Strenuous';

export type NavTab = 'walks' | 'routes' | 'map' | 'my-walks' | 'admin';

export interface LatLngPoint {
  lat: number;
  lng: number;
}

export interface GpxPoint {
  lat: number;
  lng: number;
  ele?: number;
  distKm: number; // Cumulative distance from start
}

export interface GpxWaypoint {
  lat: number;
  lng: number;
  name: string;
  desc?: string;
  ele?: number;
}

export interface GpxBounds {
  north: number;
  south: number;
  east: number;
  west: number;
}

export interface GpxRoute {
  id: string;
  name: string;
  region: string;
  description: string;
  difficulty: Difficulty;
  uploadedBy: string;
  uploadedById?: string;
  uploadedAt: string; // ISO string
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

export interface WalkComment {
  id: string;
  authorName: string;
  authorId?: string;
  isAdmin?: boolean;
  body: string;
  createdAt: string; // ISO string
}

export interface WalkChangeItem {
  field: string;
  label: string;
  from: string;
  to: string;
}

export interface WalkHistoryEntry {
  id: string;
  type: 'created' | 'edited' | 'status';
  actorName: string;
  actorId?: string;
  isAdmin?: boolean;
  at: string; // ISO string
  summary: string;
  note?: string;
  changes?: WalkChangeItem[];
  notifiedCount?: number;
  emailRequested?: boolean;
}

export interface Walk {
  id: string;
  title: string;
  date: string; // YYYY-MM-DD
  time: string; // HH:mm
  leader: string;
  locationName: string;
  meetingPoint: string;
  coordinates: LatLngPoint;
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

export interface MemberPublic {
  id: string;
  name: string;
}

export interface Member extends MemberPublic {
  email: string;
  createdAt: string;
}

export interface AuthSession {
  role: 'admin' | 'member';
  member: MemberPublic | null;
}

export interface EmailNotificationResult {
  requested: boolean;
  recipientCount: number;
  sentCount: number;
  skippedNames: string[];
  method: 'smtp' | 'php-mail' | 'none' | 'unavailable';
  message: string;
  mailtoHref?: string;
}

export interface StatusUpdateResponse {
  walk: Walk;
  emailNotification: EmailNotificationResult | null;
}

export type WalkUpdateResponse = StatusUpdateResponse;

export interface ClubData {
  walkerName: string;
  walks: Walk[];
  routes: GpxRoute[];
  unitSystem: 'km' | 'mi';
}

export interface ClubBackupData extends ClubData {
  members?: Member[];
}

export type GpxSourceProvider =
  | 'waymarked-trails'
  | 'osm-traces'
  | 'visugpx'
  | 'hiking-republic'
  | 'overpass'
  | 'club';

export interface GpxImportRef {
  provider: GpxSourceProvider;
  id: string;
}

export interface ExternalGpxSearchResult {
  id: string;
  source: GpxSourceProvider;
  sourceLabel: string;
  name: string;
  region: string;
  description: string;
  distanceKm: number | null;
  elevationGainM: number | null;
  isLoop: boolean | null;
  start: LatLngPoint | null;
  distanceFromPinKm: number | null;
  distanceFromGpsKm?: number | null;
  difficulty?: Difficulty;
  externalUrl?: string;
  importRef: GpxImportRef;
}

export interface GpxSourceStatus {
  source: GpxSourceProvider;
  label: string;
  count: number;
  status: 'ok' | 'empty' | 'unavailable';
}

export interface GpxSearchResponse {
  results: ExternalGpxSearchResult[];
  sources: GpxSourceStatus[];
  searchCenter?: LatLngPoint;
  gpsCenter?: LatLngPoint | null;
  radiusKm?: number;
}

export interface PlaceSuggestion {
  id: string;
  name: string;
  address: string;
  coordinates: LatLngPoint;
}

export type RouteSnapProfile = 'straight' | 'trail' | 'cycle' | 'road';

export interface RouteSnapPoint {
  lat: number;
  lng: number;
  ele?: number;
}

export interface RouteSnapResponse {
  snapped: boolean;
  profile: Exclude<RouteSnapProfile, 'straight'>;
  provider: string;
  hasElevation: boolean;
  points: RouteSnapPoint[];
}

export type SmtpSecurityMode = 'tls' | 'starttls' | 'none';

export interface MailSettingsView {
  mode: 'smtp' | 'php-mail';
  envOverride: boolean;
  smtp: {
    enabled: boolean;
    host: string;
    port: number;
    secure: SmtpSecurityMode;
    user: string;
    hasPassword: boolean;
    fromAddress: string;
    fromName: string;
    replyTo: string;
  };
}

export interface MailSettingsUpdate {
  enabled: boolean;
  host: string;
  port: number;
  secure: SmtpSecurityMode;
  user: string;
  password?: string;
  clearPassword?: boolean;
  fromAddress: string;
  fromName: string;
  replyTo: string;
}

export interface MailTestResult {
  ok: boolean;
  method: 'smtp' | 'php-mail' | 'unavailable';
  message: string;
  detail?: string;
}

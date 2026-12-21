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
  coverImage?: string;
  createdBy: string;
  createdAt: string;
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

export interface ClubData {
  walkerName: string;
  walks: Walk[];
  routes: GpxRoute[];
  unitSystem: 'km' | 'mi';
}

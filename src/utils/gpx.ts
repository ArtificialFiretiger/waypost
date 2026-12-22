import type { Difficulty, GpxBounds, GpxPoint, GpxRoute, GpxWaypoint } from '../types';

const EARTH_RADIUS_KM = 6371;

function toRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

export function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return EARTH_RADIUS_KM * c;
}

function perpendicularDistance(
  pt: { lat: number; lng: number },
  start: { lat: number; lng: number },
  end: { lat: number; lng: number }
): number {
  const dx = end.lng - start.lng;
  const dy = end.lat - start.lat;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(pt.lng - start.lng, pt.lat - start.lat);
  let t = ((pt.lng - start.lng) * dx + (pt.lat - start.lat) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(pt.lng - (start.lng + t * dx), pt.lat - (start.lat + t * dy));
}

function simplifyTrack<T extends { lat: number; lng: number }>(points: T[], maxPoints = 420): T[] {
  if (points.length <= maxPoints) return points;

  // Use adaptive stride + Douglas-Peucker style reduction so tracks stay compact in localStorage
  const step = points.length / maxPoints;
  const result: T[] = [];
  let lastIdx = -1;
  for (let i = 0; i < points.length; i++) {
    if (i === 0 || i === points.length - 1 || Math.floor(i / step) !== Math.floor(lastIdx / step)) {
      result.push(points[i]);
      lastIdx = i;
    } else if (i > 0 && i < points.length - 1 && result.length > 0) {
      const dist = perpendicularDistance(points[i], result[result.length - 1], points[Math.min(points.length - 1, i + 1)]);
      if (dist > 0.0012 && result.length < maxPoints + 40) {
        result.push(points[i]);
        lastIdx = i;
      }
    }
  }
  return result;
}

export function estimateHikingMinutes(distanceKm: number, elevationGainM: number): number {
  // Naismith's rule: 5 km/h horizontal + 1 hour per 600m ascent
  const hours = distanceKm / 5 + elevationGainM / 600;
  return Math.max(15, Math.round((hours * 60) / 5) * 5);
}

export function inferDifficulty(distanceKm: number, elevationGainM: number): Difficulty {
  const score = distanceKm + elevationGainM / 120;
  if (score >= 16 || elevationGainM >= 650) return 'Strenuous';
  if (score >= 8 || elevationGainM >= 250) return 'Moderate';
  return 'Easy';
}

export function computeBounds(points: Array<{ lat: number; lng: number }>): GpxBounds {
  let north = -90;
  let south = 90;
  let east = -180;
  let west = 180;
  for (const p of points) {
    if (p.lat > north) north = p.lat;
    if (p.lat < south) south = p.lat;
    if (p.lng > east) east = p.lng;
    if (p.lng < west) west = p.lng;
  }
  return { north, south, east, west };
}

export function computeTrackMetrics(rawPoints: Array<{ lat: number; lng: number; ele?: number }>) {
  if (rawPoints.length === 0) {
    throw new Error('GPX file contains no track or route points.');
  }

  let distKm = 0;
  let gain = 0;
  let loss = 0;
  let minEle: number | null = null;
  let maxEle: number | null = null;
  let hasEle = false;

  const withDist: GpxPoint[] = [];
  let prevSmoothedEle: number | undefined;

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

      // Apply light deadband hysteresis (2m) to avoid inflating elevation gain from GPS noise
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

  const simplified = simplifyTrack(withDist, 420);
  const distanceKm = Math.round(distKm * 100) / 100;
  const elevationGainM = hasEle ? Math.round(gain) : 0;
  const elevationLossM = hasEle ? Math.round(loss) : 0;

  return {
    points: simplified,
    distanceKm,
    elevationGainM,
    elevationLossM,
    minElevationM: minEle !== null ? Math.round(minEle) : null,
    maxElevationM: maxEle !== null ? Math.round(maxEle) : null,
    estimatedMinutes: estimateHikingMinutes(distanceKm, elevationGainM),
    isLoop,
    bounds: computeBounds(simplified),
  };
}

export interface ParsedGpxResult {
  name: string;
  description: string;
  points: GpxPoint[];
  waypoints: GpxWaypoint[];
  distanceKm: number;
  elevationGainM: number;
  elevationLossM: number;
  minElevationM: number | null;
  maxElevationM: number | null;
  estimatedMinutes: number;
  difficulty: Difficulty;
  isLoop: boolean;
  bounds: GpxBounds;
  rawPointCount: number;
}

function getTagText(parent: Element, tagName: string): string {
  const el = parent.getElementsByTagName(tagName)[0];
  return el?.textContent?.trim() ?? '';
}

function parseCoordinateNode(node: Element): { lat: number; lng: number; ele?: number } | null {
  const latStr = node.getAttribute('lat');
  const lonStr = node.getAttribute('lon');
  if (!latStr || !lonStr) return null;
  const lat = Number.parseFloat(latStr);
  const lng = Number.parseFloat(lonStr);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    return null;
  }
  const eleStr = getTagText(node, 'ele');
  const ele = eleStr ? Number.parseFloat(eleStr) : undefined;
  return {
    lat,
    lng,
    ...(ele !== undefined && Number.isFinite(ele) ? { ele } : {}),
  };
}

export function parseGpxString(xmlString: string, fallbackName = 'Uploaded Route'): ParsedGpxResult {
  const parser = new DOMParser();
  const doc = parser.parseFromString(xmlString, 'application/xml');

  const parserError = doc.getElementsByTagName('parsererror')[0];
  if (parserError) {
    throw new Error('Could not read GPX file. Please ensure it is valid XML/GPX.');
  }

  const gpxRoot = doc.documentElement;
  if (!gpxRoot || gpxRoot.tagName.toLowerCase() !== 'gpx') {
    throw new Error('File does not appear to be a GPX document (missing <gpx> root element).');
  }

  // Extract metadata name / description
  const metadataEl = gpxRoot.getElementsByTagName('metadata')[0];
  const trkEl = gpxRoot.getElementsByTagName('trk')[0];
  const rteEl = gpxRoot.getElementsByTagName('rte')[0];

  const cleanFallback = fallbackName.replace(/\.gpx$/i, '').replace(/[_-]+/g, ' ').trim();
  const name =
    (trkEl && getTagText(trkEl, 'name')) ||
    (rteEl && getTagText(rteEl, 'name')) ||
    (metadataEl && getTagText(metadataEl, 'name')) ||
    cleanFallback ||
    'Untitled route';

  const description =
    (trkEl && getTagText(trkEl, 'desc')) ||
    (rteEl && getTagText(rteEl, 'desc')) ||
    (metadataEl && getTagText(metadataEl, 'desc')) ||
    '';

  // Extract track points first; fall back to route points if no track exists
  const rawPoints: Array<{ lat: number; lng: number; ele?: number }> = [];
  const trkPts = Array.from(gpxRoot.getElementsByTagName('trkpt'));
  const sourcePts = trkPts.length > 0 ? trkPts : Array.from(gpxRoot.getElementsByTagName('rtept'));

  for (const node of sourcePts) {
    const parsed = parseCoordinateNode(node);
    if (parsed) rawPoints.push(parsed);
  }

  if (rawPoints.length < 2) {
    throw new Error('GPX file needs at least two track points (<trkpt>) or route points (<rtept>).');
  }

  const waypoints: GpxWaypoint[] = [];
  const wptNodes = Array.from(gpxRoot.getElementsByTagName('wpt'));
  for (const node of wptNodes.slice(0, 40)) {
    const coord = parseCoordinateNode(node);
    if (!coord) continue;
    const wpName = getTagText(node, 'name') || String(waypoints.length + 1);
    const wpDesc = getTagText(node, 'desc') || undefined;
    waypoints.push({
      lat: Math.round(coord.lat * 1e6) / 1e6,
      lng: Math.round(coord.lng * 1e6) / 1e6,
      name: wpName.slice(0, 80),
      ...(wpDesc ? { desc: wpDesc.slice(0, 200) } : {}),
      ...(coord.ele !== undefined ? { ele: Math.round(coord.ele) } : {}),
    });
  }

  const metrics = computeTrackMetrics(rawPoints);

  return {
    name: name.slice(0, 90),
    description: description.slice(0, 400),
    waypoints,
    ...metrics,
    difficulty: inferDifficulty(metrics.distanceKm, metrics.elevationGainM),
    rawPointCount: rawPoints.length,
  };
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function buildGpxXml(route: GpxRoute): string {
  const waypointsXml = route.waypoints
    .map((wp) => {
      const eleLine = wp.ele !== undefined ? `    <ele>${wp.ele}</ele>\n` : '';
      const descLine = wp.desc ? `    <desc>${escapeXml(wp.desc)}</desc>\n` : '';
      return `  <wpt lat="${wp.lat}" lon="${wp.lng}">\n${eleLine}    <name>${escapeXml(wp.name)}</name>\n${descLine}  </wpt>`;
    })
    .join('\n');

  const trkptsXml = route.points
    .map((pt) => {
      const eleLine = pt.ele !== undefined ? `<ele>${pt.ele}</ele>` : '';
      return `      <trkpt lat="${pt.lat}" lon="${pt.lng}">${eleLine}</trkpt>`;
    })
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="Waypost Walking Group" xmlns="http://www.topografix.com/GPX/1/1">
  <metadata>
    <name>${escapeXml(route.name)}</name>
    <desc>${escapeXml(route.description)}</desc>
    <time>${escapeXml(route.uploadedAt)}</time>
  </metadata>
${waypointsXml ? `${waypointsXml}\n` : ''}  <trk>
    <name>${escapeXml(route.name)}</name>
    <desc>${escapeXml(route.description)}</desc>
    <trkseg>
${trkptsXml}
    </trkseg>
  </trk>
</gpx>
`;
}

export function triggerGpxDownload(route: GpxRoute): void {
  const xml = buildGpxXml(route);
  const blob = new Blob([xml], { type: 'application/gpx+xml' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const slug = route.name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '') || 'route';
  a.href = url;
  a.download = `${slug}.gpx`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function formatDistance(km: number, unit: 'km' | 'mi'): string {
  if (unit === 'mi') {
    return `${(km * 0.621371).toFixed(1)} mi`;
  }
  return `${km.toFixed(1)} km`;
}

export function formatElevation(meters: number, unit: 'km' | 'mi'): string {
  if (unit === 'mi') {
    return `${Math.round(meters * 3.28084)} ft`;
  }
  return `${Math.round(meters)} m`;
}

export function formatDuration(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m} min`;
  if (m === 0) return `${h} hr`;
  return `${h} hr ${m} min`;
}

export function formatWalkDate(isoDate: string): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  if (!y || !m || !d) return isoDate;
  const date = new Date(y, m - 1, d);
  return date.toLocaleDateString('en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  });
}

export function formatCoordinates(lat: number, lng: number): string {
  const ns = lat >= 0 ? 'N' : 'S';
  const ew = lng >= 0 ? 'E' : 'W';
  return `${Math.abs(lat).toFixed(4)}°${ns}, ${Math.abs(lng).toFixed(4)}°${ew}`;
}

export function buildGoogleMapsUrl(lat: number, lng: number): string {
  return `https://www.google.com/maps/search/?api=1&query=${lat.toFixed(6)},${lng.toFixed(6)}`;
}


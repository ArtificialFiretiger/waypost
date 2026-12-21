import type { ClubData, GpxRoute, GpxWaypoint, Walk } from '../types';
import { computeTrackMetrics } from '../utils/gpx';

export const COVER_IMAGES = {
  ridge: '/src/assets/images/hero_ridge_trail_1797848376850.jpg',
  coastal: '/src/assets/images/walk_coastal_path_1797848376740.jpg',
  forest: '/src/assets/images/walk_pine_forest_1797848378642.jpg',
  valley: '/src/assets/images/walk_valley_loop_1797848377192.jpg',
} as const;

export const COVER_IMAGE_OPTIONS = [
  { id: 'ridge', label: 'Ridge trail', src: COVER_IMAGES.ridge },
  { id: 'coastal', label: 'Coastal path', src: COVER_IMAGES.coastal },
  { id: 'forest', label: 'Pine forest', src: COVER_IMAGES.forest },
  { id: 'valley', label: 'Stone bridge valley', src: COVER_IMAGES.valley },
];

/**
 * Generates smooth closed or out-and-back sample GPX tracks for initial club preview.
 * Users can replace or remove these and upload their own .gpx files at any time.
 */
function buildSampleLoop(
  centerLat: number,
  centerLng: number,
  radiusLat: number,
  radiusLng: number,
  baseEle: number,
  peakGain: number,
  steps = 48,
  wobble = 0.22
): Array<{ lat: number; lng: number; ele: number }> {
  const pts: Array<{ lat: number; lng: number; ele: number }> = [];
  for (let i = 0; i <= steps; i++) {
    const t = (i / steps) * Math.PI * 2;
    const rScale = 1 + wobble * Math.sin(t * 2 + 0.5) + (wobble * 0.45) * Math.cos(t * 3);
    const lat = centerLat + Math.sin(t) * radiusLat * rScale;
    const lng = centerLng + Math.cos(t) * radiusLng * rScale;
    const ridgeCurve = Math.pow(Math.sin(t / 2), 1.6);
    const undulation = 0.14 * Math.sin(t * 4) + 0.06 * Math.cos(t * 6);
    const ele = baseEle + peakGain * Math.max(0, ridgeCurve + undulation);
    pts.push({ lat, lng, ele });
  }
  return pts;
}

function makeSampleRoute(params: {
  id: string;
  name: string;
  region: string;
  description: string;
  difficulty: GpxRoute['difficulty'];
  uploadedBy: string;
  uploadedAt: string;
  sourceFileName: string;
  rawPoints: Array<{ lat: number; lng: number; ele: number }>;
  waypoints: GpxWaypoint[];
  coverImage: string;
}): GpxRoute {
  const metrics = computeTrackMetrics(params.rawPoints);
  return {
    id: params.id,
    name: params.name,
    region: params.region,
    description: params.description,
    difficulty: params.difficulty,
    uploadedBy: params.uploadedBy,
    uploadedAt: params.uploadedAt,
    sourceFileName: params.sourceFileName,
    waypoints: params.waypoints,
    coverImage: params.coverImage,
    isSample: true,
    ...metrics,
  };
}

function addDaysIso(daysFromNow: number): string {
  const d = new Date();
  d.setDate(d.getDate() + daysFromNow);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function createSeedData(): ClubData {
  const routeRidge = makeSampleRoute({
    id: 'route-ridge-loop',
    name: 'Grisedale Crest Circular',
    region: 'Lake District (Sample)',
    description:
      'Steady climb along the drystone ridge track with sweeping valley views, descending past the tarn footpath back to the village lane.',
    difficulty: 'Strenuous',
    uploadedBy: 'Martin Hale',
    uploadedAt: '2026-12-10T09:15:00.000Z',
    sourceFileName: 'grisedale-crest-sample.gpx',
    rawPoints: buildSampleLoop(54.516, -2.965, 0.024, 0.036, 175, 490, 56, 0.18),
    waypoints: [
      { lat: 54.516, lng: -2.923, name: 'Valley Footbridge', desc: 'Trailhead turn-off beside the beck', ele: 180 },
      { lat: 54.539, lng: -2.967, name: 'North Saddle', desc: 'Exposed viewpoint, ideal coffee stop', ele: 615 },
      { lat: 54.496, lng: -2.989, name: 'Tarn Shelter', desc: 'Stone windbreak on descent', ele: 340 },
    ],
    coverImage: COVER_IMAGES.ridge,
  });

  const routeCoast = makeSampleRoute({
    id: 'route-coastal-headland',
    name: 'Headland & Cove Cliff Path',
    region: 'North Cornwall (Sample)',
    description:
      'Undulating clifftop track bordered by heather and thrift, dropping briefly into the sheltered cove before looping back across farmland.',
    difficulty: 'Moderate',
    uploadedBy: 'Clara Hughes',
    uploadedAt: '2026-12-12T17:40:00.000Z',
    sourceFileName: 'headland-cove-sample.gpx',
    rawPoints: buildSampleLoop(50.642, -4.775, 0.017, 0.025, 28, 165, 48, 0.24),
    waypoints: [
      { lat: 50.659, lng: -4.773, name: 'Lookout Cairn', desc: 'Panoramic view across the bay', ele: 142 },
      { lat: 50.631, lng: -4.792, name: 'Cove Steps', desc: 'Short steep descent to pebbles', ele: 35 },
    ],
    coverImage: COVER_IMAGES.coastal,
  });

  const routeForest = makeSampleRoute({
    id: 'route-pine-hollow',
    name: 'Old Pine Track & Fern Hollow',
    region: 'Peak District (Sample)',
    description:
      'Sheltered woodland paths beneath mature conifers with gentle gradients and firm gravel tracks suited to damp winter mornings.',
    difficulty: 'Easy',
    uploadedBy: 'Priya Patel',
    uploadedAt: '2026-12-15T11:05:00.000Z',
    sourceFileName: 'old-pine-track-sample.gpx',
    rawPoints: buildSampleLoop(53.394, -1.732, 0.012, 0.019, 210, 95, 42, 0.16),
    waypoints: [
      { lat: 53.404, lng: -1.724, name: 'Timber Gate', desc: 'Keep left onto the mossy bridleway', ele: 268 },
    ],
    coverImage: COVER_IMAGES.forest,
  });

  const routeValley = makeSampleRoute({
    id: 'route-valley-bridge',
    name: 'Packhorse Bridge Valley Loop',
    region: 'Yorkshire Dales (Sample)',
    description:
      'Classic riverside meadow walk crossing an arched stone footbridge and climbing softly along drystone-walled pasture lanes.',
    difficulty: 'Moderate',
    uploadedBy: 'Hannah Reed',
    uploadedAt: '2026-12-17T14:20:00.000Z',
    sourceFileName: 'packhorse-bridge-sample.gpx',
    rawPoints: buildSampleLoop(54.185, -2.082, 0.016, 0.024, 240, 190, 48, 0.2),
    waypoints: [
      { lat: 54.186, lng: -2.054, name: 'Stone Footbridge', desc: 'Meet near the western arch', ele: 245 },
      { lat: 54.202, lng: -2.085, name: 'Moorland Stile', desc: 'Clear view down the dale', ele: 398 },
    ],
    coverImage: COVER_IMAGES.valley,
  });

  const routes: GpxRoute[] = [routeRidge, routeCoast, routeForest, routeValley];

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
      interestedMembers: ['Martin Hale', 'Clara Hughes', 'David Okafor', 'Samira Khan', 'Tom Bennett'],
      coverImage: COVER_IMAGES.ridge,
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
      interestedMembers: ['Priya Patel', 'Hannah Reed', 'Owen Davies', 'Lucy Chen'],
      coverImage: COVER_IMAGES.forest,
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
      interestedMembers: ['Clara Hughes', 'Martin Hale', 'Nadia Morris'],
      coverImage: COVER_IMAGES.coastal,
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
      interestedMembers: ['Hannah Reed', 'Ben Harper'],
      coverImage: COVER_IMAGES.valley,
      createdBy: 'Hannah Reed',
      createdAt: '2026-12-20T12:00:00.000Z',
      isSample: true,
    },
  ];

  return {
    walkerName: 'Clara Hughes',
    walks,
    routes,
    unitSystem: 'km',
  };
}

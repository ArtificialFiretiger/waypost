import { useCallback, useRef, useState } from 'react';
import { Check, Download, FileUp, Upload, X } from 'lucide-react';
import { COVER_IMAGE_OPTIONS, COVER_IMAGES } from '../data/seed';
import type { Difficulty, GpxRoute } from '../types';
import {
  formatDistance,
  formatDuration,
  formatElevation,
  parseGpxString,
  triggerGpxDownload,
  type ParsedGpxResult,
} from '../utils/gpx';
import { ElevationChart } from './ElevationChart';
import { resolveAssetUrl } from './FallbackImage';
import { RouteMap } from './RouteMap';

interface GpxUploadPanelProps {
  walkerName: string;
  unit: 'km' | 'mi';
  apiAvailable: boolean;
  sampleRouteForDownload?: GpxRoute;
  onSaveRoute: (route: GpxRoute) => void;
  onCancel?: () => void;
}

export function GpxUploadPanel({
  walkerName,
  unit,
  apiAvailable,
  sampleRouteForDownload,
  onSaveRoute,
  onCancel,
}: GpxUploadPanelProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [parsed, setParsed] = useState<ParsedGpxResult | null>(null);
  const [fileName, setFileName] = useState('');
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const [name, setName] = useState('');
  const [region, setRegion] = useState('');
  const [difficulty, setDifficulty] = useState<Difficulty>('Moderate');
  const [description, setDescription] = useState('');
  const [coverImage, setCoverImage] = useState<string>(COVER_IMAGES.ridge);

  const handleFile = useCallback(async (file: File) => {
    setError(null);
    if (!file.name.toLowerCase().endsWith('.gpx') && !file.type.includes('gpx') && !file.type.includes('xml')) {
      setError('Please select a .gpx file.');
      return;
    }
    try {
      const text = await file.text();
      const result = parseGpxString(text, file.name);
      setParsed(result);
      setFileName(file.name);
      setName(result.name);
      setDescription(result.description);
      setDifficulty(result.difficulty);
      setRegion('');
      setHoveredIdx(null);
    } catch (err) {
      setParsed(null);
      setError(err instanceof Error ? err.message : 'Unable to parse GPX file.');
    }
  }, []);

  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      setDragging(false);
      const file = e.dataTransfer.files?.[0];
      if (file) void handleFile(file);
    },
    [handleFile]
  );

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    if (!parsed) return;
    const trimmedName = name.trim();
    if (!trimmedName) {
      setError('Please enter a route name.');
      return;
    }

    const newRoute: GpxRoute = {
      id: `route-${Date.now()}`,
      name: trimmedName,
      region: region.trim() || 'Shared club route',
      description: description.trim(),
      difficulty,
      uploadedBy: walkerName,
      uploadedAt: new Date().toISOString(),
      sourceFileName: fileName || 'uploaded-route.gpx',
      points: parsed.points,
      waypoints: parsed.waypoints,
      distanceKm: parsed.distanceKm,
      elevationGainM: parsed.elevationGainM,
      elevationLossM: parsed.elevationLossM,
      minElevationM: parsed.minElevationM,
      maxElevationM: parsed.maxElevationM,
      estimatedMinutes: parsed.estimatedMinutes,
      isLoop: parsed.isLoop,
      bounds: parsed.bounds,
      coverImage,
    };

    onSaveRoute(newRoute);
    setParsed(null);
    setFileName('');
    setName('');
    setRegion('');
    setDescription('');
    setError(null);
  };

  if (!parsed) {
    return (
      <div className="rounded-xl border border-[#DCE1DA] bg-white p-6">
        <div className="mb-4 flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 className="text-lg font-semibold text-[#17201B]">Upload a GPX route</h2>
            <p className="mt-1 text-sm text-[#526058]">
              Drop a <span className="font-mono text-xs text-[#17201B]">.gpx</span> file from your GPS watch, phone, or mapping tool to map the track and share it with the group.
            </p>
          </div>
          {sampleRouteForDownload && (
            <button
              type="button"
              onClick={() => triggerGpxDownload(sampleRouteForDownload)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#D4DAD2] px-3 py-2 text-xs font-medium text-[#17201B] transition-colors hover:bg-[#F3F5F1] whitespace-nowrap shrink-0"
            >
              <Download className="h-3.5 w-3.5 text-[#1F5A3F]" />
              <span>Download sample .gpx</span>
            </button>
          )}
        </div>

        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={handleDrop}
          onClick={() => inputRef.current?.click()}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              inputRef.current?.click();
            }
          }}
          className={`flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed px-6 py-12 text-center transition-colors ${
            dragging
              ? 'border-[#1F5A3F] bg-[#EEF4F0]'
              : 'border-[#CBD3C9] bg-[#F9FAF8] hover:border-[#1F5A3F]/60 hover:bg-[#F2F6F3]'
          }`}
        >
          <input
            ref={inputRef}
            type="file"
            accept=".gpx,application/gpx+xml,application/xml,text/xml"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void handleFile(file);
              e.target.value = '';
            }}
          />
          <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-full bg-[#E5ECE7] text-[#1F5A3F]">
            <Upload className="h-5 w-5" />
          </div>
          <p className="text-sm font-medium text-[#17201B]">
            Drop your .gpx file here, or click to browse
          </p>
          <p className="mt-1 text-xs text-[#64736A]">
            Supports tracks, routes, elevation data, and waypoints
          </p>
        </div>

        {error && (
          <p role="alert" className="mt-3 text-sm text-[#A63A2B]">
            {error}
          </p>
        )}

        {onCancel && (
          <div className="mt-4 flex justify-end">
            <button
              type="button"
              onClick={onCancel}
              className="rounded-lg px-4 py-2 text-sm font-medium text-[#526058] hover:text-[#17201B]"
            >
              Cancel
            </button>
          </div>
        )}
      </div>
    );
  }

  return (
    <form onSubmit={handleSave} className="rounded-xl border border-[#DCE1DA] bg-white p-6">
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3 border-b border-[#EAECE7] pb-4">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#E5ECE7] text-[#1F5A3F]">
            <FileUp className="h-4 w-4" />
          </div>
          <div>
            <h2 className="text-base font-semibold text-[#17201B]">Review uploaded route</h2>
            <p className="text-xs text-[#64736A] font-mono tabular-nums">
              {fileName} · {parsed.rawPointCount} points{parsed.waypoints.length > 0 ? ` · ${parsed.waypoints.length} waypoints` : ''}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => {
            setParsed(null);
            setError(null);
          }}
          className="inline-flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-medium text-[#526058] hover:bg-[#F3F5F1] hover:text-[#17201B]"
        >
          <X className="h-3.5 w-3.5" />
          <span>Choose another file</span>
        </button>
      </div>

      <div className="grid gap-6 lg:grid-cols-12">
        <div className="space-y-4 lg:col-span-7">
          <RouteMap
            previewPoints={parsed.points}
            previewWaypoints={parsed.waypoints}
            hoveredPointIndex={hoveredIdx}
            heightClassName="h-[300px]"
            unit={unit}
            apiAvailable={apiAvailable}
            compactControls
          />
          <ElevationChart
            points={parsed.points}
            unit={unit}
            hoveredIndex={hoveredIdx}
            onHoverIndex={setHoveredIdx}
          />
          <div className="grid grid-cols-2 gap-4 border-t border-[#EAECE7] pt-3 sm:grid-cols-4">
            <div>
              <p className="text-xs text-[#64736A]">Distance</p>
              <p className="mt-0.5 font-mono text-sm font-medium tabular-nums text-[#17201B]">
                {formatDistance(parsed.distanceKm, unit)}
              </p>
            </div>
            <div>
              <p className="text-xs text-[#64736A]">Climb</p>
              <p className="mt-0.5 font-mono text-sm font-medium tabular-nums text-[#17201B]">
                +{formatElevation(parsed.elevationGainM, unit)}
              </p>
            </div>
            <div>
              <p className="text-xs text-[#64736A]">Est. time</p>
              <p className="mt-0.5 font-mono text-sm font-medium tabular-nums text-[#17201B]">
                {formatDuration(parsed.estimatedMinutes)}
              </p>
            </div>
            <div>
              <p className="text-xs text-[#64736A]">Route type</p>
              <p className="mt-0.5 text-sm font-medium text-[#17201B]">
                {parsed.isLoop ? 'Circular loop' : 'Linear / out-back'}
              </p>
            </div>
          </div>
        </div>

        <div className="space-y-4 lg:col-span-5">
          <div>
            <label htmlFor="route-name" className="mb-1 block text-xs font-medium text-[#3B4941]">
              Route name
            </label>
            <input
              id="route-name"
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full rounded-lg border border-[#D4DAD2] bg-white px-3 py-2 text-sm text-[#17201B] focus:border-[#1F5A3F] focus:outline-none focus:ring-2 focus:ring-[#1F5A3F]/15"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="route-region" className="mb-1 block text-xs font-medium text-[#3B4941]">
                Area / region
              </label>
              <input
                id="route-region"
                type="text"
                value={region}
                onChange={(e) => setRegion(e.target.value)}
                placeholder="e.g. Snowdonia"
                className="w-full rounded-lg border border-[#D4DAD2] bg-white px-3 py-2 text-sm text-[#17201B] placeholder:text-[#86938B] focus:border-[#1F5A3F] focus:outline-none focus:ring-2 focus:ring-[#1F5A3F]/15"
              />
            </div>

            <div>
              <label htmlFor="route-difficulty" className="mb-1 block text-xs font-medium text-[#3B4941]">
                Difficulty
              </label>
              <select
                id="route-difficulty"
                value={difficulty}
                onChange={(e) => setDifficulty(e.target.value as Difficulty)}
                className="w-full rounded-lg border border-[#D4DAD2] bg-white px-3 py-2 text-sm text-[#17201B] focus:border-[#1F5A3F] focus:outline-none focus:ring-2 focus:ring-[#1F5A3F]/15"
              >
                <option value="Easy">Easy</option>
                <option value="Moderate">Moderate</option>
                <option value="Strenuous">Strenuous</option>
              </select>
            </div>
          </div>

          <div>
            <label htmlFor="route-desc" className="mb-1 block text-xs font-medium text-[#3B4941]">
              Trail notes
            </label>
            <textarea
              id="route-desc"
              rows={3}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Ground conditions, stiles, viewpoints, or recommended stops…"
              className="w-full rounded-lg border border-[#D4DAD2] bg-white px-3 py-2 text-sm text-[#17201B] placeholder:text-[#86938B] focus:border-[#1F5A3F] focus:outline-none focus:ring-2 focus:ring-[#1F5A3F]/15"
            />
          </div>

          <div>
            <span className="mb-1.5 block text-xs font-medium text-[#3B4941]">Cover scene</span>
            <div className="grid grid-cols-4 gap-2">
              {COVER_IMAGE_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setCoverImage(opt.src)}
                  className={`relative overflow-hidden rounded-lg border-2 transition-all ${
                    coverImage === opt.src ? 'border-[#1F5A3F]' : 'border-transparent opacity-75 hover:opacity-100'
                  }`}
                  title={opt.label}
                >
                  <img
                    src={resolveAssetUrl(opt.src)}
                    alt={opt.label}
                    referrerPolicy="no-referrer"
                    className="h-12 w-full object-cover"
                  />
                  {coverImage === opt.src && (
                    <span className="absolute right-1 bottom-1 flex h-4 w-4 items-center justify-center rounded-full bg-[#1F5A3F] text-white">
                      <Check className="h-2.5 w-2.5" strokeWidth={3} />
                    </span>
                  )}
                </button>
              ))}
            </div>
          </div>

          {error && (
            <p role="alert" className="text-sm text-[#A63A2B]">
              {error}
            </p>
          )}

          <div className="flex items-center justify-end gap-2 pt-2">
            {onCancel && (
              <button
                type="button"
                onClick={onCancel}
                className="rounded-lg px-4 py-2 text-sm font-medium text-[#526058] hover:text-[#17201B]"
              >
                Cancel
              </button>
            )}
            <button
              type="submit"
              className="rounded-lg bg-[#1F5A3F] px-5 py-2.5 text-sm font-medium text-white transition-colors hover:bg-[#174631] whitespace-nowrap shrink-0"
            >
              Save to route library
            </button>
          </div>
        </div>
      </div>
    </form>
  );
}

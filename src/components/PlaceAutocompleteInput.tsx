import { useCallback, useEffect, useRef, useState } from 'react';
import { MapPin, Search } from 'lucide-react';
import type { LatLngPoint, PlaceSuggestion } from '../types';
import { api } from '../utils/api';

interface PlaceAutocompleteInputProps {
  value: string;
  onChange: (value: string) => void;
  onSelectPlace: (place: { name: string; address: string; coordinates: LatLngPoint }) => void;
  placeholder?: string;
  id?: string;
  /** Optional GPS or map-pin coordinate to bias autocomplete suggestions nearby. */
  biasLocation?: LatLngPoint | null;
  authToken?: string | null;
}

export function PlaceAutocompleteInput({
  value,
  onChange,
  onSelectPlace,
  placeholder = 'Search trailhead, car park, or town',
  id = 'walk-location-input',
  biasLocation,
  authToken,
}: PlaceAutocompleteInputProps) {
  const lastFetchedKeyRef = useRef<string | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const userEditedRef = useRef(false);

  const [suggestions, setSuggestions] = useState<PlaceSuggestion[]>([]);
  const [open, setOpen] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retryCount, setRetryCount] = useState(0);

  const trimmed = value.trim();
  const biasLat = biasLocation && Number.isFinite(biasLocation.lat) ? biasLocation.lat : null;
  const biasLng = biasLocation && Number.isFinite(biasLocation.lng) ? biasLocation.lng : null;

  useEffect(() => {
    function handleOutsideClick(e: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, []);

  useEffect(() => {
    // Only fetch when the user actually types (not on Edit Walk mount or GPS pin updates)
    if (!userEditedRef.current) {
      setSuggestions([]);
      setOpen(false);
      setError(null);
      setIsLoading(false);
      return;
    }

    if (trimmed.length < 3) {
      lastFetchedKeyRef.current = null;
      setSuggestions([]);
      setOpen(false);
      setError(null);
      setIsLoading(false);
      return;
    }

    const biasKey =
      biasLat !== null && biasLng !== null ? `${biasLat.toFixed(3)},${biasLng.toFixed(3)}` : 'none';
    const requestKey = `${trimmed}::${biasKey}::${retryCount}`;
    if (lastFetchedKeyRef.current === requestKey) return;

    let cancelled = false;
    let completed = false;
    const abortCtrl = new AbortController();

    const timerId = window.setTimeout(() => {
      if (cancelled) return;
      lastFetchedKeyRef.current = requestKey;
      setIsLoading(true);
      setError(null);

      api
        .searchPlaces(
          {
            q: trimmed,
            ...(biasLat !== null && biasLng !== null ? { lat: biasLat, lng: biasLng } : {}),
          },
          authToken,
          abortCtrl.signal
        )
        .then((res) => {
          if (cancelled) return;
          completed = true;
          const next = res.suggestions ?? [];
          setSuggestions(next);
          setOpen(next.length > 0);
          setIsLoading(false);
        })
        .catch(() => {
          if (cancelled || abortCtrl.signal.aborted) return;
          completed = true;
          setSuggestions([]);
          setIsLoading(false);
          setError('Suggestions unavailable right now — enter a location manually or click the map.');
        });
    }, 320);

    return () => {
      cancelled = true;
      window.clearTimeout(timerId);
      abortCtrl.abort();
      if (!completed) {
        if (lastFetchedKeyRef.current === requestKey) {
          lastFetchedKeyRef.current = null;
        }
        setIsLoading(false);
      }
    };
  }, [trimmed, biasLat, biasLng, retryCount, authToken]);

  const handleChoose = useCallback(
    (suggestion: PlaceSuggestion) => {
      userEditedRef.current = false;
      lastFetchedKeyRef.current = null;
      setOpen(false);
      setSuggestions([]);
      onChange(suggestion.name);
      onSelectPlace({
        name: suggestion.name,
        address: suggestion.address,
        coordinates: suggestion.coordinates,
      });
    },
    [onChange, onSelectPlace]
  );

  return (
    <div ref={containerRef} className="relative">
      <div className="relative">
        <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[#64736A]" />
        <input
          id={id}
          type="text"
          value={value}
          onChange={(e) => {
            userEditedRef.current = true;
            onChange(e.target.value);
            if (!open && suggestions.length > 0) setOpen(true);
          }}
          onFocus={() => {
            if (userEditedRef.current && suggestions.length > 0) setOpen(true);
          }}
          placeholder={placeholder}
          className="w-full rounded-lg border border-[#D4DAD2] bg-white py-2.5 pr-3 pl-9 text-sm text-[#17201B] placeholder:text-[#7A877F] focus:border-[#1F5A3F] focus:outline-none focus:ring-2 focus:ring-[#1F5A3F]/15"
        />
        {isLoading && (
          <span className="absolute top-1/2 right-3 -translate-y-1/2 text-[11px] text-[#64736A]">
            Searching…
          </span>
        )}
      </div>

      {error && (
        <div className="mt-1.5 flex items-center justify-between gap-2 text-xs text-[#8A5114]">
          <span>{error}</span>
          <button
            type="button"
            onClick={() => {
              userEditedRef.current = true;
              lastFetchedKeyRef.current = null;
              setError(null);
              setRetryCount((c) => c + 1);
            }}
            className="underline hover:text-[#17201B] whitespace-nowrap shrink-0"
          >
            Retry
          </button>
        </div>
      )}

      {open && suggestions.length > 0 && (
        <ul
          role="listbox"
          className="absolute z-30 mt-1 max-h-60 w-full overflow-y-auto rounded-lg border border-[#D4DAD2] bg-white py-1 shadow-lg"
        >
          {suggestions.map((suggestion) => (
            <li key={suggestion.id}>
              <button
                type="button"
                onClick={() => handleChoose(suggestion)}
                className="flex w-full items-start gap-2.5 px-3 py-2 text-left text-sm text-[#17201B] transition-colors hover:bg-[#F1F4F0]"
              >
                <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#1F5A3F]" />
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium text-[#17201B]">{suggestion.name}</p>
                  {suggestion.address && suggestion.address !== suggestion.name && (
                    <p className="truncate text-xs text-[#64736A]">{suggestion.address}</p>
                  )}
                </div>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

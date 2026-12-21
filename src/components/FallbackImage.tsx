import { useState } from 'react';
import { Mountain } from 'lucide-react';

interface FallbackImageProps {
  src?: string;
  alt: string;
  className?: string;
}

export function resolveAssetUrl(src?: string): string | undefined {
  if (!src || !src.startsWith('/src/assets/')) return src;
  if (typeof window === 'undefined') return src;
  const path = window.location.pathname;
  if (path === '/' || path === '') return src;
  const base = /\/[^/]+\.[a-zA-Z0-9]+$/.test(path)
    ? path.replace(/\/[^/]+$/, '')
    : path.replace(/\/+$/, '');
  return base === '/' ? src : `${base}${src}`;
}

export function FallbackImage({ src, alt, className = '' }: FallbackImageProps) {
  const [failed, setFailed] = useState(false);
  const resolvedSrc = resolveAssetUrl(src);

  if (!resolvedSrc || failed) {
    return (
      <div
        role="img"
        aria-label={alt}
        className={`flex flex-col items-center justify-center bg-gradient-to-br from-[#E7ECE8] via-[#DCE4DE] to-[#CFD8D2] text-[#4C5E53] ${className}`}
      >
        <Mountain className="h-8 w-8 opacity-60" strokeWidth={1.5} />
        <span className="mt-2 px-4 text-center text-xs font-medium tracking-tight opacity-75">
          {alt}
        </span>
      </div>
    );
  }

  return (
    <img
      src={resolvedSrc}
      alt={alt}
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className={className}
    />
  );
}

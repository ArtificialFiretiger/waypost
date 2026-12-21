import { useState } from 'react';
import { Mountain } from 'lucide-react';

interface FallbackImageProps {
  src?: string;
  alt: string;
  className?: string;
}

export function FallbackImage({ src, alt, className = '' }: FallbackImageProps) {
  const [failed, setFailed] = useState(false);

  if (!src || failed) {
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
      src={src}
      alt={alt}
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className={className}
    />
  );
}

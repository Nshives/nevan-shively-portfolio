"use client";

import { useEffect, useRef } from "react";

// A silent clip that plays on its own and loops, with controls. Viewers who
// prefer reduced motion get the poster and press play themselves.
export function LoopVideo({ src, poster, className, style }: { src: string; poster?: string; className?: string; style?: React.CSSProperties }) {
  const ref = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) ref.current?.play().catch(() => {});
  }, []);

  return <video ref={ref} src={src} poster={poster} muted loop controls playsInline preload="metadata" className={className} style={style} />;
}

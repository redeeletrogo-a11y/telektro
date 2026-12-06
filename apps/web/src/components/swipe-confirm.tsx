"use client";

import { useRef, useState } from "react";
import { ChevronRight } from "lucide-react";

// Gesto de deslizar para confirmar uma acao (ligar/desligar). O polegar precisa
// cruzar 85% da trilha; soltar antes disso volta ao inicio sem disparar nada.
export function SwipeConfirm({ label, onConfirm, disabled = false, tone = "start" }: { label: string; onConfirm: () => void; disabled?: boolean; tone?: "start" | "stop" }) {
  const trackRef = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<number | null>(null);
  const [fired, setFired] = useState(false);

  const maxDrag = () => {
    const track = trackRef.current;
    return track ? track.clientWidth - 52 : 0;
  };
  const onPointerDown = (event: React.PointerEvent) => {
    if (disabled || fired) return;
    (event.target as HTMLElement).setPointerCapture(event.pointerId);
    setDrag(0);
  };
  const onPointerMove = (event: React.PointerEvent) => {
    if (drag === null) return;
    const track = trackRef.current;
    if (!track) return;
    const startX = track.getBoundingClientRect().left;
    setDrag(Math.max(0, Math.min(maxDrag(), event.clientX - startX - 26)));
  };
  const onPointerUp = () => {
    if (drag === null) return;
    if (drag >= maxDrag() * 0.85) {
      setFired(true);
      onConfirm();
      setTimeout(() => { setFired(false); setDrag(null); }, 1200);
    } else setDrag(null);
  };

  return <div ref={trackRef} className={`swipe-track swipe-${tone} ${drag === null && !fired ? "swipe-idle" : ""} ${(drag ?? 0) > 12 || fired ? "swipe-active" : ""} ${disabled ? "swipe-disabled" : ""}`} style={{ "--p": drag !== null && maxDrag() > 0 ? Math.min(1, drag / maxDrag()) : fired ? 1 : 0 } as React.CSSProperties} role="button" aria-label={label} aria-disabled={disabled}
    onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}>
    <span className="swipe-thumb" style={{ transform: `translateX(${drag ?? 0}px)` }}><ChevronRight size={18}/></span>
    <span className="swipe-label" style={{ opacity: drag !== null && drag > 40 ? 0.25 : 0.8 }}>{fired ? "Enviando…" : label}</span>
  </div>;
}

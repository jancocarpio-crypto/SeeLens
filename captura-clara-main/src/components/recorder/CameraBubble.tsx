import { useEffect, useRef, useState } from "react";
import { PictureInPicture2, Minus, Plus } from "lucide-react";

export function CameraBubble({ stream }: { stream: MediaStream }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [size, setSize] = useState(180);
  const [pos, setPos] = useState({ x: 24, y: 24 });
  const drag = useRef<{ dx: number; dy: number } | null>(null);

  useEffect(() => {
    if (videoRef.current) videoRef.current.srcObject = stream;
  }, [stream]);

  const onDown = (e: React.PointerEvent) => {
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    drag.current = { dx: e.clientX, dy: e.clientY };
  };
  const onMove = (e: React.PointerEvent) => {
    if (!drag.current) return;
    const dx = e.clientX - drag.current.dx;
    const dy = e.clientY - drag.current.dy;
    drag.current = { dx: e.clientX, dy: e.clientY };
    setPos((p) => ({ x: Math.max(0, p.x - dx), y: Math.max(0, p.y - dy) }));
  };

  const openPip = async () => {
    try {
      await videoRef.current?.requestPictureInPicture();
    } catch {
      /* not supported */
    }
  };

  return (
    <div className="group fixed z-50 select-none" style={{ right: pos.x, bottom: pos.y, width: size, height: size }}>
      <video
        ref={videoRef}
        autoPlay
        muted
        playsInline
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={() => (drag.current = null)}
        className="h-full w-full cursor-grab touch-none rounded-full border-4 border-primary object-cover shadow-glow active:cursor-grabbing"
        style={{ transform: "scaleX(-1)" }}
      />
      <div className="absolute -bottom-3 left-1/2 flex -translate-x-1/2 gap-1 rounded-full border bg-popover p-1 shadow-lg">
        <button aria-label="Reducir cámara" className="rounded-full p-1 hover:bg-accent" onClick={() => setSize((s) => Math.max(100, s - 30))}><Minus className="size-3.5" /></button>
        <button aria-label="Agrandar cámara" className="rounded-full p-1 hover:bg-accent" onClick={() => setSize((s) => Math.min(360, s + 30))}><Plus className="size-3.5" /></button>
        <button aria-label="Ventana flotante" title="Abrir en ventana flotante (sobre otras apps)" className="rounded-full p-1 hover:bg-accent" onClick={openPip}><PictureInPicture2 className="size-3.5" /></button>
      </div>
    </div>
  );
}

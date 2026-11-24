import React, { useRef } from 'react';
import type {
  AspectRatioOption,
  ClipFraming,
  SubtitleFont,
  SubtitleSegment,
  SubtitleStyle,
  TextOverlayItem,
} from '../types/opuscraft';
import { SubtitleOverlay } from './SubtitleOverlay';

interface MobilePreviewFrameProps {
  videoUrl: string;
  videoRef?: React.RefObject<HTMLVideoElement | null>;
  aspectRatio: AspectRatioOption;
  framing: ClipFraming;
  subtitles?: SubtitleSegment[];
  subtitleStyle?: SubtitleStyle;
  textOverlays?: TextOverlayItem[];
  selectedOverlayId?: string | null;
  onSelectOverlay?: (id: string) => void;
  onMoveOverlay?: (id: string, xPct: number, yPct: number) => void;
  onPanFraming?: (panX: number, panY: number) => void;
  currentTime?: number;
  controls?: boolean;
  onLoadedMetadata?: () => void;
  onTimeUpdate?: () => void;
  onEnded?: () => void;
}

function getOverlayFontStack(fontFamily: SubtitleFont): string {
  if (fontFamily === 'JetBrains Mono') return '"JetBrains Mono", monospace';
  if (fontFamily === 'Liberation Serif') return 'Georgia, "Liberation Serif", serif';
  if (fontFamily === 'DejaVu Sans') return '"DejaVu Sans", sans-serif';
  return '"Plus Jakarta Sans", "Liberation Sans", sans-serif';
}

export const MobilePreviewFrame: React.FC<MobilePreviewFrameProps> = ({
  videoUrl,
  videoRef,
  aspectRatio,
  framing,
  subtitles,
  subtitleStyle,
  textOverlays,
  selectedOverlayId,
  onSelectOverlay,
  onMoveOverlay,
  onPanFraming,
  currentTime = 0,
  controls = false,
  onLoadedMetadata,
  onTimeUpdate,
  onEnded,
}) => {
  const frameRef = useRef<HTMLDivElement>(null);

  const frameClass =
    aspectRatio === '9:16'
      ? 'aspect-[9/16] w-[240px] sm:w-[268px]'
      : aspectRatio === '1:1'
      ? 'aspect-square w-[280px] sm:w-[310px]'
      : 'aspect-video w-full max-w-[440px]';

  const containerScale =
    aspectRatio === '16:9' ? 0.84 : aspectRatio === '1:1' ? 0.76 : 0.72;

  const zoom = Math.max(1, Math.min(2.5, framing.zoom || 1));
  const cropTopPct = Math.round((framing.cropTop || 0) * 100);
  const cropBottomPct = Math.round((framing.cropBottom || 0) * 100);
  const objectPosition = `${50 + (framing.panX || 0) * 50}% ${50 + (framing.panY || 0) * 50}%`;

  const activeOverlays = (textOverlays || []).filter(
    (ov) => ov.text.trim().length > 0 && currentTime >= ov.start && currentTime <= ov.end
  );

  const handleOverlayPointerDown = (
    e: React.PointerEvent<HTMLDivElement>,
    ov: TextOverlayItem
  ) => {
    e.stopPropagation();
    onSelectOverlay?.(ov.id);
    if (!onMoveOverlay || !frameRef.current) return;
    const rect = frameRef.current.getBoundingClientRect();
    if (!rect.width || !rect.height) return;

    const handleMove = (moveEv: PointerEvent) => {
      const nextX = Math.max(
        8,
        Math.min(92, ((moveEv.clientX - rect.left) / rect.width) * 100)
      );
      const nextY = Math.max(
        8,
        Math.min(92, ((moveEv.clientY - rect.top) / rect.height) * 100)
      );
      onMoveOverlay(ov.id, Math.round(nextX), Math.round(nextY));
    };

    const handleUp = () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
    };

    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
  };

  const handleCanvasPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!onPanFraming || !frameRef.current) return;
    const startClientX = e.clientX;
    const startClientY = e.clientY;
    const initialPanX = framing.panX || 0;
    const initialPanY = framing.panY || 0;
    const rect = frameRef.current.getBoundingClientRect();

    const handleMove = (moveEv: PointerEvent) => {
      const dx = (moveEv.clientX - startClientX) / Math.max(120, rect.width);
      const dy = (moveEv.clientY - startClientY) / Math.max(120, rect.height);
      const nextX = Math.max(-1, Math.min(1, Math.round((initialPanX - dx * 1.4) * 20) / 20));
      const nextY = Math.max(-1, Math.min(1, Math.round((initialPanY - dy * 1.4) * 20) / 20));
      onPanFraming(nextX, nextY);
    };

    const handleUp = () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
    };

    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
  };

  return (
    <div className="flex flex-col items-center gap-2">
      <div
        ref={frameRef}
        onPointerDown={onPanFraming ? handleCanvasPointerDown : undefined}
        className={`relative overflow-hidden rounded-[22px] border-2 border-white/15 bg-black shadow-2xl select-none ${frameClass} ${
          onPanFraming ? 'cursor-grab active:cursor-grabbing' : ''
        }`}
      >
        {/* Blurred backdrop when fitWithBlur is enabled */}
        {framing.fitWithBlur && (
          <video
            src={videoUrl}
            muted
            playsInline
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 h-full w-full scale-125 object-cover opacity-40 blur-xl"
          />
        )}

        {/* Main video viewport with proportional zoom & pan */}
        <div
          className="relative h-full w-full overflow-hidden"
          style={{
            clipPath:
              cropTopPct > 0 || cropBottomPct > 0
                ? `inset(${cropTopPct}% 0% ${cropBottomPct}% 0%)`
                : undefined,
          }}
        >
          <video
            ref={videoRef}
            src={videoUrl}
            controls={controls}
            playsInline
            preload="metadata"
            onLoadedMetadata={onLoadedMetadata}
            onTimeUpdate={onTimeUpdate}
            onEnded={onEnded}
            className={`h-full w-full transition-transform duration-150 ${
              framing.fitWithBlur ? 'object-contain' : 'object-cover'
            }`}
            style={{
              objectPosition,
              transform: `scale(${zoom})`,
              transformOrigin: objectPosition,
            }}
          />
        </div>

        {/* Interactive Text Overlays */}
        {activeOverlays.map((ov) => {
          const isSelected = selectedOverlayId === ov.id;
          const scaledFontSize = Math.max(
            12,
            Math.round(ov.fontSize * 0.52 * containerScale)
          );
          return (
            <div
              key={ov.id}
              onPointerDown={(e) => handleOverlayPointerDown(e, ov)}
              style={{
                left: `${ov.xPct}%`,
                top: `${ov.yPct}%`,
                transform: 'translate(-50%, -50%)',
                fontFamily: getOverlayFontStack(ov.fontFamily),
                fontSize: `${scaledFontSize}px`,
                color: ov.color,
                backgroundColor:
                  ov.backgroundColor && ov.backgroundColor !== 'transparent'
                    ? `${ov.backgroundColor}D9`
                    : 'transparent',
                fontWeight: ov.bold ? 800 : 500,
                textAlign: ov.alignment,
              }}
              className={`absolute z-30 max-w-[84%] break-words rounded px-2 py-1 leading-tight shadow-sm transition-shadow ${
                onMoveOverlay ? 'cursor-move' : 'pointer-events-none'
              } ${
                isSelected
                  ? 'ring-2 ring-violet-400 ring-offset-1 ring-offset-black/40'
                  : ''
              }`}
            >
              {ov.text}
            </div>
          );
        })}

        {/* Live Subtitles */}
        {subtitles && subtitleStyle && (
          <SubtitleOverlay
            segments={subtitles}
            styleConfig={subtitleStyle}
            currentTime={currentTime}
            containerScale={containerScale}
          />
        )}

        {/* Subtle mobile safe-zone guide for 9:16 */}
        {aspectRatio === '9:16' && (
          <div className="pointer-events-none absolute inset-x-3 bottom-3 top-3 rounded-xl border border-dashed border-white/15" />
        )}
      </div>
      <span className="text-[11px] font-mono text-slate-400 tabular-nums">
        Prévia {aspectRatio} · Zoom {zoom.toFixed(2)}x
        {cropTopPct > 0 || cropBottomPct > 0
          ? ` · Recorte T:${cropTopPct}% B:${cropBottomPct}%`
          : ''}
      </span>
    </div>
  );
};

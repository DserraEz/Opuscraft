import {
  Captions,
  Film,
  Music,
  Plus,
  RotateCcw,
  Scissors,
  Trash2,
  Type,
  ZoomIn,
} from 'lucide-react';
import React, { useMemo, useRef, useState } from 'react';
import {
  formatTimestampPrecise,
  type ClipAudioSettings,
  type ComputedTimelineSegment,
  type SubtitleSegment,
  type TextOverlayItem,
  type TimelineVideoSegment,
} from '../../types/opuscraft';

export type TimelineSelection =
  | { type: 'video'; id: string }
  | { type: 'subtitle'; id: string }
  | { type: 'text'; id: string }
  | { type: 'audio' }
  | null;

interface EditorTimelineProps {
  totalDuration: number;
  currentTime: number;
  segments: TimelineVideoSegment[];
  activeSegments: ComputedTimelineSegment[];
  subtitles: SubtitleSegment[];
  textOverlays: TextOverlayItem[];
  audioSettings: ClipAudioSettings;
  selection: TimelineSelection;
  onSelect: (sel: TimelineSelection) => void;
  onSeek: (timeSec: number) => void;
  onSplitAtPlayhead: () => void;
  onRemoveSelectedSegment: () => void;
  onRestoreRemovedSegments: () => void;
  onResizeVideoSegment: (segmentId: string, newDurationSec: number, edge: 'start' | 'end') => void;
  onUpdateSubtitleTiming: (id: string, start: number, end: number) => void;
  onUpdateOverlayTiming: (id: string, start: number, end: number) => void;
  onAddSubtitle: () => void;
  onAddTextOverlay: () => void;
}

export const EditorTimeline: React.FC<EditorTimelineProps> = ({
  totalDuration,
  currentTime,
  segments,
  activeSegments,
  subtitles,
  textOverlays,
  audioSettings,
  selection,
  onSelect,
  onSeek,
  onSplitAtPlayhead,
  onRemoveSelectedSegment,
  onRestoreRemovedSegments,
  onResizeVideoSegment,
  onUpdateSubtitleTiming,
  onUpdateOverlayTiming,
  onAddSubtitle,
  onAddTextOverlay,
}) => {
  const [zoom, setZoom] = useState(1);
  const [snapEnabled, setSnapEnabled] = useState(true);
  const tracksContainerRef = useRef<HTMLDivElement>(null);

  const safeDur = Math.max(1, totalDuration);
  const removedCount = useMemo(
    () => segments.filter((s) => s.removed).length,
    [segments]
  );

  const snap = (val: number): number => {
    if (!snapEnabled) return Math.round(val * 100) / 100;
    return Math.round(val * 10) / 10;
  };

  const ticks = useMemo(() => {
    const step = safeDur > 90 ? 10 : safeDur > 35 ? 5 : safeDur > 15 ? 2 : 1;
    const arr: number[] = [];
    for (let t = 0; t <= safeDur + 0.01; t += step) {
      arr.push(Math.round(t * 10) / 10);
    }
    return arr;
  }, [safeDur]);

  const timeFromClientX = (clientX: number): number => {
    const el = tracksContainerRef.current;
    if (!el) return currentTime;
    const rect = el.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
    return snap(ratio * safeDur);
  };

  const handleRulerPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    onSeek(timeFromClientX(e.clientX));
    const handleMove = (ev: PointerEvent) => {
      onSeek(timeFromClientX(ev.clientX));
    };
    const handleUp = () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
    };
    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
  };

  const startDragBlock = (
    e: React.PointerEvent,
    initialStart: number,
    initialEnd: number,
    mode: 'move' | 'left' | 'right',
    onCommit: (nextStart: number, nextEnd: number) => void
  ) => {
    e.stopPropagation();
    const el = tracksContainerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const startX = e.clientX;
    const dur = Math.max(0.25, initialEnd - initialStart);

    const handleMove = (ev: PointerEvent) => {
      const dxSec = ((ev.clientX - startX) / Math.max(100, rect.width)) * safeDur;
      if (mode === 'move') {
        const nextStart = snap(Math.max(0, Math.min(safeDur - dur, initialStart + dxSec)));
        onCommit(nextStart, Math.round((nextStart + dur) * 100) / 100);
      } else if (mode === 'left') {
        const nextStart = snap(Math.max(0, Math.min(initialEnd - 0.25, initialStart + dxSec)));
        onCommit(nextStart, initialEnd);
      } else {
        const nextEnd = snap(Math.max(initialStart + 0.25, Math.min(safeDur, initialEnd + dxSec)));
        onCommit(initialStart, nextEnd);
      }
    };

    const handleUp = () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
    };
    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
  };

  const startDragVideoEdge = (
    e: React.PointerEvent,
    seg: ComputedTimelineSegment,
    edge: 'start' | 'end'
  ) => {
    e.stopPropagation();
    const el = tracksContainerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const startX = e.clientX;
    const initialDur = seg.duration;

    const handleMove = (ev: PointerEvent) => {
      const dxSec = ((ev.clientX - startX) / Math.max(100, rect.width)) * safeDur;
      const delta = edge === 'end' ? dxSec : -dxSec;
      const nextDur = Math.max(0.5, snap(initialDur + delta));
      onResizeVideoSegment(seg.id, nextDur, edge);
    };

    const handleUp = () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
    };
    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
  };

  const playheadPct = Math.max(0, Math.min(100, (currentTime / safeDur) * 100));
  const canRemoveSegment = activeSegments.length > 1;

  return (
    <div className="rounded-xl border border-white/10 bg-[#0F1117] overflow-hidden">
      {/* Timeline Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 bg-[#141720] px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onSplitAtPlayhead}
            className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-white/5 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-violet-600/20 hover:border-violet-500/50 whitespace-nowrap cursor-pointer"
          >
            <Scissors className="h-3.5 w-3.5 text-violet-400" />
            Dividir no cursor
          </button>

          <button
            type="button"
            disabled={!canRemoveSegment}
            onClick={onRemoveSelectedSegment}
            title={
              canRemoveSegment
                ? 'Remover trecho selecionado da linha do tempo'
                : 'Divida o vídeo antes de remover um trecho'
            }
            className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-white/5 px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-rose-600/20 hover:border-rose-500/50 disabled:opacity-40 whitespace-nowrap cursor-pointer"
          >
            <Trash2 className="h-3.5 w-3.5 text-rose-400" />
            Remover trecho
          </button>

          {removedCount > 0 && (
            <button
              type="button"
              onClick={onRestoreRemovedSegments}
              className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5 text-xs font-medium text-amber-200 hover:bg-amber-500/20 whitespace-nowrap cursor-pointer"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Restaurar ({removedCount})
            </button>
          )}

          <div className="h-4 w-px bg-white/10 mx-1 hidden sm:block" />

          <button
            type="button"
            onClick={onAddTextOverlay}
            className="inline-flex items-center gap-1 rounded-lg border border-white/15 bg-white/5 px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-white/10 whitespace-nowrap cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5 text-blue-400" />
            Texto
          </button>
          <button
            type="button"
            onClick={onAddSubtitle}
            className="inline-flex items-center gap-1 rounded-lg border border-white/15 bg-white/5 px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-white/10 whitespace-nowrap cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5 text-violet-400" />
            Legenda
          </button>
        </div>

        <div className="flex items-center gap-3 text-xs text-slate-400">
          <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={snapEnabled}
              onChange={(e) => setSnapEnabled(e.target.checked)}
              className="accent-violet-500"
            />
            <span>Alinhar 0.1s</span>
          </label>
          <div className="flex items-center gap-1.5">
            <ZoomIn className="h-3.5 w-3.5 text-slate-400" />
            <input
              type="range"
              aria-label="Zoom da timeline"
              min={1}
              max={4}
              step={0.5}
              value={zoom}
              onChange={(e) => setZoom(Number(e.target.value))}
              className="w-20 accent-violet-500 cursor-pointer"
            />
            <span className="font-mono text-[11px] tabular-nums w-6">
              {zoom}x
            </span>
          </div>
        </div>
      </div>

      {/* Tracks Layout: Fixed Labels Left + Scrollable Tracks Right */}
      <div className="flex">
        {/* Track Labels Column */}
        <div className="w-28 shrink-0 border-r border-white/10 bg-[#11141D] text-[11px] font-medium text-slate-400 select-none">
          <div className="h-7 border-b border-white/10 px-3 flex items-center font-mono text-[10px] text-slate-500">
            TEMPO
          </div>
          <div className="h-12 border-b border-white/5 px-3 flex items-center gap-1.5 text-slate-200">
            <Film className="h-3.5 w-3.5 text-violet-400 shrink-0" />
            <span>Vídeo</span>
          </div>
          <div className="h-11 border-b border-white/5 px-3 flex items-center gap-1.5 text-slate-200">
            <Captions className="h-3.5 w-3.5 text-blue-400 shrink-0" />
            <span>Legendas</span>
          </div>
          <div className="h-11 border-b border-white/5 px-3 flex items-center gap-1.5 text-slate-200">
            <Music className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
            <span>Áudio</span>
          </div>
          <div className="h-11 px-3 flex items-center gap-1.5 text-slate-200">
            <Type className="h-3.5 w-3.5 text-amber-400 shrink-0" />
            <span>Textos</span>
          </div>
        </div>

        {/* Scrollable Tracks Area */}
        <div className="flex-1 overflow-x-auto bg-[#090A0F]">
          <div
            ref={tracksContainerRef}
            style={{ width: `${zoom * 100}%`, minWidth: '100%' }}
            className="relative select-none"
          >
            {/* Time Ruler */}
            <div
              onPointerDown={handleRulerPointerDown}
              className="relative h-7 border-b border-white/10 bg-[#141720]/70 cursor-ew-resize"
            >
              {ticks.map((t) => (
                <div
                  key={t}
                  style={{ left: `${(t / safeDur) * 100}%` }}
                  className="absolute top-0 bottom-0 flex flex-col justify-end border-l border-white/15 pl-1 pb-0.5 text-[10px] font-mono text-slate-400 tabular-nums pointer-events-none"
                >
                  {formatTimestampPrecise(t)}
                </div>
              ))}
            </div>

            {/* Track 1: Video Segments */}
            <div className="relative h-12 border-b border-white/5 bg-white/[0.015]">
              {activeSegments.map((seg, idx) => {
                const leftPct = (seg.timelineStart / safeDur) * 100;
                const widthPct = Math.max(1.5, (seg.duration / safeDur) * 100);
                const isSelected =
                  selection?.type === 'video' && selection.id === seg.id;
                return (
                  <div
                    key={seg.id}
                    onClick={() => {
                      onSelect({ type: 'video', id: seg.id });
                      onSeek(seg.timelineStart);
                    }}
                    style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                    className={`group absolute top-1.5 bottom-1.5 rounded-md border px-2 flex items-center justify-between overflow-hidden cursor-pointer transition-colors ${
                      isSelected
                        ? 'border-violet-400 bg-violet-600/35 text-white'
                        : 'border-violet-500/40 bg-violet-600/20 text-slate-200 hover:bg-violet-600/30'
                    }`}
                  >
                    <div
                      onPointerDown={(e) => startDragVideoEdge(e, seg, 'start')}
                      title="Ajustar entrada do trecho"
                      className="absolute left-0 top-0 bottom-0 w-1.5 cursor-ew-resize bg-violet-400/0 group-hover:bg-violet-400/70"
                    />
                    <span className="truncate font-mono text-[10px] tabular-nums pl-1">
                      T{idx + 1} · {seg.sourceStart.toFixed(1)}s–{seg.sourceEnd.toFixed(1)}s
                    </span>
                    <div
                      onPointerDown={(e) => startDragVideoEdge(e, seg, 'end')}
                      title="Ajustar saída do trecho"
                      className="absolute right-0 top-0 bottom-0 w-1.5 cursor-ew-resize bg-violet-400/0 group-hover:bg-violet-400/70"
                    />
                  </div>
                );
              })}
            </div>

            {/* Track 2: Subtitles */}
            <div className="relative h-11 border-b border-white/5 bg-white/[0.01]">
              {subtitles.map((sub) => {
                const leftPct = Math.max(0, (sub.start / safeDur) * 100);
                const widthPct = Math.max(
                  1.5,
                  ((Math.min(safeDur, sub.end) - sub.start) / safeDur) * 100
                );
                const isSelected =
                  selection?.type === 'subtitle' && selection.id === sub.id;
                return (
                  <div
                    key={sub.id}
                    onClick={() => {
                      onSelect({ type: 'subtitle', id: sub.id });
                      onSeek(sub.start);
                    }}
                    onPointerDown={(e) =>
                      startDragBlock(e, sub.start, sub.end, 'move', (ns, ne) =>
                        onUpdateSubtitleTiming(sub.id, ns, ne)
                      )
                    }
                    style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                    className={`group absolute top-1.5 bottom-1.5 rounded border px-1.5 flex items-center overflow-hidden cursor-grab active:cursor-grabbing ${
                      isSelected
                        ? 'border-blue-300 bg-blue-600/45 text-white'
                        : 'border-blue-500/40 bg-blue-600/20 text-blue-100 hover:bg-blue-600/30'
                    }`}
                  >
                    <div
                      onPointerDown={(e) =>
                        startDragBlock(e, sub.start, sub.end, 'left', (ns, ne) =>
                          onUpdateSubtitleTiming(sub.id, ns, ne)
                        )
                      }
                      className="absolute left-0 top-0 bottom-0 w-1.5 cursor-ew-resize bg-blue-300/0 group-hover:bg-blue-300/70"
                    />
                    <span className="truncate text-[10px] font-medium px-1">
                      {sub.text || '(vazio)'}
                    </span>
                    <div
                      onPointerDown={(e) =>
                        startDragBlock(e, sub.start, sub.end, 'right', (ns, ne) =>
                          onUpdateSubtitleTiming(sub.id, ns, ne)
                        )
                      }
                      className="absolute right-0 top-0 bottom-0 w-1.5 cursor-ew-resize bg-blue-300/0 group-hover:bg-blue-300/70"
                    />
                  </div>
                );
              })}
            </div>

            {/* Track 3: Audio (Original + Background Music) */}
            <div
              onClick={() => onSelect({ type: 'audio' })}
              className={`relative h-11 border-b border-white/5 cursor-pointer ${
                selection?.type === 'audio' ? 'bg-emerald-500/10' : 'bg-white/[0.015]'
              }`}
            >
              {/* Original Audio Bar */}
              <div
                style={{ left: '0%', width: '100%' }}
                className={`absolute top-1 h-4 rounded-sm border px-2 flex items-center justify-between text-[10px] font-mono tabular-nums ${
                  audioSettings.videoMuted
                    ? 'border-rose-500/40 bg-rose-500/15 text-rose-200'
                    : 'border-emerald-500/35 bg-emerald-500/15 text-emerald-200'
                }`}
              >
                <span className="truncate">
                  Áudio original {audioSettings.videoMuted ? '(Silenciado)' : `(${Math.round((audioSettings.videoVolume ?? 1) * 100)}%)`}
                </span>
              </div>

              {/* Background Music Bar */}
              {audioSettings.bgm && (
                <div
                  style={{
                    left: `${Math.min(92, ((audioSettings.bgm.startOffsetSec || 0) / safeDur) * 100)}%`,
                    width: `${Math.max(
                      8,
                      100 - Math.min(92, ((audioSettings.bgm.startOffsetSec || 0) / safeDur) * 100)
                    )}%`,
                  }}
                  className="absolute bottom-1 h-4 rounded-sm border border-violet-400/45 bg-violet-500/25 px-2 flex items-center text-[10px] font-mono text-violet-100 truncate tabular-nums"
                >
                  ♫ {audioSettings.bgm.name} ({Math.round(audioSettings.bgm.volume * 100)}%)
                </div>
              )}
            </div>

            {/* Track 4: Text Overlays */}
            <div className="relative h-11 bg-white/[0.01]">
              {textOverlays.map((ov) => {
                const leftPct = Math.max(0, (ov.start / safeDur) * 100);
                const widthPct = Math.max(
                  2,
                  ((Math.min(safeDur, ov.end) - ov.start) / safeDur) * 100
                );
                const isSelected =
                  selection?.type === 'text' && selection.id === ov.id;
                return (
                  <div
                    key={ov.id}
                    onClick={() => {
                      onSelect({ type: 'text', id: ov.id });
                      onSeek(ov.start);
                    }}
                    onPointerDown={(e) =>
                      startDragBlock(e, ov.start, ov.end, 'move', (ns, ne) =>
                        onUpdateOverlayTiming(ov.id, ns, ne)
                      )
                    }
                    style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                    className={`group absolute top-1.5 bottom-1.5 rounded border px-1.5 flex items-center overflow-hidden cursor-grab active:cursor-grabbing ${
                      isSelected
                        ? 'border-amber-300 bg-amber-500/35 text-white'
                        : 'border-amber-500/40 bg-amber-500/15 text-amber-100 hover:bg-amber-500/25'
                    }`}
                  >
                    <div
                      onPointerDown={(e) =>
                        startDragBlock(e, ov.start, ov.end, 'left', (ns, ne) =>
                          onUpdateOverlayTiming(ov.id, ns, ne)
                        )
                      }
                      className="absolute left-0 top-0 bottom-0 w-1.5 cursor-ew-resize bg-amber-300/0 group-hover:bg-amber-300/70"
                    />
                    <span className="truncate text-[10px] font-medium px-1">
                      {ov.text || 'Texto'}
                    </span>
                    <div
                      onPointerDown={(e) =>
                        startDragBlock(e, ov.start, ov.end, 'right', (ns, ne) =>
                          onUpdateOverlayTiming(ov.id, ns, ne)
                        )
                      }
                      className="absolute right-0 top-0 bottom-0 w-1.5 cursor-ew-resize bg-amber-300/0 group-hover:bg-amber-300/70"
                    />
                  </div>
                );
              })}
            </div>

            {/* Playhead Needle */}
            <div
              style={{ left: `${playheadPct}%` }}
              className="pointer-events-none absolute top-0 bottom-0 z-30 w-0.5 bg-white shadow-[0_0_8px_rgba(255,255,255,0.7)]"
            >
              <div className="-ml-1.5 h-3 w-3.5 rounded-b-sm bg-white" />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

import {
  Pause,
  Play,
  RotateCcw,
  RotateCw,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
} from 'lucide-react';
import React, { useEffect, useRef, useState } from 'react';
import {
  getClipCoverUrl,
  getClipStreamUrl,
  getJobAudioStreamUrl,
  getSourceStreamUrl,
} from '../../services/apiClient';
import {
  formatTimestampPrecise,
  mapEditedTimeToSourceTime,
  mapSourceTimeToEditedTime,
  type AspectRatioOption,
  type ClipAudioSettings,
  type ClipFraming,
  type ClipItem,
  type ComputedTimelineSegment,
  type SubtitleSegment,
  type SubtitleStyle,
  type TextOverlayItem,
} from '../../types/opuscraft';
import { MobilePreviewFrame } from '../MobilePreviewFrame';

interface EditorPreviewStageProps {
  jobId: string;
  activeClip: ClipItem;
  bannerTitle?: string;
  previewMode: 'live' | 'rendered';
  onChangePreviewMode: (mode: 'live' | 'rendered') => void;
  aspectRatio: AspectRatioOption;
  onChangeAspectRatio: (ratio: AspectRatioOption) => void;
  framing: ClipFraming;
  onPanFraming: (panX: number, panY: number) => void;
  subtitles: SubtitleSegment[];
  subtitleStyle: SubtitleStyle;
  textOverlays: TextOverlayItem[];
  selectedOverlayId: string | null;
  onSelectOverlay: (id: string) => void;
  onMoveOverlay: (id: string, xPct: number, yPct: number) => void;
  activeSegments: ComputedTimelineSegment[];
  totalDuration: number;
  audioSettings: ClipAudioSettings;
  currentTime: number;
  seekNonce: number;
  isPlaying: boolean;
  onChangeIsPlaying: (playing: boolean) => void;
  onTimeChange: (editedTime: number) => void;
  onSeek: (editedTime: number) => void;
}

export const EditorPreviewStage: React.FC<EditorPreviewStageProps> = ({
  jobId,
  activeClip,
  bannerTitle,
  previewMode,
  onChangePreviewMode,
  aspectRatio,
  onChangeAspectRatio,
  framing,
  onPanFraming,
  subtitles,
  subtitleStyle,
  textOverlays,
  selectedOverlayId,
  onSelectOverlay,
  onMoveOverlay,
  activeSegments,
  totalDuration,
  audioSettings,
  currentTime,
  seekNonce,
  isPlaying,
  onChangeIsPlaying,
  onTimeChange,
  onSeek,
}) => {
  const videoRef = useRef<HTMLVideoElement>(null);
  const bgmAudioRef = useRef<HTMLAudioElement>(null);
  const [previewVolume, setPreviewVolume] = useState(1);
  const [previewMuted, setPreviewMuted] = useState(false);

  const firstSourceStart = activeSegments[0]?.sourceStart ?? activeClip.startTime;

  // Apply master preview volume & original audio gain cleanly
  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    if (previewMode === 'rendered') {
      el.muted = previewMuted;
      el.volume = Math.max(0, Math.min(1, previewVolume));
      return;
    }
    const effectiveMuted = previewMuted || audioSettings.videoMuted;
    const gain = Math.min(1, (audioSettings.videoVolume ?? 1) * previewVolume);
    el.muted = effectiveMuted;
    el.volume = effectiveMuted ? 0 : gain;
  }, [previewMode, previewVolume, previewMuted, audioSettings.videoVolume, audioSettings.videoMuted, activeClip.id]);

  // Apply BGM playback volume
  useEffect(() => {
    const bgmEl = bgmAudioRef.current;
    if (!bgmEl) return;
    const bgm = audioSettings.bgm;
    if (!bgm || previewMode !== 'live') {
      bgmEl.pause();
      return;
    }
    bgmEl.muted = previewMuted;
    bgmEl.volume = previewMuted
      ? 0
      : Math.max(0, Math.min(1, bgm.volume * previewVolume));
    bgmEl.loop = bgm.loop !== false;
  }, [audioSettings.bgm, previewMuted, previewVolume, previewMode]);

  // Sync explicit seeks (from timeline drag, scrubber, skip buttons, or segment change)
  useEffect(() => {
    const el = videoRef.current;
    if (!el || el.readyState < 1) return;

    if (previewMode === 'live') {
      const mapped = mapEditedTimeToSourceTime(activeSegments, currentTime);
      if (mapped && Math.abs(el.currentTime - mapped.sourceTime) > 0.12) {
        el.currentTime = mapped.sourceTime;
      }
      const bgmEl = bgmAudioRef.current;
      const bgm = audioSettings.bgm;
      if (bgmEl && bgm) {
        const bgmLocal = Math.max(0, currentTime - (bgm.startOffsetSec || 0));
        if (bgmEl.readyState >= 1) {
          const targetBgmTime =
            bgm.loop && bgmEl.duration > 0 ? bgmLocal % bgmEl.duration : bgmLocal;
          if (Math.abs(bgmEl.currentTime - targetBgmTime) > 0.2) {
            bgmEl.currentTime = targetBgmTime;
          }
        }
      }
    } else {
      if (Math.abs(el.currentTime - currentTime) > 0.12) {
        el.currentTime = Math.max(0, Math.min(totalDuration, currentTime));
      }
    }
  }, [seekNonce, previewMode, activeClip.id]);

  const syncBgmPlayback = async (playState: boolean, editedTime: number) => {
    const bgmEl = bgmAudioRef.current;
    const bgm = audioSettings.bgm;
    if (!bgmEl || !bgm || previewMode !== 'live') return;
    if (!playState) {
      bgmEl.pause();
      return;
    }
    if (editedTime < (bgm.startOffsetSec || 0)) {
      bgmEl.pause();
      return;
    }
    const localTime = Math.max(0, editedTime - (bgm.startOffsetSec || 0));
    if (bgmEl.readyState >= 1 && Math.abs(bgmEl.currentTime - localTime) > 0.3) {
      bgmEl.currentTime =
        bgm.loop && bgmEl.duration > 0 ? localTime % bgmEl.duration : localTime;
    }
    if (bgmEl.paused) {
      try {
        await bgmEl.play();
      } catch {
        // browser autoplay policy fallback
      }
    }
  };

  const handleTimeUpdate = () => {
    const el = videoRef.current;
    if (!el) return;

    if (previewMode === 'rendered') {
      onTimeChange(Math.max(0, el.currentTime));
      return;
    }

    const srcTime = el.currentTime;
    // Check if source time fell into a deleted gap or passed the current segment
    const mappedEdited = mapSourceTimeToEditedTime(activeSegments, srcTime);
    if (mappedEdited === null) {
      // Jump cleanly to next active segment or stop at end
      const nextSeg = activeSegments.find((s) => s.sourceStart > srcTime - 0.03);
      if (nextSeg) {
        el.currentTime = nextSeg.sourceStart;
        onTimeChange(nextSeg.timelineStart);
        void syncBgmPlayback(!el.paused, nextSeg.timelineStart);
        return;
      }
      el.pause();
      bgmAudioRef.current?.pause();
      el.currentTime = firstSourceStart;
      onChangeIsPlaying(false);
      onTimeChange(0);
      return;
    }

    const lastSeg = activeSegments[activeSegments.length - 1];
    if (lastSeg && srcTime >= lastSeg.sourceEnd - 0.04) {
      el.pause();
      bgmAudioRef.current?.pause();
      el.currentTime = firstSourceStart;
      onChangeIsPlaying(false);
      onTimeChange(0);
      return;
    }

    // If inside an active segment right near its boundary before a cut gap, jump immediately
    const currentSeg = activeSegments.find(
      (s) => srcTime >= s.sourceStart - 0.05 && srcTime <= s.sourceEnd + 0.05
    );
    if (currentSeg && srcTime >= currentSeg.sourceEnd - 0.05) {
      const idx = activeSegments.indexOf(currentSeg);
      const nextSeg = activeSegments[idx + 1];
      if (nextSeg) {
        el.currentTime = nextSeg.sourceStart;
        onTimeChange(nextSeg.timelineStart);
        return;
      }
    }

    onTimeChange(Math.max(0, Math.min(totalDuration, mappedEdited)));
    void syncBgmPlayback(!el.paused, mappedEdited);
  };

  const togglePlay = async () => {
    const el = videoRef.current;
    if (!el) return;

    if (el.paused) {
      if (previewMode === 'live') {
        const mapped = mapEditedTimeToSourceTime(activeSegments, currentTime);
        if (mapped) {
          if (Math.abs(el.currentTime - mapped.sourceTime) > 0.2) {
            el.currentTime = mapped.sourceTime;
          }
        } else {
          el.currentTime = firstSourceStart;
        }
      }
      try {
        await el.play();
        onChangeIsPlaying(true);
        await syncBgmPlayback(true, currentTime);
      } catch {
        onChangeIsPlaying(false);
      }
    } else {
      el.pause();
      bgmAudioRef.current?.pause();
      onChangeIsPlaying(false);
    }
  };

  const renderedBoxClass =
    aspectRatio === '9:16'
      ? 'aspect-[9/16] w-[240px] sm:w-[268px]'
      : aspectRatio === '1:1'
      ? 'aspect-square w-[280px] sm:w-[310px]'
      : 'aspect-video w-full max-w-[440px]';

  const bgmUrl = audioSettings.bgm?.filename
    ? getJobAudioStreamUrl(jobId, audioSettings.bgm.filename)
    : undefined;

  return (
    <div className="flex flex-col items-center justify-between rounded-xl border border-white/10 bg-[#0F1117] p-4 space-y-4">
      {/* Top Canvas Mode & Quick Aspect Switcher */}
      <div className="flex w-full flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-3">
        <div className="inline-flex rounded-lg border border-white/10 bg-[#141720] p-0.5">
          <button
            type="button"
            onClick={() => {
              videoRef.current?.pause();
              bgmAudioRef.current?.pause();
              onChangeIsPlaying(false);
              onChangePreviewMode('live');
            }}
            className={`rounded-md px-2.5 py-1 text-xs font-medium whitespace-nowrap cursor-pointer ${
              previewMode === 'live'
                ? 'bg-violet-600 text-white'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            Prévia Tempo Real
          </button>
          <button
            type="button"
            disabled={activeClip.status !== 'ready'}
            onClick={() => {
              videoRef.current?.pause();
              bgmAudioRef.current?.pause();
              onChangeIsPlaying(false);
              onChangePreviewMode('rendered');
            }}
            className={`rounded-md px-2.5 py-1 text-xs font-medium whitespace-nowrap cursor-pointer disabled:opacity-40 ${
              previewMode === 'rendered'
                ? 'bg-blue-600 text-white'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            MP4 Exportado
          </button>
        </div>

        <div className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-[#141720] p-0.5">
          {(['9:16', '1:1', '16:9'] as const).map((ratio) => (
            <button
              key={ratio}
              type="button"
              onClick={() => onChangeAspectRatio(ratio)}
              className={`rounded-md px-2 py-1 text-[11px] font-mono font-semibold whitespace-nowrap cursor-pointer ${
                aspectRatio === ratio
                  ? 'bg-violet-600/30 text-violet-200 border border-violet-500/50'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              {ratio}
            </button>
          ))}
        </div>
      </div>

      {/* Hidden synced BGM Audio element */}
      {bgmUrl && (
        <audio
          ref={bgmAudioRef}
          src={bgmUrl}
          preload="auto"
        />
      )}

      {/* Video Stage */}
      <div className="flex w-full flex-1 items-center justify-center py-1">
        {previewMode === 'live' ? (
          <MobilePreviewFrame
            videoUrl={getSourceStreamUrl(jobId)}
            videoRef={videoRef}
            aspectRatio={aspectRatio}
            framing={framing}
            bannerTitle={bannerTitle ?? activeClip.title}
            coverImageUrl={getClipCoverUrl(
              jobId,
              activeClip.id,
              activeClip.coverUpdatedAt || activeClip.updatedAt
            )}
            subtitles={subtitles}
            subtitleStyle={subtitleStyle}
            textOverlays={textOverlays}
            selectedOverlayId={selectedOverlayId}
            onSelectOverlay={onSelectOverlay}
            onMoveOverlay={onMoveOverlay}
            onPanFraming={onPanFraming}
            currentTime={currentTime}
            onLoadedMetadata={() => {
              if (videoRef.current) {
                const mapped = mapEditedTimeToSourceTime(activeSegments, currentTime);
                videoRef.current.currentTime = mapped ? mapped.sourceTime : firstSourceStart;
              }
            }}
            onTimeUpdate={handleTimeUpdate}
            onEnded={() => {
              onChangeIsPlaying(false);
              bgmAudioRef.current?.pause();
            }}
          />
        ) : (
          <div className="flex flex-col items-center gap-2">
            <div
              className={`relative overflow-hidden rounded-[22px] border-2 border-white/15 bg-black shadow-2xl ${renderedBoxClass}`}
            >
              <video
                key={`rendered_${activeClip.id}_${activeClip.updatedAt}`}
                ref={videoRef}
                src={getClipStreamUrl(
                  jobId,
                  activeClip.id,
                  activeClip.updatedAt
                )}
                playsInline
                preload="metadata"
                onTimeUpdate={handleTimeUpdate}
                onEnded={() => onChangeIsPlaying(false)}
                className="h-full w-full object-contain"
              />
            </div>
            <span className="text-[11px] font-mono text-slate-400 tabular-nums">
              Arquivo MP4 renderizado ({activeClip.validation?.width || '—'}x
              {activeClip.validation?.height || '—'})
            </span>
          </div>
        )}
      </div>

      {/* Transport & Scrubber Bar */}
      <div className="w-full space-y-2.5 border-t border-white/10 pt-3">
        <div className="flex items-center gap-2">
          <input
            type="range"
            aria-label="Progresso da prévia do vídeo"
            min={0}
            max={Math.max(0.5, totalDuration)}
            step={0.05}
            value={Math.min(totalDuration, currentTime)}
            onChange={(e) => onSeek(Number(e.target.value))}
            className="w-full accent-violet-500 cursor-pointer"
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="font-mono text-xs text-slate-300 tabular-nums">
            <span className="text-white font-semibold">
              {formatTimestampPrecise(currentTime)}
            </span>{' '}
            <span className="text-slate-500">/</span>{' '}
            <span>{formatTimestampPrecise(totalDuration)}</span>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => onSeek(Math.max(0, currentTime - 5))}
              title="Voltar 5 segundos"
              className="rounded-lg border border-white/10 bg-[#141720] p-1.5 text-slate-300 hover:text-white cursor-pointer"
            >
              <SkipBack className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => onSeek(Math.max(0, currentTime - 1))}
              title="Voltar 1 segundo"
              className="inline-flex items-center gap-0.5 rounded-lg border border-white/10 bg-[#141720] px-2 py-1 text-[11px] font-mono text-slate-300 hover:text-white cursor-pointer"
            >
              <RotateCcw className="h-3 w-3" />
              1s
            </button>
            <button
              type="button"
              onClick={() => void togglePlay()}
              aria-label={isPlaying ? 'Pausar prévia' : 'Reproduzir prévia'}
              className="flex h-9 w-9 items-center justify-center rounded-lg bg-violet-600 text-white hover:bg-violet-500 cursor-pointer"
            >
              {isPlaying ? (
                <Pause className="h-4 w-4" />
              ) : (
                <Play className="h-4 w-4 ml-0.5" />
              )}
            </button>
            <button
              type="button"
              onClick={() => onSeek(Math.min(totalDuration, currentTime + 1))}
              title="Avançar 1 segundo"
              className="inline-flex items-center gap-0.5 rounded-lg border border-white/10 bg-[#141720] px-2 py-1 text-[11px] font-mono text-slate-300 hover:text-white cursor-pointer"
            >
              1s
              <RotateCw className="h-3 w-3" />
            </button>
            <button
              type="button"
              onClick={() => onSeek(Math.min(totalDuration, currentTime + 5))}
              title="Avançar 5 segundos"
              className="rounded-lg border border-white/10 bg-[#141720] p-1.5 text-slate-300 hover:text-white cursor-pointer"
            >
              <SkipForward className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setPreviewMuted((m) => !m)}
              aria-label={previewMuted ? 'Ativar som da prévia' : 'Silenciar prévia'}
              className="rounded-lg border border-white/10 bg-[#141720] p-1.5 text-slate-300 hover:text-white cursor-pointer"
            >
              {previewMuted || previewVolume === 0 ? (
                <VolumeX className="h-3.5 w-3.5 text-rose-400" />
              ) : (
                <Volume2 className="h-3.5 w-3.5 text-violet-400" />
              )}
            </button>
            <input
              type="range"
              aria-label="Volume do player de prévia"
              min={0}
              max={1}
              step={0.05}
              value={previewMuted ? 0 : previewVolume}
              onChange={(e) => {
                const v = Number(e.target.value);
                setPreviewMuted(v === 0);
                setPreviewVolume(v);
              }}
              className="w-20 accent-blue-500 cursor-pointer"
            />
          </div>
        </div>
      </div>
    </div>
  );
};

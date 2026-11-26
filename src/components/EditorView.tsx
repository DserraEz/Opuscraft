import {
  AlertCircle,
  ArrowLeft,
  Captions,
  CheckCircle2,
  Download,
  FileText,
  Flame,
  Loader2,
  Music,
  Redo2,
  RotateCcw,
  Save,
  Sparkles,
  Type,
  Undo2,
} from 'lucide-react';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  getClipCoverUrl,
  getClipDraft,
  getJob,
  restoreOriginalClip,
  saveClipDraft,
  triggerClipSrtDownload,
  triggerVerifiedClipDownload,
  updateAndRenderClip,
} from '../services/apiClient';
import {
  buildDefaultSegments,
  DEFAULT_AUDIO_SETTINGS,
  DEFAULT_FRAMING,
  formatBytes,
  formatDuration,
  getActiveTimelineSegments,
  mapEditedTimeToSourceTime,
  normalizeAudioSettings,
  normalizeSubtitleStyle,
  type AspectRatioOption,
  type ClipAudioSettings,
  type ClipEditorDraft,
  type ClipFraming,
  type ClipItem,
  type JobRecord,
  type SubtitleSegment,
  type SubtitleStyle,
  type TextOverlayItem,
  type TimelineVideoSegment,
} from '../types/opuscraft';
import { EditorPreviewStage } from './editor/EditorPreviewStage';
import {
  EditorPropertiesPanel,
  type InspectorTab,
} from './editor/EditorPropertiesPanel';
import {
  EditorTimeline,
  type TimelineSelection,
} from './editor/EditorTimeline';

interface EditorViewProps {
  job: JobRecord;
  selectedClipId: string | null;
  onSelectClip: (clipId: string) => void;
  onJobUpdated: (job: JobRecord) => void;
  onBackToResults?: () => void;
}

interface EditorState {
  title: string;
  description: string;
  aspectRatio: AspectRatioOption;
  framing: ClipFraming;
  subtitleStyle: SubtitleStyle;
  subtitles: SubtitleSegment[];
  segments: TimelineVideoSegment[];
  textOverlays: TextOverlayItem[];
  audioSettings: ClipAudioSettings;
}

function draftStorageKey(jobId: string, clipId: string): string {
  return `opuscraft_clip_draft_${jobId}_${clipId}`;
}

function buildStateFromClip(clip: ClipItem): EditorState {
  const source = clip.editorDraft;
  const startTime = source?.startTime ?? clip.startTime;
  const endTime = source?.endTime ?? clip.endTime;
  const rawSegs =
    source?.segments && source.segments.length > 0
      ? source.segments
      : clip.segments && clip.segments.length > 0
      ? clip.segments
      : buildDefaultSegments(startTime, endTime);

  return {
    title: source?.title ?? clip.title,
    description: source?.description ?? clip.description,
    aspectRatio: source?.aspectRatio ?? clip.aspectRatio,
    framing: { ...DEFAULT_FRAMING, ...(source?.framing ?? clip.framing) },
    subtitleStyle: normalizeSubtitleStyle(
      source?.subtitleStyle ?? clip.subtitleStyle
    ),
    subtitles: (source?.subtitles ?? clip.subtitles).map((s) => ({
      ...s,
      keywords: [...(s.keywords || [])],
    })),
    segments: rawSegs.map((s) => ({ ...s })),
    textOverlays: (source?.textOverlays ?? clip.textOverlays ?? []).map((o) => ({
      ...o,
    })),
    audioSettings: normalizeAudioSettings(
      source?.audioSettings ?? clip.audioSettings ?? DEFAULT_AUDIO_SETTINGS
    ),
  };
}

function stateToDraftPayload(state: EditorState): Partial<ClipEditorDraft> {
  const active = state.segments.filter((s) => !s.removed);
  const startTime =
    active.length > 0 ? Math.min(...active.map((s) => s.sourceStart)) : 0;
  const endTime =
    active.length > 0 ? Math.max(...active.map((s) => s.sourceEnd)) : 10;

  return {
    title: state.title,
    description: state.description,
    startTime,
    endTime,
    aspectRatio: state.aspectRatio,
    framing: state.framing,
    subtitleStyle: state.subtitleStyle,
    subtitles: state.subtitles,
    segments: state.segments,
    textOverlays: state.textOverlays,
    audioSettings: state.audioSettings,
  };
}

export const EditorView: React.FC<EditorViewProps> = ({
  job,
  selectedClipId,
  onSelectClip,
  onJobUpdated,
  onBackToResults,
}) => {
  const activeClip: ClipItem | undefined = useMemo(
    () => job.clips.find((c) => c.id === selectedClipId) || job.clips[0],
    [job.clips, selectedClipId]
  );

  const [state, setState] = useState<EditorState>(() =>
    activeClip
      ? buildStateFromClip(activeClip)
      : {
          title: '',
          description: '',
          aspectRatio: '9:16',
          framing: { ...DEFAULT_FRAMING },
          subtitleStyle: normalizeSubtitleStyle(job.config.subtitleStyle),
          subtitles: [],
          segments: [],
          textOverlays: [],
          audioSettings: { ...DEFAULT_AUDIO_SETTINGS },
        }
  );

  const [undoStack, setUndoStack] = useState<EditorState[]>([]);
  const [redoStack, setRedoStack] = useState<EditorState[]>([]);

  const [previewMode, setPreviewMode] = useState<'live' | 'rendered'>('live');
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('video');
  const [timelineSelection, setTimelineSelection] =
    useState<TimelineSelection>(null);
  const [currentTime, setCurrentTime] = useState(0);
  const [seekNonce, setSeekNonce] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);

  const [hasUnsavedEdits, setHasUnsavedEdits] = useState(false);
  const [needsExport, setNeedsExport] = useState(false);
  const [autosaveStatus, setAutosaveStatus] = useState<
    'idle' | 'saving' | 'saved' | 'error'
  >('idle');
  const [lastSavedAt, setLastSavedAt] = useState<string | null>(null);

  const [rendering, setRendering] = useState(false);
  const [renderPct, setRenderPct] = useState(0);
  const [restoring, setRestoring] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [downloadingSrt, setDownloadingSrt] = useState(false);
  const [feedback, setFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  const latestStateRef = useRef(state);
  latestStateRef.current = state;
  const loadedClipIdRef = useRef<string | null>(null);

  const maxSourceDuration = Math.max(2, job.sourceMeta.durationSec);

  const { active: activeSegments, totalDuration } = useMemo(
    () =>
      getActiveTimelineSegments(
        state.segments,
        activeClip?.startTime ?? 0,
        activeClip?.endTime ?? 10
      ),
    [state.segments, activeClip?.startTime, activeClip?.endTime]
  );

  // Load clip + check localStorage and server draft when activeClip changes
  useEffect(() => {
    if (!activeClip) return;
    let cancelled = false;
    loadedClipIdRef.current = activeClip.id;

    const baseState = buildStateFromClip(activeClip);
    let chosenState = baseState;
    let localDraftSavedAt: string | null = null;

    try {
      const rawLocal = localStorage.getItem(
        draftStorageKey(job.id, activeClip.id)
      );
      if (rawLocal) {
        const parsed = JSON.parse(rawLocal) as ClipEditorDraft;
        const serverSavedMs = activeClip.draftSavedAt
          ? new Date(activeClip.draftSavedAt).getTime()
          : 0;
        const localSavedMs = parsed.savedAt
          ? new Date(parsed.savedAt).getTime()
          : 0;
        if (localSavedMs > serverSavedMs) {
          chosenState = buildStateFromClip({
            ...activeClip,
            editorDraft: parsed,
          });
          localDraftSavedAt = parsed.savedAt;
        }
      }
    } catch {
      // ignore localStorage parse error
    }

    setState(chosenState);
    setUndoStack([]);
    setRedoStack([]);
    setCurrentTime(0);
    setSeekNonce((n) => n + 1);
    setIsPlaying(false);
    setFeedback(null);
    setHasUnsavedEdits(Boolean(localDraftSavedAt));
    setTimelineSelection(
      chosenState.segments[0]
        ? { type: 'video', id: chosenState.segments[0].id }
        : null
    );

    const draftTimeMs = (localDraftSavedAt || activeClip.draftSavedAt)
      ? new Date(localDraftSavedAt || activeClip.draftSavedAt!).getTime()
      : 0;
    const exportTimeMs = activeClip.lastExportedAt
      ? new Date(activeClip.lastExportedAt).getTime()
      : 0;
    setNeedsExport(
      Boolean(
        (localDraftSavedAt || activeClip.hasSavedDraft) &&
          draftTimeMs > exportTimeMs + 500
      )
    );
    setLastSavedAt(localDraftSavedAt || activeClip.draftSavedAt || null);
    setAutosaveStatus(
      localDraftSavedAt || activeClip.hasSavedDraft ? 'saved' : 'idle'
    );

    // Fetch authoritative server draft in case reload happened before job list refreshed
    void getClipDraft(job.id, activeClip.id)
      .then(({ draft }) => {
        if (cancelled || !draft) return;
        const serverMs = draft.savedAt ? new Date(draft.savedAt).getTime() : 0;
        const localMs = localDraftSavedAt
          ? new Date(localDraftSavedAt).getTime()
          : 0;
        if (serverMs > localMs) {
          setState(buildStateFromClip({ ...activeClip, editorDraft: draft }));
          setLastSavedAt(draft.savedAt);
          setAutosaveStatus('saved');
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [activeClip?.id, job.id]);

  // Apply an edit cleanly with undo history + immediate localStorage persistence
  const applyEdit = useCallback(
    (updater: (prev: EditorState) => EditorState, recordUndo = true) => {
      setState((prev) => {
        const next = updater(prev);
        if (recordUndo) {
          setUndoStack((u) => [...u.slice(-29), prev]);
          setRedoStack([]);
        }
        if (activeClip) {
          try {
            const payload = {
              ...stateToDraftPayload(next),
              savedAt: new Date().toISOString(),
            };
            localStorage.setItem(
              draftStorageKey(job.id, activeClip.id),
              JSON.stringify(payload)
            );
          } catch {
            // ignore quota errors
          }
        }
        return next;
      });
      setHasUnsavedEdits(true);
      setNeedsExport(true);
      setPreviewMode('live');
    },
    [activeClip, job.id]
  );

  const handleUndo = useCallback(() => {
    setUndoStack((prevUndo) => {
      if (prevUndo.length === 0) return prevUndo;
      const previous = prevUndo[prevUndo.length - 1];
      setState((current) => {
        setRedoStack((r) => [...r, current]);
        return previous;
      });
      setHasUnsavedEdits(true);
      setNeedsExport(true);
      return prevUndo.slice(0, -1);
    });
  }, []);

  const handleRedo = useCallback(() => {
    setRedoStack((prevRedo) => {
      if (prevRedo.length === 0) return prevRedo;
      const next = prevRedo[prevRedo.length - 1];
      setState((current) => {
        setUndoStack((u) => [...u, current]);
        return next;
      });
      setHasUnsavedEdits(true);
      setNeedsExport(true);
      return prevRedo.slice(0, -1);
    });
  }, []);

  // Keyboard shortcuts Ctrl+Z / Ctrl+Y
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT')
      ) {
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        handleRedo();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleUndo, handleRedo]);

  // Debounced background server autosave (~1.2s)
  useEffect(() => {
    if (!activeClip || !hasUnsavedEdits) return;
    const clipId = activeClip.id;
    const timer = setTimeout(async () => {
      setAutosaveStatus('saving');
      try {
        const { job: updatedJob, draft } = await saveClipDraft(
          job.id,
          clipId,
          stateToDraftPayload(latestStateRef.current)
        );
        if (loadedClipIdRef.current === clipId) {
          setAutosaveStatus('saved');
          setLastSavedAt(draft.savedAt);
          setHasUnsavedEdits(false);
        }
        onJobUpdated(updatedJob);
      } catch {
        if (loadedClipIdRef.current === clipId) {
          setAutosaveStatus('error');
        }
      }
    }, 1200);
    return () => clearTimeout(timer);
  }, [state, hasUnsavedEdits, activeClip?.id, job.id]);

  const handleManualSaveDraft = async () => {
    if (!activeClip) return;
    setAutosaveStatus('saving');
    setFeedback(null);
    try {
      const { job: updatedJob, draft } = await saveClipDraft(
        job.id,
        activeClip.id,
        stateToDraftPayload(state)
      );
      onJobUpdated(updatedJob);
      setAutosaveStatus('saved');
      setLastSavedAt(draft.savedAt);
      setHasUnsavedEdits(false);
      setFeedback({
        type: 'success',
        text: 'Projeto de edição salvo separadamente sem alterar o corte original.',
      });
    } catch (err) {
      setAutosaveStatus('error');
      setFeedback({
        type: 'error',
        text:
          err instanceof Error
            ? err.message
            : 'Falha ao salvar o projeto de edição.',
      });
    }
  };

  const handleSelectOtherClip = (nextClipId: string) => {
    if (!activeClip || nextClipId === activeClip.id) return;
    if (hasUnsavedEdits) {
      void saveClipDraft(
        job.id,
        activeClip.id,
        stateToDraftPayload(latestStateRef.current)
      )
        .then(({ job: updatedJob }) => onJobUpdated(updatedJob))
        .catch(() => {});
    }
    onSelectClip(nextClipId);
  };

  const handleSeek = useCallback(
    (timeSec: number) => {
      const clamped = Math.max(0, Math.min(totalDuration, timeSec));
      setCurrentTime(clamped);
      setSeekNonce((n) => n + 1);
    },
    [totalDuration]
  );

  const handleSplitAtPlayhead = () => {
    const mapped = mapEditedTimeToSourceTime(activeSegments, currentTime);
    if (!mapped) return;
    const target = mapped.segment;
    const splitPoint = Math.round(mapped.sourceTime * 100) / 100;
    if (
      splitPoint - target.sourceStart < 0.4 ||
      target.sourceEnd - splitPoint < 0.4
    ) {
      setFeedback({
        type: 'error',
        text: 'Posicione o cursor com pelo menos 0.4s de margem dentro do trecho para dividir.',
      });
      return;
    }

    const secondId = `vseg_${Date.now().toString(36).slice(-5)}`;
    applyEdit((prev) => {
      const nextSegs: TimelineVideoSegment[] = [];
      for (const s of prev.segments) {
        if (s.id === target.id) {
          nextSegs.push({
            id: s.id,
            sourceStart: s.sourceStart,
            sourceEnd: splitPoint,
            removed: false,
          });
          nextSegs.push({
            id: secondId,
            sourceStart: splitPoint,
            sourceEnd: s.sourceEnd,
            removed: false,
          });
        } else {
          nextSegs.push(s);
        }
      }
      return { ...prev, segments: nextSegs };
    });
    setTimelineSelection({ type: 'video', id: secondId });
    setFeedback(null);
  };

  const handleRemoveSegment = (segmentId?: string) => {
    const activeOnly = state.segments.filter((s) => !s.removed);
    if (activeOnly.length <= 1) {
      setFeedback({
        type: 'error',
        text: 'Divida o vídeo primeiro ou mantenha pelo menos um trecho ativo.',
      });
      return;
    }
    const targetId =
      segmentId ||
      (timelineSelection?.type === 'video' ? timelineSelection.id : null) ||
      mapEditedTimeToSourceTime(activeSegments, currentTime)?.segment.id ||
      activeOnly[0].id;

    applyEdit((prev) => ({
      ...prev,
      segments: prev.segments.map((s) =>
        s.id === targetId ? { ...s, removed: true } : s
      ),
    }));
    handleSeek(0);
  };

  const handleRestoreSegment = (segmentId: string) => {
    applyEdit((prev) => ({
      ...prev,
      segments: prev.segments.map((s) =>
        s.id === segmentId ? { ...s, removed: false } : s
      ),
    }));
  };

  const handleRestoreAllSegments = () => {
    applyEdit((prev) => ({
      ...prev,
      segments: prev.segments.map((s) => ({ ...s, removed: false })),
    }));
  };

  const handleResizeVideoSegment = (
    segmentId: string,
    newDurationSec: number,
    edge: 'start' | 'end'
  ) => {
    applyEdit((prev) => {
      const nextSegs = prev.segments.map((s) => {
        if (s.id !== segmentId) return s;
        if (edge === 'end') {
          const nextEnd = Math.max(
            s.sourceStart + 0.5,
            Math.min(maxSourceDuration, s.sourceStart + newDurationSec)
          );
          return { ...s, sourceEnd: Math.round(nextEnd * 100) / 100 };
        }
        const nextStart = Math.max(
          0,
          Math.min(s.sourceEnd - 0.5, s.sourceEnd - newDurationSec)
        );
        return { ...s, sourceStart: Math.round(nextStart * 100) / 100 };
      });
      return { ...prev, segments: nextSegs };
    }, false);
  };

  const handleAddSubtitle = () => {
    const id = `seg_${Date.now().toString(36)}`;
    const nextStart = Math.max(
      0,
      Math.min(totalDuration - 0.4, Math.round(currentTime * 10) / 10)
    );
    const nextEnd = Math.min(
      totalDuration,
      Math.round((nextStart + 2.2) * 10) / 10
    );
    applyEdit((prev) => ({
      ...prev,
      subtitles: [
        ...prev.subtitles,
        {
          id,
          start: nextStart,
          end: nextEnd,
          text: 'Nova legenda editada',
          keywords: [],
        },
      ],
    }));
    setTimelineSelection({ type: 'subtitle', id });
    setInspectorTab('subtitles');
  };

  const handleAddTextOverlay = () => {
    const id = `txt_${Date.now().toString(36)}`;
    const nextStart = Math.max(
      0,
      Math.min(totalDuration - 0.4, Math.round(currentTime * 10) / 10)
    );
    const nextEnd = Math.min(
      totalDuration,
      Math.round((nextStart + 3.0) * 10) / 10
    );
    applyEdit((prev) => ({
      ...prev,
      textOverlays: [
        ...prev.textOverlays,
        {
          id,
          text: 'Texto em destaque',
          start: nextStart,
          end: nextEnd,
          xPct: 50,
          yPct: 22,
          fontSize: 34,
          fontFamily: 'Liberation Sans',
          color: '#FFFFFF',
          backgroundColor: '#090A0F',
          bold: true,
          alignment: 'center',
        },
      ],
    }));
    setTimelineSelection({ type: 'text', id });
    setInspectorTab('texts');
  };

  const handleExportMp4 = async () => {
    if (!activeClip) return;
    setRendering(true);
    setRenderPct(5);
    setFeedback(null);

    const pollTimer = setInterval(async () => {
      try {
        const { job: fresh } = await getJob(job.id);
        const match = fresh.clips.find((c) => c.id === activeClip.id);
        if (match && typeof match.renderProgress === 'number') {
          setRenderPct(match.renderProgress);
        }
      } catch {
        // ignore transient poll error
      }
    }, 600);

    try {
      const payload = stateToDraftPayload(state);
      const { job: updatedJob, clip: renderedClip } = await updateAndRenderClip(
        job.id,
        activeClip.id,
        payload
      );
      clearInterval(pollTimer);
      setRenderPct(100);
      onJobUpdated(updatedJob);
      setHasUnsavedEdits(false);
      setNeedsExport(false);
      setAutosaveStatus('saved');
      setLastSavedAt(renderedClip.draftSavedAt || new Date().toISOString());
      setPreviewMode('rendered');
      setCurrentTime(0);
      setSeekNonce((n) => n + 1);
      setFeedback({
        type: 'success',
        text: `MP4 exportado e validado com FFprobe (${formatBytes(
          renderedClip.validation?.sizeBytes || 0
        )} · ${renderedClip.validation?.width || '—'}x${
          renderedClip.validation?.height || '—'
        }). Download liberado.`,
      });
    } catch (err) {
      clearInterval(pollTimer);
      setFeedback({
        type: 'error',
        text:
          err instanceof Error
            ? err.message
            : 'Falha ao exportar e validar o vídeo editado.',
      });
    } finally {
      clearInterval(pollTimer);
      setRendering(false);
    }
  };

  const handleRestoreOriginal = async () => {
    if (!activeClip) return;
    setRestoring(true);
    setFeedback(null);
    try {
      const { job: updatedJob, clip: restored } = await restoreOriginalClip(
        job.id,
        activeClip.id
      );
      try {
        localStorage.removeItem(draftStorageKey(job.id, activeClip.id));
      } catch {
        // ignore
      }
      onJobUpdated(updatedJob);
      const restoredState = buildStateFromClip(restored);
      setState(restoredState);
      setUndoStack([]);
      setRedoStack([]);
      setHasUnsavedEdits(false);
      setNeedsExport(false);
      setAutosaveStatus('idle');
      setLastSavedAt(null);
      setPreviewMode('live');
      setCurrentTime(0);
      setSeekNonce((n) => n + 1);
      setFeedback({
        type: 'success',
        text: 'Corte restaurado exatamente para a versão original gerada pela IA.',
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text:
          err instanceof Error
            ? err.message
            : 'Não foi possível restaurar o corte original.',
      });
    } finally {
      setRestoring(false);
    }
  };

  const handleDownloadMp4 = async () => {
    if (!activeClip) return;
    setDownloading(true);
    setFeedback(null);
    try {
      const report = await triggerVerifiedClipDownload(job.id, activeClip);
      setFeedback({
        type: 'success',
        text: `Download MP4 verificado (${formatBytes(report.sizeBytes)} · ${report.width}x${report.height}).`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text:
          err instanceof Error ? err.message : 'Erro ao baixar o vídeo MP4.',
      });
    } finally {
      setDownloading(false);
    }
  };

  const handleDownloadSrt = async () => {
    if (!activeClip) return;
    setDownloadingSrt(true);
    setFeedback(null);
    try {
      await triggerClipSrtDownload(job.id, {
        ...activeClip,
        title: state.title,
        subtitleStyle: state.subtitleStyle,
        subtitles: state.subtitles,
      });
      setFeedback({
        type: 'success',
        text: `Arquivo .SRT exportado para "${state.title}".`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text:
          err instanceof Error ? err.message : 'Erro ao baixar o arquivo SRT.',
      });
    } finally {
      setDownloadingSrt(false);
    }
  };

  if (!activeClip) {
    return (
      <div className="mx-auto max-w-[960px] px-6 py-12 text-center text-slate-400">
        Nenhum corte disponível para edição neste projeto.
      </div>
    );
  }

  const isValidatedReady =
    activeClip.status === 'ready' &&
    Boolean(activeClip.validation?.valid) &&
    !rendering &&
    !needsExport;

  const selectedVideoId =
    timelineSelection?.type === 'video' ? timelineSelection.id : null;
  const selectedSubtitleId =
    timelineSelection?.type === 'subtitle' ? timelineSelection.id : null;
  const selectedOverlayId =
    timelineSelection?.type === 'text' ? timelineSelection.id : null;

  return (
    <div className="mx-auto max-w-[1440px] space-y-4 px-4 py-5 sm:px-6">
      {/* Studio Top Bar */}
      <div className="flex flex-col justify-between gap-3 rounded-xl border border-white/10 bg-[#0F1117] px-4 py-3 xl:flex-row xl:items-center">
        <div className="flex flex-wrap items-center gap-3 min-w-0">
          {onBackToResults && (
            <button
              type="button"
              onClick={onBackToResults}
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-white/5 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-white/10 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Cortes
            </button>
          )}
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="font-mono text-xs font-semibold text-violet-400 tabular-nums shrink-0">
                Corte {String(activeClip.index).padStart(2, '0')}
              </span>
              <h1 className="truncate font-display text-base font-bold text-white sm:text-lg">
                {state.title || activeClip.title}
              </h1>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono text-slate-400 tabular-nums">
              <span>Duração editada: {totalDuration.toFixed(1)}s</span>
              <span aria-hidden="true">·</span>
              <span>{state.aspectRatio}</span>
              <span aria-hidden="true">·</span>
              <span>
                {autosaveStatus === 'saving'
                  ? 'Salvando rascunho...'
                  : autosaveStatus === 'saved' && lastSavedAt
                  ? `Salvo às ${new Date(lastSavedAt).toLocaleTimeString('pt-BR', {
                      hour: '2-digit',
                      minute: '2-digit',
                      second: '2-digit',
                    })}`
                  : autosaveStatus === 'error'
                  ? 'Rascunho salvo localmente'
                  : 'Versão original da IA'}
              </span>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <div className="inline-flex items-center rounded-lg border border-white/10 bg-[#141720] p-0.5">
            <button
              type="button"
              disabled={undoStack.length === 0}
              onClick={handleUndo}
              title="Desfazer (Ctrl+Z)"
              className="rounded-md p-1.5 text-slate-300 hover:text-white disabled:opacity-35 cursor-pointer"
            >
              <Undo2 className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              disabled={redoStack.length === 0}
              onClick={handleRedo}
              title="Refazer (Ctrl+Y)"
              className="rounded-md p-1.5 text-slate-300 hover:text-white disabled:opacity-35 cursor-pointer"
            >
              <Redo2 className="h-3.5 w-3.5" />
            </button>
          </div>

          <button
            type="button"
            disabled={autosaveStatus === 'saving'}
            onClick={() => void handleManualSaveDraft()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-white/5 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-white/10 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Save className="h-3.5 w-3.5 text-violet-400" />
            Salvar Projeto
          </button>

          <button
            type="button"
            disabled={restoring || rendering}
            onClick={() => void handleRestoreOriginal()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-white/5 px-3 py-2 text-xs font-medium text-slate-300 hover:text-white hover:bg-white/10 disabled:opacity-40 whitespace-nowrap shrink-0 cursor-pointer"
          >
            {restoring ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <RotateCcw className="h-3.5 w-3.5" />
            )}
            Restaurar Original
          </button>

          <button
            type="button"
            disabled={rendering || restoring}
            onClick={() => void handleExportMp4()}
            className="inline-flex items-center gap-2 rounded-lg bg-gradient-to-r from-violet-600 to-blue-600 px-4 py-2 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer tabular-nums"
          >
            {rendering ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Sparkles className="h-3.5 w-3.5" />
            )}
            {rendering ? `Exportando ${renderPct}%` : 'Exportar MP4'}
          </button>

          <button
            type="button"
            disabled={!isValidatedReady || downloading}
            onClick={() => void handleDownloadMp4()}
            title={
              needsExport
                ? 'Exporte o MP4 para validar as alterações antes do download'
                : 'Baixar MP4 validado'
            }
            className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-3.5 py-2 text-xs font-semibold text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-40 disabled:border-white/10 disabled:bg-white/5 disabled:text-slate-400 whitespace-nowrap shrink-0 cursor-pointer"
          >
            {downloading ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Download className="h-3.5 w-3.5" />
            )}
            Baixar MP4
          </button>

          <button
            type="button"
            disabled={state.subtitles.length === 0 || downloadingSrt}
            onClick={() => void handleDownloadSrt()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-white/5 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-white/10 disabled:opacity-40 whitespace-nowrap shrink-0 cursor-pointer"
          >
            {downloadingSrt ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <FileText className="h-3.5 w-3.5 text-blue-400" />
            )}
            SRT
          </button>
        </div>
      </div>

      {/* Feedback Banner */}
      {feedback && (
        <div
          className={`flex items-start gap-3 rounded-xl border p-3 text-xs sm:text-sm ${
            feedback.type === 'success'
              ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200'
              : 'border-rose-500/40 bg-rose-500/10 text-rose-200'
          }`}
        >
          {feedback.type === 'success' ? (
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
          ) : (
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
          )}
          <span>{feedback.text}</span>
        </div>
      )}

      {needsExport && !rendering && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/35 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-200">
          <span>
            Alterações aplicadas na prévia em tempo real. Clique em <strong>Exportar MP4</strong> para gerar e validar o arquivo final antes do download.
          </span>
          <button
            type="button"
            onClick={() => void handleExportMp4()}
            className="rounded-md bg-amber-500 px-3 py-1 text-xs font-semibold text-black hover:bg-amber-400 cursor-pointer whitespace-nowrap"
          >
            Exportar e Validar Agora
          </button>
        </div>
      )}

      {/* 3-Column Studio Workspace */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        {/* Left Panel: Clips Switcher + Quick Add Elements + AI Reference */}
        <aside className="space-y-4 lg:col-span-3">
          <div className="rounded-xl border border-white/10 bg-[#0F1117] p-3.5 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                Cortes do Projeto ({job.clips.length})
              </h2>
            </div>
            <div className="space-y-1.5 max-h-56 overflow-y-auto pr-0.5">
              {job.clips.map((c) => {
                const isActive = c.id === activeClip.id;
                return (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => handleSelectOtherClip(c.id)}
                    className={`w-full rounded-lg border px-3 py-2 text-left transition-colors cursor-pointer ${
                      isActive
                        ? 'border-violet-500 bg-violet-600/20 text-white'
                        : 'border-white/10 bg-[#141720] text-slate-300 hover:border-white/25 hover:text-white'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-xs font-semibold">
                        {String(c.index).padStart(2, '0')}. {c.title}
                      </span>
                      {(c.hasSavedDraft || c.lastExportedAt) && (
                        <span className="font-mono text-[10px] text-violet-300 shrink-0">
                          Editado
                        </span>
                      )}
                    </div>
                    <div className="mt-0.5 flex items-center gap-2 font-mono text-[10px] text-slate-400 tabular-nums">
                      <span>{formatDuration(c.durationSec)}</span>
                      <span>·</span>
                      <span>{c.aspectRatio}</span>
                      {c.viralAnalysis && (
                        <>
                          <span>·</span>
                          <span className="text-emerald-400">
                            {c.viralAnalysis.score}%
                          </span>
                        </>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Quick Elements Toolbox */}
          <div className="rounded-xl border border-white/10 bg-[#0F1117] p-3.5 space-y-2.5">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
              Elementos Rápidos
            </h2>
            <div className="grid grid-cols-1 gap-2">
              <button
                type="button"
                onClick={handleAddTextOverlay}
                className="flex items-center gap-2 rounded-lg border border-white/10 bg-[#141720] px-3 py-2 text-xs font-medium text-slate-200 hover:border-amber-500/40 hover:text-white cursor-pointer"
              >
                <Type className="h-3.5 w-3.5 text-amber-400" />
                Adicionar Texto na Tela
              </button>
              <button
                type="button"
                onClick={handleAddSubtitle}
                className="flex items-center gap-2 rounded-lg border border-white/10 bg-[#141720] px-3 py-2 text-xs font-medium text-slate-200 hover:border-blue-500/40 hover:text-white cursor-pointer"
              >
                <Captions className="h-3.5 w-3.5 text-blue-400" />
                Adicionar Bloco de Legenda
              </button>
              <button
                type="button"
                onClick={() => setInspectorTab('audio')}
                className="flex items-center gap-2 rounded-lg border border-white/10 bg-[#141720] px-3 py-2 text-xs font-medium text-slate-200 hover:border-emerald-500/40 hover:text-white cursor-pointer"
              >
                <Music className="h-3.5 w-3.5 text-emerald-400" />
                Música de Fundo & Volume
              </button>
            </div>
          </div>

          {/* Preserved AI Analysis Reference */}
          <div className="rounded-xl border border-white/10 bg-[#0F1117] p-3.5 space-y-2.5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-200">
                <Flame className="h-3.5 w-3.5 text-violet-400" />
                <span>Análise da IA (Original)</span>
              </div>
              {activeClip.viralAnalysis && (
                <span className="font-mono text-xs font-bold text-emerald-400 tabular-nums">
                  {activeClip.viralAnalysis.score}%
                </span>
              )}
            </div>
            <p className="text-xs leading-relaxed text-slate-400">
              {activeClip.justification}
            </p>
            {activeClip.transcript && (
              <details className="rounded-lg border border-white/10 bg-[#141720] p-2.5 text-xs">
                <summary className="cursor-pointer font-medium text-slate-300">
                  Transcrição original
                </summary>
                <p className="mt-2 max-h-32 overflow-y-auto leading-relaxed text-slate-400">
                  {activeClip.transcript}
                </p>
              </details>
            )}
          </div>
        </aside>

        {/* Center Stage: Preview Player */}
        <section className="lg:col-span-5 flex flex-col">
          <EditorPreviewStage
            jobId={job.id}
            activeClip={activeClip}
            bannerTitle={job.fixedTitle || state.title}
            previewMode={previewMode}
            onChangePreviewMode={setPreviewMode}
            aspectRatio={state.aspectRatio}
            onChangeAspectRatio={(ratio) =>
              applyEdit((prev) => ({ ...prev, aspectRatio: ratio }))
            }
            framing={state.framing}
            onPanFraming={(panX, panY) =>
              applyEdit(
                (prev) => ({
                  ...prev,
                  framing: { ...prev.framing, mode: 'custom', panX, panY },
                }),
                false
              )
            }
            subtitles={state.subtitles}
            subtitleStyle={state.subtitleStyle}
            textOverlays={state.textOverlays}
            selectedOverlayId={selectedOverlayId}
            onSelectOverlay={(id) => {
              setTimelineSelection({ type: 'text', id });
              setInspectorTab('texts');
            }}
            onMoveOverlay={(id, xPct, yPct) =>
              applyEdit(
                (prev) => ({
                  ...prev,
                  textOverlays: prev.textOverlays.map((o) =>
                    o.id === id ? { ...o, xPct, yPct } : o
                  ),
                }),
                false
              )
            }
            activeSegments={activeSegments}
            totalDuration={totalDuration}
            audioSettings={state.audioSettings}
            currentTime={currentTime}
            seekNonce={seekNonce}
            isPlaying={isPlaying}
            onChangeIsPlaying={setIsPlaying}
            onTimeChange={setCurrentTime}
            onSeek={handleSeek}
          />
        </section>

        {/* Right Panel: Properties Inspector */}
        <aside className="lg:col-span-4">
          <EditorPropertiesPanel
            jobId={job.id}
            clipId={activeClip.id}
            coverImageUrl={getClipCoverUrl(
              job.id,
              activeClip.id,
              activeClip.coverUpdatedAt || activeClip.updatedAt
            )}
            currentSourceTimeSec={
              mapEditedTimeToSourceTime(activeSegments, currentTime)?.sourceTime ??
              activeClip.startTime
            }
            onCoverUpdated={(updatedJob) => {
              onJobUpdated(updatedJob);
              setNeedsExport(true);
              setPreviewMode('live');
            }}
            activeTab={inspectorTab}
            onChangeTab={setInspectorTab}
            fixedBannerTitle={job.fixedTitle}
            title={state.title}
            onChangeTitle={(v) => applyEdit((prev) => ({ ...prev, title: v }))}
            description={state.description}
            onChangeDescription={(v) =>
              applyEdit((prev) => ({ ...prev, description: v }))
            }
            aspectRatio={state.aspectRatio}
            onChangeAspectRatio={(ratio) =>
              applyEdit((prev) => ({ ...prev, aspectRatio: ratio }))
            }
            framing={state.framing}
            onChangeFraming={(f) => applyEdit((prev) => ({ ...prev, framing: f }))}
            segments={state.segments}
            selectedSegmentId={selectedVideoId}
            onSelectSegment={(id) =>
              setTimelineSelection({ type: 'video', id })
            }
            onUpdateSegmentRange={(id, sourceStart, sourceEnd) =>
              applyEdit((prev) => ({
                ...prev,
                segments: prev.segments.map((s) =>
                  s.id === id
                    ? {
                        ...s,
                        sourceStart: Math.max(
                          0,
                          Math.min(sourceEnd - 0.3, sourceStart)
                        ),
                        sourceEnd: Math.max(
                          sourceStart + 0.3,
                          Math.min(maxSourceDuration, sourceEnd)
                        ),
                      }
                    : s
                ),
              }))
            }
            onSplitAtPlayhead={handleSplitAtPlayhead}
            onRemoveSegment={handleRemoveSegment}
            onRestoreSegment={handleRestoreSegment}
            maxSourceDuration={maxSourceDuration}
            clipDuration={totalDuration}
            subtitleStyle={state.subtitleStyle}
            onChangeSubtitleStyle={(s) =>
              applyEdit((prev) => ({ ...prev, subtitleStyle: s }))
            }
            subtitles={state.subtitles}
            selectedSubtitleId={selectedSubtitleId}
            onSelectSubtitle={(id) =>
              setTimelineSelection({ type: 'subtitle', id })
            }
            onSeek={handleSeek}
            onAddSubtitle={handleAddSubtitle}
            onUpdateSubtitle={(id, patch) =>
              applyEdit((prev) => ({
                ...prev,
                subtitles: prev.subtitles.map((s) =>
                  s.id === id ? { ...s, ...patch } : s
                ),
              }))
            }
            onRemoveSubtitle={(id) =>
              applyEdit((prev) => ({
                ...prev,
                subtitles: prev.subtitles.filter((s) => s.id !== id),
              }))
            }
            textOverlays={state.textOverlays}
            selectedOverlayId={selectedOverlayId}
            onSelectOverlay={(id) =>
              setTimelineSelection({ type: 'text', id })
            }
            onAddTextOverlay={handleAddTextOverlay}
            onDuplicateOverlay={(id) => {
              const found = state.textOverlays.find((o) => o.id === id);
              if (!found) return;
              const copyId = `txt_${Date.now().toString(36)}`;
              applyEdit((prev) => ({
                ...prev,
                textOverlays: [
                  ...prev.textOverlays,
                  {
                    ...found,
                    id: copyId,
                    yPct: Math.min(88, found.yPct + 10),
                  },
                ],
              }));
              setTimelineSelection({ type: 'text', id: copyId });
            }}
            onUpdateOverlay={(id, patch) =>
              applyEdit((prev) => ({
                ...prev,
                textOverlays: prev.textOverlays.map((o) =>
                  o.id === id ? { ...o, ...patch } : o
                ),
              }))
            }
            onRemoveOverlay={(id) =>
              applyEdit((prev) => ({
                ...prev,
                textOverlays: prev.textOverlays.filter((o) => o.id !== id),
              }))
            }
            audioSettings={state.audioSettings}
            onChangeAudioSettings={(audio) =>
              applyEdit((prev) => ({ ...prev, audioSettings: audio }))
            }
            onNotifyError={(msg) => setFeedback({ type: 'error', text: msg })}
          />
        </aside>
      </div>

      {/* Bottom Zone: Multi-track Interactive Timeline */}
      <EditorTimeline
        totalDuration={totalDuration}
        currentTime={currentTime}
        segments={state.segments}
        activeSegments={activeSegments}
        subtitles={state.subtitles}
        textOverlays={state.textOverlays}
        audioSettings={state.audioSettings}
        selection={timelineSelection}
        onSelect={(sel) => {
          setTimelineSelection(sel);
          if (sel?.type === 'video') setInspectorTab('video');
          else if (sel?.type === 'subtitle') setInspectorTab('subtitles');
          else if (sel?.type === 'text') setInspectorTab('texts');
          else if (sel?.type === 'audio') setInspectorTab('audio');
        }}
        onSeek={handleSeek}
        onSplitAtPlayhead={handleSplitAtPlayhead}
        onRemoveSelectedSegment={() => handleRemoveSegment()}
        onRestoreRemovedSegments={handleRestoreAllSegments}
        onResizeVideoSegment={handleResizeVideoSegment}
        onUpdateSubtitleTiming={(id, start, end) =>
          applyEdit(
            (prev) => ({
              ...prev,
              subtitles: prev.subtitles.map((s) =>
                s.id === id ? { ...s, start, end } : s
              ),
            }),
            false
          )
        }
        onUpdateOverlayTiming={(id, start, end) =>
          applyEdit(
            (prev) => ({
              ...prev,
              textOverlays: prev.textOverlays.map((o) =>
                o.id === id ? { ...o, start, end } : o
              ),
            }),
            false
          )
        }
        onAddSubtitle={handleAddSubtitle}
        onAddTextOverlay={handleAddTextOverlay}
      />
    </div>
  );
};

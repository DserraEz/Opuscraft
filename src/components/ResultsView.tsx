import {
  AlertCircle,
  Archive,
  ArrowUpDown,
  CheckCircle2,
  CheckSquare,
  Download,
  FileText,
  Filter,
  Flame,
  Image as ImageIcon,
  Info,
  Loader2,
  Pencil,
  RotateCcw,
  Scissors,
  Square,
} from 'lucide-react';
import React, { useMemo, useRef, useState } from 'react';
import {
  getClipStreamUrl,
  getJobThumbnailUrl,
  retryClipRender,
  triggerClipSrtDownload,
  triggerVerifiedClipDownload,
  triggerVerifiedZipDownload,
  updateJobVisualIdentity,
} from '../services/apiClient';
import {
  formatBytes,
  formatDuration,
  type AppView,
  type ClipItem,
  type JobRecord,
} from '../types/opuscraft';

interface ResultsViewProps {
  job: JobRecord;
  onEditClip: (clipId: string) => void;
  onJobUpdated: (job: JobRecord) => void;
  onNavigate: (view: AppView) => void;
}

type SortOption =
  | 'score_desc'
  | 'score_asc'
  | 'chrono'
  | 'duration_desc'
  | 'duration_asc';

type FilterOption = 'all' | 'high' | 'ready' | 'error';

export const ResultsView: React.FC<ResultsViewProps> = ({
  job,
  onEditClip,
  onJobUpdated,
  onNavigate,
}) => {
  const [sortBy, setSortBy] = useState<SortOption>('score_desc');
  const [filterBy, setFilterBy] = useState<FilterOption>('all');
  const [selectedIds, setSelectedIds] = useState<string[]>(() =>
    job.clips.filter((c) => c.status === 'ready').map((c) => c.id)
  );
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [downloadingZipMode, setDownloadingZipMode] = useState<
    'all' | 'selected' | null
  >(null);
  const [editingIdentity, setEditingIdentity] = useState(false);
  const [draftFixedTitle, setDraftFixedTitle] = useState(
    job.fixedTitle ||
      job.config.fixedTitle ||
      job.sourceMeta.originalName.replace(/\.[^.]+$/, '')
  );
  const [draftThumbFile, setDraftThumbFile] = useState<File | null>(null);
  const [draftThumbPreview, setDraftThumbPreview] = useState<string | null>(null);
  const [savingIdentity, setSavingIdentity] = useState(false);
  const identityFileInputRef = useRef<HTMLInputElement>(null);
  const [statusMessage, setStatusMessage] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  const readyClips = useMemo(
    () => job.clips.filter((c) => c.status === 'ready'),
    [job.clips]
  );

  const displayedClips = useMemo(() => {
    const filtered = job.clips.filter((clip) => {
      const score = clip.viralAnalysis?.score ?? 50;
      if (filterBy === 'high') return score >= 75;
      if (filterBy === 'ready') return clip.status === 'ready';
      if (filterBy === 'error') return clip.status === 'error';
      return true;
    });

    return [...filtered].sort((a, b) => {
      const scoreA = a.viralAnalysis?.score ?? 0;
      const scoreB = b.viralAnalysis?.score ?? 0;
      switch (sortBy) {
        case 'score_desc':
          return scoreB - scoreA || a.index - b.index;
        case 'score_asc':
          return scoreA - scoreB || a.index - b.index;
        case 'chrono':
          return a.startTime - b.startTime || a.index - b.index;
        case 'duration_desc':
          return b.durationSec - a.durationSec;
        case 'duration_asc':
          return a.durationSec - b.durationSec;
        default:
          return a.index - b.index;
      }
    });
  }, [job.clips, sortBy, filterBy]);

  const selectedReadyIds = useMemo(() => {
    const readySet = new Set(readyClips.map((c) => c.id));
    return selectedIds.filter((id) => readySet.has(id));
  }, [selectedIds, readyClips]);

  const toggleSelectClip = (clipId: string) => {
    setSelectedIds((prev) =>
      prev.includes(clipId)
        ? prev.filter((id) => id !== clipId)
        : [...prev, clipId]
    );
  };

  const selectAllReady = () => {
    setSelectedIds(readyClips.map((c) => c.id));
  };

  const clearSelection = () => {
    setSelectedIds([]);
  };

  const handleDownloadSingle = async (clip: ClipItem) => {
    setDownloadingId(clip.id);
    setStatusMessage(null);
    try {
      const report = await triggerVerifiedClipDownload(job.id, clip);
      setStatusMessage({
        type: 'success',
        text: `Download verificado iniciado: "${clip.title}" (${formatBytes(report.sizeBytes)} · MP4 válido).`,
      });
    } catch (err) {
      setStatusMessage({
        type: 'error',
        text:
          err instanceof Error
            ? err.message
            : 'Falha ao iniciar o download do corte.',
      });
    } finally {
      setDownloadingId(null);
    }
  };

  const handleDownloadSrt = async (clip: ClipItem) => {
    setStatusMessage(null);
    try {
      await triggerClipSrtDownload(job.id, clip);
      setStatusMessage({
        type: 'success',
        text: `Legenda SRT baixada para "${clip.title}".`,
      });
    } catch (err) {
      setStatusMessage({
        type: 'error',
        text:
          err instanceof Error
            ? err.message
            : 'Falha ao baixar arquivo SRT.',
      });
    }
  };

  const handleRetryClip = async (clip: ClipItem) => {
    setRetryingId(clip.id);
    setStatusMessage(null);
    try {
      const { job: updated } = await retryClipRender(job.id, clip.id);
      onJobUpdated(updated);
      setSelectedIds((prev) =>
        prev.includes(clip.id) ? prev : [...prev, clip.id]
      );
      setStatusMessage({
        type: 'success',
        text: `Corte "${clip.title}" reprocessado e validado com sucesso.`,
      });
    } catch (err) {
      setStatusMessage({
        type: 'error',
        text:
          err instanceof Error
            ? err.message
            : 'Falha ao reprocessar o corte.',
      });
    } finally {
      setRetryingId(null);
    }
  };

  const handleDownloadZip = async (mode: 'all' | 'selected') => {
    const ids = mode === 'selected' ? selectedReadyIds : undefined;
    if (mode === 'selected' && (!ids || ids.length === 0)) {
      setStatusMessage({
        type: 'error',
        text: 'Selecione pelo menos um corte pronto para exportar em ZIP.',
      });
      return;
    }
    setDownloadingZipMode(mode);
    setStatusMessage(null);
    try {
      await triggerVerifiedZipDownload(job.id, ids);
      const count = ids ? ids.length : readyClips.length;
      setStatusMessage({
        type: 'success',
        text: `Pacote ZIP com ${count} corte(s) validado(s) pronto para download.`,
      });
    } catch (err) {
      setStatusMessage({
        type: 'error',
        text:
          err instanceof Error
            ? err.message
            : 'Falha ao exportar pacote ZIP.',
      });
    } finally {
      setDownloadingZipMode(null);
    }
  };

  const handleApplyFixedIdentity = async () => {
    setSavingIdentity(true);
    setStatusMessage(null);
    try {
      const { job: updated } = await updateJobVisualIdentity(job.id, {
        fixedTitle: draftFixedTitle.trim() || undefined,
        thumbnailFile: draftThumbFile || undefined,
        rerenderClips: true,
      });
      onJobUpdated(updated);
      setEditingIdentity(false);
      setDraftThumbFile(null);
      if (draftThumbPreview) {
        URL.revokeObjectURL(draftThumbPreview);
        setDraftThumbPreview(null);
      }
      setStatusMessage({
        type: 'success',
        text: 'Identidade visual fixa atualizada e reaplicada em todos os cortes 9:16.',
      });
    } catch (err) {
      setStatusMessage({
        type: 'error',
        text:
          err instanceof Error
            ? err.message
            : 'Falha ao reaplicar identidade visual nos cortes.',
      });
    } finally {
      setSavingIdentity(false);
    }
  };

  const viralDisclaimer =
    job.clips[0]?.viralAnalysis?.disclaimer ||
    'Estimativa editorial de potencial de engajamento baseada em critérios de conteúdo (gancho, clareza, retenção e conclusão). Não representa garantia de visualizações nem previsão real de algoritmos.';

  return (
    <div className="mx-auto max-w-[1320px] space-y-6 px-6 py-8">
      {/* Header */}
      <div className="flex flex-col justify-between gap-4 border-b border-white/10 pb-6 lg:flex-row lg:items-center">
        <div className="space-y-1">
          <h1 className="font-display text-2xl font-bold text-white sm:text-3xl">
            Cortes Gerados ({job.clips.length})
          </h1>
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400 tabular-nums">
            <span className="font-medium text-slate-200">
              {job.sourceMeta.originalName}
            </span>
            <span aria-hidden="true">·</span>
            <span>Duração original {formatDuration(job.sourceMeta.durationSec)}</span>
            <span aria-hidden="true">·</span>
            <span>Formato {job.config.aspectRatio}</span>
            <span aria-hidden="true">·</span>
            <span>
              {job.config.selectionMode === 'sequential'
                ? 'Divisão sequencial'
                : 'Seleção inteligente'}
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => onNavigate('export')}
            className="rounded-lg border border-white/15 bg-white/5 px-4 py-2.5 text-sm font-medium text-slate-200 hover:bg-white/10 whitespace-nowrap cursor-pointer"
          >
            Central de Exportação
          </button>
          <button
            type="button"
            disabled={downloadingZipMode !== null || selectedReadyIds.length === 0}
            onClick={() => void handleDownloadZip('selected')}
            className="inline-flex items-center gap-2 rounded-lg border border-violet-500/40 bg-violet-600/20 px-4 py-2.5 text-sm font-semibold text-violet-100 hover:bg-violet-600/30 disabled:opacity-40 whitespace-nowrap cursor-pointer"
          >
            {downloadingZipMode === 'selected' ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Archive className="h-4 w-4" />
            )}
            Exportar Selecionados ({selectedReadyIds.length})
          </button>
          <button
            type="button"
            disabled={downloadingZipMode !== null || readyClips.length === 0}
            onClick={() => void handleDownloadZip('all')}
            className="inline-flex items-center gap-2 rounded-lg bg-gradient-to-r from-violet-600 to-blue-600 px-5 py-2.5 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-40 whitespace-nowrap cursor-pointer"
          >
            {downloadingZipMode === 'all' ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Archive className="h-4 w-4" />
            )}
            Baixar Todos (ZIP)
          </button>
        </div>
      </div>

      {/* Shared Original Video Visual Identity Bar for 9:16 */}
      {(job.config.aspectRatio === '9:16' || job.fixedTitle) && (
        <div className="rounded-xl border border-white/10 bg-[#0F1117] p-4 space-y-3">
          <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
            <div className="flex items-center gap-3 min-w-0">
              <div className="h-12 w-16 shrink-0 overflow-hidden rounded-lg border border-white/15 bg-black">
                <img
                  key={`job_thumb_${job.fixedThumbnailUpdatedAt || 0}`}
                  src={
                    draftThumbPreview ||
                    getJobThumbnailUrl(job.id, job.fixedThumbnailUpdatedAt)
                  }
                  alt="Thumbnail fixa do vídeo original"
                  className="h-full w-full object-cover"
                />
              </div>
              <div className="min-w-0">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-violet-300">
                  Identidade Visual Fixa (Todos os Cortes)
                </div>
                <div className="truncate text-sm font-bold uppercase text-amber-300">
                  {job.fixedTitle ||
                    job.config.fixedTitle ||
                    job.sourceMeta.originalName.replace(/\.[^.]+$/, '')}
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setEditingIdentity((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-white/5 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-white/10 whitespace-nowrap cursor-pointer shrink-0"
            >
              <Pencil className="h-3.5 w-3.5 text-violet-400" />
              {editingIdentity ? 'Cancelar' : 'Alterar Título / Thumbnail'}
            </button>
          </div>

          {editingIdentity && (
            <div className="flex flex-col gap-3 border-t border-white/10 pt-3 sm:flex-row sm:items-end">
              <div className="flex-1 space-y-1">
                <label className="block text-[11px] font-medium text-slate-300">
                  Novo título fixo na faixa vermelha
                </label>
                <input
                  type="text"
                  maxLength={100}
                  value={draftFixedTitle}
                  onChange={(e) => setDraftFixedTitle(e.target.value)}
                  className="w-full rounded-lg border border-white/15 bg-[#141720] px-3 py-2 text-xs text-white focus:border-violet-500 focus:outline-none"
                />
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <input
                  ref={identityFileInputRef}
                  type="file"
                  accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) {
                      if (draftThumbPreview) URL.revokeObjectURL(draftThumbPreview);
                      setDraftThumbFile(f);
                      setDraftThumbPreview(URL.createObjectURL(f));
                    }
                    e.target.value = '';
                  }}
                />
                <button
                  type="button"
                  disabled={savingIdentity}
                  onClick={() => identityFileInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-[#141720] px-3 py-2 text-xs font-medium text-slate-200 hover:bg-white/10 cursor-pointer"
                >
                  <ImageIcon className="h-3.5 w-3.5 text-blue-400" />
                  {draftThumbFile ? 'Imagem selecionada' : 'Trocar Thumbnail'}
                </button>

                <button
                  type="button"
                  disabled={savingIdentity}
                  onClick={() => void handleApplyFixedIdentity()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-violet-600 px-4 py-2 text-xs font-semibold text-white hover:bg-violet-500 disabled:opacity-50 cursor-pointer"
                >
                  {savingIdentity && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  {savingIdentity
                    ? 'Aplicando em todos os cortes...'
                    : 'Aplicar em Todos os Cortes'}
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Warning if fewer distinct moments were available */}
      {job.warningMessage && (
        <div className="flex items-start gap-3 rounded-xl border border-amber-500/35 bg-amber-500/10 p-4 text-xs text-amber-200">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
          <span>{job.warningMessage}</span>
        </div>
      )}

      {/* Editorial Viral Potential Disclaimer */}
      <div className="flex items-start gap-2.5 rounded-xl border border-white/10 bg-[#0F1117] px-4 py-3 text-xs text-slate-400">
        <Flame className="mt-0.5 h-4 w-4 shrink-0 text-violet-400" />
        <span>
          <strong className="text-slate-200">Potencial de Viralização:</strong>{' '}
          {viralDisclaimer}
        </span>
      </div>

      {/* Sort, Filter & Multi-select Toolbar */}
      <div className="flex flex-col justify-between gap-3 rounded-xl border border-white/10 bg-[#0F1117] p-4 sm:flex-row sm:items-center">
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2 text-xs text-slate-300">
            <ArrowUpDown className="h-3.5 w-3.5 text-slate-400" />
            <span>Ordenar:</span>
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as SortOption)}
              className="rounded-lg border border-white/15 bg-[#141720] px-2.5 py-1.5 text-xs text-white focus:border-violet-500 focus:outline-none"
            >
              <option value="score_desc">Maior potencial de viralização</option>
              <option value="score_asc">Menor potencial de viralização</option>
              <option value="chrono">Ordem cronológica no vídeo</option>
              <option value="duration_desc">Maior duração</option>
              <option value="duration_asc">Menor duração</option>
            </select>
          </label>

          <label className="flex items-center gap-2 text-xs text-slate-300">
            <Filter className="h-3.5 w-3.5 text-slate-400" />
            <span>Filtrar:</span>
            <select
              value={filterBy}
              onChange={(e) => setFilterBy(e.target.value as FilterOption)}
              className="rounded-lg border border-white/15 bg-[#141720] px-2.5 py-1.5 text-xs text-white focus:border-violet-500 focus:outline-none"
            >
              <option value="all">Todos ({job.clips.length})</option>
              <option value="high">
                Potencial Alto 75%+ (
                {job.clips.filter((c) => (c.viralAnalysis?.score ?? 0) >= 75).length})
              </option>
              <option value="ready">Prontos ({readyClips.length})</option>
              <option value="error">
                Com erro ({job.clips.filter((c) => c.status === 'error').length})
              </option>
            </select>
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <button
            type="button"
            onClick={selectAllReady}
            className="rounded-lg border border-white/10 bg-[#141720] px-3 py-1.5 text-slate-200 hover:bg-white/10 cursor-pointer"
          >
            Selecionar prontos ({readyClips.length})
          </button>
          <button
            type="button"
            onClick={clearSelection}
            className="rounded-lg border border-white/10 bg-[#141720] px-3 py-1.5 text-slate-400 hover:text-white cursor-pointer"
          >
            Limpar seleção
          </button>
        </div>
      </div>

      {statusMessage && (
        <div
          className={`flex items-start gap-3 rounded-xl border p-4 text-sm ${
            statusMessage.type === 'success'
              ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200'
              : 'border-rose-500/40 bg-rose-500/10 text-rose-200'
          }`}
        >
          {statusMessage.type === 'success' ? (
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
          ) : (
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
          )}
          <span>{statusMessage.text}</span>
        </div>
      )}

      {/* Clips Grid */}
      {displayedClips.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-white/15 bg-[#0F1117] p-10 text-center text-sm text-slate-400">
          Nenhum corte corresponde ao filtro selecionado.
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          {displayedClips.map((clip) => {
            const aspectBoxClass =
              clip.aspectRatio === '9:16'
                ? 'aspect-[9/16] max-h-[380px] mx-auto'
                : clip.aspectRatio === '1:1'
                ? 'aspect-square max-h-[340px] mx-auto'
                : 'aspect-video w-full';

            const score = clip.viralAnalysis?.score ?? 65;
            const reasons = clip.viralAnalysis?.reasons || [];
            const suggestions = clip.viralAnalysis?.suggestions || [];
            const isSelected = selectedIds.includes(clip.id);

            const scoreColor =
              score >= 75
                ? 'text-emerald-400'
                : score >= 55
                ? 'text-violet-300'
                : 'text-amber-300';
            const scoreBarColor =
              score >= 75
                ? 'bg-emerald-500'
                : score >= 55
                ? 'bg-gradient-to-r from-violet-500 to-blue-500'
                : 'bg-amber-500';

            return (
              <article
                key={clip.id}
                className={`flex flex-col justify-between gap-5 rounded-2xl border bg-[#0F1117] p-6 transition-colors ${
                  isSelected
                    ? 'border-violet-500/50'
                    : 'border-white/10'
                }`}
              >
                <div className="grid grid-cols-1 gap-5 sm:grid-cols-12">
                  {/* Video Preview */}
                  <div className="sm:col-span-5 flex flex-col items-center justify-center rounded-xl bg-black/70 p-2 border border-white/5">
                    {clip.status === 'ready' ? (
                      <video
                        key={`${clip.id}_${clip.updatedAt}`}
                        controls
                        preload="metadata"
                        playsInline
                        className={`w-full rounded-lg bg-black object-contain ${aspectBoxClass}`}
                        src={getClipStreamUrl(job.id, clip.id, clip.updatedAt)}
                      />
                    ) : clip.status === 'error' ? (
                      <div className="flex h-56 w-full flex-col items-center justify-center gap-3 p-4 text-center text-xs text-rose-300">
                        <AlertCircle className="h-6 w-6 text-rose-400" />
                        <span>
                          {clip.errorMessage || 'Erro ao renderizar este corte.'}
                        </span>
                        <button
                          type="button"
                          disabled={retryingId === clip.id}
                          onClick={() => void handleRetryClip(clip)}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-500 disabled:opacity-50 cursor-pointer"
                        >
                          <RotateCcw className="h-3.5 w-3.5" />
                          {retryingId === clip.id
                            ? 'Reprocessando...'
                            : 'Tentar Novamente'}
                        </button>
                      </div>
                    ) : (
                      <div className="flex h-56 w-full flex-col items-center justify-center gap-2 text-xs text-slate-400">
                        <Loader2 className="h-6 w-6 animate-spin text-violet-400" />
                        <span>Renderizando ({clip.renderProgress}%)</span>
                      </div>
                    )}
                  </div>

                  {/* Details */}
                  <div className="sm:col-span-7 flex flex-col justify-between space-y-3">
                    <div className="space-y-2.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400 font-mono tabular-nums">
                          <span className="font-semibold text-violet-400">
                            Corte {String(clip.index).padStart(2, '0')}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>
                            {formatDuration(clip.startTime)} –{' '}
                            {formatDuration(clip.endTime)}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>{clip.durationSec.toFixed(1)}s</span>
                          <span aria-hidden="true">·</span>
                          <span>{clip.aspectRatio}</span>
                          {(clip.hasSavedDraft || clip.lastExportedAt) && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="text-violet-300 font-semibold">
                                Editado
                              </span>
                            </>
                          )}
                        </div>

                        {clip.status === 'ready' && (
                          <button
                            type="button"
                            onClick={() => toggleSelectClip(clip.id)}
                            aria-label={`Selecionar corte ${clip.index}`}
                            className="inline-flex items-center gap-1 text-xs text-slate-300 hover:text-white cursor-pointer shrink-0"
                          >
                            {isSelected ? (
                              <CheckSquare className="h-4 w-4 text-violet-400" />
                            ) : (
                              <Square className="h-4 w-4 text-slate-500" />
                            )}
                            <span>Selecionar</span>
                          </button>
                        )}
                      </div>

                      <h2 className="font-display text-lg font-bold text-white leading-snug">
                        {clip.title}
                      </h2>

                      {/* Viralization Potential Meter */}
                      <div className="rounded-lg border border-white/10 bg-[#141720] p-3 space-y-1.5">
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-medium text-slate-200">
                            Potencial de Viralização
                          </span>
                          <span
                            className={`font-mono text-sm font-bold tabular-nums ${scoreColor}`}
                          >
                            {score}%
                          </span>
                        </div>
                        <div className="h-1.5 overflow-hidden rounded-full bg-white/10">
                          <div
                            className={`h-full ${scoreBarColor}`}
                            style={{ width: `${Math.max(4, Math.min(100, score))}%` }}
                          />
                        </div>
                      </div>

                      <p className="text-sm text-slate-300 leading-relaxed">
                        {clip.description}
                      </p>

                      <div className="rounded-lg border border-white/10 bg-[#141720] p-3 text-xs text-slate-300 space-y-1">
                        <div className="font-semibold text-blue-300">
                          Justificativa da IA
                        </div>
                        <p className="leading-relaxed text-slate-400">
                          {clip.justification}
                        </p>
                      </div>

                      {(reasons.length > 0 || suggestions.length > 0) && (
                        <details className="rounded-lg border border-white/10 bg-[#141720] p-3 text-xs">
                          <summary className="flex items-center gap-1.5 font-medium text-slate-200 cursor-pointer">
                            <Flame className="h-3.5 w-3.5 text-violet-400" />
                            Critérios de Viralidade e Sugestões
                          </summary>
                          <div className="mt-2.5 space-y-2.5 text-slate-300">
                            {reasons.length > 0 && (
                              <div>
                                <div className="font-semibold text-emerald-300 mb-1">
                                  Pontos observados:
                                </div>
                                <ul className="list-disc pl-4 space-y-1 text-slate-400">
                                  {reasons.map((r, i) => (
                                    <li key={i}>{r}</li>
                                  ))}
                                </ul>
                              </div>
                            )}
                            {suggestions.length > 0 && (
                              <div>
                                <div className="font-semibold text-amber-300 mb-1">
                                  Sugestões para fortalecer o corte:
                                </div>
                                <ul className="list-disc pl-4 space-y-1 text-slate-400">
                                  {suggestions.map((s, i) => (
                                    <li key={i}>{s}</li>
                                  ))}
                                </ul>
                              </div>
                            )}
                          </div>
                        </details>
                      )}

                      {clip.transcript && (
                        <details className="rounded-lg border border-white/10 bg-[#141720] p-3 text-xs">
                          <summary className="flex items-center gap-1.5 font-medium text-slate-300 cursor-pointer">
                            <FileText className="h-3.5 w-3.5 text-slate-400" />
                            Ver transcrição do trecho
                          </summary>
                          <p className="mt-2 leading-relaxed text-slate-400">
                            {clip.transcript}
                          </p>
                        </details>
                      )}
                    </div>
                  </div>
                </div>

                {/* Footer Actions */}
                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/10 pt-4">
                  <div className="font-mono text-xs text-slate-400 tabular-nums">
                    {clip.validation?.valid ? (
                      <span className="inline-flex items-center gap-1.5 text-emerald-400">
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        MP4 validado · {formatBytes(clip.validation.sizeBytes)} ·{' '}
                        {clip.validation.width}x{clip.validation.height}
                      </span>
                    ) : clip.status === 'error' ? (
                      <span className="text-rose-400">Falha na renderização</span>
                    ) : (
                      <span>Aguardando validação</span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2.5">
                    <button
                      type="button"
                      onClick={() => onEditClip(clip.id)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-white/5 px-3.5 py-2 text-xs font-medium text-white hover:bg-white/10 whitespace-nowrap cursor-pointer"
                    >
                      <Scissors className="h-3.5 w-3.5" />
                      Editar
                    </button>
                    {clip.subtitles.length > 0 && (
                      <button
                        type="button"
                        onClick={() => void handleDownloadSrt(clip)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-white/5 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-white/10 whitespace-nowrap cursor-pointer"
                      >
                        <FileText className="h-3.5 w-3.5 text-blue-400" />
                        SRT
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={
                        clip.status !== 'ready' || downloadingId === clip.id
                      }
                      onClick={() => void handleDownloadSingle(clip)}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-violet-600 px-4 py-2 text-xs font-semibold text-white hover:bg-violet-500 disabled:opacity-50 whitespace-nowrap cursor-pointer"
                    >
                      {downloadingId === clip.id ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Download className="h-3.5 w-3.5" />
                      )}
                      Baixar MP4
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
};

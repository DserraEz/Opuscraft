import {
  AlertCircle,
  Archive,
  CheckCircle2,
  CheckSquare,
  Download,
  FileText,
  Loader2,
  RotateCcw,
  ShieldCheck,
  Square,
} from 'lucide-react';
import React, { useMemo, useState } from 'react';
import {
  retryClipRender,
  triggerClipSrtDownload,
  triggerVerifiedClipDownload,
  triggerVerifiedZipDownload,
  verifyClipIntegrity,
} from '../services/apiClient';
import {
  formatBytes,
  formatDuration,
  type ClipItem,
  type ClipValidationReport,
  type JobRecord,
} from '../types/opuscraft';

interface ExportViewProps {
  job: JobRecord;
  onEditClip: (clipId: string) => void;
  onJobUpdated: (job: JobRecord) => void;
}

export const ExportView: React.FC<ExportViewProps> = ({
  job,
  onEditClip,
  onJobUpdated,
}) => {
  const [selectedIds, setSelectedIds] = useState<string[]>(() =>
    job.clips.filter((c) => c.status === 'ready').map((c) => c.id)
  );
  const [verifyingId, setVerifyingId] = useState<string | null>(null);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [exportingMode, setExportingMode] = useState<'all' | 'selected' | null>(
    null
  );
  const [reports, setReports] = useState<Record<string, ClipValidationReport>>(
    {}
  );
  const [feedback, setFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  const readyClips = useMemo(
    () => job.clips.filter((c) => c.status === 'ready'),
    [job.clips]
  );

  const selectedReadyIds = useMemo(() => {
    const readySet = new Set(readyClips.map((c) => c.id));
    return selectedIds.filter((id) => readySet.has(id));
  }, [selectedIds, readyClips]);

  const totalBytes = readyClips.reduce(
    (sum, c) => sum + (reports[c.id]?.sizeBytes ?? c.validation?.sizeBytes ?? 0),
    0
  );

  const toggleClip = (clipId: string) => {
    setSelectedIds((prev) =>
      prev.includes(clipId)
        ? prev.filter((id) => id !== clipId)
        : [...prev, clipId]
    );
  };

  const handleVerify = async (clip: ClipItem) => {
    setVerifyingId(clip.id);
    setFeedback(null);
    try {
      const report = await verifyClipIntegrity(job.id, clip.id);
      setReports((prev) => ({ ...prev, [clip.id]: report }));
      setFeedback({
        type: 'success',
        text: `Integridade confirmada para "${clip.title}": container MP4 válido, moov atom presente (${formatBytes(report.sizeBytes)}).`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text:
          err instanceof Error
            ? err.message
            : 'Falha ao verificar integridade do arquivo MP4.',
      });
    } finally {
      setVerifyingId(null);
    }
  };

  const handleDownload = async (clip: ClipItem) => {
    setDownloadingId(clip.id);
    setFeedback(null);
    try {
      const report = await triggerVerifiedClipDownload(job.id, clip);
      setReports((prev) => ({ ...prev, [clip.id]: report }));
      setFeedback({
        type: 'success',
        text: `Download iniciado: ${String(clip.index).padStart(2, '0')}_${clip.title}.mp4 (${formatBytes(report.sizeBytes)}).`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text:
          err instanceof Error
            ? err.message
            : 'Falha ao iniciar o download do MP4.',
      });
    } finally {
      setDownloadingId(null);
    }
  };

  const handleDownloadSrt = async (clip: ClipItem) => {
    setFeedback(null);
    try {
      await triggerClipSrtDownload(job.id, clip);
      setFeedback({
        type: 'success',
        text: `Legenda .SRT exportada para "${clip.title}".`,
      });
    } catch (err) {
      setFeedback({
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
    setFeedback(null);
    try {
      const { job: updated } = await retryClipRender(job.id, clip.id);
      onJobUpdated(updated);
      setSelectedIds((prev) =>
        prev.includes(clip.id) ? prev : [...prev, clip.id]
      );
      setFeedback({
        type: 'success',
        text: `Corte "${clip.title}" renderizado e validado novamente.`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text:
          err instanceof Error
            ? err.message
            : 'Erro ao reprocessar o corte.',
      });
    } finally {
      setRetryingId(null);
    }
  };

  const handleDownloadZip = async (mode: 'all' | 'selected') => {
    const ids = mode === 'selected' ? selectedReadyIds : undefined;
    if (mode === 'selected' && (!ids || ids.length === 0)) {
      setFeedback({
        type: 'error',
        text: 'Selecione pelo menos um corte pronto para exportar.',
      });
      return;
    }
    setExportingMode(mode);
    setFeedback(null);
    try {
      await triggerVerifiedZipDownload(job.id, ids);
      const count = ids ? ids.length : readyClips.length;
      setFeedback({
        type: 'success',
        text: `Exportação em ZIP concluída para ${count} arquivo(s) MP4 validado(s).`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text:
          err instanceof Error
            ? err.message
            : 'Falha ao gerar o pacote ZIP.',
      });
    } finally {
      setExportingMode(null);
    }
  };

  return (
    <div className="mx-auto max-w-[1200px] space-y-6 px-6 py-8">
      <div className="flex flex-col justify-between gap-4 border-b border-white/10 pb-6 lg:flex-row lg:items-center">
        <div>
          <h1 className="font-display text-2xl font-bold text-white sm:text-3xl">
            Exportação e Downloads
          </h1>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-400 tabular-nums">
            <span>{readyClips.length} corte(s) pronto(s)</span>
            <span aria-hidden="true">·</span>
            <span>Tamanho total: {formatBytes(totalBytes)}</span>
            <span aria-hidden="true">·</span>
            <span>Codec: H.264 / AAC · FastStart habilitado</span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            disabled={selectedReadyIds.length === 0 || exportingMode !== null}
            onClick={() => void handleDownloadZip('selected')}
            className="inline-flex items-center gap-2 rounded-lg border border-violet-500/40 bg-violet-600/20 px-4 py-2.5 text-sm font-semibold text-violet-100 hover:bg-violet-600/30 disabled:opacity-40 whitespace-nowrap cursor-pointer"
          >
            {exportingMode === 'selected' ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Archive className="h-4 w-4" />
            )}
            Exportar Selecionados ({selectedReadyIds.length})
          </button>
          <button
            type="button"
            disabled={readyClips.length === 0 || exportingMode !== null}
            onClick={() => void handleDownloadZip('all')}
            className="inline-flex items-center gap-2 rounded-lg bg-gradient-to-r from-violet-600 to-blue-600 px-5 py-2.5 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-40 whitespace-nowrap cursor-pointer"
          >
            {exportingMode === 'all' ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Archive className="h-4 w-4" />
            )}
            {exportingMode === 'all'
              ? 'Validando e empacotando ZIP...'
              : 'Baixar Todos em ZIP'}
          </button>
        </div>
      </div>

      {/* Selection Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/10 bg-[#0F1117] px-4 py-3 text-xs">
        <span className="text-slate-300 tabular-nums">
          {selectedReadyIds.length} de {readyClips.length} corte(s) selecionado(s)
          para pacote personalizado
        </span>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setSelectedIds(readyClips.map((c) => c.id))}
            className="rounded border border-white/10 bg-[#141720] px-2.5 py-1 text-slate-200 hover:bg-white/10 cursor-pointer"
          >
            Selecionar Todos
          </button>
          <button
            type="button"
            onClick={() => setSelectedIds([])}
            className="rounded border border-white/10 bg-[#141720] px-2.5 py-1 text-slate-400 hover:text-white cursor-pointer"
          >
            Desmarcar Todos
          </button>
        </div>
      </div>

      {feedback && (
        <div
          className={`flex items-start gap-3 rounded-xl border p-4 text-sm ${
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

      <div className="overflow-hidden rounded-2xl border border-white/10 bg-[#0F1117]">
        <div className="divide-y divide-white/10">
          {job.clips.map((clip) => {
            const report = reports[clip.id] || clip.validation;
            const isSelected = selectedIds.includes(clip.id);
            return (
              <div
                key={clip.id}
                className="flex flex-col justify-between gap-4 p-5 md:flex-row md:items-center"
              >
                <div className="flex items-start gap-3.5 min-w-0">
                  <button
                    type="button"
                    disabled={clip.status !== 'ready'}
                    onClick={() => toggleClip(clip.id)}
                    aria-label={`Selecionar corte ${clip.index} para exportação`}
                    className="mt-0.5 text-slate-400 hover:text-white disabled:opacity-30 cursor-pointer shrink-0"
                  >
                    {isSelected && clip.status === 'ready' ? (
                      <CheckSquare className="h-4.5 w-4.5 text-violet-400" />
                    ) : (
                      <Square className="h-4.5 w-4.5" />
                    )}
                  </button>

                  <div className="min-w-0 space-y-1.5">
                    <div className="font-display text-base font-semibold text-white">
                      {String(clip.index).padStart(2, '0')}. {clip.title}
                    </div>
                    <div className="flex flex-wrap items-center gap-2 font-mono text-xs text-slate-400 tabular-nums">
                      <span>{clip.aspectRatio}</span>
                      <span aria-hidden="true">·</span>
                      <span>{formatDuration(clip.durationSec)}</span>
                      {clip.viralAnalysis && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="text-violet-300">
                            Viralidade {clip.viralAnalysis.score}%
                          </span>
                        </>
                      )}
                      <span aria-hidden="true">·</span>
                      <span>
                        {report ? formatBytes(report.sizeBytes) : 'Calculando...'}
                      </span>
                      {report && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>
                            {report.width}x{report.height} ({report.videoCodec}/
                            {report.audioCodec || 'sem áudio'})
                          </span>
                        </>
                      )}
                    </div>
                    {report?.valid ? (
                      <div className="inline-flex items-center gap-1.5 text-xs text-emerald-400">
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        <span>
                          MP4 íntegro · moov atom verificado no início do arquivo
                        </span>
                      </div>
                    ) : (
                      <div className="text-xs text-amber-300">
                        {clip.status === 'rendering'
                          ? `Renderizando (${clip.renderProgress}%)...`
                          : clip.errorMessage || 'Aguardando validação'}
                      </div>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => onEditClip(clip.id)}
                    className="rounded-lg border border-white/15 bg-white/5 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-white/10 whitespace-nowrap cursor-pointer"
                  >
                    Editar
                  </button>
                  {clip.status === 'error' ? (
                    <button
                      type="button"
                      disabled={retryingId === clip.id}
                      onClick={() => void handleRetryClip(clip)}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-rose-500 disabled:opacity-50 whitespace-nowrap cursor-pointer"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      {retryingId === clip.id
                        ? 'Reprocessando...'
                        : 'Reprocessar'}
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        disabled={
                          clip.status !== 'ready' || verifyingId === clip.id
                        }
                        onClick={() => void handleVerify(clip)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-white/5 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-white/10 disabled:opacity-40 whitespace-nowrap cursor-pointer"
                      >
                        {verifyingId === clip.id ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <ShieldCheck className="h-3.5 w-3.5 text-blue-400" />
                        )}
                        Verificar MP4
                      </button>
                      {clip.subtitles.length > 0 && (
                        <button
                          type="button"
                          onClick={() => void handleDownloadSrt(clip)}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-white/5 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-white/10 whitespace-nowrap cursor-pointer"
                        >
                          <FileText className="h-3.5 w-3.5 text-blue-400" />
                          Baixar SRT
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={
                          clip.status !== 'ready' || downloadingId === clip.id
                        }
                        onClick={() => void handleDownload(clip)}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-violet-600 px-4 py-2 text-xs font-semibold text-white hover:bg-violet-500 disabled:opacity-40 whitespace-nowrap cursor-pointer"
                      >
                        {downloadingId === clip.id ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Download className="h-3.5 w-3.5" />
                        )}
                        Baixar MP4
                      </button>
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};

import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Info,
  Loader2,
  RotateCcw,
} from 'lucide-react';
import React, { useState } from 'react';
import { retryClipRender } from '../services/apiClient';
import {
  formatBytes,
  formatDuration,
  type AppView,
  type JobRecord,
} from '../types/opuscraft';

interface ProcessingViewProps {
  job: JobRecord;
  retrying: boolean;
  onRetry: () => void;
  onJobUpdated: (job: JobRecord) => void;
  onNavigate: (view: AppView) => void;
}

const PIPELINE_STEPS = [
  { step: 1, label: 'Recebendo vídeo' },
  { step: 2, label: 'Analisando conteúdo' },
  { step: 3, label: 'Transcrevendo áudio' },
  { step: 4, label: 'Identificando melhores momentos' },
  { step: 5, label: 'Gerando cortes' },
  { step: 6, label: 'Aplicando legendas' },
  { step: 7, label: 'Renderizando vídeos' },
  { step: 8, label: 'Validando arquivos' },
  { step: 9, label: 'Disponibilizando downloads' },
];

export const ProcessingView: React.FC<ProcessingViewProps> = ({
  job,
  retrying,
  onRetry,
  onJobUpdated,
  onNavigate,
}) => {
  const [retryingClipId, setRetryingClipId] = useState<string | null>(null);
  const [clipRetryError, setClipRetryError] = useState<string | null>(null);

  const isCompleted = job.status === 'completed';
  const isFailed = job.status === 'failed';
  const currentStep = job.stage.stepNumber || 1;

  const stats = job.batchStats || {
    total: job.clips.length,
    completed: job.clips.filter((c) => c.status === 'ready').length,
    rendering: job.clips.filter((c) => c.status === 'rendering').length,
    pending: job.clips.filter((c) => c.status === 'pending').length,
    failed: job.clips.filter((c) => c.status === 'error').length,
  };

  const handleRetryClip = async (clipId: string) => {
    setRetryingClipId(clipId);
    setClipRetryError(null);
    try {
      const { job: updated } = await retryClipRender(job.id, clipId);
      onJobUpdated(updated);
    } catch (err) {
      setClipRetryError(
        err instanceof Error
          ? err.message
          : 'Não foi possível reprocessar o corte.'
      );
    } finally {
      setRetryingClipId(null);
    }
  };

  return (
    <div className="mx-auto max-w-[1020px] space-y-6 px-6 py-10">
      <div className="flex flex-col justify-between gap-4 border-b border-white/10 pb-6 sm:flex-row sm:items-center">
        <div>
          <h1 className="font-display text-2xl font-bold text-white">
            Processamento do Vídeo
          </h1>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-400 tabular-nums">
            <span className="font-medium text-slate-200">
              {job.sourceMeta.originalName}
            </span>
            <span aria-hidden="true">·</span>
            <span>{formatDuration(job.sourceMeta.durationSec)}</span>
            <span aria-hidden="true">·</span>
            <span>{formatBytes(job.sourceMeta.sizeBytes)}</span>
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

        {isCompleted && (
          <button
            type="button"
            onClick={() => onNavigate('results')}
            className="inline-flex items-center gap-2 rounded-lg bg-gradient-to-r from-violet-600 to-blue-600 px-5 py-2.5 text-sm font-semibold text-white hover:opacity-90 whitespace-nowrap cursor-pointer"
          >
            Ver Cortes Gerados ({stats.completed})
            <ArrowRight className="h-4 w-4" />
          </button>
        )}
      </div>

      {/* Main Progress Card */}
      <div className="rounded-2xl border border-white/10 bg-[#0F1117] p-6 space-y-5">
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            {isCompleted ? (
              <CheckCircle2 className="h-6 w-6 text-emerald-400 shrink-0" />
            ) : isFailed ? (
              <AlertTriangle className="h-6 w-6 text-rose-400 shrink-0" />
            ) : (
              <Loader2 className="h-6 w-6 animate-spin text-violet-400 shrink-0" />
            )}
            <div>
              <div className="font-display text-lg font-semibold text-white">
                {job.stage.label}
              </div>
              <p className="text-sm text-slate-400">{job.stage.detail}</p>
            </div>
          </div>
          <div className="font-mono text-2xl font-bold text-white tabular-nums">
            {job.stage.progress}%
          </div>
        </div>

        <div className="h-2.5 overflow-hidden rounded-full bg-white/10">
          <div
            className={`h-full transition-all duration-300 ${
              isFailed
                ? 'bg-rose-500'
                : isCompleted
                ? 'bg-emerald-500'
                : 'bg-gradient-to-r from-violet-600 to-blue-500'
            }`}
            style={{ width: `${Math.max(4, job.stage.progress)}%` }}
          />
        </div>

        {job.warningMessage && (
          <div className="flex items-start gap-2.5 rounded-xl border border-amber-500/35 bg-amber-500/10 p-3.5 text-xs text-amber-200">
            <Info className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
            <span>{job.warningMessage}</span>
          </div>
        )}

        {isFailed && job.error && (
          <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-4 space-y-3">
            <div className="text-sm font-semibold text-rose-200">
              {job.error.message}
            </div>
            {job.error.detail && (
              <p className="text-xs text-rose-300/90">{job.error.detail}</p>
            )}
            <div className="flex flex-wrap gap-3 pt-1">
              <button
                type="button"
                disabled={retrying}
                onClick={onRetry}
                className="inline-flex items-center gap-2 rounded-lg bg-rose-600 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-500 disabled:opacity-50 cursor-pointer"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                {retrying ? 'Reiniciando...' : 'Tentar Novamente'}
              </button>
              <button
                type="button"
                onClick={() => onNavigate('import')}
                className="rounded-lg border border-white/15 bg-white/5 px-4 py-2 text-xs font-medium text-slate-200 hover:bg-white/10 cursor-pointer"
              >
                Importar Outro Vídeo
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Batch Queue Summary */}
      {stats.total > 0 && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
          <div className="rounded-xl border border-white/10 bg-[#0F1117] px-4 py-3">
            <div className="text-[11px] text-slate-400">Total na Fila</div>
            <div className="mt-0.5 font-mono text-xl font-bold text-white tabular-nums">
              {stats.total}
            </div>
          </div>
          <div className="rounded-xl border border-emerald-500/20 bg-[#0F1117] px-4 py-3">
            <div className="text-[11px] text-emerald-400">Concluídos</div>
            <div className="mt-0.5 font-mono text-xl font-bold text-emerald-300 tabular-nums">
              {stats.completed}
            </div>
          </div>
          <div className="rounded-xl border border-blue-500/20 bg-[#0F1117] px-4 py-3">
            <div className="text-[11px] text-blue-400">Em Renderização</div>
            <div className="mt-0.5 font-mono text-xl font-bold text-blue-300 tabular-nums">
              {stats.rendering}
            </div>
          </div>
          <div className="rounded-xl border border-white/10 bg-[#0F1117] px-4 py-3">
            <div className="text-[11px] text-slate-400">Pendentes</div>
            <div className="mt-0.5 font-mono text-xl font-bold text-slate-200 tabular-nums">
              {stats.pending}
            </div>
          </div>
          <div className="rounded-xl border border-rose-500/20 bg-[#0F1117] px-4 py-3 col-span-2 sm:col-span-1">
            <div className="text-[11px] text-rose-400">Com Erro</div>
            <div className="mt-0.5 font-mono text-xl font-bold text-rose-300 tabular-nums">
              {stats.failed}
            </div>
          </div>
        </div>
      )}

      {/* 9-Stage Checklist */}
      <div className="rounded-2xl border border-white/10 bg-[#0F1117] p-6">
        <h2 className="mb-4 font-display text-sm font-semibold text-slate-300">
          Etapas do Pipeline
        </h2>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          {PIPELINE_STEPS.map((item) => {
            const done =
              isCompleted ||
              (!isFailed && currentStep > item.step) ||
              (isFailed && currentStep > item.step);
            const active = !isCompleted && !isFailed && currentStep === item.step;
            const errored = isFailed && currentStep === item.step;

            return (
              <div
                key={item.step}
                className={`flex items-center gap-3 rounded-xl border px-3.5 py-3 text-xs ${
                  errored
                    ? 'border-rose-500/40 bg-rose-500/10 text-rose-200'
                    : active
                    ? 'border-violet-500/50 bg-violet-500/10 text-white'
                    : done
                    ? 'border-emerald-500/30 bg-emerald-500/5 text-emerald-200'
                    : 'border-white/5 bg-[#141720] text-slate-500'
                }`}
              >
                <span className="font-mono text-[11px] font-semibold tabular-nums opacity-75">
                  0{item.step}
                </span>
                <span className="flex-1 font-medium">{item.label}</span>
                {done && <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />}
                {active && (
                  <Loader2 className="h-4 w-4 animate-spin text-violet-400 shrink-0" />
                )}
                {errored && (
                  <AlertTriangle className="h-4 w-4 text-rose-400 shrink-0" />
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Per-clip rendering queue */}
      {job.clips.length > 0 && (
        <div className="rounded-2xl border border-white/10 bg-[#0F1117] p-6 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-display text-sm font-semibold text-slate-300">
              Fila de Processamento em Lotes ({job.clips.length} cortes)
            </h2>
            <span className="font-mono text-xs text-slate-400 tabular-nums">
              {stats.completed}/{stats.total} prontos
            </span>
          </div>

          {clipRetryError && (
            <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-200">
              {clipRetryError}
            </div>
          )}

          <div className="max-h-[460px] divide-y divide-white/10 overflow-y-auto pr-1">
            {job.clips.map((clip) => (
              <div
                key={clip.id}
                className="flex flex-wrap items-center justify-between gap-4 py-3 text-xs"
              >
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium text-white">
                    {String(clip.index).padStart(2, '0')}. {clip.title}
                  </div>
                  <div className="font-mono text-slate-400 tabular-nums">
                    {formatDuration(clip.startTime)} –{' '}
                    {formatDuration(clip.endTime)} ({clip.durationSec.toFixed(1)}s)
                    {clip.viralAnalysis && (
                      <> · Viralidade {clip.viralAnalysis.score}%</>
                    )}
                  </div>
                  {clip.status === 'error' && clip.errorMessage && (
                    <div className="mt-1 text-[11px] text-rose-300">
                      {clip.errorMessage}
                    </div>
                  )}
                </div>

                <div className="flex items-center gap-3 shrink-0 font-mono tabular-nums">
                  {clip.status === 'ready' ? (
                    <span className="text-emerald-400">
                      Validado · {formatBytes(clip.validation?.sizeBytes || 0)}
                    </span>
                  ) : clip.status === 'rendering' ? (
                    <span className="inline-flex items-center gap-1.5 text-blue-400">
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      Renderizando {clip.renderProgress}%
                    </span>
                  ) : clip.status === 'error' ? (
                    <button
                      type="button"
                      disabled={retryingClipId === clip.id}
                      onClick={() => void handleRetryClip(clip.id)}
                      className="inline-flex items-center gap-1 rounded-md border border-rose-500/40 bg-rose-500/15 px-2.5 py-1 text-[11px] font-medium text-rose-200 hover:bg-rose-500/25 disabled:opacity-50 cursor-pointer"
                    >
                      <RotateCcw className="h-3 w-3" />
                      {retryingClipId === clip.id
                        ? 'Reprocessando...'
                        : 'Tentar Corte'}
                    </button>
                  ) : (
                    <span className="text-slate-500">Pendente na fila</span>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};

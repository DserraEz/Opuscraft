import {
  ArrowRight,
  CheckCircle2,
  Clapperboard,
  Download,
  FolderOpen,
  Scissors,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import React from 'react';
import {
  formatBytes,
  formatDuration,
  type AppView,
  type JobRecord,
} from '../types/opuscraft';

interface HomeViewProps {
  jobs: JobRecord[];
  loadingJobs: boolean;
  onStartNew: () => void;
  onSelectJob: (job: JobRecord, targetView: AppView) => void;
  onDeleteJob: (jobId: string) => void;
}

export const HomeView: React.FC<HomeViewProps> = ({
  jobs,
  loadingJobs,
  onStartNew,
  onSelectJob,
  onDeleteJob,
}) => {
  return (
    <div className="mx-auto max-w-[1280px] space-y-12 px-6 py-10">
      {/* Hero section */}
      <section className="grid grid-cols-1 items-center gap-10 rounded-2xl border border-white/10 bg-[#0F1117] p-8 md:p-12 lg:grid-cols-12">
        <div className="space-y-6 lg:col-span-7">
          <p className="text-sm font-medium text-violet-400">
            Processamento real com FFmpeg + IA em Português
          </p>
          <h1 className="font-display text-3xl font-bold tracking-tight text-white sm:text-5xl text-balance">
            Transforme vídeos longos em cortes prontos para publicar
          </h1>
          <p className="max-w-2xl text-base leading-relaxed text-slate-300">
            O OpusCraft analisa o áudio em português, identifica os trechos com
            maior potencial de retenção, gera legendas sincronizadas e exporta
            arquivos MP4 validados com estrutura completa e download confiável.
          </p>
          <div className="flex flex-wrap items-center gap-4 pt-2">
            <button
              type="button"
              onClick={onStartNew}
              className="inline-flex items-center gap-2 rounded-lg bg-gradient-to-r from-violet-600 to-blue-600 px-6 py-3 text-sm font-semibold text-white transition-opacity hover:opacity-90 cursor-pointer"
            >
              <Upload className="h-4 w-4" />
              Importar Vídeo Agora
              <ArrowRight className="h-4 w-4" />
            </button>
            {jobs.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  const latest = jobs[0];
                  onSelectJob(
                    latest,
                    latest.status === 'completed' ? 'results' : 'processing'
                  );
                }}
                className="inline-flex items-center gap-2 rounded-lg border border-white/15 bg-white/5 px-5 py-3 text-sm font-medium text-slate-200 transition-colors hover:bg-white/10 cursor-pointer"
              >
                <FolderOpen className="h-4 w-4" />
                Abrir Último Projeto
              </button>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:col-span-5">
          <div className="rounded-xl border border-white/10 bg-[#141720] p-5">
            <Sparkles className="mb-3 h-5 w-5 text-violet-400" />
            <h2 className="font-display text-base font-semibold text-white">
              Seleção Inteligente
            </h2>
            <p className="mt-1.5 text-sm leading-relaxed text-slate-400">
              Identifica ganchos, mudanças de assunto e conclusões completas sem
              cortes aleatórios.
            </p>
          </div>
          <div className="rounded-xl border border-white/10 bg-[#141720] p-5">
            <Clapperboard className="mb-3 h-5 w-5 text-blue-400" />
            <h2 className="font-display text-base font-semibold text-white">
              Legendas Sincronizadas
            </h2>
            <p className="mt-1.5 text-sm leading-relaxed text-slate-400">
              Reconhecimento de fala em português com destaque de palavras-chave
              e edição manual no timeline.
            </p>
          </div>
          <div className="rounded-xl border border-white/10 bg-[#141720] p-5">
            <Scissors className="mb-3 h-5 w-5 text-violet-400" />
            <h2 className="font-display text-base font-semibold text-white">
              Editor Completo
            </h2>
            <p className="mt-1.5 text-sm leading-relaxed text-slate-400">
              Ajuste início, fim, proporção 9:16, 1:1 ou 16:9 e enquadramento
              antes da renderização final.
            </p>
          </div>
          <div className="rounded-xl border border-white/10 bg-[#141720] p-5">
            <Download className="mb-3 h-5 w-5 text-blue-400" />
            <h2 className="font-display text-base font-semibold text-white">
              Exportação Validada
            </h2>
            <p className="mt-1.5 text-sm leading-relaxed text-slate-400">
              MP4 H.264/AAC com <span className="font-mono">faststart</span> e
              verificação automática via FFprobe antes do download.
            </p>
          </div>
        </div>
      </section>

      {/* Persisted Projects List */}
      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="font-display text-xl font-semibold text-white">
              Projetos Salvos no Servidor
            </h2>
            <p className="text-sm text-slate-400">
              Os vídeos processados permanecem disponíveis para visualização,
              edição e download mesmo após atualizar a página.
            </p>
          </div>
        </div>

        {loadingJobs ? (
          <div className="space-y-3">
            {[1, 2].map((n) => (
              <div
                key={n}
                className="h-20 animate-pulse rounded-xl border border-white/10 bg-[#0F1117]"
              />
            ))}
          </div>
        ) : jobs.length === 0 ? (
          <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-white/15 bg-[#0F1117] px-6 py-14 text-center">
            <Upload className="mb-3 h-8 w-8 text-slate-500" />
            <h3 className="font-display text-lg font-semibold text-white">
              Nenhum vídeo processado ainda
            </h3>
            <p className="mt-1 max-w-md text-sm text-slate-400">
              Envie um arquivo MP4/MOV do seu computador ou informe um link
              direto para gerar seus primeiros cortes com IA.
            </p>
            <button
              type="button"
              onClick={onStartNew}
              className="mt-5 rounded-lg bg-violet-600 px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-violet-500 cursor-pointer"
            >
              Importar Primeiro Vídeo
            </button>
          </div>
        ) : (
          <div className="divide-y divide-white/10 overflow-hidden rounded-xl border border-white/10 bg-[#0F1117]">
            {jobs.map((job) => {
              const readyCount = job.clips.filter(
                (c) => c.status === 'ready'
              ).length;
              return (
                <div
                  key={job.id}
                  className="flex flex-col justify-between gap-4 p-5 sm:flex-row sm:items-center hover:bg-white/[0.02] transition-colors"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-2.5">
                      <span className="truncate font-display text-base font-semibold text-white">
                        {job.sourceMeta.originalName}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400 tabular-nums">
                      <span>
                        {job.sourceMeta.width}x{job.sourceMeta.height}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{formatDuration(job.sourceMeta.durationSec)}</span>
                      <span aria-hidden="true">·</span>
                      <span>{formatBytes(job.sourceMeta.sizeBytes)}</span>
                      <span aria-hidden="true">·</span>
                      <span>Proporção {job.config.aspectRatio}</span>
                      <span aria-hidden="true">·</span>
                      {job.status === 'completed' ? (
                        <span className="inline-flex items-center gap-1 text-emerald-400 font-medium">
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          {readyCount} corte(s) pronto(s)
                        </span>
                      ) : job.status === 'failed' ? (
                        <span className="text-rose-400 font-medium">
                          Falha: {job.error?.message || 'Erro no processamento'}
                        </span>
                      ) : (
                        <span className="text-blue-400 font-medium">
                          {job.stage.label} ({job.stage.progress}%)
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {job.status === 'completed' ? (
                      <>
                        <button
                          type="button"
                          onClick={() => onSelectJob(job, 'results')}
                          className="rounded-lg border border-white/15 bg-white/5 px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-white/10 transition-colors whitespace-nowrap cursor-pointer"
                        >
                          Ver Cortes
                        </button>
                        <button
                          type="button"
                          onClick={() => onSelectJob(job, 'export')}
                          className="rounded-lg bg-violet-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-violet-500 transition-colors whitespace-nowrap cursor-pointer"
                        >
                          Exportar
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        onClick={() => onSelectJob(job, 'processing')}
                        className="rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-500 transition-colors whitespace-nowrap cursor-pointer"
                      >
                        Acompanhar
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onDeleteJob(job.id)}
                      aria-label={`Excluir projeto ${job.sourceMeta.originalName}`}
                      className="rounded-lg border border-white/10 p-2 text-slate-400 hover:border-rose-500/40 hover:bg-rose-500/10 hover:text-rose-300 transition-colors cursor-pointer"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
};

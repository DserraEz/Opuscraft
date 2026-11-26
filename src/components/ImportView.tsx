import {
  AlertCircle,
  CheckCircle2,
  FileVideo,
  Globe,
  Image as ImageIcon,
  Loader2,
  Pause,
  Play,
  RotateCcw,
  Sliders,
  Smartphone,
  Upload,
  X,
} from 'lucide-react';
import React, { useEffect, useRef, useState } from 'react';
import {
  checkPendingChunkUploadForFile,
  deleteStagedThumbnail,
  getLinkImportStatus,
  getStagedCoverUrl,
  getStagedStreamUrl,
  startJobFromStaged,
  startLinkImport,
  updateStagedVisualIdentity,
  uploadVideoInChunks,
  type ChunkedUploadControl,
  type ChunkedUploadProgressInfo,
} from '../services/apiClient';
import {
  DEFAULT_FRAMING,
  DEFAULT_SUBTITLE_STYLE,
  formatBytes,
  formatDuration,
  type AspectRatioOption,
  type ClipFraming,
  type CutConfig,
  type FramingMode,
  type JobRecord,
  type LinkImportTask,
  type SelectionMode,
  type SubtitleDeliveryMode,
  type SubtitlePreset,
  type VideoMetadata,
} from '../types/opuscraft';
import { MobilePreviewFrame } from './MobilePreviewFrame';

interface ImportViewProps {
  onJobStarted: (job: JobRecord) => void;
}

const ACCEPTED_EXTS = ['.mp4', '.mov', '.m4v', '.webm', '.mkv', '.avi'];
const DURATION_PRESETS = [15, 30, 45, 60, 90, 120, 180] as const;
const COUNT_PRESETS = [5, 10, 15, 20, 30, 50] as const;

export const ImportView: React.FC<ImportViewProps> = ({ onJobStarted }) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const thumbnailInputRef = useRef<HTMLInputElement>(null);
  const uploadControlRef = useRef<ChunkedUploadControl | null>(null);
  const [sourceMode, setSourceMode] = useState<'upload' | 'link'>('upload');

  // Staged validated video state (shared by upload & link import!)
  const [stagedId, setStagedId] = useState<string | null>(null);
  const [inspectedMeta, setInspectedMeta] = useState<VideoMetadata | null>(null);
  const [verifiedSha256, setVerifiedSha256] = useState<string | null>(null);

  // Fixed Visual Identity per original video (reused across ALL generated clips)
  const [fixedTitle, setFixedTitle] = useState<string>('');
  const [hasCustomThumbnail, setHasCustomThumbnail] = useState<boolean>(false);
  const [thumbVersion, setThumbVersion] = useState<number>(0);
  const [uploadingThumb, setUploadingThumb] = useState<boolean>(false);
  const [thumbError, setThumbError] = useState<string | null>(null);

  // Chunked Upload state
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [inspecting, setInspecting] = useState(false);
  const [uploadPaused, setUploadPaused] = useState(false);
  const [uploadProgress, setUploadProgress] =
    useState<ChunkedUploadProgressInfo | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);

  // Link import state
  const [videoUrl, setVideoUrl] = useState('');
  const [importTask, setImportTask] = useState<LinkImportTask | null>(null);
  const [importingLink, setImportingLink] = useState(false);
  const [linkError, setLinkError] = useState<string | null>(null);

  // Configuration state
  const [clipDurationSec, setClipDurationSec] = useState<number>(60);
  const [customDurationMode, setCustomDurationMode] = useState<boolean>(false);

  const [countOption, setCountOption] = useState<
    'preset' | 'custom' | 'all' | 'auto'
  >('auto');
  const [presetCount, setPresetCount] = useState<number>(5);
  const [customCount, setCustomCount] = useState<number>(12);

  const [selectionMode, setSelectionMode] = useState<SelectionMode>('smart');
  const [aspectRatio, setAspectRatio] = useState<AspectRatioOption>('9:16');
  const [framing, setFraming] = useState<ClipFraming>({ ...DEFAULT_FRAMING });

  const [subtitlesEnabled, setSubtitlesEnabled] = useState<boolean>(true);
  const [subtitlePreset, setSubtitlePreset] = useState<SubtitlePreset>('viral');
  const [subtitleDeliveryMode, setSubtitleDeliveryMode] =
    useState<SubtitleDeliveryMode>('burned');

  // Submission state
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  // Poll link import progress asynchronously
  useEffect(() => {
    if (
      !importTask ||
      importTask.status === 'ready' ||
      importTask.status === 'error'
    ) {
      return;
    }

    const timer = setInterval(async () => {
      try {
        const { task } = await getLinkImportStatus(importTask.importId);
        setImportTask(task);
        if (task.status === 'ready' && task.stagedSource) {
          setStagedId(task.stagedSource.stagedId);
          setInspectedMeta(task.stagedSource.metadata);
          setFixedTitle(
            task.stagedSource.fixedTitle ||
              task.stagedSource.metadata.originalName.replace(/\.[^.]+$/, '')
          );
          setHasCustomThumbnail(Boolean(task.stagedSource.fixedThumbnailFilename));
          setThumbVersion(Date.now());
          setImportingLink(false);
        } else if (task.status === 'error') {
          setLinkError(task.error || 'Falha ao importar o vídeo pelo link.');
          setImportingLink(false);
        }
      } catch (err) {
        setLinkError(
          err instanceof Error
            ? err.message
            : 'Erro ao consultar progresso da importação.'
        );
        setImportingLink(false);
      }
    }, 600);

    return () => clearInterval(timer);
  }, [importTask?.importId, importTask?.status]);

  const runChunkedUpload = async (file: File) => {
    setUploadError(null);
    setSubmitError(null);
    setUploadPaused(false);
    setInspecting(true);

    try {
      const res = await uploadVideoInChunks(file, {
        onControllerReady: (ctrl) => {
          uploadControlRef.current = ctrl;
        },
        onProgress: (info) => {
          setUploadProgress(info);
        },
      });
      setStagedId(res.stagedId);
      setInspectedMeta(res.metadata);
      setVerifiedSha256(res.fileSha256 || null);
      setFixedTitle(
        (prev) => prev || res.metadata.originalName.replace(/\.[^.]+$/, '')
      );
      setHasCustomThumbnail(false);
      setThumbVersion(Date.now());
      setUploadPaused(false);
    } catch (err) {
      if (err instanceof Error && err.name === 'UploadPausedError') {
        setUploadPaused(true);
      } else if (err instanceof Error && err.name === 'UploadCancelledError') {
        setSelectedFile(null);
        setUploadProgress(null);
        setUploadPaused(false);
      } else {
        setUploadError(
          err instanceof Error
            ? err.message
            : 'Não foi possível concluir o envio por partes do vídeo.'
        );
      }
    } finally {
      uploadControlRef.current = null;
      setInspecting(false);
    }
  };

  const handleFileChosen = async (file: File | undefined | null) => {
    if (!file) return;
    setUploadError(null);
    setSubmitError(null);
    setStagedId(null);
    setInspectedMeta(null);
    setVerifiedSha256(null);
    setFixedTitle('');
    setHasCustomThumbnail(false);
    setThumbError(null);
    setUploadProgress(null);
    setUploadPaused(false);

    const lowerName = file.name.toLowerCase();
    const hasValidExt = ACCEPTED_EXTS.some((ext) => lowerName.endsWith(ext));
    const isVideoMime = file.type.startsWith('video/');

    if (!hasValidExt && !isVideoMime) {
      setUploadError(
        `Formato incompatível ("${file.name}"). Selecione um arquivo MP4, MOV, WebM, MKV ou AVI.`
      );
      return;
    }

    if (file.size < 1024) {
      setUploadError(
        'O arquivo selecionado possui menos de 1 KB e está vazio ou corrompido.'
      );
      return;
    }

    setSelectedFile(file);
    const hasPendingResume = checkPendingChunkUploadForFile(file);
    if (hasPendingResume) {
      setUploadProgress({
        phase: 'uploading',
        percent: 0,
        bytesSent: 0,
        totalBytes: file.size,
        speedBytesPerSec: 0,
        etaSeconds: null,
        completedChunks: 0,
        totalChunks: Math.ceil(file.size / (5 * 1024 * 1024)),
        resumedChunks: 0,
        detail: 'Sessão anterior localizada — retomando envio de onde parou...',
        uploadId: '',
      });
    }

    await runChunkedUpload(file);
  };

  const handlePauseUpload = () => {
    uploadControlRef.current?.pause();
  };

  const handleResumeUpload = async () => {
    if (!selectedFile) return;
    await runChunkedUpload(selectedFile);
  };

  const handleCancelUpload = async () => {
    if (uploadControlRef.current) {
      await uploadControlRef.current.cancel();
    }
    setSelectedFile(null);
    setUploadProgress(null);
    setUploadPaused(false);
    setInspecting(false);
    setUploadError(null);
  };

  const handleImportLink = async () => {
    setLinkError(null);
    setSubmitError(null);
    setStagedId(null);
    setInspectedMeta(null);
    setImportTask(null);

    const trimmed = videoUrl.trim();
    if (!trimmed) {
      setLinkError('Insira o link do vídeo antes de clicar em Importar vídeo.');
      return;
    }

    setImportingLink(true);
    try {
      const { task } = await startLinkImport(trimmed);
      setImportTask(task);
      if (task.status === 'error') {
        setLinkError(task.error || 'Não foi possível importar este link.');
        setImportingLink(false);
      } else if (task.status === 'ready' && task.stagedSource) {
        setStagedId(task.stagedSource.stagedId);
        setInspectedMeta(task.stagedSource.metadata);
        setFixedTitle(
          task.stagedSource.fixedTitle ||
            task.stagedSource.metadata.originalName.replace(/\.[^.]+$/, '')
        );
        setHasCustomThumbnail(Boolean(task.stagedSource.fixedThumbnailFilename));
        setThumbVersion(Date.now());
        setImportingLink(false);
      }
    } catch (err) {
      setLinkError(
        err instanceof Error
          ? err.message
          : 'Erro ao iniciar importação do link.'
      );
      setImportingLink(false);
    }
  };

  const handleFramingModeChange = (mode: FramingMode) => {
    if (mode === 'auto') {
      setFraming({
        mode: 'auto',
        zoom: 1.1,
        cropTop: 0.04,
        cropBottom: 0.04,
        panX: 0,
        panY: -0.08,
        fitWithBlur: false,
      });
    } else if (mode === 'closeup') {
      setFraming({
        mode: 'closeup',
        zoom: 1.2,
        cropTop: 0.08,
        cropBottom: 0.08,
        panX: 0,
        panY: -0.05,
        fitWithBlur: false,
      });
    } else {
      setFraming((prev) => ({ ...prev, mode: 'custom' }));
    }
  };

  const handleThumbnailUpload = async (file: File | undefined | null) => {
    if (!file || !stagedId) return;
    setThumbError(null);
    setUploadingThumb(true);
    try {
      const res = await updateStagedVisualIdentity(stagedId, {
        fixedTitle: fixedTitle.trim(),
        thumbnailFile: file,
      });
      setHasCustomThumbnail(Boolean(res.fixedThumbnailFilename));
      setThumbVersion(res.fixedThumbnailUpdatedAt || Date.now());
    } catch (err) {
      setThumbError(
        err instanceof Error
          ? err.message
          : 'Não foi possível carregar a imagem de thumbnail.'
      );
    } finally {
      setUploadingThumb(false);
    }
  };

  const handleResetCustomThumbnail = async () => {
    if (!stagedId) return;
    setThumbError(null);
    setUploadingThumb(true);
    try {
      await deleteStagedThumbnail(stagedId);
      setHasCustomThumbnail(false);
      setThumbVersion(Date.now());
    } catch (err) {
      setThumbError(
        err instanceof Error ? err.message : 'Falha ao remover thumbnail personalizada.'
      );
    } finally {
      setUploadingThumb(false);
    }
  };

  const buildConfig = (): CutConfig => {
    const dur = Math.max(10, Math.min(600, Number(clipDurationSec) || 60));
    const clipCount: CutConfig['clipCount'] =
      countOption === 'all'
        ? 'all'
        : countOption === 'auto'
        ? 'auto'
        : countOption === 'custom'
        ? Math.max(1, Math.round(customCount) || 5)
        : presetCount;

    return {
      clipDurationSec: dur,
      minDuration: Math.min(15, dur),
      maxDuration: Math.max(180, dur),
      customDuration: dur,
      clipCount,
      selectionMode,
      aspectRatio,
      framing,
      subtitleStyle: {
        ...DEFAULT_SUBTITLE_STYLE,
        enabled: subtitlesEnabled,
        deliveryMode: subtitleDeliveryMode,
        preset: subtitlePreset,
      },
      ...(fixedTitle.trim() ? { fixedTitle: fixedTitle.trim().slice(0, 100) } : {}),
    };
  };

  const handleStartProcessing = async () => {
    if (!stagedId || !inspectedMeta) {
      setSubmitError('Importe e valide um vídeo antes de iniciar os cortes.');
      return;
    }
    setSubmitError(null);
    setSubmitting(true);
    try {
      const config = buildConfig();
      const { job } = await startJobFromStaged(
        stagedId,
        config,
        fixedTitle.trim() || undefined
      );
      onJobStarted(job);
    } catch (err) {
      setSubmitError(
        err instanceof Error
          ? err.message
          : 'Não foi possível iniciar o processamento do vídeo.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const estimatedAllCount = inspectedMeta
    ? Math.max(1, Math.floor(inspectedMeta.durationSec / Math.max(10, clipDurationSec)))
    : null;

  return (
    <div className="mx-auto max-w-[1320px] space-y-8 px-6 py-8">
      <div className="space-y-1">
        <h1 className="font-display text-2xl font-bold text-white sm:text-3xl">
          Importar Vídeo e Configurar Cortes
        </h1>
        <p className="text-sm text-slate-400">
          Envie um arquivo do seu computador ou importe diretamente por link,
          configure duração, quantidade, seleção e enquadramento vertical.
        </p>
      </div>

      <div className="grid grid-cols-1 gap-8 lg:grid-cols-12">
        {/* Left column: Source Import + Validated Metadata + Mobile Framing Preview */}
        <div className="space-y-6 lg:col-span-6">
          <div className="inline-flex rounded-lg border border-white/10 bg-[#0F1117] p-1">
            <button
              type="button"
              onClick={() => {
                setSourceMode('upload');
                setSubmitError(null);
              }}
              className={`inline-flex items-center gap-2 rounded-md px-4 py-2 text-sm font-medium transition-colors whitespace-nowrap cursor-pointer ${
                sourceMode === 'upload'
                  ? 'bg-violet-600 text-white'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              <Upload className="h-4 w-4" />
              Upload de Arquivo
            </button>
            <button
              type="button"
              onClick={() => {
                setSourceMode('link');
                setSubmitError(null);
              }}
              className={`inline-flex items-center gap-2 rounded-md px-4 py-2 text-sm font-medium transition-colors whitespace-nowrap cursor-pointer ${
                sourceMode === 'link'
                  ? 'bg-violet-600 text-white'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              <Globe className="h-4 w-4" />
              Importar por Link
            </button>
          </div>

          {sourceMode === 'upload' ? (
            <div className="rounded-2xl border border-white/10 bg-[#0F1117] p-6 space-y-5">
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragOver(true);
                }}
                onDragLeave={() => setDragOver(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragOver(false);
                  void handleFileChosen(e.dataTransfer.files?.[0]);
                }}
                onClick={() => fileInputRef.current?.click()}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    fileInputRef.current?.click();
                  }
                }}
                className={`flex flex-col items-center justify-center rounded-xl border-2 border-dashed px-6 py-10 text-center transition-colors cursor-pointer ${
                  dragOver
                    ? 'border-violet-500 bg-violet-500/10'
                    : 'border-white/15 bg-[#141720] hover:border-violet-500/60'
                }`}
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="video/mp4,video/quicktime,video/webm,video/x-matroska,.mp4,.mov,.m4v,.webm,.mkv,.avi"
                  className="hidden"
                  onChange={(e) => {
                    void handleFileChosen(e.target.files?.[0]);
                    e.target.value = '';
                  }}
                />
                <FileVideo className="mb-3 h-9 w-9 text-violet-400" />
                <p className="font-display text-base font-semibold text-white">
                  Arraste seu vídeo aqui ou clique para selecionar
                </p>
                <p className="mt-1 text-xs text-slate-400">
                  MP4, MOV, M4V, WebM, MKV · Envio em partes (5 MB) com retomada
                  automática para vídeos grandes (100 MB a 2 GB+)
                </p>
              </div>

              {(inspecting || uploadPaused || (uploadProgress && !stagedId)) &&
                uploadProgress && (
                  <div className="space-y-3 rounded-xl border border-blue-500/30 bg-blue-500/10 p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-medium text-blue-200">
                      <span className="inline-flex items-center gap-2">
                        {inspecting ? (
                          <Loader2 className="h-4 w-4 animate-spin text-blue-400" />
                        ) : (
                          <Pause className="h-4 w-4 text-amber-400" />
                        )}
                        <span>
                          {uploadPaused
                            ? 'Envio pausado pelo usuário'
                            : uploadProgress.detail}
                        </span>
                      </span>
                      <span className="font-mono text-sm font-bold text-white tabular-nums">
                        {uploadProgress.percent}%
                      </span>
                    </div>

                    <div className="h-2 overflow-hidden rounded-full bg-white/10">
                      <div
                        className={`h-full transition-all duration-200 ${
                          uploadPaused
                            ? 'bg-amber-500'
                            : 'bg-gradient-to-r from-violet-500 to-blue-500'
                        }`}
                        style={{
                          width: `${Math.max(2, uploadProgress.percent)}%`,
                        }}
                      />
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] text-slate-300 tabular-nums">
                      <span>
                        {formatBytes(uploadProgress.bytesSent)} /{' '}
                        {formatBytes(uploadProgress.totalBytes)} · Parte{' '}
                        {uploadProgress.completedChunks}/
                        {uploadProgress.totalChunks}
                      </span>
                      <span>
                        {uploadProgress.speedBytesPerSec > 0 && !uploadPaused
                          ? `${formatBytes(uploadProgress.speedBytesPerSec)}/s`
                          : uploadPaused
                          ? 'Pausado'
                          : 'Calculando velocidade...'}
                        {uploadProgress.etaSeconds !== null &&
                        uploadProgress.etaSeconds > 0 &&
                        !uploadPaused
                          ? ` · ~${uploadProgress.etaSeconds}s restantes`
                          : ''}
                      </span>
                    </div>

                    {uploadProgress.resumedChunks > 0 && (
                      <div className="text-[11px] text-emerald-300">
                        Retomada inteligente: {uploadProgress.resumedChunks} parte(s)
                        já existentes foram aproveitadas automaticamente.
                      </div>
                    )}

                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      {inspecting && uploadProgress.phase === 'uploading' && (
                        <button
                          type="button"
                          onClick={handlePauseUpload}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-white/10 px-3 py-1.5 text-xs font-medium text-white hover:bg-white/20 cursor-pointer"
                        >
                          <Pause className="h-3.5 w-3.5" />
                          Pausar
                        </button>
                      )}
                      {(!inspecting || uploadPaused) && selectedFile && (
                        <button
                          type="button"
                          onClick={() => void handleResumeUpload()}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-violet-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-violet-500 cursor-pointer"
                        >
                          <Play className="h-3.5 w-3.5" />
                          Retomar Envio
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => void handleCancelUpload()}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-1.5 text-xs font-medium text-rose-200 hover:bg-rose-500/20 cursor-pointer"
                      >
                        <X className="h-3.5 w-3.5" />
                        Cancelar
                      </button>
                    </div>
                  </div>
                )}

              {uploadError && (
                <div className="space-y-3 rounded-xl border border-rose-500/40 bg-rose-500/10 p-4 text-sm text-rose-200">
                  <div className="flex items-start gap-3">
                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
                    <span>{uploadError}</span>
                  </div>
                  {selectedFile && !inspecting && (
                    <button
                      type="button"
                      onClick={() => void handleResumeUpload()}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-rose-500 cursor-pointer"
                    >
                      <Play className="h-3.5 w-3.5" />
                      Retomar Envio de Onde Parou
                    </button>
                  )}
                </div>
              )}
            </div>
          ) : (
            <div className="rounded-2xl border border-white/10 bg-[#0F1117] p-6 space-y-5">
              <div className="space-y-2">
                <label
                  htmlFor="video-url-input"
                  className="block text-sm font-medium text-slate-200"
                >
                  Link do vídeo
                </label>
                <div className="flex flex-col gap-3 sm:flex-row">
                  <input
                    id="video-url-input"
                    type="url"
                    value={videoUrl}
                    onChange={(e) => {
                      setVideoUrl(e.target.value);
                      setLinkError(null);
                    }}
                    placeholder="Insira o link do vídeo aqui"
                    className="flex-1 rounded-lg border border-white/15 bg-[#141720] px-4 py-2.5 text-sm text-white placeholder:text-slate-500 focus:border-violet-500 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => void handleImportLink()}
                    disabled={importingLink}
                    className="inline-flex items-center justify-center gap-2 rounded-lg bg-violet-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-violet-500 disabled:opacity-50 whitespace-nowrap cursor-pointer"
                  >
                    {importingLink && (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    )}
                    Importar vídeo
                  </button>
                </div>
                <p className="text-xs text-slate-400">
                  Suporta links diretos públicos (MP4/MOV/WebM), links diretos do
                  Dropbox e páginas públicas com mídia autorizada sem DRM.
                </p>
              </div>

              {importTask && importTask.status !== 'error' && importTask.status !== 'ready' && (
                <div className="space-y-2 rounded-xl border border-blue-500/30 bg-blue-500/10 p-4">
                  <div className="flex items-center justify-between text-xs font-medium text-blue-200">
                    <span className="inline-flex items-center gap-2">
                      <Loader2 className="h-4 w-4 animate-spin" />
                      {importTask.detail}
                    </span>
                    <span className="font-mono tabular-nums">
                      {importTask.progress}%
                    </span>
                  </div>
                  <div className="h-1.5 overflow-hidden rounded-full bg-white/10">
                    <div
                      className="h-full bg-blue-500 transition-all"
                      style={{ width: `${Math.max(5, importTask.progress)}%` }}
                    />
                  </div>
                  {importTask.bytesDownloaded > 0 && (
                    <div className="font-mono text-[11px] text-slate-400 tabular-nums">
                      Recebido: {formatBytes(importTask.bytesDownloaded)}
                      {importTask.totalBytes
                        ? ` / ${formatBytes(importTask.totalBytes)}`
                        : ''}
                    </div>
                  )}
                </div>
              )}

              {linkError && (
                <div className="space-y-3 rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 text-sm text-amber-200">
                  <div className="flex items-start gap-2.5">
                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                    <div>
                      <div className="font-semibold">
                        Não foi possível importar diretamente por este link
                      </div>
                      <p className="mt-1 text-xs leading-relaxed opacity-90">
                        {linkError}
                      </p>
                    </div>
                  </div>
                  {importTask?.requiresUpload && (
                    <button
                      type="button"
                      onClick={() => setSourceMode('upload')}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-white/10 px-3.5 py-2 text-xs font-semibold text-white hover:bg-white/20 cursor-pointer"
                    >
                      <Upload className="h-3.5 w-3.5" />
                      Enviar Arquivo Original por Upload
                    </button>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Validated Metadata + Smartphone Framing Preview */}
          {inspectedMeta && stagedId && (
            <div className="rounded-2xl border border-emerald-500/30 bg-[#0F1117] p-6 space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-2 text-sm font-semibold text-emerald-300">
                <span className="inline-flex items-center gap-2">
                  <CheckCircle2 className="h-4 w-4 shrink-0" />
                  Vídeo validado e pronto para criar os cortes
                </span>
                {verifiedSha256 && (
                  <span
                    title={`SHA-256: ${verifiedSha256}`}
                    className="font-mono text-[11px] font-normal text-emerald-400/80"
                  >
                    SHA-256: {verifiedSha256.slice(0, 12)}...
                  </span>
                )}
              </div>

              <div className="grid grid-cols-2 gap-3 rounded-xl border border-white/10 bg-[#141720] p-4 text-xs sm:grid-cols-3">
                <div>
                  <div className="text-slate-400">Arquivo</div>
                  <div
                    className="truncate font-medium text-white"
                    title={inspectedMeta.originalName}
                  >
                    {inspectedMeta.originalName}
                  </div>
                </div>
                <div>
                  <div className="text-slate-400">Duração</div>
                  <div className="font-mono font-medium text-white tabular-nums">
                    {formatDuration(inspectedMeta.durationSec)} (
                    {inspectedMeta.durationSec.toFixed(1)}s)
                  </div>
                </div>
                <div>
                  <div className="text-slate-400">Tamanho</div>
                  <div className="font-mono font-medium text-white tabular-nums">
                    {formatBytes(inspectedMeta.sizeBytes)}
                  </div>
                </div>
                <div>
                  <div className="text-slate-400">Resolução</div>
                  <div className="font-mono font-medium text-white tabular-nums">
                    {inspectedMeta.width}x{inspectedMeta.height}
                  </div>
                </div>
                <div>
                  <div className="text-slate-400">Proporção</div>
                  <div className="font-medium text-white">
                    {inspectedMeta.aspectRatioLabel}
                  </div>
                </div>
                <div>
                  <div className="text-slate-400">Codecs (Vídeo / Áudio)</div>
                  <div className="font-mono font-medium text-white">
                    {inspectedMeta.videoCodec} /{' '}
                    {inspectedMeta.audioCodec || 'sem áudio'}
                  </div>
                </div>
              </div>

              {/* Identidade Visual Fixa por Vídeo Original */}
              <div className="space-y-4 rounded-xl border border-violet-500/25 bg-[#141720] p-4">
                <div className="space-y-0.5">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-violet-300">
                    Identidade Visual Fixa (Todos os Cortes 9:16)
                  </h3>
                  <p className="text-[11px] leading-relaxed text-slate-400">
                    Este título e esta thumbnail permanecem idênticos em todos os cortes
                    gerados a partir deste vídeo original.
                  </p>
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="fixed-video-title-input"
                    className="block text-xs font-medium text-slate-200"
                  >
                    Título do vídeo original (faixa central vermelha)
                  </label>
                  <input
                    id="fixed-video-title-input"
                    type="text"
                    maxLength={100}
                    value={fixedTitle}
                    onChange={(e) => setFixedTitle(e.target.value)}
                    onBlur={() => {
                      if (stagedId) {
                        void updateStagedVisualIdentity(stagedId, {
                          fixedTitle: fixedTitle.trim(),
                        }).catch(() => {});
                      }
                    }}
                    placeholder="Ex: O DESAFIO MAIS INSANO DO MUNDO!"
                    className="w-full rounded-lg border border-white/15 bg-[#0F1117] px-3.5 py-2 text-sm font-medium text-white placeholder:text-slate-500 focus:border-violet-500 focus:outline-none"
                  />
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium text-slate-200">
                      Thumbnail do vídeo original (44% inferior estático)
                    </span>
                    <span className="font-mono text-[10px] text-slate-400">
                      {hasCustomThumbnail ? 'Imagem enviada' : 'Frame automático'}
                    </span>
                  </div>

                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
                    <div className="relative h-20 w-28 shrink-0 overflow-hidden rounded-lg border border-white/15 bg-black">
                      <img
                        key={`thumb_prev_${thumbVersion}`}
                        src={getStagedCoverUrl(stagedId, thumbVersion)}
                        alt="Prévia da thumbnail fixa"
                        className="h-full w-full object-cover"
                      />
                    </div>

                    <div className="flex flex-1 flex-wrap items-center gap-2">
                      <input
                        ref={thumbnailInputRef}
                        type="file"
                        accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp"
                        className="hidden"
                        onChange={(e) => {
                          void handleThumbnailUpload(e.target.files?.[0]);
                          e.target.value = '';
                        }}
                      />
                      <button
                        type="button"
                        disabled={uploadingThumb}
                        onClick={() => thumbnailInputRef.current?.click()}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-violet-500/40 bg-violet-600/20 px-3 py-2 text-xs font-semibold text-violet-100 hover:bg-violet-600/30 disabled:opacity-50 cursor-pointer"
                      >
                        {uploadingThumb ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <ImageIcon className="h-3.5 w-3.5 text-violet-300" />
                        )}
                        {hasCustomThumbnail
                          ? 'Substituir thumbnail'
                          : 'Enviar thumbnail'}
                      </button>

                      {hasCustomThumbnail && (
                        <button
                          type="button"
                          disabled={uploadingThumb}
                          onClick={() => void handleResetCustomThumbnail()}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-white/5 px-3 py-2 text-xs font-medium text-slate-300 hover:bg-white/10 disabled:opacity-50 cursor-pointer"
                        >
                          <RotateCcw className="h-3.5 w-3.5" />
                          Usar frame do vídeo
                        </button>
                      )}
                    </div>
                  </div>

                  {thumbError && (
                    <p className="text-xs text-rose-300">{thumbError}</p>
                  )}
                </div>
              </div>

              <div className="border-t border-white/10 pt-4">
                <div className="mb-3 flex items-center gap-2 text-xs font-medium text-slate-300">
                  <Smartphone className="h-4 w-4 text-violet-400" />
                  Pré-visualização do Enquadramento ({aspectRatio})
                </div>
                <MobilePreviewFrame
                  videoUrl={getStagedStreamUrl(stagedId)}
                  aspectRatio={aspectRatio}
                  framing={framing}
                  bannerTitle={
                    fixedTitle.trim() ||
                    inspectedMeta.originalName.replace(/\.[^.]+$/, '') ||
                    'TÍTULO DO VÍDEO'
                  }
                  coverImageUrl={getStagedCoverUrl(stagedId, thumbVersion)}
                  controls
                />
              </div>
            </div>
          )}
        </div>

        {/* Right column: Full Cut & Framing Configuration */}
        <div className="space-y-6 lg:col-span-6">
          <div className="rounded-2xl border border-white/10 bg-[#0F1117] p-6 space-y-6">
            <div className="flex items-center gap-2 border-b border-white/10 pb-4">
              <Sliders className="h-4 w-4 text-violet-400" />
              <h2 className="font-display text-lg font-semibold text-white">
                Configurações do Vídeo e Cortes
              </h2>
            </div>

            {/* A) Duração dos Cortes */}
            <div className="space-y-2.5">
              <label className="block text-xs font-medium text-slate-300">
                Duração de cada corte
              </label>
              <div className="flex flex-wrap gap-2">
                {DURATION_PRESETS.map((sec) => (
                  <button
                    key={sec}
                    type="button"
                    onClick={() => {
                      setCustomDurationMode(false);
                      setClipDurationSec(sec);
                    }}
                    className={`rounded-lg border px-3 py-1.5 font-mono text-xs font-medium cursor-pointer tabular-nums ${
                      !customDurationMode && clipDurationSec === sec
                        ? 'border-violet-500 bg-violet-600/20 text-white'
                        : 'border-white/10 bg-[#141720] text-slate-300 hover:border-white/25'
                    }`}
                  >
                    {sec}s
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => setCustomDurationMode(true)}
                  className={`rounded-lg border px-3 py-1.5 text-xs font-medium cursor-pointer ${
                    customDurationMode
                      ? 'border-violet-500 bg-violet-600/20 text-white'
                      : 'border-white/10 bg-[#141720] text-slate-300 hover:border-white/25'
                  }`}
                >
                  Personalizada
                </button>
              </div>
              {customDurationMode && (
                <div className="flex items-center gap-3 pt-1">
                  <input
                    type="number"
                    min={10}
                    max={600}
                    value={clipDurationSec}
                    onChange={(e) =>
                      setClipDurationSec(
                        Math.max(10, Math.min(600, Number(e.target.value) || 30))
                      )
                    }
                    className="w-28 rounded-lg border border-white/15 bg-[#141720] px-3 py-2 font-mono text-sm text-white tabular-nums focus:border-violet-500 focus:outline-none"
                  />
                  <span className="text-xs text-slate-400">
                    segundos por corte (10s a 600s)
                  </span>
                </div>
              )}
            </div>

            {/* B) Quantidade de Cortes (sem limite de 8!) */}
            <div className="space-y-2.5">
              <label className="block text-xs font-medium text-slate-300">
                Quantidade de cortes
              </label>
              <div className="flex flex-wrap gap-2">
                {COUNT_PRESETS.map((qty) => (
                  <button
                    key={qty}
                    type="button"
                    onClick={() => {
                      setCountOption('preset');
                      setPresetCount(qty);
                    }}
                    className={`rounded-lg border px-3 py-1.5 font-mono text-xs font-medium cursor-pointer tabular-nums ${
                      countOption === 'preset' && presetCount === qty
                        ? 'border-violet-500 bg-violet-600/20 text-white'
                        : 'border-white/10 bg-[#141720] text-slate-300 hover:border-white/25'
                    }`}
                  >
                    {qty}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => setCountOption('custom')}
                  className={`rounded-lg border px-3 py-1.5 text-xs font-medium cursor-pointer ${
                    countOption === 'custom'
                      ? 'border-violet-500 bg-violet-600/20 text-white'
                      : 'border-white/10 bg-[#141720] text-slate-300 hover:border-white/25'
                  }`}
                >
                  Personalizada
                </button>
                <button
                  type="button"
                  onClick={() => setCountOption('all')}
                  className={`rounded-lg border px-3 py-1.5 text-xs font-medium cursor-pointer ${
                    countOption === 'all'
                      ? 'border-blue-500 bg-blue-600/20 text-white'
                      : 'border-white/10 bg-[#141720] text-slate-300 hover:border-white/25'
                  }`}
                >
                  Todos os cortes possíveis
                  {estimatedAllCount ? ` (~${estimatedAllCount})` : ''}
                </button>
                <button
                  type="button"
                  onClick={() => setCountOption('auto')}
                  className={`rounded-lg border px-3 py-1.5 text-xs font-medium cursor-pointer ${
                    countOption === 'auto'
                      ? 'border-violet-500 bg-violet-600/20 text-white'
                      : 'border-white/10 bg-[#141720] text-slate-300 hover:border-white/25'
                  }`}
                >
                  IA decide
                </button>
              </div>
              {countOption === 'custom' && (
                <div className="flex items-center gap-3 pt-1">
                  <input
                    type="number"
                    min={1}
                    max={200}
                    value={customCount}
                    onChange={(e) =>
                      setCustomCount(Math.max(1, Math.round(Number(e.target.value) || 1)))
                    }
                    className="w-28 rounded-lg border border-white/15 bg-[#141720] px-3 py-2 font-mono text-sm text-white tabular-nums focus:border-violet-500 focus:outline-none"
                  />
                  <span className="text-xs text-slate-400">
                    cortes desejados (processados em fila de lotes)
                  </span>
                </div>
              )}
            </div>

            {/* C & D) Modo de Seleção */}
            <div className="space-y-2.5">
              <label className="block text-xs font-medium text-slate-300">
                Modo de seleção pelo vídeo inteiro
              </label>
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <button
                  type="button"
                  onClick={() => setSelectionMode('smart')}
                  className={`rounded-xl border p-3.5 text-left transition-colors cursor-pointer ${
                    selectionMode === 'smart'
                      ? 'border-violet-500 bg-violet-600/15 text-white'
                      : 'border-white/10 bg-[#141720] text-slate-300 hover:border-white/25'
                  }`}
                >
                  <div className="text-xs font-semibold">Seleção inteligente</div>
                  <p className="mt-1 text-[11px] leading-relaxed text-slate-400">
                    Analisa o vídeo completo, distribui os melhores momentos sem
                    repetir trechos e pontua o potencial de viralização.
                  </p>
                </button>
                <button
                  type="button"
                  onClick={() => setSelectionMode('sequential')}
                  className={`rounded-xl border p-3.5 text-left transition-colors cursor-pointer ${
                    selectionMode === 'sequential'
                      ? 'border-blue-500 bg-blue-600/15 text-white'
                      : 'border-white/10 bg-[#141720] text-slate-300 hover:border-white/25'
                  }`}
                >
                  <div className="text-xs font-semibold">Divisão sequencial</div>
                  <p className="mt-1 text-[11px] leading-relaxed text-slate-400">
                    Divide o vídeo em partes consecutivas exatas da duração
                    escolhida, sem pular nenhum trecho.
                  </p>
                </button>
              </div>
            </div>

            {/* Formato de Saída */}
            <div className="space-y-2">
              <label className="block text-xs font-medium text-slate-300">
                Formato de Saída (Padrão 9:16 · 1080x1920 MP4 H.264/AAC)
              </label>
              <div className="grid grid-cols-3 gap-2">
                {(
                  [
                    { id: '9:16', label: '9:16 Vertical', sub: '1080x1920' },
                    { id: '1:1', label: '1:1 Quadrado', sub: '1080x1080' },
                    { id: '16:9', label: '16:9 Horizontal', sub: '1920x1080' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setAspectRatio(opt.id)}
                    className={`rounded-lg border px-3 py-2 text-left transition-colors cursor-pointer ${
                      aspectRatio === opt.id
                        ? 'border-violet-500 bg-violet-600/20 text-white'
                        : 'border-white/10 bg-[#141720] text-slate-300 hover:border-white/25'
                    }`}
                  >
                    <div className="text-xs font-semibold">{opt.label}</div>
                    <div className="font-mono text-[11px] text-slate-400">
                      {opt.sub}
                    </div>
                  </button>
                ))}
              </div>
            </div>

            {/* Enquadramento e Recorte Vertical */}
            <div className="space-y-3 border-t border-white/10 pt-4">
              <label className="block text-xs font-medium text-slate-300">
                Enquadramento Vertical
              </label>
              <div className="grid grid-cols-3 gap-2">
                {(
                  [
                    {
                      id: 'auto',
                      label: 'Automático',
                      sub: 'Centraliza rosto/assunto',
                    },
                    {
                      id: 'closeup',
                      label: 'Aproximado',
                      sub: 'Zoom + recorte topo/base',
                    },
                    {
                      id: 'custom',
                      label: 'Personalizado',
                      sub: 'Controle manual total',
                    },
                  ] as const
                ).map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => handleFramingModeChange(m.id)}
                    className={`rounded-lg border p-2.5 text-left cursor-pointer ${
                      framing.mode === m.id
                        ? 'border-blue-500 bg-blue-600/20 text-white'
                        : 'border-white/10 bg-[#141720] text-slate-300'
                    }`}
                  >
                    <div className="text-xs font-semibold">{m.label}</div>
                    <div className="text-[10px] text-slate-400">{m.sub}</div>
                  </button>
                ))}
              </div>

              <div className="grid grid-cols-2 gap-3 rounded-xl border border-white/10 bg-[#141720] p-3.5 text-xs">
                <div className="space-y-1">
                  <div className="flex justify-between text-slate-400">
                    <span>Zoom</span>
                    <span className="font-mono tabular-nums text-white">
                      {framing.zoom.toFixed(2)}x
                    </span>
                  </div>
                  <input
                    type="range"
                    min={1}
                    max={2.2}
                    step={0.05}
                    value={framing.zoom}
                    onChange={(e) =>
                      setFraming((f) => ({
                        ...f,
                        mode: 'custom',
                        zoom: Number(e.target.value),
                      }))
                    }
                    className="w-full accent-violet-500"
                  />
                </div>

                <div className="space-y-1">
                  <div className="flex justify-between text-slate-400">
                    <span>Posição Horizontal</span>
                    <span className="font-mono tabular-nums text-white">
                      {Math.round(framing.panX * 100)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={-1}
                    max={1}
                    step={0.05}
                    value={framing.panX}
                    onChange={(e) =>
                      setFraming((f) => ({
                        ...f,
                        mode: 'custom',
                        panX: Number(e.target.value),
                      }))
                    }
                    className="w-full accent-blue-500"
                  />
                </div>

                <div className="space-y-1">
                  <div className="flex justify-between text-slate-400">
                    <span>Recorte Superior</span>
                    <span className="font-mono tabular-nums text-white">
                      {Math.round(framing.cropTop * 100)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={0.22}
                    step={0.01}
                    value={framing.cropTop}
                    onChange={(e) =>
                      setFraming((f) => ({
                        ...f,
                        mode: 'custom',
                        cropTop: Number(e.target.value),
                      }))
                    }
                    className="w-full accent-violet-500"
                  />
                </div>

                <div className="space-y-1">
                  <div className="flex justify-between text-slate-400">
                    <span>Recorte Inferior</span>
                    <span className="font-mono tabular-nums text-white">
                      {Math.round(framing.cropBottom * 100)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={0.22}
                    step={0.01}
                    value={framing.cropBottom}
                    onChange={(e) =>
                      setFraming((f) => ({
                        ...f,
                        mode: 'custom',
                        cropBottom: Number(e.target.value),
                      }))
                    }
                    className="w-full accent-violet-500"
                  />
                </div>

                <div className="col-span-2 flex items-center justify-between pt-1">
                  <label className="inline-flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={Boolean(framing.fitWithBlur)}
                      onChange={(e) =>
                        setFraming((f) => ({
                          ...f,
                          mode: 'custom',
                          fitWithBlur: e.target.checked,
                        }))
                      }
                      className="accent-blue-500"
                    />
                    Manter vídeo inteiro com fundo desfocado (sem corte lateral)
                  </label>
                </div>
              </div>
            </div>

            {/* Legendas */}
            <div className="space-y-2 border-t border-white/10 pt-4">
              <div className="flex items-center justify-between">
                <label className="text-xs font-medium text-slate-300">
                  Legendas Automáticas em Português
                </label>
                <input
                  type="checkbox"
                  checked={subtitlesEnabled}
                  onChange={(e) => setSubtitlesEnabled(e.target.checked)}
                  className="h-4 w-4 accent-violet-500 cursor-pointer"
                />
              </div>
              {subtitlesEnabled && (
                <div className="space-y-3">
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    {(
                      [
                        { id: 'viral', label: 'Viral' },
                        { id: 'box', label: 'Caixa' },
                        { id: 'clean', label: 'Limpo' },
                        { id: 'mono', label: 'Mono' },
                      ] as const
                    ).map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => setSubtitlePreset(preset.id)}
                        className={`rounded-lg border px-3 py-1.5 text-xs font-medium cursor-pointer ${
                          subtitlePreset === preset.id
                            ? 'border-blue-500 bg-blue-600/20 text-white'
                            : 'border-white/10 bg-[#141720] text-slate-300'
                        }`}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>

                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                    {(
                      [
                        {
                          id: 'burned',
                          label: 'Incorporadas no MP4',
                          sub: 'Padrão Shorts/Reels',
                        },
                        {
                          id: 'both',
                          label: 'MP4 + Arquivo SRT',
                          sub: 'Vídeo legendado e SRT',
                        },
                        {
                          id: 'srt',
                          label: 'SRT Separado',
                          sub: 'Vídeo limpo + SRT',
                        },
                      ] as const
                    ).map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => setSubtitleDeliveryMode(m.id)}
                        className={`rounded-lg border px-3 py-2 text-left cursor-pointer ${
                          subtitleDeliveryMode === m.id
                            ? 'border-violet-500 bg-violet-600/20 text-white'
                            : 'border-white/10 bg-[#141720] text-slate-300'
                        }`}
                      >
                        <div className="text-xs font-semibold">{m.label}</div>
                        <div className="text-[10px] text-slate-400">{m.sub}</div>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {submitError && (
              <div className="flex items-start gap-2.5 rounded-xl border border-rose-500/40 bg-rose-500/10 p-3.5 text-xs text-rose-200">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
                <span>{submitError}</span>
              </div>
            )}

            <button
              type="button"
              disabled={!stagedId || !inspectedMeta || submitting}
              onClick={() => void handleStartProcessing()}
              className="w-full rounded-lg bg-gradient-to-r from-violet-600 to-blue-600 px-5 py-3 text-sm font-semibold text-white transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer"
            >
              {submitting
                ? 'Iniciando Pipeline de Cortes...'
                : 'Gerar Cortes com IA'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

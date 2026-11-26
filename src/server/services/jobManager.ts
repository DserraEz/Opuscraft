import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  analyzeAndIdentifyClips,
  detectSmartVerticalFraming,
  transcribeClipSubtitlesTimed,
  transcribePortugueseAudio,
} from './aiService.ts';
import {
  extractAudioMp3,
  extractCoverImageJpeg,
  generateSrtSubtitles,
  normalizeCoverImageJpeg,
  probeVideo,
  rechunkSubtitleSegments,
  renderClipMp4,
  selectAndExtractCoverImage,
  validateMp4Integrity,
} from './ffmpegService.ts';
import {
  checkDiskSpaceBytes,
  deleteClipDraftFile,
  getClipFilePath,
  getJobDir,
  listAllJobs,
  loadClipDraftFile,
  loadJobRecord,
  saveClipDraftFile,
  saveJobRecord,
} from './fileManager.ts';
import type {
  BatchStats,
  ClipAudioSettings,
  ClipEditorDraft,
  ClipEditorSnapshot,
  ClipFraming,
  ClipItem,
  CutConfig,
  JobRecord,
  ProcessingStageId,
  SubtitleAlignment,
  SubtitleSegment,
  SubtitleStyle,
  TextOverlayItem,
  TimelineVideoSegment,
  VideoMetadata,
} from '../types.ts';

const activeRunners = new Set<string>();
const RENDER_CONCURRENCY = 2;

export const DEFAULT_FRAMING: ClipFraming = {
  mode: 'closeup',
  zoom: 1.15,
  cropTop: 0.06,
  cropBottom: 0.06,
  panX: 0,
  panY: -0.08,
  fitWithBlur: false,
};

export const DEFAULT_SUBTITLE_STYLE: SubtitleStyle = {
  enabled: true,
  deliveryMode: 'burned',
  preset: 'viral',
  fontFamily: 'Liberation Sans',
  fontSize: 42,
  primaryColor: '#FFFFFF',
  highlightColor: '#FACC15',
  backgroundColor: '#090A0F',
  outlineWidth: 4,
  outlineColor: '#000000',
  shadowDepth: 1,
  maxWordsPerBlock: 5,
  highlightMode: 'keyword',
  animation: 'pop',
  position: 'bottom',
  alignment: 'center',
  uppercase: false,
};

export const DEFAULT_AUDIO_SETTINGS: ClipAudioSettings = {
  videoVolume: 1,
  videoMuted: false,
  bgm: null,
};

function sanitizeSubtitleStyle(raw?: Partial<SubtitleStyle> | null): SubtitleStyle {
  const merged = { ...DEFAULT_SUBTITLE_STYLE, ...(raw || {}) };
  const validAlignments: SubtitleAlignment[] = ['left', 'center', 'right'];
  return {
    ...merged,
    fontSize: Math.max(16, Math.min(72, Math.round(Number(merged.fontSize) || 42))),
    maxWordsPerBlock: Math.max(1, Math.min(12, Math.round(Number(merged.maxWordsPerBlock) || 5))),
    outlineWidth: Math.max(0, Math.min(8, Number(merged.outlineWidth ?? 4))),
    shadowDepth: Math.max(0, Math.min(6, Number(merged.shadowDepth ?? 1))),
    alignment: validAlignments.includes(merged.alignment as SubtitleAlignment)
      ? merged.alignment
      : 'center',
  };
}

function sanitizeSegments(
  segments: unknown,
  fallbackStart: number,
  fallbackEnd: number,
  maxDur: number
): TimelineVideoSegment[] {
  if (!Array.isArray(segments) || segments.length === 0) {
    return [
      {
        id: 'vseg_1',
        sourceStart: Math.max(0, Math.round(fallbackStart * 100) / 100),
        sourceEnd: Math.max(
          Math.min(maxDur, Math.max(fallbackStart + 0.5, fallbackEnd)),
          0.5
        ),
        removed: false,
      },
    ];
  }
  const clean: TimelineVideoSegment[] = [];
  for (let i = 0; i < segments.length; i++) {
    const item = segments[i] as Partial<TimelineVideoSegment>;
    const sourceStart = Math.max(
      0,
      Math.min(maxDur - 0.2, Number(item.sourceStart) || 0)
    );
    const sourceEnd = Math.max(
      sourceStart + 0.2,
      Math.min(maxDur, Number(item.sourceEnd) || sourceStart + 0.5)
    );
    clean.push({
      id: typeof item.id === 'string' && item.id ? item.id : `vseg_${i + 1}`,
      sourceStart: Math.round(sourceStart * 100) / 100,
      sourceEnd: Math.round(sourceEnd * 100) / 100,
      removed: Boolean(item.removed),
    });
  }
  if (!clean.some((s) => !s.removed)) {
    clean[0].removed = false;
  }
  return clean;
}

function computeEditedDurationFromSegments(
  segments: TimelineVideoSegment[],
  fallbackStart: number,
  fallbackEnd: number
): number {
  const active = segments.filter((s) => !s.removed && s.sourceEnd - s.sourceStart >= 0.2);
  if (active.length === 0) {
    return Math.max(0.5, Math.round((fallbackEnd - fallbackStart) * 100) / 100);
  }
  const sum = active.reduce((acc, s) => acc + (s.sourceEnd - s.sourceStart), 0);
  return Math.max(0.5, Math.round(sum * 100) / 100);
}

function sanitizeTextOverlays(
  overlays: unknown,
  clipDuration: number
): TextOverlayItem[] {
  if (!Array.isArray(overlays)) return [];
  const validAlign: SubtitleAlignment[] = ['left', 'center', 'right'];
  const out: TextOverlayItem[] = [];
  for (let i = 0; i < overlays.length; i++) {
    const item = overlays[i] as Partial<TextOverlayItem>;
    const start = Math.max(0, Math.min(clipDuration - 0.1, Number(item.start) || 0));
    const end = Math.max(
      start + 0.2,
      Math.min(clipDuration + 0.5, Number(item.end) || start + 2)
    );
    out.push({
      id: typeof item.id === 'string' && item.id ? item.id : `txt_${i + 1}_${randomUUID().slice(0, 5)}`,
      text: String(item.text || '').slice(0, 240),
      start: Math.round(start * 100) / 100,
      end: Math.round(end * 100) / 100,
      xPct: Math.max(5, Math.min(95, Number(item.xPct ?? 50))),
      yPct: Math.max(5, Math.min(95, Number(item.yPct ?? 24))),
      fontSize: Math.max(14, Math.min(72, Math.round(Number(item.fontSize) || 32))),
      fontFamily: item.fontFamily || 'Liberation Sans',
      color: typeof item.color === 'string' && item.color ? item.color : '#FFFFFF',
      backgroundColor:
        typeof item.backgroundColor === 'string' && item.backgroundColor
          ? item.backgroundColor
          : '#090A0F',
      bold: item.bold !== false,
      alignment: validAlign.includes(item.alignment as SubtitleAlignment)
        ? (item.alignment as SubtitleAlignment)
        : 'center',
    });
  }
  return out;
}

function sanitizeAudioSettings(raw: unknown): ClipAudioSettings {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_AUDIO_SETTINGS };
  }
  const obj = raw as Partial<ClipAudioSettings>;
  const bgmRaw = obj.bgm;
  const bgm =
    bgmRaw && typeof bgmRaw === 'object' && bgmRaw.filename
      ? {
          id: String(bgmRaw.id || `bgm_${randomUUID().slice(0, 6)}`),
          name: String(bgmRaw.name || 'Música de fundo').slice(0, 80),
          filename: path.basename(String(bgmRaw.filename)),
          durationSec: Math.max(1, Number(bgmRaw.durationSec) || 24),
          volume: Math.max(0, Math.min(1, Number(bgmRaw.volume ?? 0.25))),
          startOffsetSec: Math.max(0, Number(bgmRaw.startOffsetSec) || 0),
          fadeOutSec: Math.max(0, Math.min(5, Number(bgmRaw.fadeOutSec ?? 1.5))),
          loop: bgmRaw.loop !== false,
          presetId: bgmRaw.presetId,
        }
      : null;

  return {
    videoVolume:
      typeof obj.videoVolume === 'number'
        ? Math.max(0, Math.min(2, obj.videoVolume))
        : 1,
    videoMuted: Boolean(obj.videoMuted),
    bgm,
  };
}

function createSnapshotFromClip(clip: ClipItem): ClipEditorSnapshot {
  return {
    title: clip.title,
    description: clip.description,
    startTime: clip.startTime,
    endTime: clip.endTime,
    aspectRatio: clip.aspectRatio,
    framing: { ...DEFAULT_FRAMING, ...clip.framing },
    subtitleStyle: sanitizeSubtitleStyle(clip.subtitleStyle),
    subtitles: clip.subtitles.map((s) => ({
      ...s,
      keywords: [...(s.keywords || [])],
    })),
    coverImageFilename: clip.coverImageFilename,
    coverTimestampSec: clip.coverTimestampSec,
  };
}

export function resolveJobFixedTitle(job: Pick<JobRecord, 'fixedTitle' | 'config' | 'sourceMeta'>, fallbackTitle?: string): string {
  const fromJob = job.fixedTitle?.trim() || job.config?.fixedTitle?.trim();
  if (fromJob) return fromJob;
  if (fallbackTitle?.trim()) return fallbackTitle.trim();
  const baseName = (job.sourceMeta?.originalName || '').replace(/\.[^.]+$/, '').trim();
  return baseName || 'DESTAQUE DO VÍDEO';
}

export async function ensureJobFixedThumbnail(
  jobDir: string,
  sourceFilename: string,
  job: JobRecord
): Promise<string> {
  if (job.fixedThumbnailFilename) {
    const existing = path.join(jobDir, path.basename(job.fixedThumbnailFilename));
    if (fs.existsSync(existing) && fs.statSync(existing).size >= 1024) {
      return existing;
    }
  }
  const filename = 'fixed_thumbnail.jpg';
  const targetPath = path.join(jobDir, filename);
  if (fs.existsSync(targetPath) && fs.statSync(targetPath).size >= 1024) {
    job.fixedThumbnailFilename = filename;
    if (!job.fixedThumbnailUpdatedAt) {
      job.fixedThumbnailUpdatedAt = Date.now();
    }
    return targetPath;
  }

  const dur = Math.max(2, job.sourceMeta.durationSec || 10);
  await selectAndExtractCoverImage({
    videoPath: path.join(jobDir, sourceFilename),
    startTime: Math.max(0, dur * 0.15),
    endTime: Math.min(dur, dur * 0.75),
    outputPath: targetPath,
    workDir: jobDir,
  });
  job.fixedThumbnailFilename = filename;
  if (!job.fixedThumbnailUpdatedAt) {
    job.fixedThumbnailUpdatedAt = Date.now();
  }
  return targetPath;
}

async function ensureClipCoverImage(
  jobDir: string,
  sourceFilename: string,
  clip: ClipItem,
  job?: JobRecord
): Promise<string> {
  if (
    clip.coverImageFilename &&
    clip.coverImageFilename.includes('_cover_custom_')
  ) {
    const customPath = path.join(jobDir, path.basename(clip.coverImageFilename));
    if (fs.existsSync(customPath) && fs.statSync(customPath).size >= 1024) {
      return customPath;
    }
  }
  if (job) {
    const sharedPath = await ensureJobFixedThumbnail(jobDir, sourceFilename, job);
    clip.coverImageFilename = job.fixedThumbnailFilename;
    if (!clip.coverUpdatedAt) {
      clip.coverUpdatedAt = job.fixedThumbnailUpdatedAt || Date.now();
    }
    return sharedPath;
  }
  if (clip.coverImageFilename) {
    const existing = path.join(jobDir, path.basename(clip.coverImageFilename));
    if (fs.existsSync(existing) && fs.statSync(existing).size >= 1024) {
      return existing;
    }
  }
  const filename = `clip_${clip.index}_cover.jpg`;
  const targetPath = path.join(jobDir, filename);
  const res = await selectAndExtractCoverImage({
    videoPath: path.join(jobDir, sourceFilename),
    startTime: clip.startTime,
    endTime: clip.endTime,
    outputPath: targetPath,
    workDir: jobDir,
  });
  clip.coverImageFilename = filename;
  clip.coverTimestampSec = res.timestampSec;
  if (!clip.coverUpdatedAt) {
    clip.coverUpdatedAt = Date.now();
  }
  return targetPath;
}

export function ensureClipOriginalBackup(jobDir: string, clip: ClipItem): void {
  if (!clip.originalSnapshot) {
    clip.originalSnapshot = createSnapshotFromClip(clip);
  } else if (!clip.originalSnapshot.coverImageFilename && clip.coverImageFilename) {
    clip.originalSnapshot.coverImageFilename = clip.coverImageFilename;
    clip.originalSnapshot.coverTimestampSec = clip.coverTimestampSec;
  }
  if (!clip.originalOutputFilename) {
    clip.originalOutputFilename = `clip_${clip.index}.original.mp4`;
  }
  const currentPath = path.join(jobDir, path.basename(clip.outputFilename));
  const backupPath = path.join(jobDir, path.basename(clip.originalOutputFilename));
  if (fs.existsSync(currentPath) && !fs.existsSync(backupPath)) {
    try {
      fs.copyFileSync(currentPath, backupPath);
    } catch {
      // ignore non-fatal backup copy issue; restore can re-render from snapshot
    }
  }
}

function computeBatchStats(clips: ClipItem[]): BatchStats {
  let completed = 0;
  let rendering = 0;
  let pending = 0;
  let failed = 0;
  for (const c of clips) {
    if (c.status === 'ready') completed++;
    else if (c.status === 'rendering') rendering++;
    else if (c.status === 'error') failed++;
    else pending++;
  }
  return {
    total: clips.length,
    completed,
    rendering,
    pending,
    failed,
  };
}

function setJobStage(
  job: JobRecord,
  id: ProcessingStageId,
  stepNumber: number,
  label: string,
  detail: string,
  progress: number
): void {
  job.stage = { id, stepNumber, label, detail, progress };
  job.batchStats = computeBatchStats(job.clips);
  saveJobRecord(job);
}

function sliceSubtitlesForClip(
  globalSubtitles: JobRecord['globalSubtitles'],
  startTime: number,
  endTime: number,
  maxWordsPerBlock = 5
): SubtitleSegment[] {
  const raw = globalSubtitles
    .filter((seg) => seg.end > startTime && seg.start < endTime)
    .map((seg, idx) => {
      const relStart = Math.max(0, Math.round((seg.start - startTime) * 100) / 100);
      const relEnd = Math.min(
        Math.round((endTime - startTime) * 100) / 100,
        Math.round((seg.end - startTime) * 100) / 100
      );
      return {
        id: `seg_${idx + 1}_${randomUUID().slice(0, 6)}`,
        start: relStart,
        end: relEnd,
        text: seg.text,
        keywords: seg.keywords,
      };
    })
    .filter((s) => s.end > s.start + 0.05);

  return rechunkSubtitleSegments(raw, maxWordsPerBlock);
}

function buildFallbackSubtitlesFromTranscript(
  transcript: string,
  durationSec: number,
  maxWordsPerBlock = 5
): SubtitleSegment[] {
  const clean = transcript.trim().replace(/\s+/g, ' ');
  if (!clean || clean === '[SEM FALA AUDÍVEL]' || durationSec <= 0.5) return [];
  const wordLimit = Math.max(2, Math.min(8, Math.round(maxWordsPerBlock || 5)));
  const words = clean.split(' ');
  const chunks: string[] = [];
  for (let i = 0; i < words.length; i += wordLimit) {
    chunks.push(words.slice(i, i + wordLimit).join(' '));
  }
  if (chunks.length === 0) return [];
  const totalWords = words.length;
  const usableDur = Math.max(0.5, durationSec - 0.3);
  let cursor = 0.15;
  return chunks.map((chunkText, idx) => {
    const chunkWords = chunkText.split(' ').length;
    const slot = (chunkWords / totalWords) * usableDur;
    const end =
      idx === chunks.length - 1
        ? Math.min(durationSec, cursor + Math.max(0.4, slot))
        : Math.min(durationSec - 0.1, cursor + Math.max(0.35, slot));
    const kw = chunkText
      .split(' ')
      .filter((w) => w.replace(/[^\p{L}]/gu, '').length >= 5)
      .slice(0, 1);
    const seg: SubtitleSegment = {
      id: `seg_fb_${idx + 1}_${randomUUID().slice(0, 5)}`,
      start: Math.round(cursor * 100) / 100,
      end: Math.round(Math.max(cursor + 0.25, end) * 100) / 100,
      text: chunkText,
      keywords: kw,
    };
    cursor = seg.end;
    return seg;
  });
}

export function recoverInterruptedJobs(): void {
  const jobs = listAllJobs();
  for (const job of jobs) {
    if (job.status === 'processing' || job.status === 'queued') {
      job.status = 'failed';
      job.stage = {
        id: 'error',
        stepNumber: job.stage.stepNumber || 1,
        label: 'Processamento interrompido',
        detail: 'O servidor foi reiniciado durante o processamento.',
        progress: job.stage.progress || 0,
      };
      job.batchStats = computeBatchStats(job.clips);
      job.error = {
        code: 'PROCESS_INTERRUPTED',
        message: 'O processamento foi interrompido antes de concluir.',
        detail:
          'Você pode clicar em "Tentar novamente" sem precisar enviar o vídeo outra vez.',
        retryable: true,
      };
      saveJobRecord(job);
    }
  }
}

export async function createJobFromSource(params: {
  jobId?: string;
  sourceType: 'upload' | 'link';
  sourceUrl?: string;
  sourcePath: string;
  sourceMeta: VideoMetadata;
  config: CutConfig;
  fixedTitle?: string;
  fixedThumbnailFilename?: string;
  simulateFailure?: string;
}): Promise<JobRecord> {
  const jobId =
    params.jobId || `job_${Date.now().toString(36)}_${randomUUID().slice(0, 6)}`;
  const cleanedDefaultTitle =
    params.sourceMeta.originalName.replace(/\.[^.]+$/, '').trim() ||
    'DESTAQUE DO VÍDEO';
  const resolvedFixedTitle = (
    params.fixedTitle ||
    params.config.fixedTitle ||
    cleanedDefaultTitle
  )
    .trim()
    .slice(0, 100);

  const job: JobRecord = {
    id: jobId,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    sourceType: params.sourceType,
    sourceUrl: params.sourceUrl,
    sourcePath: params.sourcePath,
    sourceMeta: params.sourceMeta,
    config: {
      ...params.config,
      fixedTitle: resolvedFixedTitle,
    },
    fixedTitle: resolvedFixedTitle,
    fixedThumbnailFilename: params.fixedThumbnailFilename,
    fixedThumbnailUpdatedAt: params.fixedThumbnailFilename ? Date.now() : undefined,
    status: 'queued',
    stage: {
      id: 'receiving',
      stepNumber: 1,
      label: 'Recebendo vídeo',
      detail: `Vídeo "${params.sourceMeta.originalName}" validado e armazenado.`,
      progress: 8,
    },
    batchStats: { total: 0, completed: 0, rendering: 0, pending: 0, failed: 0 },
    fullTranscript: '',
    globalSubtitles: [],
    clips: [],
  };

  saveJobRecord(job);
  void runProcessingPipeline(job.id, params.simulateFailure);
  return job;
}

export async function retryJob(jobId: string): Promise<JobRecord> {
  const job = loadJobRecord(jobId);
  if (!job) {
    throw new Error('Tarefa de processamento não encontrada.');
  }
  if (activeRunners.has(jobId)) {
    return job;
  }
  if (!fs.existsSync(job.sourcePath)) {
    throw new Error('O arquivo de vídeo original não está mais disponível no disco.');
  }
  job.status = 'queued';
  job.error = undefined;
  job.warningMessage = undefined;
  job.clips = [];
  job.batchStats = { total: 0, completed: 0, rendering: 0, pending: 0, failed: 0 };
  job.stage = {
    id: 'receiving',
    stepNumber: 1,
    label: 'Recebendo vídeo',
    detail: 'Reiniciando processamento a partir do vídeo armazenado.',
    progress: 8,
  };
  saveJobRecord(job);
  void runProcessingPipeline(jobId);
  return job;
}

export async function retrySingleClip(
  jobId: string,
  clipId: string
): Promise<{ clip: ClipItem; job: JobRecord }> {
  const job = loadJobRecord(jobId);
  if (!job) throw new Error('Projeto não encontrado.');
  const clip = job.clips.find((c) => c.id === clipId);
  if (!clip) throw new Error('Corte não encontrado.');

  clip.status = 'rendering';
  clip.renderProgress = 5;
  clip.errorMessage = undefined;
  job.batchStats = computeBatchStats(job.clips);
  saveJobRecord(job);

  const jobDir = getJobDir(job.id);
  const sourceFilename = path.basename(job.sourcePath);

  try {
    const normalizedStyle = sanitizeSubtitleStyle(clip.subtitleStyle);
    clip.subtitleStyle = normalizedStyle;
    const coverImagePath = await ensureClipCoverImage(jobDir, sourceFilename, clip, job);
    const bannerTitle = resolveJobFixedTitle(job, clip.title);
    const report = await renderClipMp4({
      jobDir,
      sourceFilename,
      sourceMeta: job.sourceMeta,
      startTime: clip.startTime,
      endTime: clip.endTime,
      aspectRatio: clip.aspectRatio,
      framing: clip.framing,
      subtitleStyle: normalizedStyle,
      subtitles: clip.subtitles,
      title: bannerTitle,
      coverImagePath,
      segments: clip.segments,
      textOverlays: clip.textOverlays,
      audioSettings: clip.audioSettings,
      outputFilename: clip.outputFilename,
      onProgress: (pct) => {
        clip.renderProgress = pct;
        saveJobRecord(job);
      },
    });
    clip.status = 'ready';
    clip.renderProgress = 100;
    clip.validation = report;
    clip.updatedAt = Date.now();
    ensureClipOriginalBackup(jobDir, clip);
    job.batchStats = computeBatchStats(job.clips);
    saveJobRecord(job);
    return { clip, job };
  } catch (err) {
    clip.status = 'error';
    clip.errorMessage =
      err instanceof Error ? err.message : 'Erro ao reprocessar corte.';
    job.batchStats = computeBatchStats(job.clips);
    saveJobRecord(job);
    throw err;
  }
}

async function runProcessingPipeline(
  jobId: string,
  simulateFailure?: string
): Promise<void> {
  if (activeRunners.has(jobId)) return;
  activeRunners.add(jobId);

  const job = loadJobRecord(jobId);
  if (!job) {
    activeRunners.delete(jobId);
    return;
  }

  try {
    job.status = 'processing';
    job.error = undefined;
    saveJobRecord(job);

    const spaceCheck = checkDiskSpaceBytes(150 * 1024 * 1024);
    if (!spaceCheck.ok) {
      throw new Error(spaceCheck.message || 'Espaço em disco insuficiente.');
    }

    const jobDir = getJobDir(job.id);
    const sourceFilename = path.basename(job.sourcePath);

    // Stage 2: Analyzing content
    setJobStage(
      job,
      'analyzing',
      2,
      'Analisando conteúdo',
      `Verificando vídeo (${job.sourceMeta.width}x${job.sourceMeta.height}, ${job.sourceMeta.durationSec.toFixed(1)}s, ${job.sourceMeta.aspectRatioLabel})...`,
      14
    );

    if (simulateFailure === 'analyzing') {
      throw new Error('Falha simulada na análise de conteúdo e metadados do vídeo.');
    }

    const freshMeta = await probeVideo(
      job.sourcePath,
      job.sourceMeta.originalName,
      job.sourceMeta.mimeType
    );
    job.sourceMeta = freshMeta;

    // Stage 3: Transcribing audio
    setJobStage(
      job,
      'transcribing',
      3,
      'Transcrevendo áudio',
      freshMeta.hasAudio
        ? 'Extraindo faixa de áudio e executando transcrição integral em português...'
        : 'Vídeo sem trilha de áudio detectada; prosseguindo com análise estrutural.',
      24
    );

    if (simulateFailure === 'transcribing') {
      throw new Error('Falha simulada na transcrição de áudio em português.');
    }

    let verbatimTranscript = '';
    const audioPath = path.join(jobDir, 'audio_track.mp3');
    if (freshMeta.hasAudio) {
      const extracted = await extractAudioMp3(job.sourcePath, audioPath);
      if (extracted) {
        job.audioPath = audioPath;
        verbatimTranscript = await transcribePortugueseAudio(
          audioPath,
          freshMeta.durationSec,
          jobDir
        );
      }
    }
    job.fullTranscript = verbatimTranscript;
    saveJobRecord(job);

    // Stage 4: Identifying best moments & viral scoring across full video
    setJobStage(
      job,
      'identifying',
      4,
      'Identificando melhores momentos',
      job.config.selectionMode === 'sequential'
        ? 'Estruturando divisão sequencial e calculando potencial de viralização...'
        : 'IA analisando o vídeo inteiro para distribuir os melhores momentos e pontuar potencial de viralização...',
      38
    );

    if (simulateFailure === 'identifying') {
      throw new Error('Falha simulada na identificação de melhores momentos pela IA.');
    }

    const aiOutput = await analyzeAndIdentifyClips({
      audioPath: job.audioPath,
      hasAudio: freshMeta.hasAudio,
      verbatimTranscript,
      sourceMeta: freshMeta,
      config: job.config,
      workDir: jobDir,
    });

    job.globalSubtitles = aiOutput.segments;
    job.warningMessage = aiOutput.warningMessage;
    saveJobRecord(job);

    // Stage 5: Creating clip definitions
    setJobStage(
      job,
      'cutting',
      5,
      'Gerando cortes',
      `${aiOutput.clips.length} corte(s) estruturado(s) no modo ${job.config.selectionMode === 'sequential' ? 'Divisão Sequencial' : 'Seleção Inteligente'}.`,
      48
    );

    // Compute smart vertical framing if framing.mode === 'auto'
    let sharedAutoFraming: ClipFraming | null = null;
    if (job.config.framing.mode === 'auto') {
      if (aiOutput.clips.length > 6) {
        // Sample representative framing from midpoint of video for large batches
        sharedAutoFraming = await detectSmartVerticalFraming({
          videoPath: job.sourcePath,
          startTime: freshMeta.durationSec * 0.25,
          endTime: freshMeta.durationSec * 0.75,
          workDir: jobDir,
          sourceMeta: freshMeta,
        });
      }
    }

    const maxWordsPerBlock =
      job.config.subtitleStyle?.maxWordsPerBlock ||
      DEFAULT_SUBTITLE_STYLE.maxWordsPerBlock;
    const normalizedJobSubStyle: SubtitleStyle = {
      ...DEFAULT_SUBTITLE_STYLE,
      ...job.config.subtitleStyle,
    };

    const clips: ClipItem[] = [];
    for (let idx = 0; idx < aiOutput.clips.length; idx++) {
      const proposal = aiOutput.clips[idx];
      const index = idx + 1;
      const clipId = `clip_${index}_${randomUUID().slice(0, 6)}`;
      const subtitles = sliceSubtitlesForClip(
        aiOutput.segments,
        proposal.startTime,
        proposal.endTime,
        maxWordsPerBlock
      );

      let clipFraming: ClipFraming = { ...job.config.framing };
      if (job.config.framing.mode === 'auto') {
        clipFraming =
          sharedAutoFraming ||
          (await detectSmartVerticalFraming({
            videoPath: job.sourcePath,
            startTime: proposal.startTime,
            endTime: proposal.endTime,
            workDir: jobDir,
            sourceMeta: freshMeta,
          }));
      }

      clips.push({
        id: clipId,
        index,
        title: proposal.title,
        description: proposal.description,
        justification: proposal.justification,
        transcript: proposal.transcript,
        viralAnalysis: proposal.viralAnalysis,
        startTime: proposal.startTime,
        endTime: proposal.endTime,
        durationSec:
          Math.round((proposal.endTime - proposal.startTime) * 100) / 100,
        aspectRatio: job.config.aspectRatio,
        framing: clipFraming,
        subtitleStyle: { ...normalizedJobSubStyle },
        subtitles,
        status: 'pending',
        renderProgress: 0,
        outputFilename: `clip_${index}.mp4`,
        updatedAt: Date.now(),
      });
    }

    job.clips = clips;
    job.batchStats = computeBatchStats(clips);
    saveJobRecord(job);

    // Stage 6: Generating & synchronizing exact per-clip audio subtitles
    setJobStage(
      job,
      'subtitling',
      6,
      'Aplicando legendas',
      'Sincronizando legendas exatas por áudio em cada corte...',
      52
    );

    if (simulateFailure === 'rendering') {
      throw new Error('Falha simulada durante a renderização FFmpeg.');
    }

    if (
      normalizedJobSubStyle.enabled &&
      freshMeta.hasAudio &&
      job.audioPath &&
      fs.existsSync(job.audioPath)
    ) {
      let subCursor = 0;
      let syncedCount = 0;
      const subWorker = async () => {
        while (true) {
          const i = subCursor++;
          if (i >= job.clips.length) break;
          const clip = job.clips[i];
          try {
            const timed = await transcribeClipSubtitlesTimed({
              audioPath: job.audioPath!,
              clipIndex: clip.index,
              startTime: clip.startTime,
              endTime: clip.endTime,
              maxWordsPerBlock,
              workDir: jobDir,
            });
            if (timed.segments.length > 0) {
              clip.subtitles = rechunkSubtitleSegments(
                timed.segments.map((s, sIdx) => ({
                  id: `seg_${clip.index}_${sIdx + 1}_${randomUUID().slice(0, 5)}`,
                  start: s.start,
                  end: s.end,
                  text: s.text,
                  keywords: s.keywords,
                })),
                maxWordsPerBlock
              );
              if (timed.transcript) {
                clip.transcript = timed.transcript;
              }
            } else if (clip.subtitles.length === 0 && clip.transcript) {
              clip.subtitles = buildFallbackSubtitlesFromTranscript(
                clip.transcript,
                clip.durationSec,
                maxWordsPerBlock
              );
            }
          } catch {
            if (clip.subtitles.length === 0 && clip.transcript) {
              clip.subtitles = buildFallbackSubtitlesFromTranscript(
                clip.transcript,
                clip.durationSec,
                maxWordsPerBlock
              );
            }
          }
          syncedCount++;
          setJobStage(
            job,
            'subtitling',
            6,
            'Aplicando legendas',
            `Legendas sincronizadas em ${syncedCount}/${job.clips.length} corte(s)...`,
            52 + Math.round((syncedCount / Math.max(1, job.clips.length)) * 4)
          );
        }
      };
      const subWorkerCount = Math.min(2, job.clips.length);
      await Promise.all(Array.from({ length: subWorkerCount }, () => subWorker()));
    }

    // Stage 7: Ensure single shared fixed thumbnail + fixed title before batch rendering
    const sharedBannerTitle = resolveJobFixedTitle(job);
    job.fixedTitle = sharedBannerTitle;
    if (job.config.aspectRatio === '9:16') {
      await ensureJobFixedThumbnail(jobDir, sourceFilename, job);
      for (const c of job.clips) {
        if (!c.coverImageFilename) {
          c.coverImageFilename = job.fixedThumbnailFilename;
          c.coverUpdatedAt = job.fixedThumbnailUpdatedAt;
        }
      }
      saveJobRecord(job);
    }

    let nextQueueIdx = 0;
    const totalClips = job.clips.length;

    const updateRenderingStageProgress = () => {
      const stats = computeBatchStats(job.clips);
      job.batchStats = stats;
      const avgClipPct =
        job.clips.reduce(
          (sum, c) =>
            sum + (c.status === 'ready' ? 100 : c.status === 'rendering' ? c.renderProgress : 0),
          0
        ) / Math.max(1, totalClips);
      const overallPct = 56 + Math.round((avgClipPct / 100) * 36);
      job.stage = {
        id: 'rendering',
        stepNumber: 7,
        label: 'Renderizando vídeos',
        detail: `Fila em lotes: ${stats.completed}/${stats.total} concluídos · ${stats.rendering} em renderização · ${stats.pending} pendentes`,
        progress: Math.min(92, overallPct),
      };
      saveJobRecord(job);
    };

    const worker = async () => {
      while (true) {
        const currentIdx = nextQueueIdx++;
        if (currentIdx >= totalClips) break;

        const clip = job.clips[currentIdx];
        clip.status = 'rendering';
        clip.renderProgress = 5;
        updateRenderingStageProgress();

        try {
          const coverImagePath = await ensureClipCoverImage(jobDir, sourceFilename, clip, job);
          const report = await renderClipMp4({
            jobDir,
            sourceFilename,
            sourceMeta: freshMeta,
            startTime: clip.startTime,
            endTime: clip.endTime,
            aspectRatio: clip.aspectRatio,
            framing: clip.framing,
            subtitleStyle: clip.subtitleStyle,
            subtitles: clip.subtitles,
            title: sharedBannerTitle,
            coverImagePath,
            outputFilename: clip.outputFilename,
            onProgress: (clipPct) => {
              clip.renderProgress = clipPct;
              updateRenderingStageProgress();
            },
          });

          clip.status = 'ready';
          clip.renderProgress = 100;
          clip.validation = report;
          clip.updatedAt = Date.now();
          updateRenderingStageProgress();
        } catch (err) {
          clip.status = 'error';
          clip.errorMessage =
            err instanceof Error ? err.message : 'Erro ao renderizar corte.';
          updateRenderingStageProgress();
        }
      }
    };

    const workerCount = Math.min(RENDER_CONCURRENCY, totalClips);
    await Promise.all(Array.from({ length: workerCount }, () => worker()));

    // Stage 8: Validating all final files
    setJobStage(
      job,
      'validating',
      8,
      'Validando arquivos',
      'Verificando container MP4, moov atom, áudio/vídeo e tamanho dos cortes...',
      95
    );

    if (simulateFailure === 'validating') {
      throw new Error('Falha simulada na validação de integridade do arquivo MP4.');
    }

    let readyCount = 0;
    for (const clip of job.clips) {
      if (clip.status !== 'ready') continue;
      const filePath = getClipFilePath(job.id, clip.outputFilename);
      const prevValidation = clip.validation;
      const report = await validateMp4Integrity(filePath);
      const wantsBurned =
        clip.subtitleStyle.enabled &&
        (clip.subtitleStyle.deliveryMode || 'burned') !== 'srt' &&
        clip.subtitles.length > 0;
      if (wantsBurned && prevValidation?.subtitlesBurned !== true) {
        clip.status = 'error';
        clip.errorMessage =
          'Legendas incorporadas solicitadas não foram confirmadas no MP4 final.';
        continue;
      }
      report.subtitlesBurned = prevValidation?.subtitlesBurned;
      report.overlaysBurned = prevValidation?.overlaysBurned;
      report.layout3ZoneApplied = prevValidation?.layout3ZoneApplied;
      report.bannerTitleBurned = prevValidation?.bannerTitleBurned;
      clip.validation = report;
      if (!report.valid) {
        clip.status = 'error';
        clip.errorMessage =
          report.error || 'Arquivo MP4 inválido após validação final.';
      } else {
        ensureClipOriginalBackup(jobDir, clip);
        readyCount++;
      }
    }

    job.batchStats = computeBatchStats(job.clips);

    if (readyCount === 0) {
      throw new Error(
        job.clips[0]?.errorMessage ||
          'Nenhum corte pôde ser validado com sucesso após a renderização.'
      );
    }

    // Stage 9: Ready for download
    job.status = 'completed';
    setJobStage(
      job,
      'ready',
      9,
      'Disponibilizando downloads',
      `${readyCount} de ${job.clips.length} corte(s) validado(s) e pronto(s) para pré-visualização e download.`,
      100
    );
  } catch (err) {
    const message =
      err instanceof Error
        ? err.message
        : 'Erro inesperado durante o processamento do vídeo.';
    job.status = 'failed';
    job.batchStats = computeBatchStats(job.clips);
    job.stage = {
      id: 'error',
      stepNumber: job.stage.stepNumber || 1,
      label: 'Falha no processamento',
      detail: message,
      progress: job.stage.progress || 0,
    };
    job.error = {
      code: 'PIPELINE_ERROR',
      message,
      retryable: true,
    };
    saveJobRecord(job);
  } finally {
    activeRunners.delete(jobId);
  }
}

export function getClipDraft(
  jobId: string,
  clipId: string
): {
  draft: ClipEditorDraft | null;
  originalSnapshot: ClipEditorSnapshot | null;
} {
  const job = loadJobRecord(jobId);
  if (!job) throw new Error('Projeto não encontrado.');
  const clip = job.clips.find((c) => c.id === clipId);
  if (!clip) throw new Error('Corte não encontrado.');
  const fileDraft = loadClipDraftFile(jobId, clipId);
  return {
    draft: fileDraft || clip.editorDraft || null,
    originalSnapshot: clip.originalSnapshot || createSnapshotFromClip(clip),
  };
}

export function saveClipDraft(
  jobId: string,
  clipId: string,
  payload: Partial<ClipEditorDraft>
): { clip: ClipItem; job: JobRecord; draft: ClipEditorDraft } {
  const job = loadJobRecord(jobId);
  if (!job) throw new Error('Projeto não encontrado.');
  const clip = job.clips.find((c) => c.id === clipId);
  if (!clip) throw new Error('Corte não encontrado.');

  const jobDir = getJobDir(job.id);
  ensureClipOriginalBackup(jobDir, clip);

  const prevDraft = loadClipDraftFile(jobId, clipId) || clip.editorDraft;
  const maxDur = Math.max(2, job.sourceMeta.durationSec);

  const startTime =
    typeof payload.startTime === 'number' && Number.isFinite(payload.startTime)
      ? Math.max(0, Math.min(maxDur - 0.5, payload.startTime))
      : prevDraft?.startTime ?? clip.startTime;
  const endTime =
    typeof payload.endTime === 'number' && Number.isFinite(payload.endTime)
      ? Math.max(startTime + 0.5, Math.min(maxDur, payload.endTime))
      : prevDraft?.endTime ?? clip.endTime;

  const segments = sanitizeSegments(
    payload.segments ?? prevDraft?.segments ?? clip.segments,
    startTime,
    endTime,
    maxDur
  );
  const editedDur = computeEditedDurationFromSegments(segments, startTime, endTime);

  const subtitlesRaw = Array.isArray(payload.subtitles)
    ? payload.subtitles
    : prevDraft?.subtitles ?? clip.subtitles;
  const subtitles: SubtitleSegment[] = subtitlesRaw.map((s, idx) => ({
    id: s.id || `seg_${idx + 1}`,
    start: Math.max(0, Number(s.start) || 0),
    end: Math.min(editedDur + 1, Math.max(0.1, Number(s.end) || 0.2)),
    text: String(s.text || ''),
    keywords: Array.isArray(s.keywords) ? s.keywords : [],
  }));

  const draft: ClipEditorDraft = {
    title:
      typeof payload.title === 'string' && payload.title.trim()
        ? payload.title.trim().slice(0, 80)
        : prevDraft?.title ?? clip.title,
    description:
      typeof payload.description === 'string'
        ? payload.description.trim()
        : prevDraft?.description ?? clip.description,
    startTime,
    endTime,
    aspectRatio: payload.aspectRatio || prevDraft?.aspectRatio || clip.aspectRatio,
    framing: payload.framing
      ? { ...DEFAULT_FRAMING, ...payload.framing }
      : prevDraft?.framing || { ...DEFAULT_FRAMING, ...clip.framing },
    subtitleStyle: sanitizeSubtitleStyle(
      payload.subtitleStyle ?? prevDraft?.subtitleStyle ?? clip.subtitleStyle
    ),
    subtitles,
    coverImageFilename:
      payload.coverImageFilename || prevDraft?.coverImageFilename || clip.coverImageFilename,
    coverTimestampSec:
      payload.coverTimestampSec ?? prevDraft?.coverTimestampSec ?? clip.coverTimestampSec,
    segments,
    textOverlays: sanitizeTextOverlays(
      payload.textOverlays ?? prevDraft?.textOverlays ?? clip.textOverlays,
      editedDur
    ),
    audioSettings: sanitizeAudioSettings(
      payload.audioSettings ?? prevDraft?.audioSettings ?? clip.audioSettings
    ),
    savedAt: new Date().toISOString(),
  };

  saveClipDraftFile(job.id, clip.id, draft);
  clip.editorDraft = draft;
  clip.hasSavedDraft = true;
  clip.draftSavedAt = draft.savedAt;
  saveJobRecord(job);

  return { clip, job, draft };
}

export async function restoreOriginalClip(
  jobId: string,
  clipId: string
): Promise<{ clip: ClipItem; job: JobRecord }> {
  const job = loadJobRecord(jobId);
  if (!job) throw new Error('Projeto não encontrado.');
  const clip = job.clips.find((c) => c.id === clipId);
  if (!clip) throw new Error('Corte não encontrado.');

  const jobDir = getJobDir(job.id);
  deleteClipDraftFile(job.id, clip.id);

  if (clip.originalSnapshot) {
    const snap = clip.originalSnapshot;
    clip.title = snap.title;
    clip.description = snap.description;
    clip.startTime = snap.startTime;
    clip.endTime = snap.endTime;
    clip.durationSec = Math.max(
      0.5,
      Math.round((snap.endTime - snap.startTime) * 100) / 100
    );
    clip.aspectRatio = snap.aspectRatio;
    clip.framing = { ...DEFAULT_FRAMING, ...snap.framing };
    clip.subtitleStyle = sanitizeSubtitleStyle(snap.subtitleStyle);
    clip.subtitles = snap.subtitles.map((s) => ({
      ...s,
      keywords: [...(s.keywords || [])],
    }));
    if (snap.coverImageFilename) {
      clip.coverImageFilename = snap.coverImageFilename;
      clip.coverTimestampSec = snap.coverTimestampSec;
      clip.coverUpdatedAt = Date.now();
    }
  }

  clip.segments = undefined;
  clip.textOverlays = undefined;
  clip.audioSettings = undefined;
  clip.editorDraft = undefined;
  clip.hasSavedDraft = false;
  clip.draftSavedAt = undefined;

  const finalPath = getClipFilePath(job.id, clip.outputFilename);
  const backupPath = clip.originalOutputFilename
    ? getClipFilePath(job.id, clip.originalOutputFilename)
    : null;

  if (backupPath && fs.existsSync(backupPath)) {
    fs.copyFileSync(backupPath, finalPath);
    const srtPath = path.join(
      jobDir,
      `${path.basename(clip.outputFilename, '.mp4')}.srt`
    );
    if (clip.subtitleStyle.enabled && clip.subtitles.length > 0) {
      generateSrtSubtitles(clip.subtitles, clip.subtitleStyle, srtPath);
    }
    const report = await validateMp4Integrity(finalPath);
    if (report.valid) {
      report.subtitlesBurned =
        clip.subtitleStyle.enabled &&
        (clip.subtitleStyle.deliveryMode || 'burned') !== 'srt' &&
        clip.subtitles.length > 0;
      report.overlaysBurned = false;
      report.layout3ZoneApplied = clip.aspectRatio === '9:16';
      report.bannerTitleBurned = clip.aspectRatio === '9:16';
      report.srtAvailable = fs.existsSync(srtPath);
      clip.validation = report;
      clip.status = 'ready';
      clip.renderProgress = 100;
      clip.errorMessage = undefined;
      clip.updatedAt = Date.now();
      job.batchStats = computeBatchStats(job.clips);
      saveJobRecord(job);
      return { clip, job };
    }
  }

  // Fallback: re-render cleanly from snapshot if backup MP4 wasn't present
  clip.status = 'rendering';
  clip.renderProgress = 10;
  saveJobRecord(job);

  const sourceFilename = path.basename(job.sourcePath);
  const coverImagePath = await ensureClipCoverImage(jobDir, sourceFilename, clip, job);
  const bannerTitle = resolveJobFixedTitle(job, clip.title);

  const report = await renderClipMp4({
    jobDir,
    sourceFilename,
    sourceMeta: job.sourceMeta,
    startTime: clip.startTime,
    endTime: clip.endTime,
    aspectRatio: clip.aspectRatio,
    framing: clip.framing,
    subtitleStyle: clip.subtitleStyle,
    subtitles: clip.subtitles,
    title: bannerTitle,
    coverImagePath,
    outputFilename: clip.outputFilename,
    onProgress: (pct) => {
      clip.renderProgress = pct;
      saveJobRecord(job);
    },
  });

  clip.status = 'ready';
  clip.renderProgress = 100;
  clip.validation = report;
  clip.updatedAt = Date.now();
  ensureClipOriginalBackup(jobDir, clip);
  job.batchStats = computeBatchStats(job.clips);
  saveJobRecord(job);
  return { clip, job };
}

export async function updateAndRerenderClip(
  jobId: string,
  clipId: string,
  patch: {
    title?: string;
    description?: string;
    startTime?: number;
    endTime?: number;
    aspectRatio?: ClipItem['aspectRatio'];
    framing?: ClipFraming;
    subtitleStyle?: SubtitleStyle;
    subtitles?: SubtitleSegment[];
    segments?: TimelineVideoSegment[];
    textOverlays?: TextOverlayItem[];
    audioSettings?: ClipAudioSettings;
  }
): Promise<ClipItem> {
  const job = loadJobRecord(jobId);
  if (!job) {
    throw new Error('Projeto não encontrado.');
  }

  const clip = job.clips.find((c) => c.id === clipId);
  if (!clip) {
    throw new Error('Corte não encontrado.');
  }

  const spaceCheck = checkDiskSpaceBytes(100 * 1024 * 1024);
  if (!spaceCheck.ok) {
    throw new Error(spaceCheck.message || 'Espaço em disco insuficiente.');
  }

  const jobDir = getJobDir(job.id);
  ensureClipOriginalBackup(jobDir, clip);

  const maxDur = job.sourceMeta.durationSec;
  if (typeof patch.title === 'string' && patch.title.trim()) {
    clip.title = patch.title.trim().slice(0, 80);
  }
  if (typeof patch.description === 'string') {
    clip.description = patch.description.trim();
  }
  if (typeof patch.startTime === 'number' && Number.isFinite(patch.startTime)) {
    clip.startTime = Math.max(0, Math.min(maxDur - 0.5, patch.startTime));
  }
  if (typeof patch.endTime === 'number' && Number.isFinite(patch.endTime)) {
    clip.endTime = Math.max(clip.startTime + 0.5, Math.min(maxDur, patch.endTime));
  }

  if (Array.isArray(patch.segments)) {
    clip.segments = sanitizeSegments(
      patch.segments,
      clip.startTime,
      clip.endTime,
      maxDur
    );
    const active = clip.segments.filter((s) => !s.removed);
    if (active.length > 0) {
      clip.startTime = Math.min(...active.map((s) => s.sourceStart));
      clip.endTime = Math.max(...active.map((s) => s.sourceEnd));
    }
    clip.durationSec = computeEditedDurationFromSegments(
      clip.segments,
      clip.startTime,
      clip.endTime
    );
  } else {
    clip.durationSec = Math.max(
      0.5,
      Math.round((clip.endTime - clip.startTime) * 100) / 100
    );
  }

  if (patch.aspectRatio) {
    clip.aspectRatio = patch.aspectRatio;
  }
  if (patch.framing) {
    clip.framing = { ...DEFAULT_FRAMING, ...patch.framing };
  }
  clip.subtitleStyle = sanitizeSubtitleStyle(
    patch.subtitleStyle ?? clip.subtitleStyle
  );

  if (Array.isArray(patch.subtitles)) {
    clip.subtitles = patch.subtitles.map((s, idx) => ({
      id: s.id || `seg_${idx + 1}`,
      start: Math.max(0, Number(s.start) || 0),
      end: Math.min(clip.durationSec + 1, Math.max(0.1, Number(s.end) || 0.2)),
      text: String(s.text || ''),
      keywords: Array.isArray(s.keywords) ? s.keywords : [],
    }));
  }

  if (Array.isArray(patch.textOverlays)) {
    clip.textOverlays = sanitizeTextOverlays(patch.textOverlays, clip.durationSec);
  }

  if (patch.audioSettings !== undefined) {
    clip.audioSettings = sanitizeAudioSettings(patch.audioSettings);
  }

  const draftSnapshot: ClipEditorDraft = {
    title: clip.title,
    description: clip.description,
    startTime: clip.startTime,
    endTime: clip.endTime,
    aspectRatio: clip.aspectRatio,
    framing: { ...clip.framing },
    subtitleStyle: { ...clip.subtitleStyle },
    subtitles: clip.subtitles.map((s) => ({ ...s })),
    coverImageFilename: clip.coverImageFilename,
    coverTimestampSec: clip.coverTimestampSec,
    segments:
      clip.segments && clip.segments.length > 0
        ? clip.segments.map((s) => ({ ...s }))
        : sanitizeSegments(undefined, clip.startTime, clip.endTime, maxDur),
    textOverlays: (clip.textOverlays || []).map((o) => ({ ...o })),
    audioSettings: clip.audioSettings
      ? sanitizeAudioSettings(clip.audioSettings)
      : { ...DEFAULT_AUDIO_SETTINGS },
    savedAt: new Date().toISOString(),
  };
  saveClipDraftFile(job.id, clip.id, draftSnapshot);
  clip.editorDraft = draftSnapshot;
  clip.hasSavedDraft = true;
  clip.draftSavedAt = draftSnapshot.savedAt;

  clip.status = 'rendering';
  clip.renderProgress = 5;
  clip.errorMessage = undefined;
  job.batchStats = computeBatchStats(job.clips);
  saveJobRecord(job);

  const sourceFilename = path.basename(job.sourcePath);

  try {
    const coverImagePath = await ensureClipCoverImage(jobDir, sourceFilename, clip, job);
    const bannerTitle = resolveJobFixedTitle(job, clip.title);
    const report = await renderClipMp4({
      jobDir,
      sourceFilename,
      sourceMeta: job.sourceMeta,
      startTime: clip.startTime,
      endTime: clip.endTime,
      aspectRatio: clip.aspectRatio,
      framing: clip.framing,
      subtitleStyle: clip.subtitleStyle,
      subtitles: clip.subtitles,
      title: bannerTitle,
      coverImagePath,
      segments: clip.segments,
      textOverlays: clip.textOverlays,
      audioSettings: clip.audioSettings,
      outputFilename: clip.outputFilename,
      onProgress: (pct) => {
        clip.renderProgress = pct;
        saveJobRecord(job);
      },
    });

    clip.status = 'ready';
    clip.renderProgress = 100;
    clip.validation = report;
    clip.lastExportedAt = new Date().toISOString();
    clip.updatedAt = Date.now();
    job.batchStats = computeBatchStats(job.clips);
    saveJobRecord(job);
    return clip;
  } catch (err) {
    clip.status = 'error';
    clip.errorMessage =
      err instanceof Error ? err.message : 'Erro ao re-renderizar o corte.';
    job.batchStats = computeBatchStats(job.clips);
    saveJobRecord(job);
    throw err;
  }
}

export async function getOrGenerateClipCoverPath(
  jobId: string,
  clipId: string
): Promise<string> {
  const job = loadJobRecord(jobId);
  if (!job) throw new Error('Projeto não encontrado.');
  const clip = job.clips.find((c) => c.id === clipId);
  if (!clip) throw new Error('Corte não encontrado.');
  const jobDir = getJobDir(job.id);
  const sourceFilename = path.basename(job.sourcePath);
  const hadCover = Boolean(clip.coverImageFilename);
  const coverPath = await ensureClipCoverImage(jobDir, sourceFilename, clip, job);
  if (!hadCover) {
    saveJobRecord(job);
  }
  return coverPath;
}

export async function getOrGenerateJobThumbnailPath(jobId: string): Promise<string> {
  const job = loadJobRecord(jobId);
  if (!job) throw new Error('Projeto não encontrado.');
  const jobDir = getJobDir(job.id);
  const sourceFilename = path.basename(job.sourcePath);
  const hadThumb = Boolean(job.fixedThumbnailFilename);
  const thumbPath = await ensureJobFixedThumbnail(jobDir, sourceFilename, job);
  if (!hadThumb) {
    saveJobRecord(job);
  }
  return thumbPath;
}

export async function updateJobVisualIdentity(
  jobId: string,
  params: {
    fixedTitle?: string;
    tempThumbnailPath?: string;
    rerenderClips?: boolean;
  }
): Promise<JobRecord> {
  const job = loadJobRecord(jobId);
  if (!job) throw new Error('Projeto não encontrado.');
  const jobDir = getJobDir(job.id);
  const sourceFilename = path.basename(job.sourcePath);

  if (typeof params.fixedTitle === 'string' && params.fixedTitle.trim()) {
    const cleanTitle = params.fixedTitle.trim().slice(0, 100);
    job.fixedTitle = cleanTitle;
    job.config.fixedTitle = cleanTitle;
  }

  if (params.tempThumbnailPath) {
    const filename = `fixed_thumbnail_${Date.now().toString(36)}.jpg`;
    const targetPath = path.join(jobDir, filename);
    await normalizeCoverImageJpeg(params.tempThumbnailPath, targetPath);
    job.fixedThumbnailFilename = filename;
    job.fixedThumbnailUpdatedAt = Date.now();
    for (const c of job.clips) {
      if (!c.coverImageFilename || !c.coverImageFilename.includes('_cover_custom_')) {
        c.coverImageFilename = filename;
        c.coverUpdatedAt = job.fixedThumbnailUpdatedAt;
      }
    }
  }

  saveJobRecord(job);

  if (params.rerenderClips) {
    const sharedThumbPath = await ensureJobFixedThumbnail(jobDir, sourceFilename, job);
    const sharedTitle = resolveJobFixedTitle(job);
    for (const clip of job.clips) {
      if (clip.aspectRatio !== '9:16') continue;
      clip.status = 'rendering';
      clip.renderProgress = 10;
      saveJobRecord(job);
      const coverPath =
        clip.coverImageFilename && clip.coverImageFilename.includes('_cover_custom_')
          ? await ensureClipCoverImage(jobDir, sourceFilename, clip, job)
          : sharedThumbPath;
      const report = await renderClipMp4({
        jobDir,
        sourceFilename,
        sourceMeta: job.sourceMeta,
        startTime: clip.startTime,
        endTime: clip.endTime,
        aspectRatio: clip.aspectRatio,
        framing: clip.framing,
        subtitleStyle: clip.subtitleStyle,
        subtitles: clip.subtitles,
        title: sharedTitle,
        coverImagePath: coverPath,
        segments: clip.segments,
        textOverlays: clip.textOverlays,
        audioSettings: clip.audioSettings,
        outputFilename: clip.outputFilename,
      });
      clip.status = 'ready';
      clip.renderProgress = 100;
      clip.validation = report;
      clip.updatedAt = Date.now();
    }
    job.batchStats = computeBatchStats(job.clips);
    saveJobRecord(job);
  }

  return job;
}

export async function updateClipCoverFromTimestamp(
  jobId: string,
  clipId: string,
  timestampSec: number
): Promise<{ clip: ClipItem; job: JobRecord }> {
  const job = loadJobRecord(jobId);
  if (!job) throw new Error('Projeto não encontrado.');
  const clip = job.clips.find((c) => c.id === clipId);
  if (!clip) throw new Error('Corte não encontrado.');

  const jobDir = getJobDir(job.id);
  ensureClipOriginalBackup(jobDir, clip);

  const safeTs = Math.max(
    0,
    Math.min(Math.max(0.2, job.sourceMeta.durationSec - 0.1), Number(timestampSec) || 0)
  );
  const filename = `clip_${clip.index}_cover_custom_${Date.now().toString(36)}.jpg`;
  const targetPath = path.join(jobDir, filename);
  const ok = await extractCoverImageJpeg(job.sourcePath, safeTs, targetPath);
  if (!ok) {
    throw new Error('Não foi possível capturar a imagem de capa nesse instante do vídeo.');
  }

  clip.coverImageFilename = filename;
  clip.coverTimestampSec = Math.round(safeTs * 100) / 100;
  clip.coverUpdatedAt = Date.now();

  const prevDraft = loadClipDraftFile(job.id, clip.id) || clip.editorDraft;
  if (prevDraft) {
    const nextDraft: ClipEditorDraft = {
      ...prevDraft,
      coverImageFilename: filename,
      coverTimestampSec: clip.coverTimestampSec,
      savedAt: new Date().toISOString(),
    };
    saveClipDraftFile(job.id, clip.id, nextDraft);
    clip.editorDraft = nextDraft;
    clip.hasSavedDraft = true;
    clip.draftSavedAt = nextDraft.savedAt;
  }

  saveJobRecord(job);
  return { clip, job };
}

export async function updateClipCoverFromUpload(
  jobId: string,
  clipId: string,
  tempImagePath: string
): Promise<{ clip: ClipItem; job: JobRecord }> {
  const job = loadJobRecord(jobId);
  if (!job) throw new Error('Projeto não encontrado.');
  const clip = job.clips.find((c) => c.id === clipId);
  if (!clip) throw new Error('Corte não encontrado.');

  const jobDir = getJobDir(job.id);
  ensureClipOriginalBackup(jobDir, clip);

  const filename = `clip_${clip.index}_cover_custom_${Date.now().toString(36)}.jpg`;
  const targetPath = path.join(jobDir, filename);
  await normalizeCoverImageJpeg(tempImagePath, targetPath);

  clip.coverImageFilename = filename;
  clip.coverTimestampSec = undefined;
  clip.coverUpdatedAt = Date.now();

  const prevDraft = loadClipDraftFile(job.id, clip.id) || clip.editorDraft;
  if (prevDraft) {
    const nextDraft: ClipEditorDraft = {
      ...prevDraft,
      coverImageFilename: filename,
      coverTimestampSec: undefined,
      savedAt: new Date().toISOString(),
    };
    saveClipDraftFile(job.id, clip.id, nextDraft);
    clip.editorDraft = nextDraft;
    clip.hasSavedDraft = true;
    clip.draftSavedAt = nextDraft.savedAt;
  }

  saveJobRecord(job);
  return { clip, job };
}

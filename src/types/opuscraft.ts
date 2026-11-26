export type AspectRatioOption = '9:16' | '1:1' | '16:9';
export type FramingMode = 'auto' | 'closeup' | 'custom';
export type SelectionMode = 'smart' | 'sequential';
export type SubtitlePreset = 'viral' | 'box' | 'clean' | 'mono';
export type SubtitlePosition = 'bottom' | 'middle' | 'top';
export type SubtitleFont =
  | 'Liberation Sans'
  | 'DejaVu Sans'
  | 'JetBrains Mono'
  | 'Liberation Serif';

export type SubtitleAlignment = 'left' | 'center' | 'right';
export type SubtitleDeliveryMode = 'burned' | 'srt' | 'both';
export type SubtitleHighlightMode =
  | 'keyword'
  | 'active-word'
  | 'box-word'
  | 'none';
export type SubtitleAnimation = 'none' | 'pop' | 'fade' | 'slide-up';

export interface SubtitleStyle {
  enabled: boolean;
  deliveryMode: SubtitleDeliveryMode;
  preset: SubtitlePreset;
  fontFamily: SubtitleFont;
  fontSize: number;
  primaryColor: string;
  highlightColor: string;
  backgroundColor: string;
  outlineWidth: number;
  outlineColor: string;
  shadowDepth: number;
  maxWordsPerBlock: number;
  highlightMode: SubtitleHighlightMode;
  animation: SubtitleAnimation;
  position: SubtitlePosition;
  alignment?: SubtitleAlignment;
  uppercase: boolean;
}

export interface SubtitleSegment {
  id: string;
  start: number;
  end: number;
  text: string;
  keywords: string[];
}

export interface TimelineVideoSegment {
  id: string;
  sourceStart: number;
  sourceEnd: number;
  removed?: boolean;
}

export interface TextOverlayItem {
  id: string;
  text: string;
  start: number;
  end: number;
  xPct: number; // 10..90
  yPct: number; // 10..90
  fontSize: number; // 18..64
  fontFamily: SubtitleFont;
  color: string;
  backgroundColor: string; // hex or 'transparent'
  bold: boolean;
  alignment: SubtitleAlignment;
}

export type BgmPresetId = 'lofi' | 'pulse' | 'ambient';

export interface BackgroundMusicTrack {
  id: string;
  name: string;
  filename: string;
  durationSec: number;
  volume: number; // 0..1
  startOffsetSec: number;
  fadeOutSec: number;
  loop: boolean;
  presetId?: BgmPresetId;
}

export interface ClipAudioSettings {
  videoVolume: number; // 0..2
  videoMuted: boolean;
  bgm?: BackgroundMusicTrack | null;
}

export interface ClipFraming {
  mode: FramingMode;
  zoom: number;
  cropTop: number;
  cropBottom: number;
  panX: number;
  panY: number;
  fitWithBlur?: boolean;
}

export interface ClipEditorSnapshot {
  title: string;
  description: string;
  startTime: number;
  endTime: number;
  aspectRatio: AspectRatioOption;
  framing: ClipFraming;
  subtitleStyle: SubtitleStyle;
  subtitles: SubtitleSegment[];
  coverImageFilename?: string;
  coverTimestampSec?: number;
}

export interface ClipEditorDraft extends ClipEditorSnapshot {
  segments: TimelineVideoSegment[];
  textOverlays: TextOverlayItem[];
  audioSettings: ClipAudioSettings;
  savedAt: string;
}

export interface ViralAnalysis {
  score: number;
  reasons: string[];
  suggestions: string[];
  disclaimer: string;
}

export interface VideoMetadata {
  filename: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  durationSec: number;
  width: number;
  height: number;
  aspectRatioLabel: string;
  rotation: number;
  fps: number;
  videoCodec: string;
  audioCodec: string | null;
  hasAudio: boolean;
  bitrate: number;
}

export interface ClipValidationReport {
  valid: boolean;
  exists: boolean;
  sizeBytes: number;
  durationSec: number;
  width: number;
  height: number;
  videoCodec: string;
  audioCodec: string | null;
  moovValid: boolean;
  subtitlesBurned?: boolean;
  overlaysBurned?: boolean;
  layout3ZoneApplied?: boolean;
  bannerTitleBurned?: boolean;
  srtAvailable?: boolean;
  checkedAt: string;
  error?: string;
}

export interface ClipItem {
  id: string;
  index: number;
  title: string;
  description: string;
  justification: string;
  transcript: string;
  viralAnalysis: ViralAnalysis;
  startTime: number;
  endTime: number;
  durationSec: number;
  aspectRatio: AspectRatioOption;
  framing: ClipFraming;
  subtitleStyle: SubtitleStyle;
  subtitles: SubtitleSegment[];
  coverImageFilename?: string;
  coverTimestampSec?: number;
  coverUpdatedAt?: number;
  segments?: TimelineVideoSegment[];
  textOverlays?: TextOverlayItem[];
  audioSettings?: ClipAudioSettings;
  originalSnapshot?: ClipEditorSnapshot;
  originalOutputFilename?: string;
  editorDraft?: ClipEditorDraft;
  hasSavedDraft?: boolean;
  draftSavedAt?: string;
  lastExportedAt?: string;
  status: 'pending' | 'rendering' | 'ready' | 'error';
  renderProgress: number;
  errorMessage?: string;
  outputFilename: string;
  validation?: ClipValidationReport;
  updatedAt: number;
}

export interface CutConfig {
  clipDurationSec: number;
  minDuration: number;
  maxDuration: number;
  customDuration?: number | null;
  clipCount: number | 'all' | 'auto';
  selectionMode: SelectionMode;
  aspectRatio: AspectRatioOption;
  framing: ClipFraming;
  subtitleStyle: SubtitleStyle;
  fixedTitle?: string;
}

export interface BatchStats {
  total: number;
  completed: number;
  rendering: number;
  pending: number;
  failed: number;
}

export type ProcessingStageId =
  | 'receiving'
  | 'analyzing'
  | 'transcribing'
  | 'identifying'
  | 'cutting'
  | 'subtitling'
  | 'rendering'
  | 'validating'
  | 'ready'
  | 'error';

export interface ProcessingStageInfo {
  id: ProcessingStageId;
  stepNumber: number;
  label: string;
  detail: string;
  progress: number;
}

export interface JobRecord {
  id: string;
  createdAt: string;
  updatedAt: string;
  sourceType: 'upload' | 'link';
  sourceUrl?: string;
  sourcePath: string;
  audioPath?: string;
  sourceMeta: VideoMetadata;
  config: CutConfig;
  fixedTitle?: string;
  fixedThumbnailFilename?: string;
  fixedThumbnailUpdatedAt?: number;
  status: 'queued' | 'processing' | 'completed' | 'failed';
  stage: ProcessingStageInfo;
  batchStats: BatchStats;
  warningMessage?: string;
  fullTranscript: string;
  clips: ClipItem[];
  error?: {
    code: string;
    message: string;
    detail?: string;
    retryable: boolean;
  };
}

export interface LinkAnalysisResult {
  valid: boolean;
  supported: boolean;
  origin: string;
  title?: string;
  author?: string;
  directMediaUrl?: string;
  reason: string;
  requiresUpload: boolean;
}

export interface StagedVideoSource {
  stagedId: string;
  sourceType: 'upload' | 'link';
  sourceUrl?: string;
  fileSha256?: string;
  fixedTitle?: string;
  fixedThumbnailFilename?: string;
  fixedThumbnailUpdatedAt?: number;
  metadata: VideoMetadata;
  createdAt: string;
}

export interface LinkImportTask {
  importId: string;
  url: string;
  origin: string;
  status: 'inspecting' | 'downloading' | 'validating' | 'ready' | 'error';
  progress: number;
  bytesDownloaded: number;
  totalBytes: number | null;
  detail: string;
  stagedSource?: StagedVideoSource;
  error?: string;
  requiresUpload?: boolean;
}

export type ChunkedUploadState =
  | 'uploading'
  | 'assembling'
  | 'validating'
  | 'ready'
  | 'error';

export interface ChunkedUploadStatus {
  uploadId: string;
  filename: string;
  mimeType: string;
  fileSize: number;
  chunkSize: number;
  totalChunks: number;
  receivedChunks: number[];
  missingChunks: number[];
  bytesReceived: number;
  status: ChunkedUploadState;
  assemblyProgress: number;
  detail: string;
  stagedId?: string;
  metadata?: VideoMetadata;
  fileSha256?: string;
  error?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ChunkedUploadInitResponse {
  sessionToken: string;
  status: ChunkedUploadStatus;
}

export type AppView =
  | 'home'
  | 'import'
  | 'processing'
  | 'results'
  | 'editor'
  | 'export';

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

export function normalizeSubtitleStyle(
  partial?: Partial<SubtitleStyle> | null
): SubtitleStyle {
  return {
    ...DEFAULT_SUBTITLE_STYLE,
    ...(partial || {}),
    alignment: partial?.alignment || DEFAULT_SUBTITLE_STYLE.alignment || 'center',
  };
}

export function normalizeAudioSettings(
  partial?: Partial<ClipAudioSettings> | null
): ClipAudioSettings {
  return {
    videoVolume:
      typeof partial?.videoVolume === 'number'
        ? Math.max(0, Math.min(2, partial.videoVolume))
        : 1,
    videoMuted: Boolean(partial?.videoMuted),
    bgm: partial?.bgm ? { ...partial.bgm } : null,
  };
}

export interface ComputedTimelineSegment extends TimelineVideoSegment {
  timelineStart: number;
  timelineEnd: number;
  duration: number;
}

export function buildDefaultSegments(
  startTime: number,
  endTime: number
): TimelineVideoSegment[] {
  const safeStart = Math.max(0, Number(startTime) || 0);
  const safeEnd = Math.max(safeStart + 0.5, Number(endTime) || safeStart + 1);
  return [
    {
      id: 'vseg_1',
      sourceStart: Math.round(safeStart * 100) / 100,
      sourceEnd: Math.round(safeEnd * 100) / 100,
      removed: false,
    },
  ];
}

export function getActiveTimelineSegments(
  segments: TimelineVideoSegment[],
  fallbackStart = 0,
  fallbackEnd = 10
): { active: ComputedTimelineSegment[]; totalDuration: number } {
  const base =
    segments && segments.length > 0
      ? segments
      : buildDefaultSegments(fallbackStart, fallbackEnd);
  let activeRaw = base.filter((s) => !s.removed && s.sourceEnd - s.sourceStart >= 0.2);
  if (activeRaw.length === 0) {
    activeRaw = [base[0]];
  }
  const active: ComputedTimelineSegment[] = [];
  let cursor = 0;
  for (const seg of activeRaw) {
    const dur = Math.max(0.2, Math.round((seg.sourceEnd - seg.sourceStart) * 100) / 100);
    active.push({
      ...seg,
      timelineStart: Math.round(cursor * 100) / 100,
      timelineEnd: Math.round((cursor + dur) * 100) / 100,
      duration: dur,
    });
    cursor += dur;
  }
  return {
    active,
    totalDuration: Math.max(0.5, Math.round(cursor * 100) / 100),
  };
}

export function mapEditedTimeToSourceTime(
  activeSegments: ComputedTimelineSegment[],
  editedTime: number
): { segment: ComputedTimelineSegment; sourceTime: number } | null {
  if (activeSegments.length === 0) return null;
  const clamped = Math.max(0, editedTime);
  for (let i = 0; i < activeSegments.length; i++) {
    const seg = activeSegments[i];
    if (clamped <= seg.timelineEnd || i === activeSegments.length - 1) {
      const offset = Math.max(0, Math.min(seg.duration, clamped - seg.timelineStart));
      return {
        segment: seg,
        sourceTime: Math.min(seg.sourceEnd, seg.sourceStart + offset),
      };
    }
  }
  const last = activeSegments[activeSegments.length - 1];
  return { segment: last, sourceTime: last.sourceEnd };
}

export function mapSourceTimeToEditedTime(
  activeSegments: ComputedTimelineSegment[],
  sourceTime: number
): number | null {
  for (const seg of activeSegments) {
    if (sourceTime >= seg.sourceStart - 0.04 && sourceTime <= seg.sourceEnd + 0.04) {
      const offset = Math.max(0, Math.min(seg.duration, sourceTime - seg.sourceStart));
      return seg.timelineStart + offset;
    }
  }
  return null;
}

export function rechunkSubtitlesForBlockSize(
  segments: SubtitleSegment[],
  maxWordsPerBlock: number
): SubtitleSegment[] {
  const limit = Math.max(1, Math.min(12, Math.round(maxWordsPerBlock || 5)));
  const out: SubtitleSegment[] = [];
  for (const seg of segments) {
    const cleanText = seg.text.trim().replace(/\s+/g, ' ');
    if (!cleanText || seg.end <= seg.start) continue;
    const words = cleanText.split(' ');
    if (words.length <= limit) {
      out.push({ ...seg, text: cleanText });
      continue;
    }
    const chunkCount = Math.ceil(words.length / limit);
    const totalDur = Math.max(0.2, seg.end - seg.start);
    let cursor = seg.start;
    for (let i = 0; i < chunkCount; i++) {
      const sliceWords = words.slice(i * limit, (i + 1) * limit);
      const ratio = sliceWords.length / words.length;
      const nextEnd =
        i === chunkCount - 1
          ? seg.end
          : Math.min(seg.end, cursor + totalDur * ratio);
      const subText = sliceWords.join(' ');
      out.push({
        id: `${seg.id}_p${i + 1}`,
        start: Math.round(cursor * 100) / 100,
        end: Math.round(Math.max(cursor + 0.12, nextEnd) * 100) / 100,
        text: subText,
        keywords: (seg.keywords || []).filter((k) =>
          subText.toLowerCase().includes(k.toLowerCase())
        ),
      });
      cursor = nextEnd;
    }
  }
  return out;
}

export function formatDuration(seconds: number): string {
  const safe = Math.max(0, seconds);
  const hours = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = Math.floor(safe % 60);
  if (hours > 0) {
    return `${hours}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function formatTimestampPrecise(seconds: number): string {
  const safe = Math.max(0, seconds);
  const mins = Math.floor(safe / 60);
  const secs = Math.floor(safe % 60);
  const tenths = Math.floor((safe - Math.floor(safe)) * 10);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${tenths}`;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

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
  xPct: number;
  yPct: number;
  fontSize: number;
  fontFamily: SubtitleFont;
  color: string;
  backgroundColor: string;
  bold: boolean;
  alignment: SubtitleAlignment;
}

export type BgmPresetId = 'lofi' | 'pulse' | 'ambient';

export interface BackgroundMusicTrack {
  id: string;
  name: string;
  filename: string;
  durationSec: number;
  volume: number;
  startOffsetSec: number;
  fadeOutSec: number;
  loop: boolean;
  presetId?: BgmPresetId;
}

export interface ClipAudioSettings {
  videoVolume: number;
  videoMuted: boolean;
  bgm?: BackgroundMusicTrack | null;
}

export interface ClipFraming {
  mode: FramingMode;
  zoom: number; // 1.0 to 2.2
  cropTop: number; // 0 to 0.25 (proportion)
  cropBottom: number; // 0 to 0.25 (proportion)
  panX: number; // -1.0 to 1.0 (0 = center)
  panY: number; // -1.0 to 1.0 (0 = center)
  fitWithBlur?: boolean; // optional contain + blurred backdrop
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
  score: number; // 0..100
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
  clipDurationSec: number; // 15, 30, 45, 60, 90, 120, 180 or custom
  minDuration: number;
  maxDuration: number;
  customDuration?: number | null;
  clipCount: number | 'all' | 'auto'; // unrestricted numeric count, 'all', or 'auto'
  selectionMode: SelectionMode; // 'smart' | 'sequential'
  aspectRatio: AspectRatioOption; // default '9:16'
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
  stepNumber: number; // 1..9
  label: string;
  detail: string;
  progress: number; // 0..100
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
  globalSubtitles: Array<{
    start: number;
    end: number;
    text: string;
    keywords: string[];
  }>;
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
  filePath: string;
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

export interface ChunkedUploadSession {
  uploadId: string;
  sessionToken: string;
  filename: string;
  mimeType: string;
  fileSize: number;
  chunkSize: number;
  totalChunks: number;
  expectedFileSha256?: string;
  assembledFileSha256?: string;
  fingerprint?: string;
  status: ChunkedUploadState;
  assemblyProgress: number;
  detail: string;
  stagedId?: string;
  metadata?: VideoMetadata;
  error?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ChunkedUploadPublicStatus {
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

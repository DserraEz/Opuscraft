import type {
  BackgroundMusicTrack,
  BgmPresetId,
  ChunkedUploadInitResponse,
  ChunkedUploadStatus,
  ClipAudioSettings,
  ClipEditorDraft,
  ClipEditorSnapshot,
  ClipItem,
  ClipValidationReport,
  CutConfig,
  JobRecord,
  LinkAnalysisResult,
  LinkImportTask,
  TextOverlayItem,
  TimelineVideoSegment,
  VideoMetadata,
} from '../types/opuscraft';

const CHUNK_STORAGE_PREFIX = 'opuscraft_chunk_session_';
export const DEFAULT_CLIENT_CHUNK_BYTES = 5 * 1024 * 1024; // 5 MB

export interface ChunkedUploadProgressInfo {
  phase: 'uploading' | 'assembling' | 'validating' | 'ready';
  percent: number;
  bytesSent: number;
  totalBytes: number;
  speedBytesPerSec: number;
  etaSeconds: number | null;
  completedChunks: number;
  totalChunks: number;
  resumedChunks: number;
  detail: string;
  uploadId: string;
}

export interface ChunkedUploadControl {
  pause: () => void;
  cancel: () => Promise<void>;
}

interface StoredChunkSession {
  uploadId: string;
  sessionToken: string;
  chunkSize: number;
  createdAt: number;
}

function getFileFingerprint(file: File): string {
  return `${file.name}::${file.size}::${file.lastModified}`;
}

function loadStoredChunkSession(fingerprint: string): StoredChunkSession | null {
  try {
    const raw = localStorage.getItem(`${CHUNK_STORAGE_PREFIX}${fingerprint}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredChunkSession;
    if (!parsed.uploadId || !parsed.sessionToken) return null;
    return parsed;
  } catch {
    return null;
  }
}

function saveStoredChunkSession(
  fingerprint: string,
  data: StoredChunkSession
): void {
  try {
    localStorage.setItem(
      `${CHUNK_STORAGE_PREFIX}${fingerprint}`,
      JSON.stringify(data)
    );
  } catch {
    // ignore storage quota errors
  }
}

function clearStoredChunkSession(fingerprint: string): void {
  try {
    localStorage.removeItem(`${CHUNK_STORAGE_PREFIX}${fingerprint}`);
  } catch {
    // ignore
  }
}

async function computeBlobSha256(blob: Blob): Promise<string | undefined> {
  try {
    if (typeof crypto === 'undefined' || !crypto.subtle) return undefined;
    const buffer = await blob.arrayBuffer();
    const digest = await crypto.subtle.digest('SHA-256', buffer);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  } catch {
    return undefined;
  }
}

export async function getChunkedUploadStatus(
  uploadId: string,
  sessionToken: string
): Promise<ChunkedUploadStatus> {
  const res = await fetch(
    `/api/uploads/chunked/${encodeURIComponent(uploadId)}`,
    {
      headers: {
        'X-Upload-Token': sessionToken,
      },
    }
  );
  const data = await parseJsonResponse<{ status: ChunkedUploadStatus }>(
    res,
    'a consulta da sessão de upload'
  );
  return data.status;
}

export async function abortChunkedUpload(
  uploadId: string,
  sessionToken: string
): Promise<void> {
  await fetch(`/api/uploads/chunked/${encodeURIComponent(uploadId)}`, {
    method: 'DELETE',
    headers: {
      'X-Upload-Token': sessionToken,
    },
  }).catch(() => {});
}

function sendSingleChunkXhr(params: {
  uploadId: string;
  sessionToken: string;
  chunkIndex: number;
  blob: Blob;
  chunkSha256?: string;
  onInflightBytes: (loaded: number) => void;
  registerAbort: (abortFn: () => void) => void;
}): Promise<{ duplicate: boolean; status: ChunkedUploadStatus }> {
  const {
    uploadId,
    sessionToken,
    chunkIndex,
    blob,
    chunkSha256,
    onInflightBytes,
    registerAbort,
  } = params;

  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(
      'POST',
      `/api/uploads/chunked/${encodeURIComponent(uploadId)}/chunks/${chunkIndex}`
    );
    xhr.timeout = 3 * 60 * 1000;
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.setRequestHeader('X-Upload-Token', sessionToken);
    if (chunkSha256) {
      xhr.setRequestHeader('X-Chunk-Sha256', chunkSha256);
    }

    registerAbort(() => xhr.abort());

    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable) {
        onInflightBytes(ev.loaded);
      }
    };

    xhr.onload = () => {
      const rawText = xhr.responseText || '';
      let data: Record<string, unknown> = {};
      try {
        data = rawText ? JSON.parse(rawText) : {};
      } catch {
        reject(
          diagnoseNonJsonResponse(
            xhr.status,
            rawText,
            `o envio da parte ${chunkIndex + 1}`
          )
        );
        return;
      }

      if (xhr.status >= 200 && xhr.status < 300 && data.ok) {
        onInflightBytes(blob.size);
        resolve({
          duplicate: Boolean(data.duplicate),
          status: data.status as ChunkedUploadStatus,
        });
      } else {
        reject(
          new Error(
            typeof data.error === 'string'
              ? data.error
              : `Falha ao enviar parte ${chunkIndex + 1} (HTTP ${xhr.status}).`
          )
        );
      }
    };

    xhr.onerror = () => {
      reject(
        new Error(
          `Erro de rede ao enviar a parte ${chunkIndex + 1}. Tentando reconectar...`
        )
      );
    };

    xhr.ontimeout = () => {
      reject(
        new Error(`Tempo limite excedido ao enviar a parte ${chunkIndex + 1}.`)
      );
    };

    xhr.onabort = () => {
      const abortErr = new Error('UPLOAD_PAUSED_OR_ABORTED');
      abortErr.name = 'AbortError';
      reject(abortErr);
    };

    xhr.send(blob);
  });
}

export function checkPendingChunkUploadForFile(file: File): boolean {
  return loadStoredChunkSession(getFileFingerprint(file)) !== null;
}

export function uploadVideoInChunks(
  file: File,
  options: {
    chunkSizeBytes?: number;
    onProgress?: (info: ChunkedUploadProgressInfo) => void;
    onControllerReady?: (control: ChunkedUploadControl) => void;
  } = {}
): Promise<{
  ok: boolean;
  stagedId: string;
  metadata: VideoMetadata;
  fileSha256?: string;
  uploadId: string;
}> {
  const chunkSizeBytes = options.chunkSizeBytes || DEFAULT_CLIENT_CHUNK_BYTES;
  const fingerprint = getFileFingerprint(file);

  let paused = false;
  let cancelled = false;
  const activeAborts = new Set<() => void>();
  let activeUploadId = '';
  let activeToken = '';

  const control: ChunkedUploadControl = {
    pause: () => {
      paused = true;
      for (const abortFn of activeAborts) {
        try {
          abortFn();
        } catch {
          // ignore
        }
      }
      activeAborts.clear();
    },
    cancel: async () => {
      cancelled = true;
      for (const abortFn of activeAborts) {
        try {
          abortFn();
        } catch {
          // ignore
        }
      }
      activeAborts.clear();
      clearStoredChunkSession(fingerprint);
      if (activeUploadId && activeToken) {
        await abortChunkedUpload(activeUploadId, activeToken);
      }
    },
  };

  options.onControllerReady?.(control);

  return (async () => {
    let uploadId = '';
    let sessionToken = '';
    let status: ChunkedUploadStatus | null = null;

    // Try resuming existing incomplete session for the exact same file
    const stored = loadStoredChunkSession(fingerprint);
    if (stored) {
      try {
        const existing = await getChunkedUploadStatus(
          stored.uploadId,
          stored.sessionToken
        );
        if (existing.status !== 'error') {
          uploadId = existing.uploadId;
          sessionToken = stored.sessionToken;
          status = existing;
        } else {
          clearStoredChunkSession(fingerprint);
        }
      } catch {
        clearStoredChunkSession(fingerprint);
      }
    }

    if (!status) {
      const initRes = await fetch('/api/uploads/chunked/init', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          filename: file.name,
          mimeType: file.type || 'video/mp4',
          fileSize: file.size,
          chunkSize: chunkSizeBytes,
          fingerprint,
        }),
      });
      const initData = await parseJsonResponse<ChunkedUploadInitResponse>(
        initRes,
        'a inicialização do envio em partes'
      );
      uploadId = initData.status.uploadId;
      sessionToken = initData.sessionToken;
      status = initData.status;
      saveStoredChunkSession(fingerprint, {
        uploadId,
        sessionToken,
        chunkSize: status.chunkSize,
        createdAt: Date.now(),
      });
    }

    activeUploadId = uploadId;
    activeToken = sessionToken;

    // If session already finished assembling previously, return immediately!
    if (status.status === 'ready' && status.stagedId && status.metadata) {
      clearStoredChunkSession(fingerprint);
      return {
        ok: true,
        stagedId: status.stagedId,
        metadata: status.metadata,
        fileSha256: status.fileSha256,
        uploadId,
      };
    }

    const totalChunks = status.totalChunks;
    const effectiveChunkSize = status.chunkSize;
    const resumedChunks = status.receivedChunks.length;
    const missingQueue = [...status.missingChunks];
    let confirmedBytes = status.bytesReceived;
    let completedChunksCount = status.receivedChunks.length;
    const inflightBytes = new Map<number, number>();

    const startTime = Date.now();
    const initialConfirmedBytes = confirmedBytes;
    let smoothedSpeed = 0;
    let lastSampleTime = startTime;
    let lastSampleBytes = confirmedBytes;

    const emitProgress = (
      phase: ChunkedUploadProgressInfo['phase'],
      detail: string,
      overridePct?: number
    ) => {
      const now = Date.now();
      let currentInflight = 0;
      for (const v of inflightBytes.values()) currentInflight += v;
      const totalSent = Math.min(file.size, confirmedBytes + currentInflight);

      const dtSec = (now - lastSampleTime) / 1000;
      if (dtSec >= 0.4) {
        const deltaBytes = Math.max(0, totalSent - lastSampleBytes);
        const instantSpeed = deltaBytes / dtSec;
        smoothedSpeed =
          smoothedSpeed > 0
            ? smoothedSpeed * 0.65 + instantSpeed * 0.35
            : instantSpeed;
        lastSampleTime = now;
        lastSampleBytes = totalSent;
      } else if (smoothedSpeed === 0) {
        const elapsedSec = Math.max(0.25, (now - startTime) / 1000);
        smoothedSpeed = Math.max(0, totalSent - initialConfirmedBytes) / elapsedSec;
      }

      const remainingBytes = Math.max(0, file.size - totalSent);
      const etaSeconds =
        smoothedSpeed > 1024 ? Math.ceil(remainingBytes / smoothedSpeed) : null;

      const rawUploadPct = Math.round((totalSent / Math.max(1, file.size)) * 100);
      const percent =
        typeof overridePct === 'number'
          ? overridePct
          : phase === 'uploading'
          ? Math.min(95, rawUploadPct)
          : rawUploadPct;

      options.onProgress?.({
        phase,
        percent,
        bytesSent: totalSent,
        totalBytes: file.size,
        speedBytesPerSec: Math.round(smoothedSpeed),
        etaSeconds,
        completedChunks: completedChunksCount,
        totalChunks,
        resumedChunks,
        detail,
        uploadId,
      });
    };

    if (missingQueue.length > 0) {
      emitProgress(
        'uploading',
        resumedChunks > 0
          ? `Retomando envio (${resumedChunks}/${totalChunks} partes já recebidas)...`
          : `Enviando parte 1 de ${totalChunks}...`
      );
    }

    // Bounded concurrent chunk workers (2 parallel chunk transfers)
    const UPLOAD_CONCURRENCY = Math.min(2, Math.max(1, missingQueue.length));
    const uploadWorker = async () => {
      while (missingQueue.length > 0) {
        if (paused || cancelled) return;
        const chunkIndex = missingQueue.shift();
        if (chunkIndex === undefined) return;

        const startByte = chunkIndex * effectiveChunkSize;
        const endByte = Math.min(file.size, startByte + effectiveChunkSize);
        const chunkBlob = file.slice(startByte, endByte);
        const chunkSha256 = await computeBlobSha256(chunkBlob);

        let attempt = 0;
        const maxRetries = 3;
        while (true) {
          if (paused || cancelled) return;
          let abortCurrent: (() => void) | null = null;
          try {
            await sendSingleChunkXhr({
              uploadId,
              sessionToken,
              chunkIndex,
              blob: chunkBlob,
              chunkSha256,
              onInflightBytes: (loaded) => {
                inflightBytes.set(chunkIndex, loaded);
                emitProgress(
                  'uploading',
                  `Enviando parte ${Math.min(totalChunks, completedChunksCount + 1)} de ${totalChunks}...`
                );
              },
              registerAbort: (fn) => {
                abortCurrent = fn;
                activeAborts.add(fn);
              },
            });

            if (abortCurrent) activeAborts.delete(abortCurrent);
            inflightBytes.delete(chunkIndex);
            confirmedBytes += chunkBlob.size;
            completedChunksCount++;
            emitProgress(
              'uploading',
              `Parte ${completedChunksCount} de ${totalChunks} confirmada`
            );
            break;
          } catch (err) {
            if (abortCurrent) activeAborts.delete(abortCurrent);
            inflightBytes.delete(chunkIndex);

            if (paused || cancelled || (err instanceof Error && err.name === 'AbortError')) {
              return;
            }
            attempt++;
            if (attempt > maxRetries) {
              throw err;
            }
            await new Promise((r) => setTimeout(r, 1000 * attempt));
          }
        }
      }
    };

    if (missingQueue.length > 0) {
      await Promise.all(
        Array.from({ length: UPLOAD_CONCURRENCY }, () => uploadWorker())
      );
    }

    if (cancelled) {
      const err = new Error('Upload cancelado pelo usuário.');
      err.name = 'UploadCancelledError';
      throw err;
    }
    if (paused) {
      const err = new Error('Upload pausado. Clique em "Retomar Envio" para continuar de onde parou.');
      err.name = 'UploadPausedError';
      throw err;
    }

    // Complete & assemble in background on server
    if (status.status === 'uploading') {
      const compRes = await fetch(
        `/api/uploads/chunked/${encodeURIComponent(uploadId)}/complete`,
        {
          method: 'POST',
          headers: {
            'X-Upload-Token': sessionToken,
          },
        }
      );
      const compData = await parseJsonResponse<{ status: ChunkedUploadStatus }>(
        compRes,
        'a finalização da montagem do vídeo'
      );
      status = compData.status;
    }

    // Poll assembly & FFprobe validation status until ready
    while (status.status !== 'ready') {
      if (status.status === 'error') {
        clearStoredChunkSession(fingerprint);
        throw new Error(
          status.error || 'Erro ao montar e validar o arquivo de vídeo.'
        );
      }

      const mappedPct = Math.min(99, 95 + Math.round((status.assemblyProgress / 100) * 4));
      emitProgress(
        status.status === 'validating' ? 'validating' : 'assembling',
        status.detail,
        mappedPct
      );

      await new Promise((r) => setTimeout(r, 500));
      status = await getChunkedUploadStatus(uploadId, sessionToken);
    }

    clearStoredChunkSession(fingerprint);
    emitProgress('ready', 'Vídeo montado e validado com sucesso.', 100);

    if (!status.stagedId || !status.metadata) {
      throw new Error('Validação concluída sem metadados retornados.');
    }

    return {
      ok: true,
      stagedId: status.stagedId,
      metadata: status.metadata,
      fileSha256: status.fileSha256,
      uploadId,
    };
  })();
}

export function inspectUploadedVideo(
  file: File,
  onProgress?: (pct: number) => void
): Promise<{ ok: boolean; stagedId: string; metadata: VideoMetadata }> {
  return uploadVideoInChunks(file, {
    onProgress: (info) => onProgress?.(info.percent),
  });
}

function diagnoseNonJsonResponse(
  status: number,
  rawText: string,
  contextLabel: string
): Error {
  const trimmed = rawText.trim();
  if (status === 413) {
    return new Error(
      `O arquivo enviado excedeu o limite de tamanho aceito pelo servidor/proxy (HTTP 413).`
    );
  }
  if (status === 502 || status === 503) {
    return new Error(
      `O servidor está temporariamente indisponível ou reiniciando (HTTP ${status}) durante ${contextLabel}. Tente novamente em alguns segundos.`
    );
  }
  if (status === 504 || status === 408) {
    return new Error(
      `Tempo limite excedido na comunicação com o servidor (HTTP ${status}) durante ${contextLabel}.`
    );
  }
  if (!trimmed) {
    return new Error(
      `O servidor retornou uma resposta vazia (HTTP ${status}) durante ${contextLabel}. Verifique sua conexão e tente novamente.`
    );
  }
  if (trimmed.startsWith('<')) {
    return new Error(
      `O servidor retornou uma página HTML inesperada (HTTP ${status}) em vez de JSON durante ${contextLabel}.`
    );
  }
  return new Error(
    `Não foi possível ler a resposta JSON do servidor (HTTP ${status}) durante ${contextLabel}: ${trimmed.slice(0, 120)}`
  );
}

async function parseJsonResponse<T>(
  res: Response,
  contextLabel = 'a requisição'
): Promise<T> {
  const text = await res.text();
  let data: Record<string, unknown> = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    throw diagnoseNonJsonResponse(res.status, text, contextLabel);
  }
  if (!res.ok) {
    throw new Error(
      typeof data.error === 'string'
        ? data.error
        : `Erro HTTP ${res.status} durante ${contextLabel}.`
    );
  }
  return data as T;
}

export async function getHealth(): Promise<{
  ok: boolean;
  hasGeminiKey: boolean;
  availableBytes: number;
  maxUploadMb: number;
}> {
  const res = await fetch('/api/health');
  return parseJsonResponse(res, 'a verificação de saúde do servidor');
}

export async function validateVideoLink(url: string): Promise<LinkAnalysisResult> {
  const res = await fetch('/api/validate-link', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url }),
  });
  return parseJsonResponse(res, 'a validação do link');
}

export async function startLinkImport(
  url: string
): Promise<{ task: LinkImportTask }> {
  const res = await fetch('/api/imports/link', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url }),
  });
  const text = await res.text();
  let data: { task?: LinkImportTask; error?: string } = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    throw diagnoseNonJsonResponse(res.status, text, 'a importação por link');
  }
  if (data.task) {
    return { task: data.task };
  }
  throw new Error(data.error || `Erro HTTP ${res.status} ao importar link.`);
}

export async function getLinkImportStatus(
  importId: string
): Promise<{ task: LinkImportTask }> {
  const res = await fetch(`/api/imports/${encodeURIComponent(importId)}`);
  return parseJsonResponse(res, 'a consulta de progresso da importação');
}

export async function startJobFromStaged(
  stagedId: string,
  config: CutConfig,
  fixedTitle?: string
): Promise<{ job: JobRecord }> {
  const res = await fetch('/api/jobs/start', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ stagedId, config, fixedTitle }),
  });
  return parseJsonResponse(res, 'o início do processamento');
}

export function getStagedStreamUrl(stagedId: string): string {
  return `/api/staged/${encodeURIComponent(stagedId)}/stream`;
}

export function getStagedCoverUrl(stagedId: string, version?: number): string {
  const v = version ? `?v=${version}` : '';
  return `/api/staged/${encodeURIComponent(stagedId)}/cover${v}`;
}

export async function updateStagedVisualIdentity(
  stagedId: string,
  params: {
    fixedTitle?: string;
    thumbnailFile?: File;
  }
): Promise<{
  ok: boolean;
  stagedId: string;
  fixedTitle?: string;
  fixedThumbnailFilename?: string;
  fixedThumbnailUpdatedAt?: number;
}> {
  if (params.thumbnailFile) {
    const formData = new FormData();
    formData.append('thumbnail', params.thumbnailFile);
    if (params.fixedTitle !== undefined) {
      formData.append('fixedTitle', params.fixedTitle);
    }
    const res = await fetch(
      `/api/staged/${encodeURIComponent(stagedId)}/visual-identity`,
      {
        method: 'POST',
        body: formData,
      }
    );
    return parseJsonResponse(res, 'o envio da thumbnail do vídeo original');
  }

  const res = await fetch(
    `/api/staged/${encodeURIComponent(stagedId)}/visual-identity`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fixedTitle: params.fixedTitle }),
    }
  );
  return parseJsonResponse(res, 'a atualização do título do vídeo original');
}

export async function deleteStagedThumbnail(
  stagedId: string
): Promise<{ ok: boolean; stagedId: string }> {
  const res = await fetch(
    `/api/staged/${encodeURIComponent(stagedId)}/thumbnail`,
    { method: 'DELETE' }
  );
  return parseJsonResponse(res, 'a remoção da thumbnail');
}

export async function listJobs(): Promise<{ jobs: JobRecord[] }> {
  const res = await fetch('/api/jobs');
  return parseJsonResponse(res, 'a listagem de projetos');
}

export async function getJob(jobId: string): Promise<{ job: JobRecord }> {
  const res = await fetch(`/api/jobs/${encodeURIComponent(jobId)}`);
  return parseJsonResponse(res, 'a consulta do projeto');
}

export async function retryJob(jobId: string): Promise<{ job: JobRecord }> {
  const res = await fetch(`/api/jobs/${encodeURIComponent(jobId)}/retry`, {
    method: 'POST',
  });
  return parseJsonResponse(res, 'o reinício do processamento');
}

export async function retryClipRender(
  jobId: string,
  clipId: string
): Promise<{ clip: ClipItem; job: JobRecord }> {
  const res = await fetch(
    `/api/jobs/${encodeURIComponent(jobId)}/clips/${encodeURIComponent(clipId)}/retry`,
    { method: 'POST' }
  );
  return parseJsonResponse(res, 'a nova tentativa do corte');
}

export async function deleteJob(jobId: string): Promise<{ ok: boolean }> {
  const res = await fetch(`/api/jobs/${encodeURIComponent(jobId)}`, {
    method: 'DELETE',
  });
  return parseJsonResponse(res, 'a exclusão do projeto');
}

export async function updateAndRenderClip(
  jobId: string,
  clipId: string,
  payload: Partial<ClipItem> & {
    segments?: TimelineVideoSegment[];
    textOverlays?: TextOverlayItem[];
    audioSettings?: ClipAudioSettings;
  }
): Promise<{ clip: ClipItem; job: JobRecord }> {
  const res = await fetch(
    `/api/jobs/${encodeURIComponent(jobId)}/clips/${encodeURIComponent(clipId)}`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }
  );
  return parseJsonResponse(res, 'a renderização do corte editado');
}

export async function getClipDraft(
  jobId: string,
  clipId: string
): Promise<{
  draft: ClipEditorDraft | null;
  originalSnapshot: ClipEditorSnapshot | null;
}> {
  const res = await fetch(
    `/api/jobs/${encodeURIComponent(jobId)}/clips/${encodeURIComponent(clipId)}/draft`
  );
  return parseJsonResponse(res, 'o carregamento do rascunho de edição');
}

export async function saveClipDraft(
  jobId: string,
  clipId: string,
  payload: Partial<ClipEditorDraft>
): Promise<{ clip: ClipItem; job: JobRecord; draft: ClipEditorDraft }> {
  const res = await fetch(
    `/api/jobs/${encodeURIComponent(jobId)}/clips/${encodeURIComponent(clipId)}/draft`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }
  );
  return parseJsonResponse(res, 'o salvamento automático do projeto');
}

export async function restoreOriginalClip(
  jobId: string,
  clipId: string
): Promise<{ clip: ClipItem; job: JobRecord }> {
  const res = await fetch(
    `/api/jobs/${encodeURIComponent(jobId)}/clips/${encodeURIComponent(clipId)}/restore`,
    {
      method: 'POST',
    }
  );
  return parseJsonResponse(res, 'a restauração do corte original');
}

export async function uploadClipAudioAsset(
  jobId: string,
  file: File
): Promise<{ track: BackgroundMusicTrack }> {
  const formData = new FormData();
  formData.append('audio', file);
  const res = await fetch(
    `/api/jobs/${encodeURIComponent(jobId)}/audio-assets`,
    {
      method: 'POST',
      body: formData,
    }
  );
  return parseJsonResponse(res, 'o envio da música de fundo');
}

export async function createStudioBgmPreset(
  jobId: string,
  presetId: BgmPresetId
): Promise<{ track: BackgroundMusicTrack }> {
  const res = await fetch(
    `/api/jobs/${encodeURIComponent(jobId)}/audio-presets`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ presetId }),
    }
  );
  return parseJsonResponse(res, 'a geração da trilha do estúdio');
}

export function getJobAudioStreamUrl(jobId: string, filename: string): string {
  return `/api/jobs/${encodeURIComponent(jobId)}/audio/${encodeURIComponent(filename)}`;
}

export async function verifyClipIntegrity(
  jobId: string,
  clipId: string
): Promise<ClipValidationReport> {
  const res = await fetch(
    `/api/jobs/${encodeURIComponent(jobId)}/clips/${encodeURIComponent(clipId)}/verify`
  );
  return parseJsonResponse(res, 'a verificação de integridade MP4');
}

export function getClipStreamUrl(
  jobId: string,
  clipId: string,
  version?: number
): string {
  const v = version ? `?v=${version}` : '';
  return `/api/jobs/${encodeURIComponent(jobId)}/clips/${encodeURIComponent(clipId)}/stream${v}`;
}

export function getSourceStreamUrl(jobId: string): string {
  return `/api/jobs/${encodeURIComponent(jobId)}/source/stream`;
}

export function getJobThumbnailUrl(jobId: string, version?: number): string {
  const v = version ? `?v=${version}` : '';
  return `/api/jobs/${encodeURIComponent(jobId)}/thumbnail${v}`;
}

export async function updateJobVisualIdentity(
  jobId: string,
  params: {
    fixedTitle?: string;
    thumbnailFile?: File;
    rerenderClips?: boolean;
  }
): Promise<{ job: JobRecord }> {
  if (params.thumbnailFile) {
    const formData = new FormData();
    formData.append('thumbnail', params.thumbnailFile);
    if (params.fixedTitle !== undefined) {
      formData.append('fixedTitle', params.fixedTitle);
    }
    if (params.rerenderClips) {
      formData.append('rerenderClips', 'true');
    }
    const res = await fetch(
      `/api/jobs/${encodeURIComponent(jobId)}/visual-identity`,
      {
        method: 'POST',
        body: formData,
      }
    );
    return parseJsonResponse(res, 'a atualização da identidade visual do projeto');
  }

  const res = await fetch(
    `/api/jobs/${encodeURIComponent(jobId)}/visual-identity`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fixedTitle: params.fixedTitle,
        rerenderClips: Boolean(params.rerenderClips),
      }),
    }
  );
  return parseJsonResponse(res, 'a atualização da identidade visual do projeto');
}

export function getClipCoverUrl(
  jobId: string,
  clipId: string,
  version?: number
): string {
  const v = version ? `?v=${version}` : '';
  return `/api/jobs/${encodeURIComponent(jobId)}/clips/${encodeURIComponent(clipId)}/cover${v}`;
}

export async function updateClipCoverFromFrame(
  jobId: string,
  clipId: string,
  timestampSec: number
): Promise<{ clip: ClipItem; job: JobRecord }> {
  const res = await fetch(
    `/api/jobs/${encodeURIComponent(jobId)}/clips/${encodeURIComponent(clipId)}/cover`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ timestampSec }),
    }
  );
  return parseJsonResponse(res, 'a captura de frame para a capa');
}

export async function uploadClipCoverImage(
  jobId: string,
  clipId: string,
  file: File
): Promise<{ clip: ClipItem; job: JobRecord }> {
  const formData = new FormData();
  formData.append('cover', file);
  const res = await fetch(
    `/api/jobs/${encodeURIComponent(jobId)}/clips/${encodeURIComponent(clipId)}/cover`,
    {
      method: 'POST',
      body: formData,
    }
  );
  return parseJsonResponse(res, 'o envio da imagem de capa');
}

export function getClipDownloadUrl(jobId: string, clipId: string): string {
  return `/api/jobs/${encodeURIComponent(jobId)}/clips/${encodeURIComponent(clipId)}/download`;
}

export function getClipSrtDownloadUrl(jobId: string, clipId: string): string {
  return `/api/jobs/${encodeURIComponent(jobId)}/clips/${encodeURIComponent(clipId)}/subtitles.srt`;
}

export function getZipExportUrl(jobId: string, clipIds?: string[]): string {
  const qs =
    clipIds && clipIds.length > 0
      ? `?clipIds=${encodeURIComponent(clipIds.join(','))}`
      : '';
  return `/api/jobs/${encodeURIComponent(jobId)}/export-zip${qs}`;
}

function saveBlobToDisk(blob: Blob, filename: string): void {
  const blobUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = blobUrl;
  anchor.download = filename;
  anchor.rel = 'noopener';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  setTimeout(() => URL.revokeObjectURL(blobUrl), 15000);
}

function sanitizeDownloadTitle(title: string): string {
  return title
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64);
}

export async function triggerVerifiedClipDownload(
  jobId: string,
  clip: ClipItem
): Promise<ClipValidationReport> {
  const report = await verifyClipIntegrity(jobId, clip.id);
  if (!report.valid) {
    throw new Error(
      report.error || 'O arquivo MP4 não passou na verificação de integridade.'
    );
  }

  const url = getClipDownloadUrl(jobId, clip.id);
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) {
    const errText = await res.text();
    try {
      const parsed = JSON.parse(errText) as { error?: string };
      throw new Error(parsed.error || `Falha no download MP4 (HTTP ${res.status}).`);
    } catch (e) {
      if (e instanceof Error && e.message.includes('HTTP')) throw e;
      throw diagnoseNonJsonResponse(res.status, errText, 'o download do arquivo MP4');
    }
  }

  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  if (!contentType.includes('video/mp4') && !contentType.includes('application/octet-stream')) {
    const errText = await res.text();
    throw diagnoseNonJsonResponse(res.status, errText, 'a entrega dos bytes MP4');
  }

  const expectedLength = Number(res.headers.get('content-length') || 0);
  const blob = await res.blob();
  if (blob.size < 2048) {
    throw new Error(
      `O arquivo MP4 recebido está vazio ou incompleto (${blob.size} bytes).`
    );
  }
  if (expectedLength > 0 && blob.size !== expectedLength) {
    throw new Error(
      `Download incompleto: esperados ${expectedLength} bytes, recebidos ${blob.size} bytes.`
    );
  }

  const headerBytes = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
  const ftypMarker = String.fromCharCode(
    headerBytes[4] || 0,
    headerBytes[5] || 0,
    headerBytes[6] || 0,
    headerBytes[7] || 0
  );
  if (ftypMarker !== 'ftyp') {
    throw new Error(
      'Os bytes baixados não correspondem a um container MP4 válido (assinatura ftyp ausente).'
    );
  }

  const cleanTitle = sanitizeDownloadTitle(clip.title) || `corte_${clip.index}`;
  const filename = `${String(clip.index).padStart(2, '0')}_${cleanTitle}.mp4`;
  saveBlobToDisk(blob, filename);
  return report;
}

export async function triggerClipSrtDownload(
  jobId: string,
  clip: ClipItem
): Promise<void> {
  const url = getClipSrtDownloadUrl(jobId, clip.id);
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) {
    const errText = await res.text();
    try {
      const parsed = JSON.parse(errText) as { error?: string };
      throw new Error(parsed.error || `Falha ao baixar legenda SRT (HTTP ${res.status}).`);
    } catch (e) {
      if (e instanceof Error && !e.message.includes('JSON')) throw e;
      throw diagnoseNonJsonResponse(res.status, errText, 'o download da legenda SRT');
    }
  }
  const blob = await res.blob();
  if (blob.size < 10) {
    throw new Error('O arquivo de legendas SRT está vazio.');
  }
  const cleanTitle = sanitizeDownloadTitle(clip.title) || `corte_${clip.index}`;
  saveBlobToDisk(blob, `${String(clip.index).padStart(2, '0')}_${cleanTitle}.srt`);
}

export async function triggerVerifiedZipDownload(
  jobId: string,
  clipIds?: string[]
): Promise<void> {
  const qs =
    clipIds && clipIds.length > 0
      ? `?clipIds=${encodeURIComponent(clipIds.join(','))}`
      : '';
  const res = await fetch(
    `/api/jobs/${encodeURIComponent(jobId)}/verify-zip${qs}`
  );
  await parseJsonResponse<{ valid: boolean; clipCount: number }>(
    res,
    'a verificação dos arquivos para ZIP'
  );

  const zipRes = await fetch(getZipExportUrl(jobId, clipIds), {
    cache: 'no-store',
  });
  if (!zipRes.ok) {
    const errText = await zipRes.text();
    throw diagnoseNonJsonResponse(zipRes.status, errText, 'o download do pacote ZIP');
  }
  const contentType = (zipRes.headers.get('content-type') || '').toLowerCase();
  if (!contentType.includes('zip') && !contentType.includes('octet-stream')) {
    const errText = await zipRes.text();
    throw diagnoseNonJsonResponse(zipRes.status, errText, 'o arquivo ZIP');
  }
  const blob = await zipRes.blob();
  const sig = new Uint8Array(await blob.slice(0, 4).arrayBuffer());
  if (blob.size < 64 || sig[0] !== 0x50 || sig[1] !== 0x4b) {
    throw new Error('O pacote ZIP retornado não possui cabeçalho válido.');
  }
  saveBlobToDisk(blob, `opuscraft_cortes.zip`);
}

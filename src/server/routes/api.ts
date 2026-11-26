import { randomUUID } from 'node:crypto';
import express from 'express';
import fs from 'node:fs';
import multer from 'multer';
import path from 'node:path';
import {
  cleanupExpiredChunkSessions,
  deleteChunkedSession,
  getAuthorizedUploadSession,
  initChunkedUpload,
  receiveUploadChunk,
  toPublicStatus,
  triggerChunkedAssembly,
} from '../services/chunkedUploadService.ts';
import {
  sendVerifiedMp4Download,
  sendVerifiedSrtDownload,
  streamVerifiedZipBundle,
  streamVideoWithRange,
} from '../services/exportService.ts';
import {
  extractCoverImageJpeg,
  generateStudioBgmTrack,
  normalizeCoverImageJpeg,
  probeAudioFile,
  probeVideo,
  validateMp4Integrity,
} from '../services/ffmpegService.ts';
import {
  checkDiskSpaceBytes,
  cleanupExpiredStagedSources,
  deleteJobStorage,
  deleteStagedSource,
  getClipFilePath,
  getJobAudioDir,
  getJobDir,
  getStagedDir,
  getTempUploadDir,
  listAllJobs,
  loadJobRecord,
  loadStagedSource,
  safeUnlink,
  sanitizeId,
  saveStagedSource,
} from '../services/fileManager.ts';
import {
  createJobFromSource,
  DEFAULT_FRAMING,
  DEFAULT_SUBTITLE_STYLE,
  getClipDraft,
  getOrGenerateClipCoverPath,
  getOrGenerateJobThumbnailPath,
  restoreOriginalClip,
  retryJob,
  retrySingleClip,
  saveClipDraft,
  updateAndRerenderClip,
  updateClipCoverFromTimestamp,
  updateClipCoverFromUpload,
  updateJobVisualIdentity,
} from '../services/jobManager.ts';
import {
  analyzeVideoUrl,
  getLinkImportTask,
  startLinkImportTask,
} from '../services/linkService.ts';
import type {
  AspectRatioOption,
  BackgroundMusicTrack,
  BgmPresetId,
  ClipFraming,
  CutConfig,
  SelectionMode,
  StagedVideoSource,
} from '../types.ts';

const ALLOWED_EXTENSIONS = new Set([
  '.mp4',
  '.mov',
  '.m4v',
  '.webm',
  '.mkv',
  '.avi',
]);
const MAX_UPLOAD_MB = Math.max(50, Number(process.env.MAX_UPLOAD_MB || 4096));
const MAX_UPLOAD_BYTES = MAX_UPLOAD_MB * 1024 * 1024;

const uploadStorage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, getTempUploadDir());
  },
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase() || '.mp4';
    cb(null, `upload_${Date.now()}_${randomUUID().slice(0, 8)}${ext}`);
  },
});

const upload = multer({
  storage: uploadStorage,
  limits: {
    fileSize: MAX_UPLOAD_BYTES,
  },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    const mimeOk =
      file.mimetype.startsWith('video/') ||
      file.mimetype === 'application/octet-stream';
    if (!ALLOWED_EXTENSIONS.has(ext) && !mimeOk) {
      cb(
        new Error(
          `Formato "${ext || file.mimetype}" não compatível. Envie arquivos MP4, MOV, WebM ou MKV.`
        )
      );
      return;
    }
    cb(null, true);
  },
});

const ALLOWED_AUDIO_EXTENSIONS = new Set([
  '.mp3',
  '.wav',
  '.m4a',
  '.aac',
  '.ogg',
]);

const audioUpload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => {
      cb(null, getTempUploadDir());
    },
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname).toLowerCase() || '.mp3';
      cb(null, `bgm_${Date.now()}_${randomUUID().slice(0, 8)}${ext}`);
    },
  }),
  limits: {
    fileSize: 50 * 1024 * 1024,
  },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    const mimeOk = file.mimetype.startsWith('audio/');
    if (!ALLOWED_AUDIO_EXTENSIONS.has(ext) && !mimeOk) {
      cb(
        new Error(
          `Formato de áudio "${ext || file.mimetype}" não compatível. Envie MP3, WAV, M4A, AAC ou OGG.`
        )
      );
      return;
    }
    cb(null, true);
  },
});

const ALLOWED_IMAGE_EXTENSIONS = new Set([
  '.jpg',
  '.jpeg',
  '.png',
  '.webp',
]);

const coverUpload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => {
      cb(null, getTempUploadDir());
    },
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname).toLowerCase() || '.jpg';
      cb(null, `cover_${Date.now()}_${randomUUID().slice(0, 8)}${ext}`);
    },
  }),
  limits: {
    fileSize: 20 * 1024 * 1024,
  },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    const mimeOk = file.mimetype.startsWith('image/');
    if (!ALLOWED_IMAGE_EXTENSIONS.has(ext) && !mimeOk) {
      cb(
        new Error(
          `Formato de imagem "${ext || file.mimetype}" não compatível. Envie JPG, PNG ou WebP.`
        )
      );
      return;
    }
    cb(null, true);
  },
});

function parseCutConfig(raw: Record<string, unknown>): CutConfig {
  const clipDurationSec = Math.max(
    10,
    Math.min(600, Number(raw.clipDurationSec || raw.customDuration) || 60)
  );
  const minDuration = Math.max(
    10,
    Math.min(600, Number(raw.minDuration) || Math.min(15, clipDurationSec))
  );
  const maxDuration = Math.max(
    minDuration,
    Math.min(600, Number(raw.maxDuration) || Math.max(180, clipDurationSec))
  );
  const customDuration =
    raw.customDuration !== undefined &&
    raw.customDuration !== null &&
    raw.customDuration !== ''
      ? Math.max(10, Math.min(600, Number(raw.customDuration)))
      : clipDurationSec;

  let clipCount: CutConfig['clipCount'] = 'auto';
  if (raw.clipCount === 'all') {
    clipCount = 'all';
  } else if (
    raw.clipCount === 'auto' ||
    raw.clipCount === undefined ||
    raw.clipCount === ''
  ) {
    clipCount = 'auto';
  } else {
    const parsedCount = Math.round(Number(raw.clipCount));
    clipCount = Number.isFinite(parsedCount) && parsedCount >= 1 ? parsedCount : 5;
  }

  const selectionMode: SelectionMode =
    raw.selectionMode === 'sequential' ? 'sequential' : 'smart';

  const validRatios: AspectRatioOption[] = ['9:16', '1:1', '16:9'];
  const aspectRatio = validRatios.includes(raw.aspectRatio as AspectRatioOption)
    ? (raw.aspectRatio as AspectRatioOption)
    : '9:16';

  let framing: ClipFraming = { ...DEFAULT_FRAMING };
  if (raw.framing && typeof raw.framing === 'object') {
    const f = raw.framing as Partial<ClipFraming>;
    framing = {
      mode:
        f.mode === 'auto' || f.mode === 'closeup' || f.mode === 'custom'
          ? f.mode
          : DEFAULT_FRAMING.mode,
      zoom: Math.max(1, Math.min(2.5, Number(f.zoom ?? DEFAULT_FRAMING.zoom))),
      cropTop: Math.max(0, Math.min(0.25, Number(f.cropTop ?? DEFAULT_FRAMING.cropTop))),
      cropBottom: Math.max(
        0,
        Math.min(0.25, Number(f.cropBottom ?? DEFAULT_FRAMING.cropBottom))
      ),
      panX: Math.max(-1, Math.min(1, Number(f.panX ?? DEFAULT_FRAMING.panX))),
      panY: Math.max(-1, Math.min(1, Number(f.panY ?? DEFAULT_FRAMING.panY))),
      fitWithBlur: Boolean(f.fitWithBlur),
    };
  } else if (raw.framingMode === 'contain') {
    framing = { ...DEFAULT_FRAMING, fitWithBlur: true, zoom: 1, cropTop: 0, cropBottom: 0 };
  }

  let subtitleStyle = { ...DEFAULT_SUBTITLE_STYLE };
  if (raw.subtitleStyle && typeof raw.subtitleStyle === 'object') {
    subtitleStyle = {
      ...subtitleStyle,
      ...(raw.subtitleStyle as Partial<typeof subtitleStyle>),
    };
  } else if (typeof raw.subtitleStyle === 'string') {
    try {
      subtitleStyle = { ...subtitleStyle, ...JSON.parse(raw.subtitleStyle) };
    } catch {
      // keep default
    }
  }
  subtitleStyle = {
    ...DEFAULT_SUBTITLE_STYLE,
    ...subtitleStyle,
    maxWordsPerBlock: Math.max(
      1,
      Math.min(12, Math.round(Number(subtitleStyle.maxWordsPerBlock) || 5))
    ),
    outlineWidth: Math.max(
      0,
      Math.min(8, Number(subtitleStyle.outlineWidth ?? DEFAULT_SUBTITLE_STYLE.outlineWidth))
    ),
    shadowDepth: Math.max(
      0,
      Math.min(6, Number(subtitleStyle.shadowDepth ?? DEFAULT_SUBTITLE_STYLE.shadowDepth))
    ),
  };

  const fixedTitle =
    typeof raw.fixedTitle === 'string' && raw.fixedTitle.trim()
      ? raw.fixedTitle.trim().slice(0, 100)
      : undefined;

  return {
    clipDurationSec,
    minDuration,
    maxDuration,
    customDuration,
    clipCount,
    selectionMode,
    aspectRatio,
    framing,
    subtitleStyle,
    ...(fixedTitle ? { fixedTitle } : {}),
  };
}

export function createApiRouter(): express.Router {
  const router = express.Router();

  router.get('/health', (_req, res) => {
    const space = checkDiskSpaceBytes(10 * 1024 * 1024);
    const hasGeminiKey = Boolean(
      process.env.GEMINI_API_KEY &&
        process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY'
    );
    res.json({
      ok: true,
      hasGeminiKey,
      availableBytes: space.availableBytes,
      maxUploadMb: MAX_UPLOAD_MB,
      chunkSizeMb: 5,
    });
  });

  // Chunked upload session lifecycle (bypasses 32 MB proxy/ingress limit safely)
  router.post('/uploads/chunked/init', (req, res) => {
    cleanupExpiredChunkSessions();
    cleanupExpiredStagedSources();
    try {
      const result = initChunkedUpload({
        filename: String(req.body?.filename || ''),
        mimeType: String(req.body?.mimeType || 'video/mp4'),
        fileSize: Number(req.body?.fileSize || 0),
        requestedChunkSize: req.body?.chunkSize
          ? Number(req.body.chunkSize)
          : undefined,
        expectedFileSha256: req.body?.fileSha256
          ? String(req.body.fileSha256)
          : undefined,
        fingerprint: req.body?.fingerprint
          ? String(req.body.fingerprint)
          : undefined,
      });
      res.status(201).json(result);
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Não foi possível iniciar a sessão de upload.';
      const status = msg.includes('Espaço em disco insuficiente') ? 507 : 400;
      res.status(status).json({ error: msg });
    }
  });

  router.get('/uploads/chunked/:uploadId', (req, res) => {
    const { session, authorized } = getAuthorizedUploadSession(
      req.params.uploadId,
      req.header('x-upload-token')
    );
    if (!session) {
      res.status(404).json({ error: 'Sessão de upload não encontrada ou expirada.' });
      return;
    }
    if (!authorized) {
      res.status(403).json({
        error: 'Acesso negado: token de sessão de upload inválido ou ausente.',
      });
      return;
    }
    res.json({ status: toPublicStatus(session) });
  });

  router.post('/uploads/chunked/:uploadId/chunks/:chunkIndex', async (req, res) => {
    const { session, authorized } = getAuthorizedUploadSession(
      req.params.uploadId,
      req.header('x-upload-token')
    );
    if (!session) {
      res.status(404).json({ error: 'Sessão de upload não encontrada ou expirada.' });
      return;
    }
    if (!authorized) {
      res.status(403).json({
        error: 'Acesso negado: token de sessão de upload inválido ou ausente.',
      });
      return;
    }

    try {
      const chunkIndex = Number(req.params.chunkIndex);
      const chunkSha256 = req.header('x-chunk-sha256') || undefined;
      const result = await receiveUploadChunk({
        session,
        chunkIndex,
        chunkSha256,
        req,
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error
            ? err.message
            : 'Falha ao gravar parte do arquivo.',
      });
    }
  });

  router.post('/uploads/chunked/:uploadId/complete', (req, res) => {
    const { session, authorized } = getAuthorizedUploadSession(
      req.params.uploadId,
      req.header('x-upload-token')
    );
    if (!session) {
      res.status(404).json({ error: 'Sessão de upload não encontrada ou expirada.' });
      return;
    }
    if (!authorized) {
      res.status(403).json({
        error: 'Acesso negado: token de sessão de upload inválido ou ausente.',
      });
      return;
    }

    try {
      const status = triggerChunkedAssembly(session);
      res.status(202).json({ status });
    } catch (err) {
      res.status(409).json({
        error:
          err instanceof Error
            ? err.message
            : 'Não foi possível finalizar a montagem do arquivo.',
      });
    }
  });

  router.delete('/uploads/chunked/:uploadId', (req, res) => {
    const { session, authorized } = getAuthorizedUploadSession(
      req.params.uploadId,
      req.header('x-upload-token')
    );
    if (!session) {
      res.status(404).json({ error: 'Sessão de upload não encontrada.' });
      return;
    }
    if (!authorized) {
      res.status(403).json({
        error: 'Acesso negado: token de sessão de upload inválido ou ausente.',
      });
      return;
    }
    deleteChunkedSession(session.uploadId);
    res.json({ ok: true });
  });

  router.post('/validate-link', async (req, res) => {
    const url = String(req.body?.url || '').trim();
    if (!url) {
      res.status(400).json({ error: 'Informe um link de vídeo para validar.' });
      return;
    }
    const result = await analyzeVideoUrl(url);
    res.json(result);
  });

  // Async direct link import into staged source
  router.post('/imports/link', async (req, res) => {
    const url = String(req.body?.url || '').trim();
    if (!url) {
      res.status(400).json({ error: 'Insira o link do vídeo para importar.' });
      return;
    }
    cleanupExpiredStagedSources();
    const task = await startLinkImportTask(url);
    res.status(task.status === 'error' ? 400 : 202).json({ task });
  });

  router.get('/imports/:importId', (req, res) => {
    const task = getLinkImportTask(req.params.importId);
    if (!task) {
      res.status(404).json({ error: 'Tarefa de importação por link não encontrada.' });
      return;
    }
    res.json({ task });
  });

  // Upload and inspect metadata, staging the file so starting the job requires zero re-upload
  router.post('/inspect-upload', upload.single('video'), async (req, res) => {
    const tempFile = req.file;
    if (!tempFile) {
      res.status(400).json({ error: 'Nenhum arquivo de vídeo recebido pelo servidor.' });
      return;
    }

    cleanupExpiredStagedSources();
    const stagedId = `stg_${Date.now().toString(36)}_${randomUUID().slice(0, 6)}`;
    const ext = path.extname(tempFile.originalname).toLowerCase() || '.mp4';
    const stagedPath = path.join(getStagedDir(), `${stagedId}${ext}`);

    try {
      try {
        fs.renameSync(tempFile.path, stagedPath);
      } catch {
        fs.copyFileSync(tempFile.path, stagedPath);
        safeUnlink(tempFile.path);
      }

      const meta = await probeVideo(
        stagedPath,
        tempFile.originalname,
        tempFile.mimetype
      );

      const staged: StagedVideoSource = {
        stagedId,
        sourceType: 'upload',
        filePath: stagedPath,
        metadata: meta,
        createdAt: new Date().toISOString(),
      };
      saveStagedSource(staged);

      res.json({
        ok: true,
        stagedId,
        metadata: meta,
      });
    } catch (err) {
      safeUnlink(tempFile.path);
      safeUnlink(stagedPath);
      res.status(422).json({
        error:
          err instanceof Error
            ? err.message
            : 'O arquivo enviado parece corrompido ou incompatível.',
      });
    }
  });

  // Stream staged source with HTTP 206 Range support for pre-processing framing preview
  router.get('/staged/:stagedId/stream', (req, res) => {
    const staged = loadStagedSource(req.params.stagedId);
    if (!staged) {
      res.status(404).json({ error: 'Vídeo temporário não encontrado ou expirado.' });
      return;
    }
    streamVideoWithRange(
      req,
      res,
      staged.filePath,
      staged.metadata.mimeType || 'video/mp4'
    );
  });

  // Extract & serve fixed uploaded thumbnail (if present) or representative auto-cover for 9:16 preview
  router.get('/staged/:stagedId/cover', async (req, res) => {
    const staged = loadStagedSource(req.params.stagedId);
    if (!staged) {
      res.status(404).json({ error: 'Vídeo temporário não encontrado ou expirado.' });
      return;
    }
    const safeId = sanitizeId(staged.stagedId);
    if (staged.fixedThumbnailFilename) {
      const customThumbPath = path.join(
        getStagedDir(),
        path.basename(staged.fixedThumbnailFilename)
      );
      if (fs.existsSync(customThumbPath) && fs.statSync(customThumbPath).size >= 1024) {
        res.setHeader('Content-Type', 'image/jpeg');
        res.setHeader('Cache-Control', 'no-store');
        res.sendFile(customThumbPath);
        return;
      }
    }

    const coverPath = path.join(getStagedDir(), `${safeId}_cover.jpg`);
    if (!fs.existsSync(coverPath) || fs.statSync(coverPath).size < 1024) {
      const sampleTs = Math.max(0.2, (staged.metadata.durationSec || 2) * 0.45);
      const ok = await extractCoverImageJpeg(staged.filePath, sampleTs, coverPath);
      if (!ok) {
        const fallbackOk = await extractCoverImageJpeg(staged.filePath, 0.1, coverPath);
        if (!fallbackOk) {
          res.status(422).json({ error: 'Não foi possível extrair imagem de capa do vídeo.' });
          return;
        }
      }
    }
    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('Cache-Control', 'no-store');
    res.sendFile(coverPath);
  });

  // Update fixed title and/or upload fixed thumbnail associated with the staged original video
  router.post(
    '/staged/:stagedId/visual-identity',
    coverUpload.single('thumbnail'),
    async (req, res) => {
      const tempFile = req.file;
      try {
        const staged = loadStagedSource(req.params.stagedId);
        if (!staged) {
          res.status(404).json({ error: 'Vídeo temporário não encontrado ou expirado.' });
          return;
        }
        const safeId = sanitizeId(staged.stagedId);

        if (typeof req.body?.fixedTitle === 'string') {
          const clean = req.body.fixedTitle.trim().slice(0, 100);
          staged.fixedTitle = clean || undefined;
        }

        if (tempFile) {
          const thumbFilename = `${safeId}_thumb.jpg`;
          const thumbDest = path.join(getStagedDir(), thumbFilename);
          await normalizeCoverImageJpeg(tempFile.path, thumbDest);
          staged.fixedThumbnailFilename = thumbFilename;
          staged.fixedThumbnailUpdatedAt = Date.now();
        }

        saveStagedSource(staged);
        res.json({
          ok: true,
          stagedId: staged.stagedId,
          fixedTitle: staged.fixedTitle,
          fixedThumbnailFilename: staged.fixedThumbnailFilename,
          fixedThumbnailUpdatedAt: staged.fixedThumbnailUpdatedAt,
        });
      } catch (err) {
        res.status(422).json({
          error:
            err instanceof Error
              ? err.message
              : 'Falha ao salvar a identidade visual do vídeo.',
        });
      } finally {
        safeUnlink(tempFile?.path);
      }
    }
  );

  // Remove uploaded custom thumbnail on staged video (reverts to representative frame)
  router.delete('/staged/:stagedId/thumbnail', (req, res) => {
    const staged = loadStagedSource(req.params.stagedId);
    if (!staged) {
      res.status(404).json({ error: 'Vídeo temporário não encontrado ou expirado.' });
      return;
    }
    const safeId = sanitizeId(staged.stagedId);
    if (staged.fixedThumbnailFilename) {
      safeUnlink(path.join(getStagedDir(), path.basename(staged.fixedThumbnailFilename)));
    }
    safeUnlink(path.join(getStagedDir(), `${safeId}_thumb.jpg`));
    staged.fixedThumbnailFilename = undefined;
    staged.fixedThumbnailUpdatedAt = Date.now();
    saveStagedSource(staged);
    res.json({ ok: true, stagedId: staged.stagedId });
  });

  // Start processing job directly from a validated stagedId (upload or link)
  router.post('/jobs/start', async (req, res) => {
    const stagedId = String(req.body?.stagedId || '').trim();
    if (!stagedId) {
      res.status(400).json({ error: 'Identificador de vídeo validado (stagedId) ausente.' });
      return;
    }

    const staged = loadStagedSource(stagedId);
    if (!staged) {
      res.status(404).json({
        error: 'O vídeo validado expirou ou não foi encontrado. Importe novamente.',
      });
      return;
    }

    const spaceCheck = checkDiskSpaceBytes(
      Math.max(150 * 1024 * 1024, staged.metadata.sizeBytes * 2)
    );
    if (!spaceCheck.ok) {
      res.status(507).json({ error: spaceCheck.message });
      return;
    }

    const jobId = `job_${Date.now().toString(36)}_${randomUUID().slice(0, 6)}`;
    const jobDir = getJobDir(jobId);
    const ext = path.extname(staged.filePath).toLowerCase() || '.mp4';
    const destPath = path.join(jobDir, `source${ext}`);

    try {
      try {
        fs.renameSync(staged.filePath, destPath);
      } catch {
        fs.copyFileSync(staged.filePath, destPath);
        safeUnlink(staged.filePath);
      }

      // Preserve user-uploaded fixed thumbnail inside jobDir before cleaning staged files
      let fixedThumbnailFilename: string | undefined;
      const safeStagedId = sanitizeId(stagedId);
      if (staged.fixedThumbnailFilename) {
        const stagedThumbPath = path.join(
          getStagedDir(),
          path.basename(staged.fixedThumbnailFilename)
        );
        if (fs.existsSync(stagedThumbPath) && fs.statSync(stagedThumbPath).size >= 1024) {
          const jobThumbPath = path.join(jobDir, 'fixed_thumbnail.jpg');
          try {
            fs.renameSync(stagedThumbPath, jobThumbPath);
          } catch {
            fs.copyFileSync(stagedThumbPath, jobThumbPath);
            safeUnlink(stagedThumbPath);
          }
          fixedThumbnailFilename = 'fixed_thumbnail.jpg';
        }
      }

      // Remove staged metadata JSON & temporary cover now that assets are owned by the job
      safeUnlink(path.join(getStagedDir(), `${safeStagedId}.json`));
      safeUnlink(path.join(getStagedDir(), `${safeStagedId}_cover.jpg`));
      safeUnlink(path.join(getStagedDir(), `${safeStagedId}_thumb.jpg`));

      const config = parseCutConfig((req.body?.config as Record<string, unknown>) || req.body || {});
      const explicitFixedTitle =
        typeof req.body?.fixedTitle === 'string' && req.body.fixedTitle.trim()
          ? req.body.fixedTitle.trim().slice(0, 100)
          : config.fixedTitle || staged.fixedTitle;

      const simulateFailure =
        typeof req.body?.simulateFailure === 'string'
          ? req.body.simulateFailure
          : undefined;

      const job = await createJobFromSource({
        jobId,
        sourceType: staged.sourceType,
        sourceUrl: staged.sourceUrl,
        sourcePath: destPath,
        sourceMeta: staged.metadata,
        config,
        fixedTitle: explicitFixedTitle,
        fixedThumbnailFilename,
        simulateFailure,
      });

      res.status(202).json({ job });
    } catch (err) {
      deleteJobStorage(jobId);
      deleteStagedSource(stagedId);
      res.status(422).json({
        error:
          err instanceof Error
            ? err.message
            : 'Falha ao iniciar o processamento do vídeo.',
      });
    }
  });

  // Legacy/direct upload endpoint preserved for direct API calls & E2E compatibility
  router.post('/jobs/upload', upload.single('video'), async (req, res) => {
    const tempFile = req.file;
    if (!tempFile) {
      res.status(400).json({ error: 'Selecione um arquivo de vídeo válido para enviar.' });
      return;
    }

    const spaceCheck = checkDiskSpaceBytes(
      Math.max(150 * 1024 * 1024, tempFile.size * 3)
    );
    if (!spaceCheck.ok) {
      safeUnlink(tempFile.path);
      res.status(507).json({ error: spaceCheck.message });
      return;
    }

    const jobId = `job_${Date.now().toString(36)}_${randomUUID().slice(0, 6)}`;
    const jobDir = getJobDir(jobId);
    const ext = path.extname(tempFile.originalname).toLowerCase() || '.mp4';
    const destPath = path.join(jobDir, `source${ext}`);

    try {
      fs.renameSync(tempFile.path, destPath);
    } catch {
      fs.copyFileSync(tempFile.path, destPath);
      safeUnlink(tempFile.path);
    }

    try {
      const meta = await probeVideo(
        destPath,
        tempFile.originalname,
        tempFile.mimetype
      );
      let rawConfig: Record<string, unknown> = {};
      if (typeof req.body?.config === 'string') {
        rawConfig = JSON.parse(req.body.config);
      } else if (req.body && typeof req.body === 'object') {
        rawConfig = req.body;
      }

      const config = parseCutConfig(rawConfig);
      const simulateFailure =
        typeof req.body?.simulateFailure === 'string'
          ? req.body.simulateFailure
          : undefined;

      const job = await createJobFromSource({
        jobId,
        sourceType: 'upload',
        sourcePath: destPath,
        sourceMeta: meta,
        config,
        simulateFailure,
      });

      res.status(202).json({ job });
    } catch (err) {
      deleteJobStorage(jobId);
      res.status(422).json({
        error:
          err instanceof Error ? err.message : 'Falha ao validar o vídeo enviado.',
      });
    }
  });

  router.get('/jobs', (_req, res) => {
    const jobs = listAllJobs();
    res.json({ jobs });
  });

  router.get('/jobs/:jobId', (req, res) => {
    const job = loadJobRecord(req.params.jobId);
    if (!job) {
      res.status(404).json({ error: 'Projeto não encontrado.' });
      return;
    }
    res.json({ job });
  });

  router.post('/jobs/:jobId/retry', async (req, res) => {
    try {
      const job = await retryJob(req.params.jobId);
      res.json({ job });
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error
            ? err.message
            : 'Não foi possível reiniciar o processamento.',
      });
    }
  });

  router.post('/jobs/:jobId/clips/:clipId/retry', async (req, res) => {
    try {
      const result = await retrySingleClip(req.params.jobId, req.params.clipId);
      res.json(result);
    } catch (err) {
      res.status(422).json({
        error:
          err instanceof Error
            ? err.message
            : 'Não foi possível reprocessar este corte.',
      });
    }
  });

  router.delete('/jobs/:jobId', (req, res) => {
    const deleted = deleteJobStorage(req.params.jobId);
    if (!deleted) {
      res.status(404).json({ error: 'Projeto não encontrado.' });
      return;
    }
    res.json({ ok: true });
  });

  router.get('/jobs/:jobId/source/stream', (req, res) => {
    const job = loadJobRecord(req.params.jobId);
    if (!job) {
      res.status(404).json({ error: 'Projeto não encontrado.' });
      return;
    }
    streamVideoWithRange(
      req,
      res,
      job.sourcePath,
      job.sourceMeta.mimeType || 'video/mp4'
    );
  });

  router.put('/jobs/:jobId/clips/:clipId', async (req, res) => {
    try {
      const updated = await updateAndRerenderClip(
        req.params.jobId,
        req.params.clipId,
        req.body || {}
      );
      const job = loadJobRecord(req.params.jobId);
      res.json({ clip: updated, job });
    } catch (err) {
      res.status(422).json({
        error:
          err instanceof Error
            ? err.message
            : 'Falha ao salvar e renderizar as alterações do corte.',
      });
    }
  });

  router.get('/jobs/:jobId/clips/:clipId/draft', (req, res) => {
    try {
      const data = getClipDraft(req.params.jobId, req.params.clipId);
      res.json(data);
    } catch (err) {
      res.status(404).json({
        error:
          err instanceof Error
            ? err.message
            : 'Rascunho de edição não encontrado.',
      });
    }
  });

  router.patch('/jobs/:jobId/clips/:clipId/draft', (req, res) => {
    try {
      const result = saveClipDraft(
        req.params.jobId,
        req.params.clipId,
        req.body || {}
      );
      res.json(result);
    } catch (err) {
      res.status(422).json({
        error:
          err instanceof Error
            ? err.message
            : 'Falha ao salvar rascunho de edição.',
      });
    }
  });

  router.post('/jobs/:jobId/clips/:clipId/restore', async (req, res) => {
    try {
      const result = await restoreOriginalClip(
        req.params.jobId,
        req.params.clipId
      );
      res.json(result);
    } catch (err) {
      res.status(422).json({
        error:
          err instanceof Error
            ? err.message
            : 'Falha ao restaurar corte original.',
      });
    }
  });

  router.get('/jobs/:jobId/thumbnail', async (req, res) => {
    try {
      const thumbPath = await getOrGenerateJobThumbnailPath(req.params.jobId);
      res.setHeader('Content-Type', 'image/jpeg');
      res.setHeader('Cache-Control', 'no-store');
      res.sendFile(thumbPath);
    } catch (err) {
      res.status(404).json({
        error:
          err instanceof Error
            ? err.message
            : 'Thumbnail do vídeo original não encontrada.',
      });
    }
  });

  router.post(
    '/jobs/:jobId/visual-identity',
    coverUpload.single('thumbnail'),
    async (req, res) => {
      const tempFile = req.file;
      try {
        const rerenderClips =
          req.body?.rerenderClips === true ||
          req.body?.rerenderClips === 'true';
        const job = await updateJobVisualIdentity(req.params.jobId, {
          fixedTitle:
            typeof req.body?.fixedTitle === 'string'
              ? req.body.fixedTitle
              : undefined,
          tempThumbnailPath: tempFile?.path,
          rerenderClips,
        });
        res.json({ job });
      } catch (err) {
        res.status(422).json({
          error:
            err instanceof Error
              ? err.message
              : 'Falha ao atualizar a identidade visual do projeto.',
        });
      } finally {
        safeUnlink(tempFile?.path);
      }
    }
  );

  router.get('/jobs/:jobId/clips/:clipId/cover', async (req, res) => {
    try {
      const coverPath = await getOrGenerateClipCoverPath(
        req.params.jobId,
        req.params.clipId
      );
      res.setHeader('Content-Type', 'image/jpeg');
      res.setHeader('Cache-Control', 'no-store');
      res.sendFile(coverPath);
    } catch (err) {
      res.status(404).json({
        error:
          err instanceof Error
            ? err.message
            : 'Imagem de capa do corte não encontrada.',
      });
    }
  });

  router.post(
    '/jobs/:jobId/clips/:clipId/cover',
    coverUpload.single('cover'),
    async (req, res) => {
      const tempFile = req.file;
      try {
        if (tempFile) {
          const result = await updateClipCoverFromUpload(
            req.params.jobId,
            req.params.clipId,
            tempFile.path
          );
          res.json(result);
          return;
        }
        const timestampSec = Number(req.body?.timestampSec);
        if (!Number.isFinite(timestampSec) || timestampSec < 0) {
          res.status(400).json({
            error: 'Envie uma imagem de capa ou informe timestampSec válido.',
          });
          return;
        }
        const result = await updateClipCoverFromTimestamp(
          req.params.jobId,
          req.params.clipId,
          timestampSec
        );
        res.json(result);
      } catch (err) {
        res.status(422).json({
          error:
            err instanceof Error
              ? err.message
              : 'Falha ao atualizar a imagem de capa do corte.',
        });
      } finally {
        safeUnlink(tempFile?.path);
      }
    }
  );

  router.post(
    '/jobs/:jobId/audio-assets',
    audioUpload.single('audio'),
    async (req, res) => {
      const job = loadJobRecord(req.params.jobId);
      const tempFile = req.file;
      if (!job) {
        safeUnlink(tempFile?.path);
        res.status(404).json({ error: 'Projeto não encontrado.' });
        return;
      }
      if (!tempFile) {
        res.status(400).json({ error: 'Nenhum arquivo de áudio enviado.' });
        return;
      }

      const audioDir = getJobAudioDir(job.id);
      const ext = path.extname(tempFile.originalname).toLowerCase() || '.mp3';
      const filename = `bgm_${Date.now()}_${randomUUID().slice(0, 6)}${ext}`;
      const destPath = path.join(audioDir, filename);

      try {
        try {
          fs.renameSync(tempFile.path, destPath);
        } catch {
          fs.copyFileSync(tempFile.path, destPath);
          safeUnlink(tempFile.path);
        }

        const probed = await probeAudioFile(destPath);
        const track: BackgroundMusicTrack = {
          id: `bgm_${randomUUID().slice(0, 6)}`,
          name: tempFile.originalname.replace(/\.[^.]+$/, '').slice(0, 60) || 'Trilha enviada',
          filename,
          durationSec: Math.round(probed.durationSec * 100) / 100,
          volume: 0.25,
          startOffsetSec: 0,
          fadeOutSec: 1.5,
          loop: true,
        };
        res.status(201).json({ track });
      } catch (err) {
        safeUnlink(tempFile.path);
        safeUnlink(destPath);
        res.status(422).json({
          error:
            err instanceof Error
              ? err.message
              : 'Arquivo de áudio incompatível ou corrompido.',
        });
      }
    }
  );

  router.post('/jobs/:jobId/audio-presets', async (req, res) => {
    const job = loadJobRecord(req.params.jobId);
    if (!job) {
      res.status(404).json({ error: 'Projeto não encontrado.' });
      return;
    }

    const rawPreset = String(req.body?.presetId || 'lofi');
    const validPresets: BgmPresetId[] = ['lofi', 'pulse', 'ambient'];
    const presetId: BgmPresetId = validPresets.includes(rawPreset as BgmPresetId)
      ? (rawPreset as BgmPresetId)
      : 'lofi';

    const audioDir = getJobAudioDir(job.id);
    const filename = `preset_${presetId}_${randomUUID().slice(0, 6)}.mp3`;
    const destPath = path.join(audioDir, filename);

    try {
      const result = await generateStudioBgmTrack(presetId, destPath);
      const track: BackgroundMusicTrack = {
        id: `bgm_${randomUUID().slice(0, 6)}`,
        name: result.name,
        filename,
        durationSec: result.durationSec,
        volume: 0.22,
        startOffsetSec: 0,
        fadeOutSec: 1.5,
        loop: true,
        presetId,
      };
      res.status(201).json({ track });
    } catch (err) {
      safeUnlink(destPath);
      res.status(422).json({
        error:
          err instanceof Error
            ? err.message
            : 'Falha ao gerar trilha musical do estúdio.',
      });
    }
  });

  router.get('/jobs/:jobId/audio/:filename', (req, res) => {
    const job = loadJobRecord(req.params.jobId);
    if (!job) {
      res.status(404).json({ error: 'Projeto não encontrado.' });
      return;
    }
    const safeFilename = path.basename(req.params.filename);
    const audioDir = getJobAudioDir(job.id);
    const filePath = path.join(audioDir, safeFilename);
    if (!fs.existsSync(filePath)) {
      res.status(404).json({ error: 'Arquivo de áudio não encontrado.' });
      return;
    }
    const ext = path.extname(safeFilename).toLowerCase();
    const mime =
      ext === '.wav'
        ? 'audio/wav'
        : ext === '.ogg'
        ? 'audio/ogg'
        : ext === '.m4a' || ext === '.aac'
        ? 'audio/mp4'
        : 'audio/mpeg';
    streamVideoWithRange(req, res, filePath, mime);
  });

  router.get('/jobs/:jobId/clips/:clipId/stream', (req, res) => {
    const job = loadJobRecord(req.params.jobId);
    if (!job) {
      res.status(404).json({ error: 'Projeto não encontrado.' });
      return;
    }
    const clip = job.clips.find((c) => c.id === req.params.clipId);
    if (!clip || clip.status !== 'ready') {
      res.status(409).json({
        error: 'O corte ainda está sendo renderizado ou não está disponível.',
      });
      return;
    }
    const filePath = getClipFilePath(job.id, clip.outputFilename);
    streamVideoWithRange(req, res, filePath, 'video/mp4');
  });

  router.get('/jobs/:jobId/clips/:clipId/verify', async (req, res) => {
    const job = loadJobRecord(req.params.jobId);
    if (!job) {
      res.status(404).json({ error: 'Projeto não encontrado.' });
      return;
    }
    const clip = job.clips.find((c) => c.id === req.params.clipId);
    if (!clip) {
      res.status(404).json({ error: 'Corte não encontrado.' });
      return;
    }
    if (clip.status !== 'ready') {
      res.status(409).json({
        valid: false,
        error: 'O corte ainda não concluiu a renderização.',
      });
      return;
    }
    const filePath = getClipFilePath(job.id, clip.outputFilename);
    const report = await validateMp4Integrity(filePath);
    res.status(report.valid ? 200 : 422).json(report);
  });

  router.get('/jobs/:jobId/clips/:clipId/download', async (req, res) => {
    const job = loadJobRecord(req.params.jobId);
    if (!job) {
      res.status(404).json({ error: 'Projeto não encontrado.' });
      return;
    }
    const clip = job.clips.find((c) => c.id === req.params.clipId);
    if (!clip) {
      res.status(404).json({ error: 'Corte não encontrado.' });
      return;
    }
    if (clip.status !== 'ready') {
      res.status(409).json({
        error: 'Aguarde a finalização da renderização antes de baixar o arquivo.',
      });
      return;
    }
    const filePath = getClipFilePath(job.id, clip.outputFilename);
    const prefix = String(clip.index).padStart(2, '0');
    await sendVerifiedMp4Download(res, filePath, `${prefix}_${clip.title}.mp4`);
  });

  router.get('/jobs/:jobId/clips/:clipId/subtitles.srt', (req, res) => {
    const job = loadJobRecord(req.params.jobId);
    if (!job) {
      res.status(404).json({ error: 'Projeto não encontrado.' });
      return;
    }
    const clip = job.clips.find((c) => c.id === req.params.clipId);
    if (!clip) {
      res.status(404).json({ error: 'Corte não encontrado.' });
      return;
    }
    const prefix = String(clip.index).padStart(2, '0');
    sendVerifiedSrtDownload(res, clip, `${prefix}_${clip.title}.srt`);
  });

  router.get('/jobs/:jobId/verify-zip', async (req, res) => {
    const job = loadJobRecord(req.params.jobId);
    if (!job) {
      res.status(404).json({ error: 'Projeto não encontrado.' });
      return;
    }
    const clipIdsParam = String(req.query.clipIds || '').trim();
    const selectedIds = clipIdsParam
      ? clipIdsParam.split(',').map((s) => s.trim()).filter(Boolean)
      : undefined;

    let readyClips = job.clips.filter((c) => c.status === 'ready');
    if (selectedIds && selectedIds.length > 0) {
      const idSet = new Set(selectedIds);
      readyClips = readyClips.filter((c) => idSet.has(c.id));
    }

    if (readyClips.length === 0) {
      res.status(400).json({
        valid: false,
        error: 'Nenhum corte finalizado selecionado para empacotamento ZIP.',
      });
      return;
    }
    for (const clip of readyClips) {
      const filePath = getClipFilePath(job.id, clip.outputFilename);
      const report = await validateMp4Integrity(filePath);
      if (!report.valid) {
        res.status(422).json({
          valid: false,
          error: `O corte "${clip.title}" falhou na validação: ${report.error || 'arquivo inválido'}.`,
        });
        return;
      }
    }
    res.json({ valid: true, clipCount: readyClips.length });
  });

  router.get('/jobs/:jobId/export-zip', async (req, res) => {
    const job = loadJobRecord(req.params.jobId);
    if (!job) {
      res.status(404).json({ error: 'Projeto não encontrado.' });
      return;
    }
    const clipIdsParam = String(req.query.clipIds || '').trim();
    const selectedIds = clipIdsParam
      ? clipIdsParam.split(',').map((s) => s.trim()).filter(Boolean)
      : undefined;
    await streamVerifiedZipBundle(res, job, selectedIds);
  });

  router.use(
    (
      err: unknown,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction
    ) => {
      if (err instanceof multer.MulterError) {
        if (err.code === 'LIMIT_FILE_SIZE') {
          res.status(413).json({
            error: `O arquivo excede o limite máximo permitido de ${MAX_UPLOAD_MB} MB.`,
          });
          return;
        }
        res.status(400).json({ error: `Erro no upload do arquivo: ${err.message}` });
        return;
      }
      const message =
        err instanceof Error ? err.message : 'Erro interno no servidor.';
      res.status(500).json({ error: message });
    }
  );

  return router;
}

import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { probeVideo } from './ffmpegService.ts';
import {
  checkDiskSpaceBytes,
  getChunkedUploadsDir,
  getStagedDir,
  safeUnlink,
  sanitizeId,
  saveStagedSource,
} from './fileManager.ts';
import type {
  ChunkedUploadPublicStatus,
  ChunkedUploadSession,
  StagedVideoSource,
} from '../types.ts';

export const ALLOWED_VIDEO_EXTENSIONS = new Set([
  '.mp4',
  '.mov',
  '.m4v',
  '.webm',
  '.mkv',
  '.avi',
]);

export const DEFAULT_CHUNK_BYTES = 5 * 1024 * 1024; // 5 MB (safely below 32 MB proxy limit)
export const MIN_CHUNK_BYTES = 256 * 1024; // 256 KB
export const MAX_CHUNK_BYTES = 16 * 1024 * 1024; // 16 MB
const MAX_CHUNKED_FILE_BYTES = 10 * 1024 * 1024 * 1024; // 10 GB safety ceiling; real bound is disk space

const activeAssemblies = new Set<string>();

function getUploadSessionDir(uploadId: string): string {
  const safe = sanitizeId(uploadId);
  if (!safe) {
    throw new Error('Identificador de upload inválido.');
  }
  return path.join(getChunkedUploadsDir(), safe);
}

function getSessionFilePath(uploadId: string): string {
  return path.join(getUploadSessionDir(uploadId), 'session.json');
}

function getPartFilePath(uploadId: string, chunkIndex: number): string {
  const padded = String(chunkIndex).padStart(6, '0');
  return path.join(getUploadSessionDir(uploadId), `part_${padded}.bin`);
}

function saveSession(session: ChunkedUploadSession): void {
  const dir = getUploadSessionDir(session.uploadId);
  fs.mkdirSync(dir, { recursive: true });
  session.updatedAt = new Date().toISOString();
  const target = getSessionFilePath(session.uploadId);
  const tmp = `${target}.tmp.${process.pid}.${Math.random().toString(36).slice(2, 6)}`;
  fs.writeFileSync(tmp, JSON.stringify(session, null, 2), 'utf-8');
  fs.renameSync(tmp, target);
}

function loadSession(uploadId: string): ChunkedUploadSession | null {
  const safe = sanitizeId(uploadId);
  if (!safe) return null;
  const filePath = path.join(getChunkedUploadsDir(), safe, 'session.json');
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf-8')) as ChunkedUploadSession;
  } catch {
    return null;
  }
}

export function verifySessionToken(
  session: ChunkedUploadSession,
  providedToken: string | undefined
): boolean {
  if (!providedToken || typeof providedToken !== 'string') return false;
  const a = Buffer.from(session.sessionToken, 'utf-8');
  const b = Buffer.from(providedToken.trim(), 'utf-8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export function getExpectedChunkSize(
  session: ChunkedUploadSession,
  chunkIndex: number
): number {
  if (chunkIndex < 0 || chunkIndex >= session.totalChunks) return 0;
  if (chunkIndex === session.totalChunks - 1) {
    const remainder = session.fileSize % session.chunkSize;
    return remainder === 0 ? session.chunkSize : remainder;
  }
  return session.chunkSize;
}

function scanChunkProgress(session: ChunkedUploadSession): {
  receivedChunks: number[];
  missingChunks: number[];
  bytesReceived: number;
} {
  const receivedChunks: number[] = [];
  const missingChunks: number[] = [];
  let bytesReceived = 0;

  if (session.status === 'ready') {
    for (let i = 0; i < session.totalChunks; i++) {
      receivedChunks.push(i);
    }
    return {
      receivedChunks,
      missingChunks: [],
      bytesReceived: session.fileSize,
    };
  }

  for (let i = 0; i < session.totalChunks; i++) {
    const partPath = getPartFilePath(session.uploadId, i);
    const expected = getExpectedChunkSize(session, i);
    try {
      const stat = fs.statSync(partPath);
      if (stat.isFile() && stat.size === expected) {
        receivedChunks.push(i);
        bytesReceived += stat.size;
      } else {
        missingChunks.push(i);
      }
    } catch {
      missingChunks.push(i);
    }
  }

  return { receivedChunks, missingChunks, bytesReceived };
}

export function toPublicStatus(
  session: ChunkedUploadSession
): ChunkedUploadPublicStatus {
  const scan = scanChunkProgress(session);
  return {
    uploadId: session.uploadId,
    filename: session.filename,
    mimeType: session.mimeType,
    fileSize: session.fileSize,
    chunkSize: session.chunkSize,
    totalChunks: session.totalChunks,
    receivedChunks: scan.receivedChunks,
    missingChunks: scan.missingChunks,
    bytesReceived: scan.bytesReceived,
    status: session.status,
    assemblyProgress: session.assemblyProgress,
    detail: session.detail,
    stagedId: session.stagedId,
    metadata: session.metadata,
    fileSha256: session.assembledFileSha256,
    error: session.error,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
  };
}

export function initChunkedUpload(params: {
  filename: string;
  mimeType: string;
  fileSize: number;
  requestedChunkSize?: number;
  expectedFileSha256?: string;
  fingerprint?: string;
}): { sessionToken: string; status: ChunkedUploadPublicStatus } {
  const safeName = path.basename(String(params.filename || '').trim());
  const ext = path.extname(safeName).toLowerCase();
  const mime = String(params.mimeType || 'video/mp4').trim();
  const mimeOk =
    mime.startsWith('video/') || mime === 'application/octet-stream';

  if (!safeName || (!ALLOWED_VIDEO_EXTENSIONS.has(ext) && !mimeOk)) {
    throw new Error(
      `Formato "${ext || mime}" não compatível. Envie arquivos MP4, MOV, M4V, WebM, MKV ou AVI.`
    );
  }

  const fileSize = Math.round(Number(params.fileSize) || 0);
  if (!Number.isFinite(fileSize) || fileSize < 1024) {
    throw new Error(
      'O arquivo selecionado é muito pequeno (< 1 KB) ou está vazio/corrompido.'
    );
  }
  if (fileSize > MAX_CHUNKED_FILE_BYTES) {
    throw new Error('O tamanho do arquivo excede o limite técnico de 10 GB.');
  }

  // Ensure disk space for chunk staging + final assembled file + working headroom
  const requiredBytes = fileSize * 2 + 200 * 1024 * 1024;
  const space = checkDiskSpaceBytes(requiredBytes);
  if (!space.ok) {
    throw new Error(space.message || 'Espaço em disco insuficiente.');
  }

  const requested = Number(params.requestedChunkSize) || DEFAULT_CHUNK_BYTES;
  const chunkSize = Math.max(
    MIN_CHUNK_BYTES,
    Math.min(MAX_CHUNK_BYTES, Math.round(requested))
  );
  const totalChunks = Math.ceil(fileSize / chunkSize);

  const uploadId = `upl_${Date.now().toString(36)}_${randomUUID().slice(0, 8)}`;
  const sessionToken = randomBytes(32).toString('hex');

  const session: ChunkedUploadSession = {
    uploadId,
    sessionToken,
    filename: safeName,
    mimeType: mime,
    fileSize,
    chunkSize,
    totalChunks,
    expectedFileSha256: params.expectedFileSha256?.trim().toLowerCase() || undefined,
    fingerprint: params.fingerprint?.trim() || undefined,
    status: 'uploading',
    assemblyProgress: 0,
    detail: `Sessão iniciada: ${totalChunks} parte(s) de até ${(chunkSize / (1024 * 1024)).toFixed(1)} MB.`,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  saveSession(session);
  return {
    sessionToken,
    status: toPublicStatus(session),
  };
}

export function getAuthorizedUploadSession(
  uploadId: string,
  token: string | undefined
): { session: ChunkedUploadSession | null; authorized: boolean } {
  const session = loadSession(uploadId);
  if (!session) return { session: null, authorized: false };
  if (!verifySessionToken(session, token)) {
    return { session, authorized: false };
  }
  return { session, authorized: true };
}

export async function receiveUploadChunk(params: {
  session: ChunkedUploadSession;
  chunkIndex: number;
  chunkSha256?: string;
  req: express.Request;
}): Promise<{
  duplicate: boolean;
  chunkIndex: number;
  chunkBytes: number;
  status: ChunkedUploadPublicStatus;
}> {
  const { session, chunkIndex, chunkSha256, req } = params;

  if (!Number.isInteger(chunkIndex) || chunkIndex < 0 || chunkIndex >= session.totalChunks) {
    throw new Error(
      `Índice de parte inválido (${chunkIndex}). Esperado entre 0 e ${session.totalChunks - 1}.`
    );
  }
  if (session.status === 'ready') {
    return {
      duplicate: true,
      chunkIndex,
      chunkBytes: getExpectedChunkSize(session, chunkIndex),
      status: toPublicStatus(session),
    };
  }
  if (session.status === 'assembling' || session.status === 'validating') {
    throw new Error('Este upload já está sendo montado e validado.');
  }

  const expectedSize = getExpectedChunkSize(session, chunkIndex);
  const partPath = getPartFilePath(session.uploadId, chunkIndex);

  // Deduplication check: if this chunk is already cleanly stored with exact expected size, skip rewrite
  if (fs.existsSync(partPath)) {
    const existingStat = fs.statSync(partPath);
    if (existingStat.isFile() && existingStat.size === expectedSize) {
      // Drain incoming body cleanly so socket stays reusable
      req.resume();
      await new Promise<void>((resolve) => {
        if (req.complete) return resolve();
        req.on('end', resolve);
        req.on('close', resolve);
      });
      return {
        duplicate: true,
        chunkIndex,
        chunkBytes: expectedSize,
        status: toPublicStatus(session),
      };
    }
  }

  const tempPartPath = `${partPath}.${randomUUID().slice(0, 6)}.tmp`;
  const writer = fs.createWriteStream(tempPartPath);
  const hasher = createHash('sha256');
  let bytesWritten = 0;

  try {
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const fail = (err: Error) => {
        if (settled) return;
        settled = true;
        writer.destroy();
        reject(err);
      };

      req.on('data', (chunk: Buffer) => {
        bytesWritten += chunk.length;
        if (bytesWritten > expectedSize) {
          fail(
            new Error(
              `A parte ${chunkIndex} excedeu o tamanho esperado (${bytesWritten} > ${expectedSize} bytes).`
            )
          );
          return;
        }
        hasher.update(chunk);
        if (!writer.write(chunk)) {
          req.pause();
          writer.once('drain', () => req.resume());
        }
      });

      req.on('aborted', () => {
        fail(new Error(`Envio da parte ${chunkIndex} interrompido pelo cliente.`));
      });
      req.on('error', (err) => fail(err));
      writer.on('error', (err) => fail(err));

      req.on('end', () => {
        writer.end(() => {
          if (!settled) {
            settled = true;
            resolve();
          }
        });
      });
    });

    if (bytesWritten !== expectedSize) {
      throw new Error(
        `Parte ${chunkIndex} incompleta: recebido ${bytesWritten} bytes, esperado ${expectedSize} bytes.`
      );
    }

    if (chunkSha256) {
      const actualSha = hasher.digest('hex');
      if (actualSha !== chunkSha256.trim().toLowerCase()) {
        throw new Error(
          `Falha de integridade na parte ${chunkIndex}: checksum SHA-256 não confere.`
        );
      }
    }

    fs.renameSync(tempPartPath, partPath);
  } catch (err) {
    safeUnlink(tempPartPath);
    throw err;
  }

  const fresh = loadSession(session.uploadId) || session;
  const publicStatus = toPublicStatus(fresh);
  fresh.detail = `Recebidas ${publicStatus.receivedChunks.length} de ${fresh.totalChunks} partes.`;
  saveSession(fresh);
  return {
    duplicate: false,
    chunkIndex,
    chunkBytes: bytesWritten,
    status: { ...publicStatus, detail: fresh.detail },
  };
}

function validateRealVideoMagicBytes(filePath: string, filename: string): void {
  const fd = fs.openSync(filePath, 'r');
  try {
    const header = Buffer.alloc(16);
    const bytesRead = fs.readSync(fd, header, 0, 16, 0);
    if (bytesRead < 12) {
      throw new Error('Arquivo de vídeo incompleto (cabeçalho menor que 12 bytes).');
    }

    const boxType = header.toString('ascii', 4, 8);
    const isIsoBmff =
      boxType === 'ftyp' ||
      boxType === 'moov' ||
      boxType === 'mdat' ||
      boxType === 'wide' ||
      boxType === 'free' ||
      boxType === 'skip';
    const isEbml =
      header[0] === 0x1a &&
      header[1] === 0x45 &&
      header[2] === 0xdf &&
      header[3] === 0xa3;
    const isAvi =
      header.toString('ascii', 0, 4) === 'RIFF' &&
      header.toString('ascii', 8, 12) === 'AVI ';

    if (!isIsoBmff && !isEbml && !isAvi) {
      const snippet = header.toString('utf8', 0, 12).replace(/[^\x20-\x7e]/g, '.');
      throw new Error(
        `O arquivo "${filename}" não possui assinatura binária válida de vídeo MP4, MOV, WebM, MKV ou AVI (cabeçalho "${snippet}").`
      );
    }
  } finally {
    fs.closeSync(fd);
  }
}

export function triggerChunkedAssembly(session: ChunkedUploadSession): ChunkedUploadPublicStatus {
  if (session.status === 'ready' && session.stagedId) {
    return toPublicStatus(session);
  }

  const scan = scanChunkProgress(session);
  if (scan.missingChunks.length > 0) {
    throw new Error(
      `Faltam ${scan.missingChunks.length} parte(s) antes de finalizar o vídeo (ex: parte ${scan.missingChunks[0]}).`
    );
  }

  if (!activeAssemblies.has(session.uploadId)) {
    session.status = 'assembling';
    session.assemblyProgress = 5;
    session.error = undefined;
    session.detail = 'Reunindo partes do vídeo na ordem correta...';
    saveSession(session);
    void runAssemblyAndValidation(session.uploadId);
  }

  return toPublicStatus(session);
}

async function runAssemblyAndValidation(uploadId: string): Promise<void> {
  if (activeAssemblies.has(uploadId)) return;
  activeAssemblies.add(uploadId);

  const session = loadSession(uploadId);
  if (!session) {
    activeAssemblies.delete(uploadId);
    return;
  }

  const stagedId = `stg_${Date.now().toString(36)}_${randomUUID().slice(0, 8)}`;
  const ext = path.extname(session.filename).toLowerCase() || '.mp4';
  const stagedPath = path.join(getStagedDir(), `${stagedId}${ext}`);
  const tempAssembledPath = `${stagedPath}.assembling`;

  try {
    const hasher = createHash('sha256');
    const outStream = fs.createWriteStream(tempAssembledPath);
    let totalWritten = 0;

    for (let i = 0; i < session.totalChunks; i++) {
      const partPath = getPartFilePath(uploadId, i);
      if (!fs.existsSync(partPath)) {
        throw new Error(`Parte ${i} ausente durante a montagem final.`);
      }

      await new Promise<void>((resolve, reject) => {
        const reader = fs.createReadStream(partPath);
        reader.on('data', (chunk: Buffer | string) => {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          totalWritten += buf.length;
          hasher.update(buf);
          if (!outStream.write(buf)) {
            reader.pause();
            outStream.once('drain', () => reader.resume());
          }
        });
        reader.on('error', reject);
        reader.on('end', resolve);
      });

      const pct = Math.min(82, 5 + Math.round(((i + 1) / session.totalChunks) * 77));
      if (i % 4 === 0 || i === session.totalChunks - 1) {
        session.assemblyProgress = pct;
        session.detail = `Reunindo partes (${i + 1}/${session.totalChunks}) e calculando SHA-256...`;
        saveSession(session);
      }
    }

    await new Promise<void>((resolve, reject) => {
      outStream.on('error', reject);
      outStream.end(() => resolve());
    });

    if (totalWritten !== session.fileSize) {
      throw new Error(
        `Tamanho montado (${totalWritten} bytes) difere do arquivo original (${session.fileSize} bytes).`
      );
    }

    const finalSha256 = hasher.digest('hex');
    if (
      session.expectedFileSha256 &&
      finalSha256 !== session.expectedFileSha256
    ) {
      throw new Error(
        'Verificação de integridade SHA-256 falhou após reunir as partes.'
      );
    }

    fs.renameSync(tempAssembledPath, stagedPath);

    session.status = 'validating';
    session.assemblyProgress = 88;
    session.assembledFileSha256 = finalSha256;
    session.detail = 'Validando assinatura do container e metadados com FFprobe...';
    saveSession(session);

    validateRealVideoMagicBytes(stagedPath, session.filename);
    const meta = await probeVideo(stagedPath, session.filename, session.mimeType);

    const staged: StagedVideoSource = {
      stagedId,
      sourceType: 'upload',
      filePath: stagedPath,
      fileSha256: finalSha256,
      metadata: meta,
      createdAt: new Date().toISOString(),
    };
    saveStagedSource(staged);

    // Clean up all temporary chunk files now that staged file is validated
    cleanupChunkFilesOnly(uploadId);

    session.status = 'ready';
    session.assemblyProgress = 100;
    session.stagedId = stagedId;
    session.metadata = meta;
    session.detail = 'Vídeo montado, íntegro (SHA-256) e validado via FFprobe.';
    saveSession(session);
  } catch (err) {
    safeUnlink(tempAssembledPath);
    safeUnlink(stagedPath);
    session.status = 'error';
    session.error =
      err instanceof Error
        ? err.message
        : 'Erro ao reunir e validar o vídeo enviado por partes.';
    session.detail = session.error;
    saveSession(session);
  } finally {
    activeAssemblies.delete(uploadId);
  }
}

function cleanupChunkFilesOnly(uploadId: string): void {
  const dir = getUploadSessionDir(uploadId);
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir)) {
    if (entry.startsWith('part_')) {
      safeUnlink(path.join(dir, entry));
    }
  }
}

export function deleteChunkedSession(uploadId: string): void {
  const safe = sanitizeId(uploadId);
  if (!safe) return;
  const dir = path.join(getChunkedUploadsDir(), safe);
  if (fs.existsSync(dir)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

export function cleanupExpiredChunkSessions(
  maxAgeMs = 12 * 60 * 60 * 1000
): void {
  const root = getChunkedUploadsDir();
  if (!fs.existsSync(root)) return;
  const now = Date.now();
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(root, entry.name);
    const sessionPath = path.join(dir, 'session.json');
    try {
      const stat = fs.statSync(fs.existsSync(sessionPath) ? sessionPath : dir);
      if (now - stat.mtimeMs > maxAgeMs) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    } catch {
      // ignore
    }
  }
}

import fs from 'node:fs';
import path from 'node:path';
import type { ClipEditorDraft, JobRecord, StagedVideoSource } from '../types.ts';

const DEFAULT_STORAGE_ROOT = path.resolve(process.cwd(), 'storage');

export function getStorageRoot(): string {
  const configured = process.env.STORAGE_DIR?.trim();
  const root = configured ? path.resolve(configured) : DEFAULT_STORAGE_ROOT;
  fs.mkdirSync(root, { recursive: true });
  return root;
}

export function getJobsDir(): string {
  const dir = path.join(getStorageRoot(), 'jobs');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function getTempUploadDir(): string {
  const dir = path.join(getStorageRoot(), 'uploads');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function getStagedDir(): string {
  const dir = path.join(getStorageRoot(), 'staged');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function getChunkedUploadsDir(): string {
  const dir = path.join(getStorageRoot(), 'chunked');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function saveStagedSource(staged: StagedVideoSource): void {
  const dir = getStagedDir();
  const metaPath = path.join(dir, `${sanitizeId(staged.stagedId)}.json`);
  fs.writeFileSync(metaPath, JSON.stringify(staged, null, 2), 'utf-8');
}

export function loadStagedSource(stagedId: string): StagedVideoSource | null {
  const safeId = sanitizeId(stagedId);
  if (!safeId) return null;
  const metaPath = path.join(getStagedDir(), `${safeId}.json`);
  if (!fs.existsSync(metaPath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as StagedVideoSource;
    if (!parsed.filePath || !fs.existsSync(parsed.filePath)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function deleteStagedSource(stagedId: string): void {
  const safeId = sanitizeId(stagedId);
  if (!safeId) return;
  const dir = getStagedDir();
  const metaPath = path.join(dir, `${safeId}.json`);
  if (fs.existsSync(metaPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as StagedVideoSource;
      safeUnlink(parsed.filePath);
    } catch {
      // ignore
    }
    safeUnlink(metaPath);
  }
  safeUnlink(path.join(dir, `${safeId}_cover.jpg`));
  safeUnlink(path.join(dir, `${safeId}_thumb.jpg`));
}

export function cleanupExpiredStagedSources(maxAgeMs = 2 * 60 * 60 * 1000): void {
  const dir = getStagedDir();
  if (!fs.existsSync(dir)) return;
  const now = Date.now();
  for (const entry of fs.readdirSync(dir)) {
    if (!entry.endsWith('.json')) continue;
    const full = path.join(dir, entry);
    try {
      const stat = fs.statSync(full);
      if (now - stat.mtimeMs > maxAgeMs) {
        const id = entry.replace(/\.json$/, '');
        deleteStagedSource(id);
      }
    } catch {
      // ignore
    }
  }
}

export function getJobDir(jobId: string): string {
  const safeId = sanitizeId(jobId);
  const dir = path.join(getJobsDir(), safeId);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function getJobEditsDir(jobId: string): string {
  const dir = path.join(getJobDir(jobId), 'edits');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function getJobAudioDir(jobId: string): string {
  const dir = path.join(getJobDir(jobId), 'audio');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function saveClipDraftFile(
  jobId: string,
  clipId: string,
  draft: ClipEditorDraft
): void {
  const editsDir = getJobEditsDir(jobId);
  const safeClipId = sanitizeId(clipId);
  const target = path.join(editsDir, `${safeClipId}.json`);
  const temp = `${target}.tmp.${process.pid}`;
  fs.writeFileSync(temp, JSON.stringify(draft, null, 2), 'utf-8');
  fs.renameSync(temp, target);
}

export function loadClipDraftFile(
  jobId: string,
  clipId: string
): ClipEditorDraft | null {
  const safeClipId = sanitizeId(clipId);
  if (!safeClipId) return null;
  const target = path.join(getJobDir(jobId), 'edits', `${safeClipId}.json`);
  if (!fs.existsSync(target)) return null;
  try {
    return JSON.parse(fs.readFileSync(target, 'utf-8')) as ClipEditorDraft;
  } catch {
    return null;
  }
}

export function deleteClipDraftFile(jobId: string, clipId: string): void {
  const safeClipId = sanitizeId(clipId);
  if (!safeClipId) return;
  safeUnlink(path.join(getJobDir(jobId), 'edits', `${safeClipId}.json`));
}

export function getJobJsonPath(jobId: string): string {
  return path.join(getJobDir(jobId), 'job.json');
}

export function getClipFilePath(jobId: string, outputFilename: string): string {
  const safeFilename = path.basename(outputFilename);
  return path.join(getJobDir(jobId), safeFilename);
}

export function sanitizeId(value: string): string {
  return value.replace(/[^a-zA-Z0-9_-]/g, '');
}

export function sanitizeFilename(name: string): string {
  const normalized = name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 80);
  return normalized || 'corte_opuscraft';
}

export function saveJobRecord(job: JobRecord): void {
  const targetPath = getJobJsonPath(job.id);
  const tempPath = `${targetPath}.tmp.${process.pid}.${Math.random().toString(36).slice(2, 6)}`;
  job.updatedAt = new Date().toISOString();
  fs.writeFileSync(tempPath, JSON.stringify(job, null, 2), 'utf-8');
  fs.renameSync(tempPath, targetPath);
}

export function loadJobRecord(jobId: string): JobRecord | null {
  const safeId = sanitizeId(jobId);
  if (!safeId) return null;
  const jsonPath = path.join(getJobsDir(), safeId, 'job.json');
  if (!fs.existsSync(jsonPath)) return null;
  try {
    const raw = fs.readFileSync(jsonPath, 'utf-8');
    return JSON.parse(raw) as JobRecord;
  } catch {
    return null;
  }
}

export function listAllJobs(): JobRecord[] {
  const jobsDir = getJobsDir();
  if (!fs.existsSync(jobsDir)) return [];
  const entries = fs.readdirSync(jobsDir, { withFileTypes: true });
  const jobs: JobRecord[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const job = loadJobRecord(entry.name);
    if (job) jobs.push(job);
  }
  return jobs.sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
  );
}

export function deleteJobStorage(jobId: string): boolean {
  const safeId = sanitizeId(jobId);
  if (!safeId) return false;
  const dir = path.join(getJobsDir(), safeId);
  if (!fs.existsSync(dir)) return false;
  fs.rmSync(dir, { recursive: true, force: true });
  return true;
}

export function checkDiskSpaceBytes(minRequiredBytes = 150 * 1024 * 1024): {
  ok: boolean;
  availableBytes: number;
  message?: string;
} {
  try {
    const root = getStorageRoot();
    const stats = fs.statfsSync(root);
    const availableBytes = Number(stats.bavail) * Number(stats.bsize);
    if (availableBytes < minRequiredBytes) {
      const availMb = Math.round(availableBytes / (1024 * 1024));
      const reqMb = Math.round(minRequiredBytes / (1024 * 1024));
      return {
        ok: false,
        availableBytes,
        message: `Espaço em disco insuficiente (${availMb} MB disponíveis, mínimo recomendado de ${reqMb} MB). Libere espaço antes de processar ou exportar.`,
      };
    }
    return { ok: true, availableBytes };
  } catch {
    return { ok: true, availableBytes: Number.MAX_SAFE_INTEGER };
  }
}

export function safeUnlink(filePath: string | undefined): void {
  if (!filePath) return;
  try {
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  } catch {
    // ignore cleanup error
  }
}

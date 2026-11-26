import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AspectRatioOption,
  BgmPresetId,
  ClipAudioSettings,
  ClipFraming,
  ClipValidationReport,
  SubtitleAlignment,
  SubtitleSegment,
  SubtitleStyle,
  TextOverlayItem,
  TimelineVideoSegment,
  VideoMetadata,
} from '../types.ts';

interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
}

function runProcess(
  cmd: string,
  args: string[],
  options?: { cwd?: string; timeoutMs?: number }
): Promise<ExecResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      cwd: options?.cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    let settled = false;

    const timer =
      options?.timeoutMs && options.timeoutMs > 0
        ? setTimeout(() => {
            if (!settled) {
              settled = true;
              child.kill('SIGKILL');
              reject(
                new Error(
                  `Processo ${cmd} excedeu o tempo limite (${options.timeoutMs}ms).`
                )
              );
            }
          }, options.timeoutMs)
        : null;

    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf-8');
    });

    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf-8');
    });

    child.on('error', (err) => {
      if (timer) clearTimeout(timer);
      if (!settled) {
        settled = true;
        reject(err);
      }
    });

    child.on('close', (code) => {
      if (timer) clearTimeout(timer);
      if (!settled) {
        settled = true;
        resolve({ code: code ?? -1, stdout, stderr });
      }
    });
  });
}

function parseFps(rateStr: string | undefined): number {
  if (!rateStr) return 30;
  if (rateStr.includes('/')) {
    const [numStr, denStr] = rateStr.split('/');
    const num = Number(numStr);
    const den = Number(denStr);
    if (Number.isFinite(num) && Number.isFinite(den) && den > 0) {
      return Math.round((num / den) * 100) / 100;
    }
  }
  const parsed = Number(rateStr);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 30;
}

function parseDurationTag(raw: string | undefined): number {
  if (!raw) return 0;
  const trimmed = raw.trim();
  // Format: HH:MM:SS.mmmmmm
  const match = trimmed.match(/^(\d+):(\d{1,2}):(\d{1,2}(?:\.\d+)?)$/);
  if (match) {
    const h = Number(match[1]);
    const m = Number(match[2]);
    const s = Number(match[3]);
    return h * 3600 + m * 60 + s;
  }
  const num = Number(trimmed);
  return Number.isFinite(num) ? num : 0;
}

function computeAspectRatioLabel(width: number, height: number): string {
  if (!width || !height) return 'Desconhecida';
  const ratio = width / height;
  if (Math.abs(ratio - 16 / 9) < 0.08) return '16:9 (Horizontal)';
  if (Math.abs(ratio - 9 / 16) < 0.08) return '9:16 (Vertical)';
  if (Math.abs(ratio - 1) < 0.06) return '1:1 (Quadrado)';
  if (Math.abs(ratio - 4 / 3) < 0.08) return '4:3';
  if (Math.abs(ratio - 4 / 5) < 0.06) return '4:5';
  const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));
  const d = gcd(width, height);
  return `${Math.round(width / d)}:${Math.round(height / d)}`;
}

export async function probeVideo(
  filePath: string,
  originalName: string,
  mimeType: string
): Promise<VideoMetadata> {
  if (!fs.existsSync(filePath)) {
    throw new Error('Arquivo de vídeo não encontrado no servidor após o envio.');
  }

  const stat = fs.statSync(filePath);
  if (stat.size < 1024) {
    throw new Error(
      `Não foi possível validar o tamanho do arquivo: o vídeo recebido possui apenas ${stat.size} bytes e está vazio ou incompleto.`
    );
  }

  const res = await runProcess(
    'ffprobe',
    ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', filePath],
    { timeoutMs: 30000 }
  );

  if (res.code !== 0) {
    const msg = res.stderr.trim() || 'Falha ao ler metadados do vídeo.';
    if (msg.includes('moov atom not found')) {
      throw new Error(
        'O arquivo MP4 está corrompido ou incompleto (moov atom not found). Não foi possível ler duração, resolução e codecs.'
      );
    }
    throw new Error(
      `Falha ao validar metadados do vídeo com FFprobe: ${msg}`
    );
  }

  let parsed: {
    format?: {
      duration?: string;
      bit_rate?: string;
      format_name?: string;
      tags?: Record<string, string>;
    };
    streams?: Array<{
      codec_type?: string;
      codec_name?: string;
      width?: number;
      height?: number;
      r_frame_rate?: string;
      avg_frame_rate?: string;
      duration?: string;
      tags?: Record<string, string>;
      side_data_list?: Array<{ rotation?: number }>;
    }>;
  };

  try {
    parsed = JSON.parse(res.stdout);
  } catch {
    throw new Error(
      'O FFprobe retornou metadados inválidos que não puderam ser interpretados.'
    );
  }

  const streams = parsed.streams ?? [];
  const videoStream = streams.find((s) => s.codec_type === 'video');
  const audioStream = streams.find((s) => s.codec_type === 'audio');

  const missing: string[] = [];
  if (!videoStream) {
    missing.push('faixa de vídeo');
  }
  if (!videoStream?.width || !videoStream?.height) {
    missing.push('resolução (largura/altura)');
  }
  if (!videoStream?.codec_name) {
    missing.push('codec de vídeo');
  }

  // Try multiple duration sources (format, stream, MKV/WebM tags, fallback decode time)
  let durationSec = Number(
    parsed.format?.duration ?? videoStream?.duration ?? 0
  );
  if (!Number.isFinite(durationSec) || durationSec <= 0) {
    durationSec = parseDurationTag(
      videoStream?.tags?.DURATION ||
        videoStream?.tags?.duration ||
        parsed.format?.tags?.DURATION ||
        parsed.format?.tags?.duration
    );
  }

  if (!Number.isFinite(durationSec) || durationSec <= 0) {
    // Fallback: inspect last packet timestamp quickly with ffmpeg null muxer
    const fallback = await runProcess(
      'ffmpeg',
      ['-i', filePath, '-f', 'null', '-'],
      { timeoutMs: 30000 }
    );
    const matches = [...fallback.stderr.matchAll(/time=(\d+):(\d+):(\d+(?:\.\d+)?)/g)];
    if (matches.length > 0) {
      const last = matches[matches.length - 1];
      durationSec =
        Number(last[1]) * 3600 + Number(last[2]) * 60 + Number(last[3]);
    }
  }

  if (!Number.isFinite(durationSec) || durationSec <= 0) {
    missing.push('duração do vídeo');
  }

  if (missing.length > 0) {
    throw new Error(
      `Não foi possível validar o vídeo porque as seguintes informações não puderam ser obtidas: ${missing.join(', ')}. Verifique se o arquivo não está corrompido.`
    );
  }

  const rawRotate = Number(
    videoStream?.tags?.rotate ??
      videoStream?.side_data_list?.find((s) => typeof s.rotation === 'number')
        ?.rotation ??
      0
  );
  const rotation = ((Math.round(rawRotate) % 360) + 360) % 360;
  const swapDims = rotation === 90 || rotation === 270;
  const displayWidth = swapDims ? videoStream!.height! : videoStream!.width!;
  const displayHeight = swapDims ? videoStream!.width! : videoStream!.height!;

  return {
    filename: path.basename(filePath),
    originalName,
    mimeType: mimeType || 'video/mp4',
    sizeBytes: stat.size,
    durationSec: Math.round(durationSec * 100) / 100,
    width: displayWidth,
    height: displayHeight,
    aspectRatioLabel: computeAspectRatioLabel(displayWidth, displayHeight),
    rotation,
    fps: parseFps(videoStream!.avg_frame_rate || videoStream!.r_frame_rate),
    videoCodec: videoStream!.codec_name || 'desconhecido',
    audioCodec: audioStream?.codec_name ?? null,
    hasAudio: Boolean(audioStream),
    bitrate: Number(parsed.format?.bit_rate ?? 0) || 0,
  };
}

export interface Mp4BoxScanResult {
  hasFtyp: boolean;
  hasMoov: boolean;
  hasMdat: boolean;
  moovBeforeMdat: boolean;
  mdatSize: number;
  boxes: string[];
}

export function inspectMp4Boxes(filePath: string): Mp4BoxScanResult {
  const result: Mp4BoxScanResult = {
    hasFtyp: false,
    hasMoov: false,
    hasMdat: false,
    moovBeforeMdat: false,
    mdatSize: 0,
    boxes: [],
  };
  let fd: number | null = null;
  try {
    fd = fs.openSync(filePath, 'r');
    const fileSize = fs.fstatSync(fd).size;
    let offset = 0;
    let moovOffset = -1;
    let mdatOffset = -1;
    const header = Buffer.alloc(16);

    while (offset + 8 <= fileSize && result.boxes.length < 64) {
      const bytesRead = fs.readSync(fd, header, 0, Math.min(16, fileSize - offset), offset);
      if (bytesRead < 8) break;
      let boxSize = header.readUInt32BE(0);
      const boxType = header.toString('ascii', 4, 8);
      if (boxSize === 1 && bytesRead >= 16) {
        boxSize = Number(header.readBigUInt64BE(8));
      } else if (boxSize === 0) {
        boxSize = fileSize - offset;
      }
      if (!Number.isFinite(boxSize) || boxSize < 8) break;

      result.boxes.push(boxType);
      if (boxType === 'ftyp' && offset === 0) result.hasFtyp = true;
      if (boxType === 'moov' && moovOffset === -1) {
        result.hasMoov = true;
        moovOffset = offset;
      }
      if (boxType === 'mdat') {
        result.hasMdat = true;
        if (mdatOffset === -1) mdatOffset = offset;
        result.mdatSize += Math.max(0, boxSize - 8);
      }

      offset += boxSize;
    }

    result.moovBeforeMdat =
      result.hasMoov && result.hasMdat && moovOffset >= 0 && moovOffset < mdatOffset;
    return result;
  } catch {
    return result;
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore
      }
    }
  }
}

export async function validateMp4Integrity(
  filePath: string
): Promise<ClipValidationReport> {
  const checkedAt = new Date().toISOString();
  if (!fs.existsSync(filePath)) {
    return {
      valid: false,
      exists: false,
      sizeBytes: 0,
      durationSec: 0,
      width: 0,
      height: 0,
      videoCodec: '',
      audioCodec: null,
      moovValid: false,
      checkedAt,
      error: 'Arquivo MP4 não encontrado no disco.',
    };
  }

  const stat = fs.statSync(filePath);
  if (stat.size < 2048) {
    return {
      valid: false,
      exists: true,
      sizeBytes: stat.size,
      durationSec: 0,
      width: 0,
      height: 0,
      videoCodec: '',
      audioCodec: null,
      moovValid: false,
      checkedAt,
      error: `Arquivo MP4 inválido (${stat.size} bytes).`,
    };
  }

  const boxScan = inspectMp4Boxes(filePath);
  if (!boxScan.hasFtyp || !boxScan.hasMoov || !boxScan.hasMdat || boxScan.mdatSize < 512) {
    return {
      valid: false,
      exists: true,
      sizeBytes: stat.size,
      durationSec: 0,
      width: 0,
      height: 0,
      videoCodec: '',
      audioCodec: null,
      moovValid: boxScan.moovBeforeMdat,
      checkedAt,
      error: `Estrutura MP4 incompleta ou corrompida (caixas detectadas: ${boxScan.boxes.join(', ') || 'nenhuma'}).`,
    };
  }

  const probe = await runProcess(
    'ffprobe',
    ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', filePath],
    { timeoutMs: 25000 }
  );

  if (probe.code !== 0) {
    return {
      valid: false,
      exists: true,
      sizeBytes: stat.size,
      durationSec: 0,
      width: 0,
      height: 0,
      videoCodec: '',
      audioCodec: null,
      moovValid: boxScan.moovBeforeMdat && !probe.stderr.includes('moov atom not found'),
      checkedAt,
      error: `Falha na validação FFprobe: ${probe.stderr.trim() || 'erro desconhecido'}`,
    };
  }

  try {
    const parsed = JSON.parse(probe.stdout) as {
      format?: { duration?: string; format_name?: string };
      streams?: Array<{
        codec_type?: string;
        codec_name?: string;
        pix_fmt?: string;
        width?: number;
        height?: number;
      }>;
    };

    const formatName = parsed.format?.format_name || '';
    const durationSec = Number(parsed.format?.duration ?? 0);
    const streams = parsed.streams ?? [];
    const videoStream = streams.find((s) => s.codec_type === 'video');
    const audioStream = streams.find((s) => s.codec_type === 'audio');

    if (!formatName.includes('mp4')) {
      return {
        valid: false,
        exists: true,
        sizeBytes: stat.size,
        durationSec,
        width: videoStream?.width ?? 0,
        height: videoStream?.height ?? 0,
        videoCodec: videoStream?.codec_name ?? '',
        audioCodec: audioStream?.codec_name ?? null,
        moovValid: boxScan.moovBeforeMdat,
        checkedAt,
        error: `Container inválido (${formatName}). Esperado MP4.`,
      };
    }

    if (!videoStream || !videoStream.width || !videoStream.height || durationSec <= 0.4) {
      return {
        valid: false,
        exists: true,
        sizeBytes: stat.size,
        durationSec,
        width: videoStream?.width ?? 0,
        height: videoStream?.height ?? 0,
        videoCodec: videoStream?.codec_name ?? '',
        audioCodec: audioStream?.codec_name ?? null,
        moovValid: boxScan.moovBeforeMdat,
        checkedAt,
        error: 'Arquivo MP4 sem faixa de vídeo válida ou com duração inválida.',
      };
    }

    if (videoStream.codec_name !== 'h264' || videoStream.pix_fmt !== 'yuv420p') {
      return {
        valid: false,
        exists: true,
        sizeBytes: stat.size,
        durationSec,
        width: videoStream.width,
        height: videoStream.height,
        videoCodec: videoStream.codec_name ?? '',
        audioCodec: audioStream?.codec_name ?? null,
        moovValid: boxScan.moovBeforeMdat,
        checkedAt,
        error: `Perfil de vídeo incompatível (${videoStream.codec_name}/${videoStream.pix_fmt}). Esperado H.264 yuv420p.`,
      };
    }

    if (audioStream && audioStream.codec_name !== 'aac') {
      return {
        valid: false,
        exists: true,
        sizeBytes: stat.size,
        durationSec,
        width: videoStream.width,
        height: videoStream.height,
        videoCodec: videoStream.codec_name ?? 'h264',
        audioCodec: audioStream.codec_name ?? null,
        moovValid: boxScan.moovBeforeMdat,
        checkedAt,
        error: `Codec de áudio incompatível (${audioStream.codec_name}). Esperado AAC.`,
      };
    }

    if (!boxScan.moovBeforeMdat) {
      return {
        valid: false,
        exists: true,
        sizeBytes: stat.size,
        durationSec,
        width: videoStream.width,
        height: videoStream.height,
        videoCodec: videoStream.codec_name ?? 'h264',
        audioCodec: audioStream?.codec_name ?? null,
        moovValid: false,
        checkedAt,
        error: 'O átomo moov não está posicionado no início do arquivo MP4 (faststart ausente).',
      };
    }

    // Full decode verification to ensure no corrupt frames or truncated audio/video packets
    const decodeCheck = await runProcess(
      'ffmpeg',
      ['-v', 'error', '-i', filePath, '-f', 'null', '-'],
      { timeoutMs: 60000 }
    );

    if (decodeCheck.code !== 0 || decodeCheck.stderr.trim().length > 0) {
      const errText = decodeCheck.stderr.trim();
      return {
        valid: false,
        exists: true,
        sizeBytes: stat.size,
        durationSec,
        width: videoStream.width,
        height: videoStream.height,
        videoCodec: videoStream.codec_name ?? 'h264',
        audioCodec: audioStream?.codec_name ?? null,
        moovValid: !errText.includes('moov atom not found'),
        checkedAt,
        error: `Erro ao decodificar fluxos do MP4: ${errText || `código ${decodeCheck.code}`}`,
      };
    }

    const srtCandidate = path.join(
      path.dirname(filePath),
      `${path.basename(filePath, '.mp4')}.srt`
    );

    return {
      valid: true,
      exists: true,
      sizeBytes: stat.size,
      durationSec: Math.round(durationSec * 100) / 100,
      width: videoStream.width,
      height: videoStream.height,
      videoCodec: videoStream.codec_name ?? 'h264',
      audioCodec: audioStream?.codec_name ?? null,
      moovValid: true,
      srtAvailable: fs.existsSync(srtCandidate),
      checkedAt,
    };
  } catch (err) {
    return {
      valid: false,
      exists: true,
      sizeBytes: stat.size,
      durationSec: 0,
      width: 0,
      height: 0,
      videoCodec: '',
      audioCodec: null,
      moovValid: false,
      checkedAt,
      error: err instanceof Error ? err.message : 'Erro ao validar arquivo MP4.',
    };
  }
}

export async function extractAudioMp3(
  videoPath: string,
  outputMp3Path: string
): Promise<boolean> {
  const res = await runProcess(
    'ffmpeg',
    [
      '-y',
      '-i',
      videoPath,
      '-vn',
      '-ac',
      '1',
      '-ar',
      '16000',
      '-b:a',
      '32k',
      outputMp3Path,
    ],
    { timeoutMs: 300000 }
  );

  if (res.code !== 0 || !fs.existsSync(outputMp3Path)) {
    return false;
  }
  const stat = fs.statSync(outputMp3Path);
  return stat.size > 256;
}

export async function extractAudioSegmentMp3(
  audioPath: string,
  startSec: number,
  durationSec: number,
  outputPath: string
): Promise<boolean> {
  const res = await runProcess(
    'ffmpeg',
    [
      '-y',
      '-ss',
      startSec.toFixed(2),
      '-t',
      durationSec.toFixed(2),
      '-i',
      audioPath,
      '-c',
      'copy',
      outputPath,
    ],
    { timeoutMs: 60000 }
  );
  return res.code === 0 && fs.existsSync(outputPath) && fs.statSync(outputPath).size > 256;
}

export async function extractSampleFramesJpeg(
  videoPath: string,
  timestamps: number[],
  outDir: string
): Promise<string[]> {
  const results: string[] = [];
  for (let i = 0; i < timestamps.length; i++) {
    const outPath = path.join(outDir, `frame_${i}.jpg`);
    const res = await runProcess(
      'ffmpeg',
      [
        '-y',
        '-ss',
        Math.max(0, timestamps[i]).toFixed(2),
        '-i',
        videoPath,
        '-vframes',
        '1',
        '-vf',
        'scale=640:-2',
        '-q:v',
        '6',
        outPath,
      ],
      { timeoutMs: 15000 }
    );
    if (res.code === 0 && fs.existsSync(outPath)) {
      results.push(outPath);
    }
  }
  return results;
}

export async function probeImageDimensions(
  imagePath: string
): Promise<{ width: number; height: number }> {
  const res = await runProcess(
    'ffprobe',
    [
      '-v',
      'error',
      '-select_streams',
      'v:0',
      '-show_entries',
      'stream=width,height',
      '-of',
      'json',
      imagePath,
    ],
    { timeoutMs: 10000 }
  );
  if (res.code !== 0) {
    return { width: 1280, height: 720 };
  }
  try {
    const parsed = JSON.parse(res.stdout) as {
      streams?: Array<{ width?: number; height?: number }>;
    };
    const st = parsed.streams?.[0];
    if (st?.width && st?.height) {
      return { width: st.width, height: st.height };
    }
  } catch {
    // fallback
  }
  return { width: 1280, height: 720 };
}

export async function extractCoverImageJpeg(
  videoPath: string,
  timestampSec: number,
  outputPath: string
): Promise<boolean> {
  const safeTs = Math.max(0, Number(timestampSec) || 0);
  const res = await runProcess(
    'ffmpeg',
    [
      '-y',
      '-ss',
      safeTs.toFixed(2),
      '-i',
      videoPath,
      '-vframes',
      '1',
      '-q:v',
      '2',
      outputPath,
    ],
    { timeoutMs: 20000 }
  );
  if (res.code !== 0 || !fs.existsSync(outputPath)) {
    return false;
  }
  const stat = fs.statSync(outputPath);
  return stat.size >= 1024;
}

export async function normalizeCoverImageJpeg(
  inputImagePath: string,
  outputPath: string
): Promise<{ width: number; height: number }> {
  const res = await runProcess(
    'ffmpeg',
    [
      '-y',
      '-i',
      inputImagePath,
      '-vframes',
      '1',
      '-vf',
      "scale='min(2160,iw)':-2",
      '-q:v',
      '2',
      outputPath,
    ],
    { timeoutMs: 20000 }
  );
  if (res.code !== 0 || !fs.existsSync(outputPath) || fs.statSync(outputPath).size < 1024) {
    throw new Error('Não foi possível processar a imagem de capa enviada.');
  }
  return probeImageDimensions(outputPath);
}

export async function selectAndExtractCoverImage(params: {
  videoPath: string;
  startTime: number;
  endTime: number;
  outputPath: string;
  workDir: string;
}): Promise<{ timestampSec: number; width: number; height: number }> {
  const { videoPath, startTime, endTime, outputPath, workDir } = params;
  const span = Math.max(0.5, endTime - startTime);
  const candidatesTs =
    span >= 2.0
      ? [startTime + span * 0.25, startTime + span * 0.5, startTime + span * 0.75]
      : [startTime + span * 0.5];

  let bestPath: string | null = null;
  let bestScore = -1;
  let bestTs = candidatesTs[0];
  const tempFiles: string[] = [];

  try {
    for (let i = 0; i < candidatesTs.length; i++) {
      const ts = Math.max(0, Math.round(candidatesTs[i] * 100) / 100);
      const candPath = path.join(
        workDir,
        `.cover_cand_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 6)}.jpg`
      );
      tempFiles.push(candPath);
      const ok = await extractCoverImageJpeg(videoPath, ts, candPath);
      if (!ok) continue;
      const size = fs.statSync(candPath).size;
      // Richer non-black frames carry higher JPEG entropy/size; prefer midpoint subtly on ties
      const midBonus = i === 1 ? 1.04 : 1.0;
      const score = size * midBonus;
      if (score > bestScore) {
        bestScore = score;
        bestPath = candPath;
        bestTs = ts;
      }
    }

    if (!bestPath) {
      const fallbackTs = Math.max(0, Math.min(startTime, 0.5));
      const ok = await extractCoverImageJpeg(videoPath, fallbackTs, outputPath);
      if (!ok) {
        throw new Error('Não foi possível extrair a imagem de capa estática do vídeo.');
      }
      const dims = await probeImageDimensions(outputPath);
      return { timestampSec: fallbackTs, ...dims };
    }

    fs.renameSync(bestPath, outputPath);
    const dims = await probeImageDimensions(outputPath);
    return { timestampSec: bestTs, ...dims };
  } finally {
    for (const f of tempFiles) {
      if (f !== bestPath && fs.existsSync(f)) {
        try {
          fs.unlinkSync(f);
        } catch {
          // ignore
        }
      }
    }
  }
}

function hexToAssBgr(hex: string, alpha = '00'): string {
  const clean = hex.replace('#', '').trim();
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((c) => c + c)
          .join('')
      : clean.padEnd(6, 'F').slice(0, 6);
  const r = full.slice(0, 2).toUpperCase();
  const g = full.slice(2, 4).toUpperCase();
  const b = full.slice(4, 6).toUpperCase();
  return `&H${alpha}${b}${g}${r}`;
}

function formatAssTime(sec: number): string {
  const clamped = Math.max(0, sec);
  const hours = Math.floor(clamped / 3600);
  const minutes = Math.floor((clamped % 3600) / 60);
  const seconds = Math.floor(clamped % 60);
  const centis = Math.min(99, Math.floor((clamped - Math.floor(clamped)) * 100));
  return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.${String(centis).padStart(2, '0')}`;
}

function escapeAssText(text: string): string {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/\{/g, '(')
    .replace(/\}/g, ')')
    .replace(/\r?\n/g, '\\N');
}

export function rechunkSubtitleSegments(
  segments: SubtitleSegment[],
  maxWordsPerBlock = 5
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

function formatSrtTime(sec: number): string {
  const clamped = Math.max(0, sec);
  const hours = Math.floor(clamped / 3600);
  const minutes = Math.floor((clamped % 3600) / 60);
  const seconds = Math.floor(clamped % 60);
  const millis = Math.min(999, Math.round((clamped - Math.floor(clamped)) * 1000));
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')},${String(millis).padStart(3, '0')}`;
}

export function generateSrtSubtitles(
  segments: SubtitleSegment[],
  style: SubtitleStyle,
  outputSrtPath?: string
): string {
  const blocks = rechunkSubtitleSegments(segments, style.maxWordsPerBlock || 5);
  const entries = blocks
    .filter((seg) => seg.text.trim().length > 0 && seg.end > seg.start)
    .map((seg, idx) => {
      const text = style.uppercase ? seg.text.toUpperCase() : seg.text;
      return `${idx + 1}\n${formatSrtTime(seg.start)} --> ${formatSrtTime(seg.end)}\n${text}\n`;
    });

  const srtContent = entries.join('\n');
  if (outputSrtPath) {
    fs.writeFileSync(outputSrtPath, srtContent, 'utf-8');
  }
  return srtContent;
}

function highlightKeywordsInAss(
  text: string,
  keywords: string[],
  primaryColorAss: string,
  highlightColorAss: string,
  baseBoldFlag: number
): string {
  const safe = escapeAssText(text);
  if (!keywords || keywords.length === 0) return safe;

  const cleanKeywords = keywords
    .map((k) => k.trim())
    .filter((k) => k.length >= 2)
    .sort((a, b) => b.length - a.length);

  if (cleanKeywords.length === 0) return safe;

  const escapedRegexParts = cleanKeywords.map((k) =>
    k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  );
  const regex = new RegExp(`(${escapedRegexParts.join('|')})`, 'gi');

  const primaryInline = primaryColorAss.replace(/^&H[0-9A-F]{2}/i, '&H') + '&';
  const highlightInline = highlightColorAss.replace(/^&H[0-9A-F]{2}/i, '&H') + '&';
  const resetBold = baseBoldFlag === -1 ? 1 : 0;

  return safe.replace(
    regex,
    `{\\c${highlightInline}\\b1}$1{\\c${primaryInline}\\b${resetBold}}`
  );
}

function buildKaraokeAssText(text: string, durationSec: number): string {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return '';
  const totalCs = Math.max(15, Math.round(durationSec * 100));
  const totalChars = Math.max(
    1,
    words.reduce((acc, w) => acc + w.length, 0)
  );
  let remaining = totalCs;
  return words
    .map((word, idx) => {
      const cs =
        idx === words.length - 1
          ? Math.max(5, remaining)
          : Math.max(5, Math.round((word.length / totalChars) * totalCs));
      remaining = Math.max(5, remaining - cs);
      return `{\\kf${cs}}${escapeAssText(word)}`;
    })
    .join(' ');
}

function buildAnimationTag(animation: SubtitleStyle['animation']): string {
  switch (animation) {
    case 'fade':
      return '{\\fad(120,90)}';
    case 'pop':
      return '{\\fscx86\\fscy86\\t(0,110,\\fscx106\\fscy106)\\t(110,190,\\fscx100\\fscy100)}';
    case 'slide-up':
      return '{\\fad(100,80)\\fscx95\\fscy95\\t(0,130,\\fscx100\\fscy100)}';
    case 'none':
    default:
      return '';
  }
}

function computeAssAlignment(
  position: SubtitleStyle['position'],
  alignment?: SubtitleAlignment
): number {
  const col = alignment === 'left' ? 0 : alignment === 'right' ? 2 : 1;
  if (position === 'top') return 7 + col;
  if (position === 'middle') return 4 + col;
  return 1 + col;
}

export function generateAssSubtitles(
  segments: SubtitleSegment[],
  style: SubtitleStyle,
  targetW: number,
  targetH: number,
  outputAssPath: string,
  options?: { fullFrameHeight?: number; isTopZone?: boolean }
): { dialogueCount: number } {
  // Normalize typography scale relative to 1080px short edge so 9:16, 1:1, and 16:9 stay crisp and legible on mobile without overflowing safe margins
  const widthScale = targetW / 1080;
  const baseScale = Math.min(targetW, options?.fullFrameHeight || targetH) / 1080;
  const scaledFontSize = Math.max(
    32,
    Math.round(style.fontSize * 2.15 * baseScale)
  );

  const primaryAss = hexToAssBgr(style.primaryColor || '#FFFFFF', '00');
  const highlightAss = hexToAssBgr(style.highlightColor || '#FACC15', '00');
  const outlineHex = style.outlineColor || '#000000';
  const backAss =
    style.preset === 'box'
      ? hexToAssBgr(style.backgroundColor || '#090A0F', '20')
      : hexToAssBgr(outlineHex, '70');
  const outlineAss =
    style.preset === 'box'
      ? hexToAssBgr(style.backgroundColor || '#090A0F', '20')
      : hexToAssBgr(outlineHex, '00');

  const bold =
    style.preset === 'viral' || style.preset === 'box' || style.preset === 'clean'
      ? -1
      : 0;
  const borderStyle = style.preset === 'box' ? 3 : 1;
  const rawOutline =
    typeof style.outlineWidth === 'number'
      ? Math.max(0, Math.min(8, style.outlineWidth))
      : style.preset === 'viral'
      ? 4
      : 2;
  const outline =
    style.preset === 'box'
      ? Math.round(11 * widthScale)
      : Math.round(rawOutline * widthScale * 1.35);
  const shadow =
    typeof style.shadowDepth === 'number'
      ? Math.max(0, Math.min(6, Math.round(style.shadowDepth * widthScale * 1.2)))
      : style.preset === 'clean'
      ? 2
      : 1;

  const alignment = computeAssAlignment(style.position, style.alignment);
  const marginV =
    style.position === 'middle'
      ? 0
      : options?.isTopZone
      ? Math.round(targetH * (style.position === 'bottom' ? 0.085 : 0.08))
      : Math.round(targetH * (style.position === 'bottom' ? 0.14 : 0.1));
  const marginLR = Math.round(targetW * 0.08);

  const header = `[Script Info]
ScriptType: v4.00+
PlayResX: ${targetW}
PlayResY: ${targetH}
WrapStyle: 0
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,${style.fontFamily},${scaledFontSize},${primaryAss},${highlightAss},${outlineAss},${backAss},${bold},0,0,0,100,100,0,0,${borderStyle},${outline},${shadow},${alignment},${marginLR},${marginLR},${marginV},1
Style: Karaoke,${style.fontFamily},${scaledFontSize},${highlightAss},${primaryAss},${outlineAss},${backAss},${bold},0,0,0,100,100,0,0,${borderStyle},${outline},${shadow},${alignment},${marginLR},${marginLR},${marginV},1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;

  const blocks = rechunkSubtitleSegments(segments, style.maxWordsPerBlock || 5);
  const animTag = buildAnimationTag(style.animation || 'pop');
  const highlightMode = style.highlightMode || 'keyword';

  const lines = blocks
    .filter((seg) => seg.text.trim().length > 0 && seg.end > seg.start)
    .map((seg) => {
      const start = formatAssTime(seg.start);
      const end = formatAssTime(seg.end);
      const rawText = style.uppercase ? seg.text.toUpperCase() : seg.text;

      if (highlightMode === 'active-word') {
        const karaokeText = buildKaraokeAssText(rawText, seg.end - seg.start);
        return `Dialogue: 0,${start},${end},Karaoke,,0,0,0,,${animTag}${karaokeText}`;
      }

      if (highlightMode === 'none') {
        return `Dialogue: 0,${start},${end},Default,,0,0,0,,${animTag}${escapeAssText(rawText)}`;
      }

      const styledText = highlightKeywordsInAss(
        rawText,
        seg.keywords || [],
        primaryAss,
        highlightAss,
        bold
      );
      return `Dialogue: 0,${start},${end},Default,,0,0,0,,${animTag}${styledText}`;
    });

  fs.writeFileSync(outputAssPath, header + lines.join('\n') + '\n', 'utf-8');
  return { dialogueCount: lines.length };
}

export function computeThreeZoneHeights(targetH: number): {
  topH: number;
  midH: number;
  botH: number;
} {
  const topH = Math.round((targetH * 0.48) / 2) * 2;
  const midH = Math.round((targetH * 0.08) / 2) * 2;
  const botH = Math.max(2, targetH - topH - midH);
  return { topH, midH, botH };
}

function wrapTitleLines(cleanUpper: string, maxCharsPerLine: number): string[] {
  const words = cleanUpper.split(/\s+/).filter(Boolean);
  if (words.length === 0) return ['DESTAQUE DO VÍDEO'];
  const lines: string[] = [];
  let current = '';
  for (const w of words) {
    const candidate = current ? `${current} ${w}` : w;
    if (candidate.length <= maxCharsPerLine || !current) {
      current = candidate;
    } else {
      lines.push(current);
      current = w;
    }
  }
  if (current) lines.push(current);
  if (lines.length <= 2) return lines;

  // Reflow cleanly into at most 2 balanced lines if possible, else cap at 2 lines with ellipsis
  const joined = words.join(' ');
  const mid = Math.ceil(joined.length / 2);
  let splitIdx = joined.lastIndexOf(' ', mid);
  if (splitIdx < 4) splitIdx = joined.indexOf(' ', mid);
  if (splitIdx > 0) {
    const line1 = joined.slice(0, splitIdx).trim();
    const rest = joined.slice(splitIdx + 1).trim();
    if (line1.length <= maxCharsPerLine + 6 && rest.length <= maxCharsPerLine + 6) {
      return [line1, rest];
    }
  }
  const secondLine = lines.slice(1).join(' ');
  const clippedSecond =
    secondLine.length > maxCharsPerLine
      ? `${secondLine.slice(0, Math.max(4, maxCharsPerLine - 1)).trim()}…`
      : secondLine;
  return [lines[0], clippedSecond];
}

export function generateTitleBannerAss(
  title: string,
  targetW: number,
  midH: number,
  outputAssPath: string
): void {
  const normalized = (title || 'DESTAQUE DO VÍDEO')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase();
  const capped =
    normalized.length > 86 ? `${normalized.slice(0, 83).trim()}...` : normalized;

  // Try 1 line for short titles, 2 balanced lines for medium/long titles so font stays bold, crisp, and never clips
  let lines = capped.length <= 20 ? [capped] : wrapTitleLines(capped, 24);
  if (lines.length === 1 && lines[0].length > 24) {
    lines = wrapTitleLines(capped, 22);
  }

  const maxLineLen = Math.max(1, ...lines.map((l) => l.length));
  const maxByHeight = Math.floor((midH * 0.80) / (lines.length * 1.15));
  const maxByWidth = Math.floor((targetW * 0.88) / (maxLineLen * 0.68));
  const fontSize = Math.max(20, Math.min(Math.round(midH * 0.43), maxByHeight, maxByWidth));

  const yellowAss = hexToAssBgr('#FFE100', '00');
  const outlineAss = hexToAssBgr('#240404', '00');
  const marginLR = Math.round(targetW * 0.05);
  const cx = Math.round(targetW / 2);
  const cy = Math.round(midH / 2);
  const outlinePx = Math.max(1.8, Math.round((midH * 0.018) * 10) / 10);
  const shadowPx = Math.max(2, Math.round((midH * 0.028) * 10) / 10);

  const header = `[Script Info]
ScriptType: v4.00+
PlayResX: ${targetW}
PlayResY: ${midH}
WrapStyle: 2
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Banner,DejaVu Sans,${fontSize},${yellowAss},${yellowAss},${outlineAss},&H70000000,-1,0,0,0,98,104,1.2,0,1,${outlinePx},${shadowPx},5,${marginLR},${marginLR},0,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;
  const escaped = lines.map((l) => escapeAssText(l)).join('\\N');
  const dialogue = `Dialogue: 0,0:00:00.00,9:59:59.00,Banner,,0,0,0,,{\\an5\\pos(${cx},${cy})}${escaped}\n`;
  fs.writeFileSync(outputAssPath, header + dialogue, 'utf-8');
}

export async function generateDimensionalBannerAssets(
  targetW: number,
  midH: number,
  bannerBgPath: string,
  bottomShadowPath: string,
  topShadowPath: string
): Promise<{ hasTopShadow: boolean; hasBottomShadow: boolean; bottomShadowH: number; topShadowH: number }> {
  const bottomShadowH = Math.max(12, Math.round(midH * 0.15));
  const topShadowH = Math.max(8, Math.round(midH * 0.07));

  // Rich crimson gradient + subtle edge vignette + crisp top highlight & bottom dark bevel
  const bannerVf =
    `format=rgb24,geq=` +
    `r='if(lt(Y,3),248,if(gte(Y,H-4),69,clip((132+98*(1-abs(Y/H-0.44)*1.3))*(1-0.14*pow(2*X/W-1,2)),0,255)))':` +
    `g='if(lt(Y,3),113,if(gte(Y,H-4),10,clip((16+22*(1-abs(Y/H-0.44)*1.3))*(1-0.14*pow(2*X/W-1,2)),0,255)))':` +
    `b='if(lt(Y,3),113,if(gte(Y,H-4),10,clip((18+24*(1-abs(Y/H-0.44)*1.3))*(1-0.14*pow(2*X/W-1,2)),0,255)))'`;

  const bannerRes = await runProcess(
    'ffmpeg',
    [
      '-y',
      '-f',
      'lavfi',
      '-i',
      `color=c=black:s=${targetW}x${midH}:d=0.1`,
      '-vf',
      bannerVf,
      '-frames:v',
      '1',
      bannerBgPath,
    ],
    { timeoutMs: 15000 }
  );
  if (bannerRes.code !== 0 || !fs.existsSync(bannerBgPath)) {
    throw new Error('Falha ao gerar o fundo dimensional da faixa central.');
  }

  // Soft cast drop shadow below the red ribbon over the lower static thumbnail
  const bottomShadowRes = await runProcess(
    'ffmpeg',
    [
      '-y',
      '-f',
      'lavfi',
      '-i',
      `color=c=black:s=${targetW}x${bottomShadowH}:d=0.1`,
      '-vf',
      "format=rgba,geq=r=0:g=0:b=0:a='clip(175*pow(1-Y/(H-1),1.65),0,255)'",
      '-frames:v',
      '1',
      bottomShadowPath,
    ],
    { timeoutMs: 15000 }
  );

  // Subtle top seam shadow separating the top 48% video from the raised central banner
  const topShadowRes = await runProcess(
    'ffmpeg',
    [
      '-y',
      '-f',
      'lavfi',
      '-i',
      `color=c=black:s=${targetW}x${topShadowH}:d=0.1`,
      '-vf',
      "format=rgba,geq=r=0:g=0:b=0:a='clip(105*pow(Y/(H-1),1.5),0,255)'",
      '-frames:v',
      '1',
      topShadowPath,
    ],
    { timeoutMs: 15000 }
  );

  return {
    hasTopShadow: topShadowRes.code === 0 && fs.existsSync(topShadowPath),
    hasBottomShadow: bottomShadowRes.code === 0 && fs.existsSync(bottomShadowPath),
    bottomShadowH,
    topShadowH,
  };
}

export function generateOverlaysAss(
  overlays: TextOverlayItem[],
  targetW: number,
  targetH: number,
  outputAssPath: string
): { dialogueCount: number } {
  const baseScale = Math.min(targetW, targetH) / 1080;
  const header = `[Script Info]
ScriptType: v4.00+
PlayResX: ${targetW}
PlayResY: ${targetH}
WrapStyle: 0
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: OverlayBase,Liberation Sans,64,&H00FFFFFF,&H00FFFFFF,&H00000000,&H80000000,-1,0,0,0,100,100,0,0,1,3,1,5,40,40,20,1
Style: OverlayBox,Liberation Sans,64,&H00FFFFFF,&H00FFFFFF,&H20090A0F,&H20090A0F,-1,0,0,0,100,100,0,0,3,14,0,5,40,40,20,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;

  const lines = overlays
    .filter((o) => o.text.trim().length > 0 && o.end > o.start)
    .map((o) => {
      const start = formatAssTime(o.start);
      const end = formatAssTime(o.end);
      const px = Math.round((Math.max(8, Math.min(92, o.xPct)) / 100) * targetW);
      const py = Math.round((Math.max(8, Math.min(92, o.yPct)) / 100) * targetH);
      const fsScaled = Math.max(
        26,
        Math.round((o.fontSize || 30) * 2.1 * baseScale)
      );
      const an = o.alignment === 'left' ? 4 : o.alignment === 'right' ? 6 : 5;
      const colorInline =
        hexToAssBgr(o.color || '#FFFFFF', '00').replace(/^&H[0-9A-F]{2}/i, '&H') + '&';
      const hasBox =
        Boolean(o.backgroundColor) &&
        o.backgroundColor !== 'transparent' &&
        o.backgroundColor !== 'none';
      const styleName = hasBox ? 'OverlayBox' : 'OverlayBase';
      const bgInline = hasBox
        ? hexToAssBgr(o.backgroundColor, '20').replace(/^&H[0-9A-F]{2}/i, '&H') + '&'
        : null;
      const boxTag = bgInline ? `\\3c${bgInline}\\4c${bgInline}` : '';
      const boldTag = o.bold ? '\\b1' : '\\b0';
      const fontTag = `\\fn${o.fontFamily || 'Liberation Sans'}`;
      const tags = `{\\an${an}\\pos(${px},${py})${fontTag}\\fs${fsScaled}${boldTag}\\c${colorInline}${boxTag}}`;
      return `Dialogue: 1,${start},${end},${styleName},,0,0,0,,${tags}${escapeAssText(o.text)}`;
    });

  fs.writeFileSync(outputAssPath, header + lines.join('\n') + '\n', 'utf-8');
  return { dialogueCount: lines.length };
}

export async function probeAudioFile(filePath: string): Promise<{
  durationSec: number;
  audioCodec: string;
}> {
  if (!fs.existsSync(filePath)) {
    throw new Error('Arquivo de áudio não encontrado após o envio.');
  }
  const res = await runProcess(
    'ffprobe',
    ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', filePath],
    { timeoutMs: 20000 }
  );
  if (res.code !== 0) {
    throw new Error('Não foi possível validar o arquivo de áudio com FFprobe.');
  }
  const parsed = JSON.parse(res.stdout) as {
    format?: { duration?: string };
    streams?: Array<{ codec_type?: string; codec_name?: string; duration?: string }>;
  };
  const audioStream = (parsed.streams || []).find((s) => s.codec_type === 'audio');
  if (!audioStream) {
    throw new Error('O arquivo selecionado não possui faixa de áudio válida.');
  }
  const dur = Number(parsed.format?.duration ?? audioStream.duration ?? 0);
  if (!Number.isFinite(dur) || dur <= 0.2) {
    throw new Error('Não foi possível determinar a duração do arquivo de áudio.');
  }
  return {
    durationSec: Math.round(dur * 100) / 100,
    audioCodec: audioStream.codec_name || 'aac',
  };
}

export async function generateStudioBgmTrack(
  presetId: BgmPresetId,
  outputMp3Path: string
): Promise<{ durationSec: number; name: string }> {
  const presets: Record<
    BgmPresetId,
    { name: string; expr: string; filter: string }
  > = {
    lofi: {
      name: 'Lo-fi Suave (Estúdio)',
      expr: '0.16*sin(2*PI*220*t)+0.11*sin(2*PI*277.18*t)+0.09*sin(2*PI*329.63*t)+0.08*sin(2*PI*440*t)*exp(-2.5*mod(t,1.5))',
      filter: 'lowpass=f=1400,aecho=0.7:0.6:240:0.35,afade=t=in:st=0:d=0.8,afade=t=out:st=23:d=1',
    },
    pulse: {
      name: 'Pulso Tecnológico (Estúdio)',
      expr: '0.18*sin(2*PI*110*t)*exp(-4*mod(t,0.5))+0.10*sin(2*PI*329.63*t)*exp(-6*mod(t+0.25,0.5))+0.07*sin(2*PI*440*t)',
      filter: 'lowpass=f=2200,aecho=0.6:0.5:180:0.28,afade=t=in:st=0:d=0.5,afade=t=out:st=23:d=1',
    },
    ambient: {
      name: 'Ambiente Cinemático (Estúdio)',
      expr: '0.14*sin(2*PI*196*t)+0.11*sin(2*PI*293.66*t)+0.09*sin(2*PI*392*t)+0.06*sin(2*PI*493.88*t)*(0.5+0.5*sin(2*PI*0.25*t))',
      filter: 'lowpass=f=1800,aecho=0.8:0.75:320:0.4,afade=t=in:st=0:d=1,afade=t=out:st=23:d=1',
    },
  };
  const cfg = presets[presetId] || presets.lofi;
  const res = await runProcess(
    'ffmpeg',
    [
      '-y',
      '-f',
      'lavfi',
      '-i',
      `aevalsrc='${cfg.expr}':s=44100:d=24`,
      '-af',
      cfg.filter,
      '-ac',
      '2',
      '-c:a',
      'libmp3lame',
      '-b:a',
      '128k',
      outputMp3Path,
    ],
    { timeoutMs: 30000 }
  );
  if (res.code !== 0 || !fs.existsSync(outputMp3Path)) {
    throw new Error(
      `Falha ao sintetizar trilha musical de fundo: ${res.stderr.trim().slice(-200)}`
    );
  }
  return { durationSec: 24, name: cfg.name };
}

export function computeTargetDimensions(
  sourceWidth: number,
  sourceHeight: number,
  aspectRatio: AspectRatioOption
): { width: number; height: number } {
  const highQuality = Math.max(sourceWidth, sourceHeight) >= 720;
  if (aspectRatio === '9:16') {
    return highQuality ? { width: 1080, height: 1920 } : { width: 720, height: 1280 };
  }
  if (aspectRatio === '1:1') {
    return highQuality ? { width: 1080, height: 1080 } : { width: 720, height: 720 };
  }
  return highQuality ? { width: 1920, height: 1080 } : { width: 1280, height: 720 };
}

export async function renderClipMp4(params: {
  jobDir: string;
  sourceFilename: string;
  sourceMeta: VideoMetadata;
  startTime: number;
  endTime: number;
  aspectRatio: AspectRatioOption;
  framing: ClipFraming;
  subtitleStyle: SubtitleStyle;
  subtitles: SubtitleSegment[];
  title?: string;
  coverImagePath?: string;
  segments?: TimelineVideoSegment[];
  textOverlays?: TextOverlayItem[];
  audioSettings?: ClipAudioSettings;
  outputFilename: string;
  onProgress?: (pct: number) => void;
}): Promise<ClipValidationReport> {
  const {
    jobDir,
    sourceFilename,
    sourceMeta,
    startTime,
    endTime,
    aspectRatio,
    framing,
    subtitleStyle,
    subtitles,
    title,
    coverImagePath,
    segments,
    textOverlays,
    audioSettings,
    outputFilename,
    onProgress,
  } = params;

  const activeSegments = (segments && segments.length > 0
    ? segments.filter((s) => !s.removed && s.sourceEnd - s.sourceStart >= 0.2)
    : [{ id: 'vseg_1', sourceStart: startTime, sourceEnd: endTime }]
  ).map((s) => ({
    ...s,
    sourceStart: Math.max(0, Math.min(sourceMeta.durationSec - 0.2, s.sourceStart)),
    sourceEnd: Math.max(0.2, Math.min(sourceMeta.durationSec, s.sourceEnd)),
  }));

  if (activeSegments.length === 0) {
    activeSegments.push({
      id: 'vseg_fallback',
      sourceStart: Math.max(0, startTime),
      sourceEnd: Math.max(startTime + 0.5, Math.min(sourceMeta.durationSec, endTime)),
    });
  }

  const totalEditedDuration = Math.max(
    0.5,
    activeSegments.reduce(
      (sum, seg) => sum + Math.max(0.2, seg.sourceEnd - seg.sourceStart),
      0
    )
  );

  const { width: targetW, height: targetH } = computeTargetDimensions(
    sourceMeta.width,
    sourceMeta.height,
    aspectRatio
  );

  const isThreeZone = aspectRatio === '9:16';
  const { topH, midH, botH } = computeThreeZoneHeights(targetH);
  const subRegionH = isThreeZone ? topH : targetH;
  const outFps = Math.max(24, Math.min(60, Math.round(sourceMeta.fps || 30)));

  const safeBase = path.basename(outputFilename, '.mp4');
  const assFilename = `${safeBase}.ass`;
  const assPath = path.join(jobDir, assFilename);
  const bannerAssFilename = `${safeBase}.banner.ass`;
  const bannerAssPath = path.join(jobDir, bannerAssFilename);
  const bannerBgFilename = `${safeBase}.banner_bg.png`;
  const bannerBgPath = path.join(jobDir, bannerBgFilename);
  const bannerBottomShadowFilename = `${safeBase}.banner_shadow_b.png`;
  const bannerBottomShadowPath = path.join(jobDir, bannerBottomShadowFilename);
  const bannerTopShadowFilename = `${safeBase}.banner_shadow_t.png`;
  const bannerTopShadowPath = path.join(jobDir, bannerTopShadowFilename);
  const overlaysAssFilename = `${safeBase}.overlays.ass`;
  const overlaysAssPath = path.join(jobDir, overlaysAssFilename);
  const srtFilename = `${safeBase}.srt`;
  const srtPath = path.join(jobDir, srtFilename);
  const tempOutputFilename = `${safeBase}.rendering.mp4`;
  const tempOutputPath = path.join(jobDir, tempOutputFilename);
  const finalOutputPath = path.join(jobDir, path.basename(outputFilename));

  let resolvedCoverPath: string | null = null;
  let coverDims = { width: 1280, height: 720 };
  let bannerAssetsMeta: {
    hasTopShadow: boolean;
    hasBottomShadow: boolean;
    bottomShadowH: number;
    topShadowH: number;
  } | null = null;
  if (isThreeZone) {
    if (coverImagePath && fs.existsSync(coverImagePath) && fs.statSync(coverImagePath).size >= 1024) {
      resolvedCoverPath = coverImagePath;
      coverDims = await probeImageDimensions(resolvedCoverPath);
    } else {
      const autoCoverPath = path.join(jobDir, `${safeBase}_cover.jpg`);
      const extracted = await selectAndExtractCoverImage({
        videoPath: path.join(jobDir, sourceFilename),
        startTime: activeSegments[0].sourceStart,
        endTime: activeSegments[activeSegments.length - 1].sourceEnd,
        outputPath: autoCoverPath,
        workDir: jobDir,
      });
      resolvedCoverPath = autoCoverPath;
      coverDims = { width: extracted.width, height: extracted.height };
    }
    generateTitleBannerAss(title || 'DESTAQUE DO VÍDEO', targetW, midH, bannerAssPath);
    bannerAssetsMeta = await generateDimensionalBannerAssets(
      targetW,
      midH,
      bannerBgPath,
      bannerBottomShadowPath,
      bannerTopShadowPath
    );
  } else {
    if (fs.existsSync(bannerAssPath)) fs.unlinkSync(bannerAssPath);
    if (fs.existsSync(bannerBgPath)) fs.unlinkSync(bannerBgPath);
    if (fs.existsSync(bannerBottomShadowPath)) fs.unlinkSync(bannerBottomShadowPath);
    if (fs.existsSync(bannerTopShadowPath)) fs.unlinkSync(bannerTopShadowPath);
  }

  const validSubtitles = subtitles.filter(
    (s) => s.text.trim().length > 0 && s.end > s.start
  );
  const deliveryMode = subtitleStyle.deliveryMode || 'burned';
  const wantsBurnedSubtitles =
    subtitleStyle.enabled && deliveryMode !== 'srt' && validSubtitles.length > 0;

  if (subtitleStyle.enabled && validSubtitles.length > 0) {
    generateSrtSubtitles(validSubtitles, subtitleStyle, srtPath);
  } else if (fs.existsSync(srtPath)) {
    fs.unlinkSync(srtPath);
  }

  let expectedDialogueCount = 0;
  if (wantsBurnedSubtitles) {
    const assResult = generateAssSubtitles(
      validSubtitles,
      subtitleStyle,
      targetW,
      subRegionH,
      assPath,
      isThreeZone ? { fullFrameHeight: targetH, isTopZone: true } : undefined
    );
    expectedDialogueCount = assResult.dialogueCount;
    if (expectedDialogueCount === 0 || !fs.existsSync(assPath)) {
      throw new Error(
        'Não foi possível gerar o arquivo de legendas ASS para incorporar no vídeo.'
      );
    }
  } else if (fs.existsSync(assPath)) {
    fs.unlinkSync(assPath);
  }

  const validOverlays = (textOverlays || []).filter(
    (o) => o.text.trim().length > 0 && o.end > o.start
  );
  const wantsOverlays = validOverlays.length > 0;
  if (wantsOverlays) {
    const ovResult = generateOverlaysAss(
      validOverlays,
      targetW,
      targetH,
      overlaysAssPath
    );
    if (ovResult.dialogueCount === 0 || !fs.existsSync(overlaysAssPath)) {
      throw new Error('Não foi possível gerar a camada de textos para o vídeo.');
    }
  } else if (fs.existsSync(overlaysAssPath)) {
    fs.unlinkSync(overlaysAssPath);
  }

  const zoom = Math.max(1, Math.min(2.5, Number(framing.zoom) || 1));
  const cropTop = Math.max(0, Math.min(0.25, Number(framing.cropTop) || 0));
  const cropBottom = Math.max(0, Math.min(0.25, Number(framing.cropBottom) || 0));
  const panX = Math.max(-1, Math.min(1, Number(framing.panX) || 0));
  const panY = Math.max(-1, Math.min(1, Number(framing.panY) || 0));
  const fitWithBlur = Boolean(framing.fitWithBlur);

  const overlayFilter = wantsOverlays ? `,ass=${overlaysAssFilename}` : '';
  const subFilter = wantsBurnedSubtitles ? `,ass=${assFilename}` : '';
  const assChain = `${overlayFilter}${subFilter}`;

  const trimHeightFrac = Math.max(0.5, 1 - cropTop - cropBottom);
  const preCropFilter =
    cropTop > 0.005 || cropBottom > 0.005
      ? `crop=iw:trunc(ih*${trimHeightFrac.toFixed(4)}/2)*2:0:trunc(ih*${cropTop.toFixed(4)}/2)*2,`
      : '';

  const isMultiSegment = activeSegments.length > 1;
  const minSourceStart = Math.min(...activeSegments.map((s) => s.sourceStart));
  const maxSourceEnd = Math.max(...activeSegments.map((s) => s.sourceEnd));
  const sourceSpan = Math.max(0.5, maxSourceEnd - minSourceStart);

  const filterParts: string[] = [];
  let videoBaseLabel = '';
  let audioBaseLabel = '';

  if (!isMultiSegment) {
    videoBaseLabel = '[vprep]';
    filterParts.push(`[0:v]setpts=PTS-STARTPTS${videoBaseLabel}`);
    if (sourceMeta.hasAudio) {
      audioBaseLabel = '[aprep]';
      filterParts.push(
        `[0:a:0]asetpts=PTS-STARTPTS,aresample=async=1:first_pts=0${audioBaseLabel}`
      );
    }
  } else {
    const concatPairs: string[] = [];
    for (let i = 0; i < activeSegments.length; i++) {
      const seg = activeSegments[i];
      const relStart = Math.max(0, seg.sourceStart - minSourceStart);
      const relEnd = Math.max(relStart + 0.2, seg.sourceEnd - minSourceStart);
      filterParts.push(
        `[0:v]trim=start=${relStart.toFixed(3)}:end=${relEnd.toFixed(3)},setpts=PTS-STARTPTS[vs${i}]`
      );
      if (sourceMeta.hasAudio) {
        filterParts.push(
          `[0:a:0]atrim=start=${relStart.toFixed(3)}:end=${relEnd.toFixed(3)},asetpts=PTS-STARTPTS,aresample=async=1:first_pts=0[as${i}]`
        );
        concatPairs.push(`[vs${i}][as${i}]`);
      } else {
        concatPairs.push(`[vs${i}]`);
      }
    }
    videoBaseLabel = '[vprep]';
    if (sourceMeta.hasAudio) {
      audioBaseLabel = '[aprep]';
      filterParts.push(
        `${concatPairs.join('')}concat=n=${activeSegments.length}:v=1:a=1${videoBaseLabel}${audioBaseLabel}`
      );
    } else {
      filterParts.push(
        `${concatPairs.join('')}concat=n=${activeSegments.length}:v=1:a=0${videoBaseLabel}`
      );
    }
  }

  // Audio & optional static cover inputs (track exact input indices before building cover filter!)
  const bgm = audioSettings?.bgm || null;
  let bgmRelPath: string | null = null;
  if (bgm?.filename) {
    const candidate = path.join(jobDir, 'audio', path.basename(bgm.filename));
    if (fs.existsSync(candidate)) {
      bgmRelPath = path.join('audio', path.basename(bgm.filename));
    }
  }

  const args: string[] = [
    '-y',
    '-loglevel',
    'info',
    '-ss',
    (isMultiSegment ? minSourceStart : activeSegments[0].sourceStart).toFixed(3),
    '-i',
    sourceFilename,
    '-t',
    (isMultiSegment ? sourceSpan : totalEditedDuration).toFixed(3),
  ];

  let nextInputIdx = 1;
  let nullAudioInputIdx = -1;
  if (!sourceMeta.hasAudio) {
    nullAudioInputIdx = nextInputIdx++;
    args.push(
      '-f',
      'lavfi',
      '-t',
      totalEditedDuration.toFixed(3),
      '-i',
      'anullsrc=channel_layout=stereo:sample_rate=44100'
    );
  }

  let bgmInputIdx = -1;
  if (bgmRelPath) {
    bgmInputIdx = nextInputIdx++;
    if (bgm?.loop !== false) {
      args.push('-stream_loop', '-1');
    }
    args.push('-i', bgmRelPath);
  }

  let coverInputIdx = -1;
  let bannerBgInputIdx = -1;
  let bannerTopShadowIdx = -1;
  let bannerBottomShadowIdx = -1;
  if (isThreeZone && resolvedCoverPath) {
    coverInputIdx = nextInputIdx++;
    const coverRelPath = path.relative(jobDir, resolvedCoverPath);
    args.push('-framerate', String(outFps), '-loop', '1', '-i', coverRelPath);

    bannerBgInputIdx = nextInputIdx++;
    args.push('-framerate', String(outFps), '-loop', '1', '-i', bannerBgFilename);

    if (bannerAssetsMeta?.hasTopShadow) {
      bannerTopShadowIdx = nextInputIdx++;
      args.push('-framerate', String(outFps), '-loop', '1', '-i', bannerTopShadowFilename);
    }
    if (bannerAssetsMeta?.hasBottomShadow) {
      bannerBottomShadowIdx = nextInputIdx++;
      args.push('-framerate', String(outFps), '-loop', '1', '-i', bannerBottomShadowFilename);
    }
  }

  if (isThreeZone && coverInputIdx >= 0 && bannerBgInputIdx >= 0) {
    // 1) Top 48% Video Region + Unchanged Subtitles inside upper region
    if (fitWithBlur) {
      const zoomW = Math.round((targetW * zoom) / 2) * 2;
      const zoomH = Math.round((topH * zoom) / 2) * 2;
      filterParts.push(
        `${videoBaseLabel}${preCropFilter}split=2[bg][fg];` +
          `[bg]scale=${targetW}:${topH}:force_original_aspect_ratio=increase,crop=${targetW}:${topH},boxblur=20:5,eq=brightness=-0.12,setsar=1[bgblur];` +
          `[fg]scale=${zoomW}:${zoomH}:force_original_aspect_ratio=decrease,setsar=1[fgfit];` +
          `[bgblur][fgfit]overlay=(W-w)/2:(H-h)/2,crop=${targetW}:${topH}:'max(0,min(iw-ow,floor((iw-ow)/2)))':'max(0,min(ih-oh,floor((ih-oh)/2)))',fps=${outFps},setsar=1,format=yuv420p${subFilter}[vtop_ready]`
      );
    } else {
      const scaledW = Math.round((targetW * zoom) / 2) * 2;
      const scaledH = Math.round((topH * zoom) / 2) * 2;
      const cropXExpr = `max(0,min(iw-ow,floor((iw-ow)/2+(${panX.toFixed(3)})*(iw-ow)/2)))`;
      const cropYExpr = `max(0,min(ih-oh,floor((ih-oh)/2+(${panY.toFixed(3)})*(ih-oh)/2)))`;
      filterParts.push(
        `${videoBaseLabel}${preCropFilter}scale=${scaledW}:${scaledH}:force_original_aspect_ratio=increase,crop=${targetW}:${topH}:'${cropXExpr}':'${cropYExpr}',fps=${outFps},setsar=1,format=yuv420p${subFilter}[vtop_ready]`
      );
    }

    // 2) Middle 8% Dimensional Crimson Gradient Banner + Yellow Uppercase Display Title
    filterParts.push(
      `[${bannerBgInputIdx}:v]setsar=1,format=yuv420p,ass=${bannerAssFilename}[vmid_ready]`
    );

    // 3) Bottom 44% Fixed Static Thumbnail (never animated, aspect-ratio preserved)
    const coverRatio = Math.max(0.1, coverDims.width) / Math.max(1, coverDims.height);
    const botRatio = targetW / botH;
    const ratioDrift = coverRatio / botRatio;
    if (ratioDrift >= 0.62 && ratioDrift <= 1.85) {
      filterParts.push(
        `[${coverInputIdx}:v]scale=${targetW}:${botH}:force_original_aspect_ratio=increase,crop=${targetW}:${botH}:(iw-ow)/2:(ih-oh)/2,setsar=1,format=yuv420p[vbot_ready]`
      );
    } else {
      // Extreme aspect ratio cover: preserve full subject with subtle matching backdrop blur
      filterParts.push(
        `[${coverInputIdx}:v]split=2[cbg][cfg];` +
          `[cbg]scale=${targetW}:${botH}:force_original_aspect_ratio=increase,crop=${targetW}:${botH},boxblur=20:5,eq=brightness=-0.12,setsar=1[cbgb];` +
          `[cfg]scale=${targetW}:${botH}:force_original_aspect_ratio=decrease,setsar=1[cfgf];` +
          `[cbgb][cfgf]overlay=(W-w)/2:(H-h)/2,setsar=1,format=yuv420p[vbot_ready]`
      );
    }

    // Stack Top (48%) + Middle (8%) + Bottom (44%) seamlessly, then cast subtle top & bottom drop shadows from central ribbon
    const hasBothShadows = bannerTopShadowIdx >= 0 && bannerBottomShadowIdx >= 0;
    if (hasBothShadows && bannerAssetsMeta) {
      const topY = Math.max(0, topH - bannerAssetsMeta.topShadowH);
      const botY = topH + midH;
      filterParts.push(
        `[vtop_ready][vmid_ready][vbot_ready]vstack=inputs=3:shortest=1[vstacked]`,
        `[vstacked][${bannerTopShadowIdx}:v]overlay=0:${topY}:shortest=1:format=auto[vsh1]`,
        `[vsh1][${bannerBottomShadowIdx}:v]overlay=0:${botY}:shortest=1:format=auto,format=yuv420p${overlayFilter}[vout]`
      );
    } else if (bannerBottomShadowIdx >= 0) {
      const botY = topH + midH;
      filterParts.push(
        `[vtop_ready][vmid_ready][vbot_ready]vstack=inputs=3:shortest=1[vstacked]`,
        `[vstacked][${bannerBottomShadowIdx}:v]overlay=0:${botY}:shortest=1:format=auto,format=yuv420p${overlayFilter}[vout]`
      );
    } else {
      filterParts.push(
        `[vtop_ready][vmid_ready][vbot_ready]vstack=inputs=3:shortest=1${overlayFilter}[vout]`
      );
    }
  } else if (fitWithBlur) {
    const zoomW = Math.round((targetW * zoom) / 2) * 2;
    const zoomH = Math.round((targetH * zoom) / 2) * 2;
    filterParts.push(
      `${videoBaseLabel}${preCropFilter}split=2[bg][fg];` +
        `[bg]scale=${targetW}:${targetH}:force_original_aspect_ratio=increase,crop=${targetW}:${targetH},boxblur=20:5,eq=brightness=-0.12,setsar=1[bgblur];` +
        `[fg]scale=${zoomW}:${zoomH}:force_original_aspect_ratio=decrease,setsar=1[fgfit];` +
        `[bgblur][fgfit]overlay=(W-w)/2:(H-h)/2,crop=${targetW}:${targetH}:'max(0,min(iw-ow,floor((iw-ow)/2)))':'max(0,min(ih-oh,floor((ih-oh)/2)))',setsar=1${assChain}[vout]`
    );
  } else {
    const scaledW = Math.round((targetW * zoom) / 2) * 2;
    const scaledH = Math.round((targetH * zoom) / 2) * 2;
    const cropXExpr = `max(0,min(iw-ow,floor((iw-ow)/2+(${panX.toFixed(3)})*(iw-ow)/2)))`;
    const cropYExpr = `max(0,min(ih-oh,floor((ih-oh)/2+(${panY.toFixed(3)})*(ih-oh)/2)))`;
    filterParts.push(
      `${videoBaseLabel}${preCropFilter}scale=${scaledW}:${scaledH}:force_original_aspect_ratio=increase,crop=${targetW}:${targetH}:'${cropXExpr}':'${cropYExpr}',setsar=1${assChain}[vout]`
    );
  }

  const videoVolume = audioSettings?.videoMuted
    ? 0
    : Math.max(0, Math.min(2, Number(audioSettings?.videoVolume ?? 1)));

  const baseAudioRef = sourceMeta.hasAudio
    ? audioBaseLabel
    : `[${nullAudioInputIdx}:a:0]`;

  if (bgmInputIdx >= 0 && bgm) {
    const bgmVol = Math.max(0, Math.min(1, Number(bgm.volume ?? 0.25)));
    const fadeOut = Math.max(0, Math.min(4, Number(bgm.fadeOutSec ?? 1.5)));
    const fadeStart = Math.max(0, totalEditedDuration - fadeOut);
    const delayMs = Math.max(0, Math.round((bgm.startOffsetSec || 0) * 1000));
    const bgmFilters = [
      `atrim=0:${totalEditedDuration.toFixed(3)}`,
      'asetpts=PTS-STARTPTS',
      'aformat=sample_rates=44100:channel_layouts=stereo',
      ...(delayMs > 0 ? [`adelay=${delayMs}|${delayMs}`] : []),
      `volume=${bgmVol.toFixed(3)}`,
      ...(fadeOut > 0.1 && totalEditedDuration > fadeOut + 0.5
        ? [`afade=t=out:st=${fadeStart.toFixed(2)}:d=${fadeOut.toFixed(2)}`]
        : []),
    ].join(',');
    filterParts.push(
      `${baseAudioRef}aformat=sample_rates=44100:channel_layouts=stereo,volume=${videoVolume.toFixed(3)}[amain]`
    );
    filterParts.push(`[${bgmInputIdx}:a:0]${bgmFilters}[abgm]`);
    filterParts.push(
      `[amain][abgm]amix=inputs=2:duration=first:dropout_transition=0:normalize=0,alimiter=limit=0.95[aout]`
    );
  } else {
    filterParts.push(`${baseAudioRef}volume=${videoVolume.toFixed(3)}[aout]`);
  }

  const filterChain = filterParts.join(';');

  args.push(
    '-filter_complex',
    filterChain,
    '-map',
    '[vout]',
    '-map',
    '[aout]',
    '-t',
    totalEditedDuration.toFixed(3),
    '-map_metadata',
    '-1',
    '-map_chapters',
    '-1',
    '-c:v',
    'libx264',
    '-preset',
    'fast',
    '-crf',
    '21',
    '-pix_fmt',
    'yuv420p',
    '-profile:v',
    'main',
    '-level:v',
    '4.1',
    '-bf',
    '2',
    '-g',
    '48',
    '-c:a',
    'aac',
    '-profile:a',
    'aac_low',
    '-b:a',
    '128k',
    '-ar',
    '44100',
    '-ac',
    '2',
    '-shortest',
    '-avoid_negative_ts',
    'make_zero',
    '-brand',
    'mp42',
    '-movflags',
    '+faststart',
    '-f',
    'mp4',
    '-progress',
    'pipe:1',
    '-nostats',
    tempOutputFilename
  );

  if (fs.existsSync(tempOutputPath)) {
    fs.unlinkSync(tempOutputPath);
  }

  const ffmpegStderr = await new Promise<string>((resolve, reject) => {
    const child = spawn('ffmpeg', args, {
      cwd: jobDir,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stderr = '';
    let settled = false;

    const timeout = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill('SIGKILL');
        reject(new Error('Tempo limite excedido ao renderizar o corte com FFmpeg.'));
      }
    }, 360000);

    child.stdout.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf-8');
      const match = text.match(/out_time_us=(\d+)/);
      if (match && onProgress) {
        const outSec = Number(match[1]) / 1_000_000;
        const pct = Math.max(
          5,
          Math.min(94, Math.round((outSec / totalEditedDuration) * 100))
        );
        onProgress(pct);
      }
    });

    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf-8');
    });

    child.on('error', (err) => {
      clearTimeout(timeout);
      if (!settled) {
        settled = true;
        reject(new Error(`Falha ao iniciar FFmpeg: ${err.message}`));
      }
    });

    child.on('close', (code) => {
      clearTimeout(timeout);
      if (settled) return;
      settled = true;
      if (code !== 0) {
        if (fs.existsSync(tempOutputPath)) {
          fs.unlinkSync(tempOutputPath);
        }
        const tail = stderr.trim().split('\n').slice(-6).join(' ');
        reject(new Error(`FFmpeg falhou durante a renderização (código ${code}): ${tail}`));
        return;
      }
      resolve(stderr);
    });
  });

  if (wantsBurnedSubtitles) {
    const assConfirmed =
      ffmpegStderr.includes('Added subtitle file:') &&
      ffmpegStderr.includes(assFilename);
    if (!assConfirmed) {
      if (fs.existsSync(tempOutputPath)) {
        fs.unlinkSync(tempOutputPath);
      }
      throw new Error(
        'As legendas incorporadas solicitadas não foram confirmadas pelo filtro libass do FFmpeg durante a renderização.'
      );
    }
  }

  if (wantsOverlays) {
    const ovConfirmed =
      ffmpegStderr.includes('Added subtitle file:') &&
      ffmpegStderr.includes(overlaysAssFilename);
    if (!ovConfirmed) {
      if (fs.existsSync(tempOutputPath)) {
        fs.unlinkSync(tempOutputPath);
      }
      throw new Error(
        'Os textos adicionais não foram confirmados pelo filtro libass do FFmpeg durante a renderização.'
      );
    }
  }

  if (isThreeZone) {
    const bannerConfirmed =
      ffmpegStderr.includes('Added subtitle file:') &&
      ffmpegStderr.includes(bannerAssFilename);
    if (!bannerConfirmed) {
      if (fs.existsSync(tempOutputPath)) {
        fs.unlinkSync(tempOutputPath);
      }
      throw new Error(
        'A faixa central de título não foi confirmada pelo filtro libass do FFmpeg durante a renderização.'
      );
    }
  }

  if (onProgress) onProgress(98);

  const report = await validateMp4Integrity(tempOutputPath);
  if (!report.valid) {
    if (fs.existsSync(tempOutputPath)) {
      fs.unlinkSync(tempOutputPath);
    }
    throw new Error(
      report.error || 'O arquivo MP4 gerado não passou na verificação de integridade.'
    );
  }

  fs.renameSync(tempOutputPath, finalOutputPath);
  report.subtitlesBurned = wantsBurnedSubtitles;
  report.overlaysBurned = wantsOverlays;
  report.layout3ZoneApplied = isThreeZone;
  report.bannerTitleBurned = isThreeZone;
  report.srtAvailable = fs.existsSync(srtPath);
  if (onProgress) onProgress(100);
  return report;
}

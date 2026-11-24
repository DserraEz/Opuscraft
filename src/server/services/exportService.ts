import { ZipArchive } from 'archiver';
import type { Request, Response } from 'express';
import fs from 'node:fs';
import {
  generateSrtSubtitles,
  validateMp4Integrity,
} from './ffmpegService.ts';
import { getClipFilePath, sanitizeFilename } from './fileManager.ts';
import { DEFAULT_SUBTITLE_STYLE } from './jobManager.ts';
import type { ClipItem, JobRecord } from '../types.ts';

export function streamVideoWithRange(
  req: Request,
  res: Response,
  filePath: string,
  contentType = 'video/mp4'
): void {
  if (!fs.existsSync(filePath)) {
    res.status(404).json({ error: 'Arquivo de vídeo não encontrado para reprodução.' });
    return;
  }

  const stat = fs.statSync(filePath);
  const fileSize = stat.size;
  if (fileSize === 0) {
    res.status(422).json({ error: 'Arquivo de vídeo vazio.' });
    return;
  }

  const range = req.headers.range;
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Content-Type', contentType);
  res.setHeader('Cache-Control', 'no-store');

  if (range) {
    const parts = range.replace(/bytes=/, '').split('-');
    const start = parseInt(parts[0], 10);
    const end = parts[1] ? parseInt(parts[1], 10) : fileSize - 1;

    if (
      Number.isNaN(start) ||
      Number.isNaN(end) ||
      start < 0 ||
      end >= fileSize ||
      start > end
    ) {
      res.status(416).setHeader('Content-Range', `bytes */${fileSize}`).end();
      return;
    }

    const chunkSize = end - start + 1;
    res.status(206);
    res.setHeader('Content-Range', `bytes ${start}-${end}/${fileSize}`);
    res.setHeader('Content-Length', String(chunkSize));

    const stream = fs.createReadStream(filePath, { start, end });
    stream.on('error', () => {
      if (!res.headersSent) {
        res.status(500).json({ error: 'Erro ao transmitir segmento de vídeo.' });
      } else {
        res.destroy();
      }
    });
    stream.pipe(res);
    return;
  }

  res.status(200);
  res.setHeader('Content-Length', String(fileSize));
  const stream = fs.createReadStream(filePath);
  stream.on('error', () => {
    if (!res.headersSent) {
      res.status(500).json({ error: 'Erro ao transmitir vídeo.' });
    } else {
      res.destroy();
    }
  });
  stream.pipe(res);
}

export async function sendVerifiedMp4Download(
  res: Response,
  filePath: string,
  desiredName: string
): Promise<void> {
  const report = await validateMp4Integrity(filePath);
  if (!report.valid) {
    res.status(422).json({
      error:
        report.error ||
        'O arquivo MP4 não passou na verificação de integridade. Tente renderizar novamente.',
      validation: report,
    });
    return;
  }

  const safeName = sanitizeFilename(desiredName);
  const filename = safeName.toLowerCase().endsWith('.mp4')
    ? safeName
    : `${safeName}.mp4`;

  res.status(200);
  res.setHeader('Content-Type', 'video/mp4');
  res.setHeader('Content-Length', String(report.sizeBytes));
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="${filename}"; filename*=UTF-8''${encodeURIComponent(filename)}`
  );

  const stream = fs.createReadStream(filePath);
  stream.on('error', () => {
    if (!res.headersSent) {
      res.status(500).json({ error: 'Falha ao ler o arquivo MP4 durante o download.' });
    } else {
      res.destroy();
    }
  });
  stream.pipe(res);
}

export function sendVerifiedSrtDownload(
  res: Response,
  clip: ClipItem,
  desiredName: string
): void {
  const validSubs = (clip.subtitles || []).filter(
    (s) => s.text.trim().length > 0 && s.end > s.start
  );
  if (validSubs.length === 0) {
    res.status(404).json({
      error: 'Este corte não possui legendas sincronizadas para exportar em arquivo SRT.',
    });
    return;
  }

  const style = { ...DEFAULT_SUBTITLE_STYLE, ...clip.subtitleStyle };
  const srtText = generateSrtSubtitles(validSubs, style);
  const buffer = Buffer.from(srtText, 'utf-8');

  const safeBase = sanitizeFilename(desiredName).replace(/\.[^/.]+$/, '');
  const filename = `${safeBase || `corte_${clip.index}`}.srt`;

  res.status(200);
  res.setHeader('Content-Type', 'application/x-subrip; charset=utf-8');
  res.setHeader('Content-Length', String(buffer.byteLength));
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="${filename}"; filename*=UTF-8''${encodeURIComponent(filename)}`
  );
  res.send(buffer);
}

export async function streamVerifiedZipBundle(
  res: Response,
  job: JobRecord,
  selectedClipIds?: string[]
): Promise<void> {
  let readyClips = job.clips.filter((c) => c.status === 'ready');
  if (selectedClipIds && selectedClipIds.length > 0) {
    const idSet = new Set(selectedClipIds);
    readyClips = readyClips.filter((c) => idSet.has(c.id));
  }

  if (readyClips.length === 0) {
    res.status(400).json({
      error: 'Nenhum corte finalizado selecionado para exportação em ZIP.',
    });
    return;
  }

  const validatedEntries: Array<{
    filePath: string;
    archiveName: string;
    clipIndex: number;
    title: string;
    durationSec: number;
    startTime: number;
    endTime: number;
    viralScore: number;
    description: string;
    transcript: string;
    sizeBytes: number;
  }> = [];

  for (const clip of readyClips) {
    const filePath = getClipFilePath(job.id, clip.outputFilename);
    const report = await validateMp4Integrity(filePath);
    if (!report.valid) {
      res.status(422).json({
        error: `O corte "${clip.title}" falhou na validação de integridade antes do empacotamento ZIP: ${report.error || 'arquivo inválido'}.`,
      });
      return;
    }
    const prefix = String(clip.index).padStart(2, '0');
    const cleanTitle = sanitizeFilename(clip.title);
    validatedEntries.push({
      filePath,
      archiveName: `${prefix}_${cleanTitle}.mp4`,
      clipIndex: clip.index,
      title: clip.title,
      durationSec: clip.durationSec,
      startTime: clip.startTime,
      endTime: clip.endTime,
      viralScore: clip.viralAnalysis?.score ?? 0,
      description: clip.description,
      transcript: clip.transcript,
      sizeBytes: report.sizeBytes,
    });
  }

  const zipBase = sanitizeFilename(
    job.sourceMeta.originalName.replace(/\.[^/.]+$/, '') || 'opuscraft_cortes'
  );
  const suffix =
    selectedClipIds && selectedClipIds.length > 0 ? '_selecionados' : '_todos';
  const zipName = `${zipBase}${suffix}_opuscraft.zip`;

  res.status(200);
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="${zipName}"; filename*=UTF-8''${encodeURIComponent(zipName)}`
  );

  const archive = new ZipArchive({ zlib: { level: 1 } });

  archive.on('error', (err: Error) => {
    if (!res.headersSent) {
      res.status(500).json({ error: `Erro ao gerar arquivo ZIP: ${err.message}` });
    } else {
      res.destroy(err);
    }
  });

  archive.pipe(res);

  for (let i = 0; i < validatedEntries.length; i++) {
    const entry = validatedEntries[i];
    const clip = readyClips[i];
    archive.file(entry.filePath, { name: entry.archiveName });
    if (
      clip &&
      clip.subtitles.length > 0 &&
      clip.subtitleStyle?.enabled &&
      (clip.subtitleStyle.deliveryMode === 'srt' ||
        clip.subtitleStyle.deliveryMode === 'both')
    ) {
      const srtName = entry.archiveName.replace(/\.mp4$/i, '.srt');
      const srtText = generateSrtSubtitles(clip.subtitles, {
        ...DEFAULT_SUBTITLE_STYLE,
        ...clip.subtitleStyle,
      });
      if (srtText.trim().length > 0) {
        archive.append(srtText, { name: srtName });
      }
    }
  }

  const manifestText = [
    `OpusCraft — Pacote de Cortes Exportados`,
    `Vídeo original: ${job.sourceMeta.originalName}`,
    `Total de cortes incluídos: ${validatedEntries.length}`,
    `Gerado em: ${new Date().toISOString()}`,
    '',
    ...validatedEntries.map(
      (e) =>
        `[${String(e.clipIndex).padStart(2, '0')}] ${e.title}\n` +
        `Arquivo: ${e.archiveName} (${(e.sizeBytes / (1024 * 1024)).toFixed(2)} MB)\n` +
        `Trecho: ${e.startTime.toFixed(1)}s - ${e.endTime.toFixed(1)}s (${e.durationSec.toFixed(1)}s)\n` +
        `Potencial de viralização (estimativa editorial): ${e.viralScore}%\n` +
        `Descrição: ${e.description}\n` +
        `Transcrição: ${e.transcript}\n`
    ),
  ].join('\n----------------------------------------\n');

  archive.append(manifestText, { name: 'resumo_cortes.txt' });
  await archive.finalize();
}

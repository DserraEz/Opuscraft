import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { probeVideo } from './ffmpegService.ts';
import {
  checkDiskSpaceBytes,
  getStagedDir,
  safeUnlink,
  saveStagedSource,
} from './fileManager.ts';
import type { LinkAnalysisResult, LinkImportTask, StagedVideoSource } from '../types.ts';

const DIRECT_VIDEO_EXTENSIONS = ['.mp4', '.mov', '.m4v', '.webm', '.mkv', '.avi'];
const MAX_IMPORT_MB = Math.max(50, Number(process.env.MAX_UPLOAD_MB || 500));
const MAX_IMPORT_BYTES = MAX_IMPORT_MB * 1024 * 1024;

const activeImportTasks = new Map<string, LinkImportTask>();

export async function analyzeVideoUrl(rawUrl: string): Promise<LinkAnalysisResult> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return {
      valid: false,
      supported: false,
      origin: 'URL inválida',
      reason:
        'O endereço informado não é uma URL válida. Certifique-se de iniciar com http:// ou https://.',
      requiresUpload: false,
    };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      valid: false,
      supported: false,
      origin: parsed.protocol,
      reason: 'Apenas links HTTP ou HTTPS públicos são suportados.',
      requiresUpload: false,
    };
  }

  const host = parsed.hostname.toLowerCase();
  const pathname = parsed.pathname.toLowerCase();

  if (host.includes('youtube.com') || host.includes('youtu.be')) {
    let title: string | undefined;
    let author: string | undefined;
    try {
      const oembedRes = await fetch(
        `https://www.youtube.com/oembed?url=${encodeURIComponent(parsed.toString())}&format=json`,
        { signal: AbortSignal.timeout(6000) }
      );
      if (oembedRes.ok) {
        const oembed = (await oembedRes.json()) as {
          title?: string;
          author_name?: string;
        };
        title = oembed.title;
        author = oembed.author_name;
      }
    } catch {
      // optional metadata lookup
    }

    return {
      valid: true,
      supported: false,
      origin: 'YouTube',
      title,
      author,
      reason:
        'O YouTube não oferece API oficial para baixar streams de vídeo diretamente sem restrições técnicas/ToS. Metadados públicos foram lidos via oEmbed, mas para processar o vídeo mantendo as regras da plataforma, envie o arquivo original (MP4/MOV) pelo upload.',
      requiresUpload: true,
    };
  }

  if (host.includes('instagram.com')) {
    return {
      valid: true,
      supported: false,
      origin: 'Instagram',
      reason:
        'Links do Instagram requerem autenticação e proteção de sessão. Envie o arquivo original pelo upload.',
      requiresUpload: true,
    };
  }

  if (host.includes('tiktok.com')) {
    return {
      valid: true,
      supported: false,
      origin: 'TikTok',
      reason:
        'Links do TikTok aplicam proteção de acesso aos streams. Envie o arquivo MP4/MOV original pelo upload.',
      requiresUpload: true,
    };
  }

  if (host.includes('drive.google.com') || host.includes('dropbox.com')) {
    // Dropbox ?dl=1 direct download is authorized for shared public links
    if (host.includes('dropbox.com')) {
      const direct = new URL(parsed.toString());
      direct.searchParams.set('dl', '1');
      return {
        valid: true,
        supported: true,
        origin: 'Dropbox (Link direto)',
        directMediaUrl: direct.toString(),
        reason: 'Link público do Dropbox configurado para importação direta.',
        requiresUpload: false,
      };
    }
    return {
      valid: true,
      supported: false,
      origin: 'Google Drive',
      reason:
        'Links de visualização do Google Drive exigem autenticação ou confirmação HTML. Baixe o arquivo e envie pelo upload.',
      requiresUpload: true,
    };
  }

  const hasDirectExt = DIRECT_VIDEO_EXTENSIONS.some((ext) =>
    pathname.endsWith(ext)
  );

  return {
    valid: true,
    supported: true,
    origin: hasDirectExt ? `Arquivo direto (${parsed.hostname})` : parsed.hostname,
    directMediaUrl: parsed.toString(),
    reason: hasDirectExt
      ? 'Link direto para arquivo de vídeo compatível pronto para importação.'
      : 'URL pública identificada. O servidor verificará o conteúdo e importará automaticamente se houver mídia direta autorizada.',
    requiresUpload: false,
  };
}

function extractOpenGraphVideoUrl(html: string, baseUrl: string): string | null {
  const metaPatterns = [
    /<meta[^>]+property=["']og:video:secure_url["'][^>]+content=["']([^"']+)["']/i,
    /<meta[^>]+property=["']og:video:url["'][^>]+content=["']([^"']+)["']/i,
    /<meta[^>]+property=["']og:video["'][^>]+content=["']([^"']+)["']/i,
    /<source[^>]+src=["']([^"']+\.(?:mp4|mov|webm|m4v)(?:\?[^"']*)?)["']/i,
    /<video[^>]+src=["']([^"']+\.(?:mp4|mov|webm|m4v)(?:\?[^"']*)?)["']/i,
  ];
  for (const regex of metaPatterns) {
    const match = html.match(regex);
    if (match?.[1]) {
      try {
        return new URL(match[1], baseUrl).toString();
      } catch {
        // continue
      }
    }
  }
  return null;
}

export async function startLinkImportTask(rawUrl: string): Promise<LinkImportTask> {
  const importId = `imp_${Date.now().toString(36)}_${randomUUID().slice(0, 6)}`;
  const analysis = await analyzeVideoUrl(rawUrl);

  const task: LinkImportTask = {
    importId,
    url: rawUrl.trim(),
    origin: analysis.origin,
    status: analysis.valid && analysis.supported ? 'inspecting' : 'error',
    progress: 0,
    bytesDownloaded: 0,
    totalBytes: null,
    detail: analysis.valid && analysis.supported
      ? 'Verificando endereço e disponibilidade do vídeo...'
      : analysis.reason,
    error: analysis.valid && analysis.supported ? undefined : analysis.reason,
    requiresUpload: analysis.requiresUpload,
  };

  activeImportTasks.set(importId, task);

  if (task.status !== 'error' && analysis.directMediaUrl) {
    void runLinkImportAsync(importId, analysis.directMediaUrl);
  }

  return task;
}

export function getLinkImportTask(importId: string): LinkImportTask | null {
  return activeImportTasks.get(importId) || null;
}

async function runLinkImportAsync(
  importId: string,
  targetUrl: string
): Promise<void> {
  const task = activeImportTasks.get(importId);
  if (!task) return;

  let tempDownloadingPath: string | undefined;

  try {
    const spaceCheck = checkDiskSpaceBytes(200 * 1024 * 1024);
    if (!spaceCheck.ok) {
      throw new Error(spaceCheck.message || 'Espaço em disco insuficiente para importação.');
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 180000);

    let response = await fetch(targetUrl, {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'User-Agent': 'OpusCraft-MediaImporter/1.0',
      },
    });

    if (!response.ok || !response.body) {
      clearTimeout(timeout);
      throw new Error(
        `O servidor remoto respondeu com HTTP ${response.status}. Verifique se o link é público e acessível.`
      );
    }

    let contentType = (response.headers.get('content-type') || '').toLowerCase();

    // If URL returned a public HTML page, check for authorized open <meta property="og:video"> / <video> URL
    if (contentType.includes('text/html')) {
      const htmlText = await response.text();
      const resolvedVideoUrl = extractOpenGraphVideoUrl(
        htmlText.slice(0, 200000),
        response.url || targetUrl
      );
      if (!resolvedVideoUrl) {
        clearTimeout(timeout);
        task.requiresUpload = true;
        throw new Error(
          'A página informada não expõe um arquivo de vídeo direto público sem proteção de acesso. Baixe o vídeo ou envie o arquivo original pelo upload.'
        );
      }

      task.detail = 'Vídeo público localizado na página; iniciando importação...';
      response = await fetch(resolvedVideoUrl, {
        method: 'GET',
        redirect: 'follow',
        signal: controller.signal,
        headers: {
          'User-Agent': 'OpusCraft-MediaImporter/1.0',
        },
      });
      if (!response.ok || !response.body) {
        clearTimeout(timeout);
        throw new Error(
          `Não foi possível baixar a mídia referenciada (HTTP ${response.status}).`
        );
      }
      contentType = (response.headers.get('content-type') || '').toLowerCase();
      targetUrl = response.url || resolvedVideoUrl;
    }

    if (
      contentType &&
      !contentType.startsWith('video/') &&
      !contentType.includes('application/octet-stream')
    ) {
      clearTimeout(timeout);
      throw new Error(
        `O link retornou conteúdo do tipo "${contentType}", que não é um arquivo de vídeo válido.`
      );
    }

    const contentLength = Number(response.headers.get('content-length') || 0) || null;
    if (contentLength && contentLength > MAX_IMPORT_BYTES) {
      clearTimeout(timeout);
      throw new Error(
        `O vídeo excede o limite máximo configurado de ${MAX_IMPORT_MB} MB.`
      );
    }

    task.status = 'downloading';
    task.totalBytes = contentLength;
    task.detail = 'Baixando vídeo diretamente para o servidor...';

    const parsedFinal = new URL(targetUrl);
    const rawName = path.basename(parsedFinal.pathname) || 'video_importado.mp4';
    const ext =
      DIRECT_VIDEO_EXTENSIONS.find((e) => rawName.toLowerCase().endsWith(e)) ||
      '.mp4';

    const stagedId = `stg_${Date.now().toString(36)}_${randomUUID().slice(0, 6)}`;
    const stagedDir = getStagedDir();
    tempDownloadingPath = path.join(stagedDir, `${stagedId}.downloading`);
    const finalStagedPath = path.join(stagedDir, `${stagedId}${ext}`);

    const writer = fs.createWriteStream(tempDownloadingPath);
    const nodeReadable = Readable.fromWeb(
      response.body as unknown as import('node:stream/web').ReadableStream
    );

    let received = 0;

    try {
      await new Promise<void>((resolve, reject) => {
        nodeReadable.on('data', (chunk: Buffer) => {
          received += chunk.length;
          if (received > MAX_IMPORT_BYTES) {
            nodeReadable.destroy(
              new Error(`Download interrompido: arquivo ultrapassou ${MAX_IMPORT_MB} MB.`)
            );
            return;
          }
          task.bytesDownloaded = received;
          if (contentLength && contentLength > 0) {
            task.progress = Math.min(
              92,
              Math.round((received / contentLength) * 92)
            );
          } else {
            task.progress = Math.min(85, Math.max(10, Math.round(received / (1024 * 256))));
          }
        });

        nodeReadable.on('error', reject);
        writer.on('error', reject);
        writer.on('finish', resolve);
        nodeReadable.pipe(writer);
      });
    } finally {
      clearTimeout(timeout);
    }

    fs.renameSync(tempDownloadingPath, finalStagedPath);
    tempDownloadingPath = undefined;

    task.status = 'validating';
    task.progress = 95;
    task.detail = 'Validando duração, resolução e codecs com FFprobe...';

    const meta = await probeVideo(
      finalStagedPath,
      rawName,
      contentType.startsWith('video/') ? contentType : 'video/mp4'
    );

    const stagedSource: StagedVideoSource = {
      stagedId,
      sourceType: 'link',
      sourceUrl: task.url,
      filePath: finalStagedPath,
      metadata: meta,
      createdAt: new Date().toISOString(),
    };
    saveStagedSource(stagedSource);

    task.status = 'ready';
    task.progress = 100;
    task.detail = 'Vídeo importado e validado com sucesso.';
    task.stagedSource = stagedSource;
  } catch (err) {
    safeUnlink(tempDownloadingPath);
    task.status = 'error';
    task.error =
      err instanceof Error
        ? err.name === 'AbortError'
          ? 'Tempo limite excedido ao importar o vídeo pelo link.'
          : err.message
        : 'Falha ao importar o vídeo pelo link.';
    task.detail = task.error;
  }
}

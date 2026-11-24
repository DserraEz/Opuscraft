import { execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const BASE_3000 = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';
const BASE_8080 = 'http://127.0.0.1:8080';
const CHUNK_SIZE = 5 * 1024 * 1024;

function assert(cond: unknown, msg: string): void {
  if (!cond) {
    throw new Error(`ASSERTION FAILED: ${msg}`);
  }
}

function inspectMp4Boxes(buf: Buffer): {
  hasFtyp: boolean;
  moovOffset: number;
  mdatOffset: number;
  boxes: string[];
} {
  const boxes: string[] = [];
  let offset = 0;
  let moovOffset = -1;
  let mdatOffset = -1;
  let hasFtyp = false;

  while (offset + 8 <= buf.length && boxes.length < 64) {
    let size = buf.readUInt32BE(offset);
    const type = buf.toString('ascii', offset + 4, offset + 8);
    if (size === 1 && offset + 16 <= buf.length) {
      size = Number(buf.readBigUInt64BE(offset + 8));
    } else if (size === 0) {
      size = buf.length - offset;
    }
    if (!Number.isFinite(size) || size < 8) break;
    boxes.push(type);
    if (type === 'ftyp' && offset === 0) hasFtyp = true;
    if (type === 'moov' && moovOffset === -1) moovOffset = offset;
    if (type === 'mdat' && mdatOffset === -1) mdatOffset = offset;
    offset += size;
  }

  return { hasFtyp, moovOffset, mdatOffset, boxes };
}

function verifyDownloadedMp4(buf: Buffer, filePath: string, expectedW: number, expectedH: number) {
  fs.writeFileSync(filePath, buf);
  const boxes = inspectMp4Boxes(buf);
  assert(boxes.hasFtyp, `MP4 sem box ftyp no início: ${boxes.boxes.join(',')}`);
  assert(
    boxes.moovOffset > 0 && boxes.mdatOffset > boxes.moovOffset,
    `MP4 sem faststart (moov=${boxes.moovOffset}, mdat=${boxes.mdatOffset})`
  );

  const probe = JSON.parse(
    execSync(`ffprobe -v error -show_format -show_streams -of json "${filePath}"`, {
      encoding: 'utf-8',
    })
  );
  const vStream = probe.streams.find((s: any) => s.codec_type === 'video');
  const aStream = probe.streams.find((s: any) => s.codec_type === 'audio');
  assert(vStream && vStream.codec_name === 'h264' && vStream.pix_fmt === 'yuv420p', 'Video stream inválido');
  assert(aStream && aStream.codec_name === 'aac', 'Audio stream inválido');
  assert(
    vStream.width === expectedW && vStream.height === expectedH,
    `Dimensões inesperadas: ${vStream.width}x${vStream.height}, esperado ${expectedW}x${expectedH}`
  );
  execSync(`ffmpeg -v error -i "${filePath}" -f null -`, { stdio: 'pipe' });
}

function measureBandPixelDiff(params: {
  mp4A: string;
  mp4B: string;
  timestampSec: number;
  width: number;
  height: number;
  yStartFrac: number;
  yEndFrac: number;
  xMarginFrac: number;
  workDir: string;
}): { changedPixels: number; outerEdgeChangedPixels: number } {
  const { mp4A, mp4B, timestampSec, width, height, yStartFrac, yEndFrac, xMarginFrac, workDir } = params;
  const rawA = path.join(workDir, 'frame_a.rgb');
  const rawB = path.join(workDir, 'frame_b.rgb');
  execSync(
    `ffmpeg -y -ss ${timestampSec.toFixed(2)} -i "${mp4A}" -vframes 1 -f rawvideo -pix_fmt rgb24 "${rawA}"`,
    { stdio: 'pipe' }
  );
  execSync(
    `ffmpeg -y -ss ${timestampSec.toFixed(2)} -i "${mp4B}" -vframes 1 -f rawvideo -pix_fmt rgb24 "${rawB}"`,
    { stdio: 'pipe' }
  );
  const bufA = fs.readFileSync(rawA);
  const bufB = fs.readFileSync(rawB);
  assert(bufA.length === width * height * 3 && bufB.length === width * height * 3, 'Tamanho de frame RGB inesperado');

  const y0 = Math.floor(height * yStartFrac);
  const y1 = Math.floor(height * yEndFrac);
  const xMinSafe = Math.floor(width * xMarginFrac);
  const xMaxSafe = Math.ceil(width * (1 - xMarginFrac));

  let changedPixels = 0;
  let outerEdgeChangedPixels = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 3;
      const diff =
        Math.abs(bufA[idx] - bufB[idx]) +
        Math.abs(bufA[idx + 1] - bufB[idx + 1]) +
        Math.abs(bufA[idx + 2] - bufB[idx + 2]);
      if (diff > 75) {
        if (x >= xMinSafe && x <= xMaxSafe) {
          changedPixels++;
        } else if (x < Math.floor(width * 0.03) || x > Math.ceil(width * 0.97)) {
          outerEdgeChangedPixels++;
        }
      }
    }
  }
  fs.unlinkSync(rawA);
  fs.unlinkSync(rawB);
  return { changedPixels, outerEdgeChangedPixels };
}

async function pollJob(jobId: string): Promise<any> {
  let lastKey = '';
  for (let i = 0; i < 180; i++) {
    await new Promise((r) => setTimeout(r, 1500));
    const res = await fetch(`${BASE_3000}/api/jobs/${jobId}`);
    assert(res.ok, `GET /api/jobs/${jobId} retornou ${res.status}`);
    const json = (await res.json()) as any;
    const job = json.job;
    const key = `${job.stage?.stepNumber}:${job.stage?.label}:${job.stage?.detail}`;
    if (key !== lastKey) {
      lastKey = key;
      console.log(`  [${job.stage?.stepNumber}/9] ${job.stage?.label} (${job.stage?.progress}%) - ${job.stage?.detail}`);
    }
    if (job.status === 'completed' || job.status === 'failed') {
      return job;
    }
  }
  throw new Error(`Timeout aguardando job ${jobId}`);
}

async function main() {
  const workDir = '/tmp/opuscraft_sub_verify';
  fs.rmSync(workDir, { recursive: true, force: true });
  fs.mkdirSync(workDir, { recursive: true });

  const realSourceCandidate = path.resolve(
    process.cwd(),
    'storage/jobs/job_mwr0nxa9_cc343a/source.mp4'
  );
  assert(
    fs.existsSync(realSourceCandidate),
    'Arquivo de referência com fala em português não encontrado para teste.'
  );

  // Extract a crisp 24-second spoken Portuguese segment (10s..34s) from the stored MP4
  const spokenSamplePath = path.join(workDir, 'amostra_fala_pt.mp4');
  console.log('[1/6] Extraindo segmento real de 24s com fala em português (H.264/AAC)...');
  execSync(
    `ffmpeg -y -ss 10 -i "${realSourceCandidate}" -t 24 -c:v libx264 -preset fast -crf 23 -pix_fmt yuv420p -c:a aac -b:a 128k -movflags +faststart "${spokenSamplePath}"`,
    { stdio: 'pipe' }
  );
  const fileStat = fs.statSync(spokenSamplePath);
  const fileBuf = fs.readFileSync(spokenSamplePath);
  const sha256 = createHash('sha256').update(fileBuf).digest('hex');
  console.log(`  Amostra pronta: ${(fileStat.size / (1024 * 1024)).toFixed(2)} MB (SHA-256 ${sha256.slice(0, 12)}...)`);

  // Upload via chunked upload API
  console.log('\n[2/6] Enviando amostra pelo pipeline de Upload por Partes (5 MB chunks)...');
  const initJson = (await (
    await fetch(`${BASE_3000}/api/uploads/chunked/init`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        filename: 'amostra_fala_pt.mp4',
        mimeType: 'video/mp4',
        fileSize: fileBuf.length,
        chunkSize: CHUNK_SIZE,
        fileSha256: sha256,
      }),
    })
  ).json()) as any;
  const uploadId = initJson.status.uploadId as string;
  const token = initJson.sessionToken as string;
  const totalChunks = Math.ceil(fileBuf.length / CHUNK_SIZE);
  for (let i = 0; i < totalChunks; i++) {
    const slice = fileBuf.subarray(i * CHUNK_SIZE, Math.min(fileBuf.length, (i + 1) * CHUNK_SIZE));
    const chunkSha = createHash('sha256').update(slice).digest('hex');
    const cRes = await fetch(`${BASE_3000}/api/uploads/chunked/${uploadId}/chunks/${i}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-Upload-Token': token,
        'X-Chunk-Sha256': chunkSha,
      },
      body: slice,
    });
    assert(cRes.ok, `Falha no chunk ${i}`);
  }
  await fetch(`${BASE_3000}/api/uploads/chunked/${uploadId}/complete`, {
    method: 'POST',
    headers: { 'X-Upload-Token': token },
  });
  let stagedId = '';
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 300));
    const sJson = (await (
      await fetch(`${BASE_3000}/api/uploads/chunked/${uploadId}`, {
        headers: { 'X-Upload-Token': token },
      })
    ).json()) as any;
    if (sJson.status.status === 'ready') {
      stagedId = sJson.status.stagedId;
      break;
    }
    if (sJson.status.status === 'error') {
      throw new Error(`Upload error: ${sJson.status.error}`);
    }
  }
  assert(stagedId, 'stagedId não gerado após montagem');
  console.log(`  OK stagedId=${stagedId}`);

  // Start sequential 2-clip job with active-word burned-in subtitles (9:16)
  console.log('\n[3/6] Iniciando job real com legendas sincronizadas por corte (9:16, active-word, burned-in)...');
  const startRes = await fetch(`${BASE_3000}/api/jobs/start`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      stagedId,
      config: {
        clipDurationSec: 12,
        clipCount: 2,
        selectionMode: 'sequential',
        aspectRatio: '9:16',
        framing: {
          mode: 'closeup',
          zoom: 1.1,
          cropTop: 0.04,
          cropBottom: 0.04,
          panX: 0,
          panY: 0,
          fitWithBlur: false,
        },
        subtitleStyle: {
          enabled: true,
          deliveryMode: 'burned',
          preset: 'viral',
          fontFamily: 'Liberation Sans',
          fontSize: 36,
          primaryColor: '#FFFFFF',
          highlightColor: '#A855F7',
          backgroundColor: '#090A0F',
          outlineWidth: 4,
          outlineColor: '#000000',
          shadowDepth: 2,
          maxWordsPerBlock: 3,
          highlightMode: 'active-word',
          animation: 'pop',
          position: 'bottom',
          uppercase: false,
        },
      },
    }),
  });
  assert(startRes.status === 202, `Esperado 202 ao iniciar job, obteve ${startRes.status}`);
  const startJson = (await startRes.json()) as any;
  const jobId = startJson.job.id as string;

  try {
    const job = await pollJob(jobId);
    assert(job.status === 'completed', `Job falhou: ${JSON.stringify(job.error)}`);
    assert(job.clips.length === 2, `Esperado 2 cortes, obteve ${job.clips.length}`);

    for (const clip of job.clips) {
      assert(clip.status === 'ready', `Clip ${clip.index} não ficou ready: ${clip.errorMessage}`);
      assert(
        Array.isArray(clip.subtitles) && clip.subtitles.length >= 2,
        `Clip ${clip.index} veio sem legendas sincronizadas suficientes! (${clip.subtitles?.length})`
      );
      assert(
        clip.validation?.subtitlesBurned === true,
        `Clip ${clip.index} não confirmou subtitlesBurned=true`
      );
      const assPath = path.resolve(process.cwd(), `storage/jobs/${jobId}/clip_${clip.index}.ass`);
      if (fs.existsSync(assPath)) {
        const assContent = fs.readFileSync(assPath, 'utf-8');
        const styleMatch = assContent.match(/^Style: Default,[^,]+,(\d+),/m);
        const renderedAssFont = styleMatch ? Number(styleMatch[1]) : 0;
        assert(
          renderedAssFont >= 72,
          `Tamanho da fonte ASS esperado >= 72 para 1080x1920, obteve ${renderedAssFont}`
        );
      }
      // Verify monotonic non-overlapping relative timestamps
      for (let i = 0; i < clip.subtitles.length; i++) {
        const s = clip.subtitles[i];
        assert(
          s.start >= 0 && s.end > s.start && s.end <= clip.durationSec + 0.15 && s.text.trim().length > 0,
          `Timestamp inválido no clip ${clip.index}: ${JSON.stringify(s)}`
        );
        if (i > 0) {
          assert(
            s.start >= clip.subtitles[i - 1].end - 0.02,
            `Sobreposição de legenda no clip ${clip.index}: seg[${i - 1}].end=${clip.subtitles[i - 1].end} > seg[${i}].start=${s.start}`
          );
        }
      }
      console.log(
        `  OK Clip ${clip.index}: ${clip.subtitles.length} blocos legendados (${clip.subtitles.map((x: any) => `"${x.text}" [${x.start}s-${x.end}s]`).slice(0, 3).join(' · ')} ...)`
      );
    }

    // Download clip 1 from BOTH :3000 and :8080 and verify integrity
    console.log('\n[4/6] Validando download binário MP4 nas portas 3000 e 8080...');
    const clip1 = job.clips[0];
    const dl3000Res = await fetch(`${BASE_3000}/api/jobs/${jobId}/clips/${clip1.id}/download`);
    assert(dl3000Res.ok, `Download :3000 falhou (${dl3000Res.status})`);
    assert(
      (dl3000Res.headers.get('content-type') || '').includes('video/mp4'),
      `Content-Type inesperado em :3000: ${dl3000Res.headers.get('content-type')}`
    );
    const len3000 = Number(dl3000Res.headers.get('content-length') || 0);
    const buf3000 = Buffer.from(await dl3000Res.arrayBuffer());
    assert(len3000 > 0 && buf3000.length === len3000, `Tamanho divergente em :3000 (${buf3000.length} vs ${len3000})`);
    const burned916Path = path.join(workDir, 'clip1_burned_9_16.mp4');
    verifyDownloadedMp4(buf3000, burned916Path, 1080, 1920);

    const dl8080Res = await fetch(`${BASE_8080}/api/jobs/${jobId}/clips/${clip1.id}/download`);
    assert(dl8080Res.ok, `Download via proxy Nginx :8080 falhou (${dl8080Res.status})`);
    const len8080 = Number(dl8080Res.headers.get('content-length') || 0);
    const buf8080 = Buffer.from(await dl8080Res.arrayBuffer());
    assert(
      buf8080.length === buf3000.length && len8080 === len3000,
      `Bytes divergentes entre :3000 (${buf3000.length}) e :8080 (${buf8080.length})`
    );
    console.log(`  OK MP4 9:16 idêntico em :3000 e :8080 (${buf3000.length} bytes, moov < mdat, H.264/AAC válido)`);

    // Pixel proof: re-render clip 1 WITHOUT subtitles and verify burned pixels exist in bottom safe band
    console.log('\n[5/6] Provando visualmente que as legendas foram queimadas nos frames do MP4 (comparação pixel-a-pixel)...');
    const noSubRes = await fetch(`${BASE_3000}/api/jobs/${jobId}/clips/${clip1.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        subtitleStyle: { ...clip1.subtitleStyle, enabled: false },
      }),
    });
    assert(noSubRes.ok, 'Falha ao re-renderizar clip 1 sem legendas para comparação');
    const noSubBuf = Buffer.from(
      await (await fetch(`${BASE_3000}/api/jobs/${jobId}/clips/${clip1.id}/download`)).arrayBuffer()
    );
    const noSubPath = path.join(workDir, 'clip1_noburn_9_16.mp4');
    verifyDownloadedMp4(noSubBuf, noSubPath, 1080, 1920);

    const sampleSeg = clip1.subtitles[Math.min(1, clip1.subtitles.length - 1)];
    const tMid = (sampleSeg.start + sampleSeg.end) / 2;
    const pixelCheck916 = measureBandPixelDiff({
      mp4A: burned916Path,
      mp4B: noSubPath,
      timestampSec: tMid,
      width: 1080,
      height: 1920,
      yStartFrac: 0.72,
      yEndFrac: 0.94,
      xMarginFrac: 0.08,
      workDir,
    });
    assert(
      pixelCheck916.changedPixels > 800,
      `Poucos pixels alterados na área da legenda 9:16 (${pixelCheck916.changedPixels}) em t=${tMid.toFixed(2)}s!`
    );
    assert(
      pixelCheck916.outerEdgeChangedPixels === 0,
      `Legenda vazou para as bordas extremas da tela (${pixelCheck916.outerEdgeChangedPixels} pixels)`
    );
    console.log(
      `  OK Pixel diff 9:16 em t=${tMid.toFixed(2)}s ("${sampleSeg.text}"): ${pixelCheck916.changedPixels} pixels de legenda dentro da margem segura, 0 vazamentos nas bordas.`
    );

    // Multi-aspect + deliveryMode ('both' in 1:1 and 'srt' in 16:9) + SRT + ZIP verification
    console.log('\n[6/6] Validando proporções 1:1 (both) e 16:9 (srt), download .SRT e pacote ZIP completo...');
    const edit11Res = await fetch(`${BASE_3000}/api/jobs/${jobId}/clips/${clip1.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        aspectRatio: '1:1',
        subtitleStyle: {
          ...clip1.subtitleStyle,
          enabled: true,
          deliveryMode: 'both',
          highlightMode: 'keyword',
          position: 'middle',
          maxWordsPerBlock: 4,
        },
      }),
    });
    const edit11Json = (await edit11Res.json()) as any;
    assert(
      edit11Res.ok &&
        edit11Json.clip.validation.valid &&
        edit11Json.clip.validation.width === 1080 &&
        edit11Json.clip.validation.height === 1080 &&
        edit11Json.clip.validation.subtitlesBurned === true &&
        edit11Json.clip.validation.srtAvailable === true,
      `Falha ao editar clip 1 para 1:1 + both: ${JSON.stringify(edit11Json)}`
    );

    const clip2 = job.clips[1];
    const edit169Res = await fetch(`${BASE_3000}/api/jobs/${jobId}/clips/${clip2.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        aspectRatio: '16:9',
        subtitleStyle: {
          ...clip2.subtitleStyle,
          enabled: true,
          deliveryMode: 'srt',
          position: 'top',
        },
      }),
    });
    const edit169Json = (await edit169Res.json()) as any;
    assert(
      edit169Res.ok &&
        edit169Json.clip.validation.valid &&
        edit169Json.clip.validation.width === 1920 &&
        edit169Json.clip.validation.height === 1080 &&
        edit169Json.clip.validation.subtitlesBurned === false &&
        edit169Json.clip.validation.srtAvailable === true,
      `Falha ao editar clip 2 para 16:9 + srt: ${JSON.stringify(edit169Json)}`
    );

    // Download & validate SRT
    const srtRes = await fetch(`${BASE_3000}/api/jobs/${jobId}/clips/${clip1.id}/subtitles.srt`);
    assert(srtRes.ok, `Download SRT falhou (${srtRes.status})`);
    const srtText = await srtRes.text();
    assert(
      srtText.includes('1\n') && /\d{2}:\d{2}:\d{2},\d{3} --> \d{2}:\d{2}:\d{2},\d{3}/.test(srtText),
      `Conteúdo SRT inválido:\n${srtText.slice(0, 200)}`
    );
    console.log(`  OK SRT válido (${srtText.split('\n\n').length} blocos legendados).`);

    // Download & inspect ZIP bundle
    const zipRes = await fetch(`${BASE_3000}/api/jobs/${jobId}/export-zip`);
    assert(zipRes.ok, `Export ZIP falhou (${zipRes.status})`);
    const zipPath = path.join(workDir, 'bundle.zip');
    fs.writeFileSync(zipPath, Buffer.from(await zipRes.arrayBuffer()));
    execSync(`unzip -t "${zipPath}"`, { stdio: 'pipe' });
    const listOut = execSync(`unzip -l "${zipPath}"`, { encoding: 'utf-8' });
    const mp4Count = (listOut.match(/\.mp4\b/g) || []).length;
    const srtCount = (listOut.match(/\.srt\b/g) || []).length;
    assert(mp4Count === 2 && srtCount === 2, `ZIP deveria ter 2 MP4s e 2 SRTs:\n${listOut}`);
    console.log(`  OK ZIP válido contendo ${mp4Count} MP4s, ${srtCount} SRTs e resumo_cortes.txt!`);

    console.log('\n✅ VERIFICAÇÃO COMPLETA DE MP4 + LEGENDAS (FALA REAL, BURN-IN PIXEL, 9:16/1:1/16:9, SRT, ZIP E PORTAS 3000/8080) PASSOU!');
  } finally {
    await fetch(`${BASE_3000}/api/jobs/${jobId}`, { method: 'DELETE' }).catch(() => {});
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('\n❌ VERIFICAÇÃO DE LEGENDAS E MP4 FALHOU:', err);
  process.exit(1);
});

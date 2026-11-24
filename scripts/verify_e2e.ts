import { execSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const BASE = process.env.TEST_BASE_URL || 'http://localhost:3000';

function assert(cond: unknown, msg: string): void {
  if (!cond) {
    throw new Error(`ASSERTION FAILED: ${msg}`);
  }
}

function createLongTestVideoMp4(outMp4: string): void {
  console.log(
    '--- Gerando vídeo longo de teste (600s / 10min, 1280x720, H.264 + AAC) via FFmpeg ---'
  );
  // 3 distinct 200-second scenes concatenated = 600s (10 minutes)
  const segMp4s: string[] = [];
  const colors = ['#1E1B4B', '#172554', '#311042'];
  const freqs = [330, 440, 523];

  for (let i = 0; i < 3; i++) {
    const segPath = `/tmp/opuscraft_long_seg_${i}.mp4`;
    execSync(
      `ffmpeg -y -f lavfi -i color=c=${colors[i]}:s=1280x720:r=10:d=200 -f lavfi -i sine=frequency=${freqs[i]}:sample_rate=44100:duration=200 -vf "drawbox=x=120:y=160:w=1040:h=400:color=white@0.12:t=fill,drawtext=text='OPUSCRAFT PARTE ${i + 1}':fontcolor=white:fontsize=54:x=(w-text_w)/2:y=(h-text_h)/2" -c:v libx264 -preset ultrafast -crf 32 -g 30 -pix_fmt yuv420p -c:a aac -b:a 64k -ar 44100 -ac 2 -shortest ${segPath}`,
      { stdio: 'pipe' }
    );
    segMp4s.push(segPath);
  }

  const concatList = '/tmp/opuscraft_long_concat.txt';
  fs.writeFileSync(concatList, segMp4s.map((p) => `file '${p}'`).join('\n'));
  execSync(
    `ffmpeg -y -f concat -safe 0 -i ${concatList} -c copy -movflags +faststart ${outMp4}`,
    { stdio: 'pipe' }
  );

  const probe = JSON.parse(
    execSync(`ffprobe -v error -show_format -show_streams -of json ${outMp4}`, {
      encoding: 'utf-8',
    })
  );
  console.log(
    `Vídeo longo pronto: ${outMp4} (${Number(probe.format.duration).toFixed(2)}s, ${probe.format.size} bytes)`
  );
}

function createShortTestVideoMp4(outMp4: string): void {
  console.log(
    '--- Gerando vídeo curto de teste (60s, 1280x720, H.264 + AAC) via FFmpeg ---'
  );
  execSync(
    `ffmpeg -y -f lavfi -i color=c=#1E1B4B:s=1280x720:r=24:d=60 -f lavfi -i sine=frequency=440:sample_rate=44100:duration=60 -vf "drawbox=x=160:y=180:w=960:h=360:color=white@0.12:t=fill,drawtext=text='LINK DIRETO OPUSCRAFT':fontcolor=white:fontsize=48:x=(w-text_w)/2:y=(h-text_h)/2" -c:v libx264 -preset ultrafast -crf 28 -pix_fmt yuv420p -c:a aac -ar 44100 -ac 2 -movflags +faststart -shortest ${outMp4}`,
    { stdio: 'pipe' }
  );
}

async function pollJobUntilDone(
  jobId: string,
  maxWaitSec = 300
): Promise<any> {
  let lastLabel = '';
  const maxIter = Math.ceil(maxWaitSec / 1.5);
  for (let i = 0; i < maxIter; i++) {
    await new Promise((r) => setTimeout(r, 1500));
    const res = await fetch(`${BASE}/api/jobs/${jobId}`);
    assert(res.ok, `GET /api/jobs/${jobId} retornou ${res.status}`);
    const json = (await res.json()) as any;
    const job = json.job;
    const labelKey = `${job.stage?.stepNumber}:${job.stage?.label}:${job.batchStats?.completed || 0}`;
    if (labelKey !== lastLabel) {
      lastLabel = labelKey;
      console.log(
        `  [Etapa ${job.stage?.stepNumber}/9] ${job.stage?.label} (${job.stage?.progress}%) - ${job.stage?.detail}`
      );
    }
    if (job.status === 'completed' || job.status === 'failed') {
      return job;
    }
  }
  throw new Error(`Timeout aguardando conclusão do job ${jobId}`);
}

async function startTempMediaServer(
  videoPath: string
): Promise<{ server: http.Server; baseUrl: string }> {
  const videoStat = fs.statSync(videoPath);
  const server = http.createServer((req, res) => {
    if (req.url === '/redirect-video') {
      res.writeHead(302, { Location: '/direct-sample.mp4' });
      res.end();
      return;
    }
    if (req.url === '/og-page') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(
        `<!doctype html><html><head><meta property="og:video" content="/direct-sample.mp4"></head><body>Public Video Page</body></html>`
      );
      return;
    }
    if (req.url === '/direct-sample.mp4') {
      res.writeHead(200, {
        'Content-Type': 'video/mp4',
        'Content-Length': String(videoStat.size),
      });
      fs.createReadStream(videoPath).pipe(res);
      return;
    }
    res.writeHead(404);
    res.end('Not found');
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address() as { port: number };
  return { server, baseUrl: `http://127.0.0.1:${addr.port}` };
}

async function main() {
  const longVideoPath = '/tmp/opuscraft_long_10m.mp4';
  const shortVideoPath = '/tmp/opuscraft_short_60s.mp4';
  createLongTestVideoMp4(longVideoPath);
  createShortTestVideoMp4(shortVideoPath);

  const createdJobIds: string[] = [];

  // 1. TESTE UPLOAD + VALIDAÇÃO COMPLETA (6 METADADOS + STAGING)
  console.log('\n[1/8] Testando upload, staging e validação robusta (6 metadados)...');
  const longBlob = new Blob([fs.readFileSync(longVideoPath)], {
    type: 'video/mp4',
  });
  const inspectForm = new FormData();
  inspectForm.append('video', longBlob, 'podcast_longo_10min.mp4');
  const inspectRes = await fetch(`${BASE}/api/inspect-upload`, {
    method: 'POST',
    body: inspectForm,
  });
  const inspectJson = (await inspectRes.json()) as any;
  assert(
    inspectRes.ok && inspectJson.ok && inspectJson.stagedId,
    `Inspect falhou: ${JSON.stringify(inspectJson)}`
  );
  const meta = inspectJson.metadata;
  assert(meta.durationSec >= 595, `Duração esperada >= 595s, obtido ${meta.durationSec}`);
  assert(meta.width === 1280 && meta.height === 720, `Resolução inesperada: ${meta.width}x${meta.height}`);
  assert(
    typeof meta.aspectRatioLabel === 'string' &&
      meta.aspectRatioLabel.includes('16:9'),
    `Proporção esperada 16:9, obtido ${meta.aspectRatioLabel}`
  );
  assert(meta.videoCodec === 'h264', `Video codec esperado h264, obtido ${meta.videoCodec}`);
  assert(meta.audioCodec === 'aac', `Audio codec esperado aac, obtido ${meta.audioCodec}`);
  assert(meta.sizeBytes > 100000, `Tamanho inválido: ${meta.sizeBytes}`);
  console.log(
    `OK: stagedId=${inspectJson.stagedId} | ${meta.durationSec.toFixed(1)}s | ${meta.width}x${meta.height} (${meta.aspectRatioLabel}) | ${meta.videoCodec}/${meta.audioCodec} | ${meta.sizeBytes} bytes`
  );
  const longStagedId = inspectJson.stagedId as string;

  // 2. TESTE IMPORTAÇÃO DIRETA POR LINK (REDIRECT, OG:VIDEO E RESTRIÇÃO)
  console.log('\n[2/8] Testando importação direta por link (HTTP redirect + OpenGraph + restrito)...');
  const mediaServer = await startTempMediaServer(shortVideoPath);
  try {
    // 2a: Direct redirect link
    const impStartRes = await fetch(`${BASE}/api/imports/link`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: `${mediaServer.baseUrl}/redirect-video` }),
    });
    const impStartJson = (await impStartRes.json()) as any;
    assert(impStartRes.status === 202 && impStartJson.task?.importId, 'Falha ao iniciar importação por link');
    let impTask = impStartJson.task;
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 300));
      const pRes = await fetch(`${BASE}/api/imports/${impTask.importId}`);
      const pJson = (await pRes.json()) as any;
      impTask = pJson.task;
      if (impTask.status === 'ready' || impTask.status === 'error') break;
    }
    assert(
      impTask.status === 'ready' && impTask.stagedSource?.stagedId,
      `Importação por link falhou: ${JSON.stringify(impTask)}`
    );
    console.log(
      `OK Link Direto: stagedId=${impTask.stagedSource.stagedId}, ${impTask.stagedSource.metadata.durationSec}s, ${impTask.stagedSource.metadata.width}x${impTask.stagedSource.metadata.height}`
    );

    // 2b: OpenGraph HTML public <meta property="og:video">
    const ogRes = await fetch(`${BASE}/api/imports/link`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: `${mediaServer.baseUrl}/og-page` }),
    });
    const ogJson = (await ogRes.json()) as any;
    let ogTask = ogJson.task;
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 300));
      const pRes = await fetch(`${BASE}/api/imports/${ogTask.importId}`);
      const pJson = (await pRes.json()) as any;
      ogTask = pJson.task;
      if (ogTask.status === 'ready' || ogTask.status === 'error') break;
    }
    assert(
      ogTask.status === 'ready' && ogTask.stagedSource?.stagedId,
      `Importação via og:video falhou: ${JSON.stringify(ogTask)}`
    );
    console.log(`OK OpenGraph og:video: stagedId=${ogTask.stagedSource.stagedId}`);
  } finally {
    mediaServer.server.close();
  }

  // 2c: Restricted link (YouTube) must respect ToS and advise upload
  const ytRes = await fetch(`${BASE}/api/validate-link`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' }),
  });
  const ytJson = (await ytRes.json()) as any;
  assert(ytRes.ok && ytJson.requiresUpload === true, 'Link YouTube deveria exigir upload original');
  console.log(`OK Link Restrito: ${ytJson.origin} -> requiresUpload=true`);

  // 3. TESTE SELEÇÃO INTELIGENTE EM VÍDEO LONGO: 10 CORTES DE 30s DISTRIBUÍDOS
  console.log('\n[3/8] Testando 10 cortes de 30s com distribuição pelo vídeo inteiro (Seleção Inteligente)...');
  const smartStartRes = await fetch(`${BASE}/api/jobs/start`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      stagedId: longStagedId,
      config: {
        clipDurationSec: 30,
        minDuration: 20,
        maxDuration: 35,
        clipCount: 10,
        selectionMode: 'smart',
        aspectRatio: '9:16',
        framing: {
          mode: 'closeup',
          zoom: 1.15,
          cropTop: 0.06,
          cropBottom: 0.06,
          panX: 0,
          panY: -0.05,
          fitWithBlur: false,
        },
        subtitleStyle: {
          enabled: true,
          preset: 'viral',
          fontFamily: 'Liberation Sans',
          fontSize: 24,
          primaryColor: '#FFFFFF',
          highlightColor: '#A855F7',
          backgroundColor: '#090A0F',
          position: 'bottom',
          uppercase: false,
        },
      },
    }),
  });
  const smartStartJson = (await smartStartRes.json()) as any;
  assert(
    smartStartRes.status === 202 && smartStartJson.job?.id,
    `Falha ao iniciar job smart: ${JSON.stringify(smartStartJson)}`
  );
  const smartJobId = smartStartJson.job.id as string;
  createdJobIds.push(smartJobId);

  const smartJob = await pollJobUntilDone(smartJobId, 300);
  assert(
    smartJob.status === 'completed',
    `Job smart falhou: ${JSON.stringify(smartJob.error)}`
  );
  assert(
    smartJob.clips.length === 10,
    `Esperado exatamente 10 cortes no modo smart, obtido ${smartJob.clips.length}`
  );
  assert(
    smartJob.batchStats?.completed === 10,
    `Esperado batchStats.completed=10, obtido ${JSON.stringify(smartJob.batchStats)}`
  );

  // Check full-video distribution (beginning, middle, end) & Viral Score
  const hasEarly = smartJob.clips.some((c: any) => c.startTime < 200);
  const hasMid = smartJob.clips.some((c: any) => c.startTime >= 200 && c.startTime < 400);
  const hasLate = smartJob.clips.some((c: any) => c.startTime >= 400);
  assert(
    hasEarly && hasMid && hasLate,
    `Cortes não foram distribuídos pelo vídeo inteiro! Tempos: ${smartJob.clips.map((c: any) => c.startTime).join(', ')}`
  );
  for (const c of smartJob.clips) {
    assert(
      typeof c.viralAnalysis?.score === 'number' &&
        c.viralAnalysis.score >= 0 &&
        c.viralAnalysis.score <= 100,
      `Score viral inválido no corte ${c.index}: ${JSON.stringify(c.viralAnalysis)}`
    );
    assert(
      c.viralAnalysis.disclaimer && c.viralAnalysis.disclaimer.length > 20,
      'Disclaimer de viralidade ausente'
    );
  }
  console.log(
    `OK 10 cortes distribuídos: tempos=[${smartJob.clips.map((c: any) => `${c.startTime}s(${c.viralAnalysis.score}%)`).join(', ')}]`
  );

  // 4. TESTE DIVISÃO SEQUENCIAL EM VÍDEO DE 10 MINUTOS: 20 CORTES CONSECUTIVOS DE 30s
  console.log('\n[4/8] Testando 20 cortes consecutivos de 30s no modo Divisão Sequencial...');
  const seqInspectForm = new FormData();
  seqInspectForm.append('video', longBlob, 'aula_sequencial_10min.mp4');
  const seqInspectJson = (await (
    await fetch(`${BASE}/api/inspect-upload`, {
      method: 'POST',
      body: seqInspectForm,
    })
  ).json()) as any;
  assert(seqInspectJson.stagedId, 'Falha ao fazer stage do vídeo para modo sequencial');

  const seqStartRes = await fetch(`${BASE}/api/jobs/start`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      stagedId: seqInspectJson.stagedId,
      config: {
        clipDurationSec: 30,
        minDuration: 30,
        maxDuration: 30,
        clipCount: 20,
        selectionMode: 'sequential',
        aspectRatio: '9:16',
        framing: {
          mode: 'auto',
          zoom: 1.05,
          cropTop: 0,
          cropBottom: 0,
          panX: 0,
          panY: 0,
          fitWithBlur: false,
        },
        subtitleStyle: {
          enabled: false,
          preset: 'clean',
          fontFamily: 'Liberation Sans',
          fontSize: 22,
          primaryColor: '#FFFFFF',
          highlightColor: '#A855F7',
          backgroundColor: '#090A0F',
          position: 'bottom',
          uppercase: false,
        },
      },
    }),
  });
  const seqStartJson = (await seqStartRes.json()) as any;
  assert(seqStartRes.status === 202 && seqStartJson.job?.id, 'Falha ao iniciar job sequencial');
  const seqJobId = seqStartJson.job.id as string;
  createdJobIds.push(seqJobId);

  const seqJob = await pollJobUntilDone(seqJobId, 360);
  assert(seqJob.status === 'completed', `Job sequencial falhou: ${JSON.stringify(seqJob.error)}`);
  assert(
    seqJob.clips.length === 20,
    `Esperado 20 partes sequenciais, obtido ${seqJob.clips.length}`
  );
  assert(
    seqJob.batchStats?.completed === 20,
    `Esperado batchStats.completed=20, obtido ${JSON.stringify(seqJob.batchStats)}`
  );
  for (let i = 1; i < seqJob.clips.length; i++) {
    const prev = seqJob.clips[i - 1];
    const curr = seqJob.clips[i];
    assert(
      Math.abs(curr.startTime - prev.endTime) < 0.15,
      `Parte ${i + 1} (${curr.startTime}s) não segue imediatamente parte ${i} (${prev.endTime}s)`
    );
  }
  console.log(
    `OK 20 partes sequenciais contínuas de 30s geradas e validadas (${seqJob.clips[0].startTime}s -> ${seqJob.clips[19].endTime}s)!`
  );

  // 5. TESTE RECORTE VERTICAL, ZOOM E CROP TOP/BOTTOM (1080x1920)
  console.log('\n[5/8] Testando recorte vertical 9:16 com zoom (1.35x) e cropTop/cropBottom (8%)...');
  const targetClip = smartJob.clips[0];
  const editRes = await fetch(`${BASE}/api/jobs/${smartJobId}/clips/${targetClip.id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      title: 'Corte Vertical Zoom Crop',
      aspectRatio: '9:16',
      framing: {
        mode: 'custom',
        zoom: 1.35,
        cropTop: 0.08,
        cropBottom: 0.08,
        panX: 0.1,
        panY: -0.05,
        fitWithBlur: false,
      },
      subtitles: [
        {
          id: 's1',
          start: 0.2,
          end: 4.5,
          text: 'Corte vertical 1080x1920 com zoom',
          keywords: ['1080x1920'],
        },
      ],
    }),
  });
  const editJson = (await editRes.json()) as any;
  assert(
    editRes.ok && editJson.clip?.validation?.valid,
    `Falha ao editar zoom/crop vertical: ${JSON.stringify(editJson)}`
  );
  assert(
    editJson.clip.validation.width === 1080 &&
      editJson.clip.validation.height === 1920,
    `Esperado 1080x1920 para fonte 720p, obtido ${editJson.clip.validation.width}x${editJson.clip.validation.height}`
  );
  console.log(
    `OK Render vertical: ${editJson.clip.validation.width}x${editJson.clip.validation.height} (${editJson.clip.validation.sizeBytes} bytes)`
  );

  // 6. TESTE DOWNLOAD INDIVIDUAL MP4 + MOOV ATOM + FFPROBE
  console.log('\n[6/8] Testando download individual MP4, moov atom e decodificação FFmpeg...');
  const dlRes = await fetch(
    `${BASE}/api/jobs/${smartJobId}/clips/${targetClip.id}/download`
  );
  assert(dlRes.ok, `Download falhou: ${dlRes.status}`);
  const dlBuf = Buffer.from(await dlRes.arrayBuffer());
  const dlPath = `/tmp/opuscraft_dl_test.mp4`;
  fs.writeFileSync(dlPath, dlBuf);
  const moovIdx = dlBuf.indexOf(Buffer.from('moov'));
  const mdatIdx = dlBuf.indexOf(Buffer.from('mdat'));
  assert(moovIdx > 0 && moovIdx < mdatIdx, 'moov atom deve vir antes de mdat');
  execSync(`ffmpeg -v error -i ${dlPath} -f null -`, { stdio: 'pipe' });
  console.log(`OK MP4 individual íntegro (${dlBuf.length} bytes, moov@${moovIdx} < mdat@${mdatIdx})`);

  // 7. TESTE EXPORTAÇÃO DE CORTES SELECIONADOS EM ZIP E ZIP COMPLETO
  console.log('\n[7/8] Testando exportação de cortes selecionados (3 de 10) e ZIP completo (10 de 10)...');
  const selectedIds = smartJob.clips.slice(0, 3).map((c: any) => c.id);
  const selQs = encodeURIComponent(selectedIds.join(','));
  const selVerify = await fetch(
    `${BASE}/api/jobs/${smartJobId}/verify-zip?clipIds=${selQs}`
  );
  const selVerifyJson = (await selVerify.json()) as any;
  assert(
    selVerify.ok && selVerifyJson.clipCount === 3,
    `Esperado 3 cortes selecionados no verify-zip, obtido ${JSON.stringify(selVerifyJson)}`
  );

  const selZipRes = await fetch(
    `${BASE}/api/jobs/${smartJobId}/export-zip?clipIds=${selQs}`
  );
  assert(selZipRes.ok, `Export ZIP selecionado falhou: ${selZipRes.status}`);
  const selZipPath = '/tmp/opuscraft_selected.zip';
  fs.writeFileSync(selZipPath, Buffer.from(await selZipRes.arrayBuffer()));
  execSync(`unzip -t ${selZipPath}`, { stdio: 'pipe' });
  const selExtractDir = '/tmp/opuscraft_sel_extract';
  fs.rmSync(selExtractDir, { recursive: true, force: true });
  fs.mkdirSync(selExtractDir, { recursive: true });
  execSync(`unzip -o ${selZipPath} -d ${selExtractDir}`, { stdio: 'pipe' });
  const selMp4s = fs.readdirSync(selExtractDir).filter((f) => f.endsWith('.mp4'));
  assert(
    selMp4s.length === 3,
    `ZIP selecionado deveria conter exatamente 3 MP4s, encontrou ${selMp4s.length}`
  );

  // Full ZIP (all 10 clips)
  const fullZipRes = await fetch(`${BASE}/api/jobs/${smartJobId}/export-zip`);
  assert(fullZipRes.ok, `Export ZIP completo falhou: ${fullZipRes.status}`);
  const fullZipPath = '/tmp/opuscraft_full.zip';
  fs.writeFileSync(fullZipPath, Buffer.from(await fullZipRes.arrayBuffer()));
  execSync(`unzip -t ${fullZipPath}`, { stdio: 'pipe' });
  const fullExtractDir = '/tmp/opuscraft_full_extract';
  fs.rmSync(fullExtractDir, { recursive: true, force: true });
  fs.mkdirSync(fullExtractDir, { recursive: true });
  execSync(`unzip -o ${fullZipPath} -d ${fullExtractDir}`, { stdio: 'pipe' });
  const fullFiles = fs.readdirSync(fullExtractDir);
  const fullMp4s = fullFiles.filter((f) => f.endsWith('.mp4'));
  assert(
    fullMp4s.length === 10 && fullFiles.includes('resumo_cortes.txt'),
    `ZIP completo deveria conter 10 MP4s + resumo_cortes.txt, encontrou ${fullMp4s.length}`
  );
  console.log(
    `OK ZIP Selecionado (3 MP4s) e ZIP Completo (10 MP4s + resumo_cortes.txt) validados!`
  );

  // 8. TESTE ARQUIVO CORROMPIDO / ERRO DE VALIDAÇÃO DIAGNÓSTICO
  console.log('\n[8/8] Testando erro diagnóstico em arquivo MP4 corrompido...');
  const badForm = new FormData();
  badForm.append(
    'video',
    new Blob(['corrupted mp4 header padding '.repeat(80)], {
      type: 'video/mp4',
    }),
    'corrompido.mp4'
  );
  const badRes = await fetch(`${BASE}/api/inspect-upload`, {
    method: 'POST',
    body: badForm,
  });
  const badJson = (await badRes.json()) as any;
  assert(
    badRes.status === 422 &&
      typeof badJson.error === 'string' &&
      badJson.error.length > 20,
    `Erro diagnóstico inesperado: ${JSON.stringify(badJson)}`
  );
  console.log(`OK Erro detalhado: "${badJson.error}"`);

  // Cleanup test jobs and tmp artifacts
  for (const id of createdJobIds) {
    await fetch(`${BASE}/api/jobs/${id}`, { method: 'DELETE' });
  }
  console.log('\n✅ TODOS OS 8 BLOCOS DE TESTES REAIS PASSARAM COM SUCESSO!');
}

main().catch((err) => {
  console.error('\n❌ TESTE E2E FALHOU:', err);
  process.exit(1);
});

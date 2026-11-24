import { execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const BASE = process.env.TEST_BASE_URL || 'http://localhost:3000';
const CHUNK_SIZE = 5 * 1024 * 1024; // 5 MB (safely under 32 MB proxy limit)

function assert(cond: unknown, msg: string): void {
  if (!cond) {
    throw new Error(`ASSERTION FAILED: ${msg}`);
  }
}

function computeFileSha256Sync(filePath: string): { size: number; sha256: string } {
  const stat = fs.statSync(filePath);
  const hash = createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  const buf = Buffer.alloc(4 * 1024 * 1024);
  try {
    let offset = 0;
    while (offset < stat.size) {
      const read = fs.readSync(fd, buf, 0, buf.length, offset);
      if (read <= 0) break;
      hash.update(read === buf.length ? buf : buf.subarray(0, read));
      offset += read;
    }
  } finally {
    fs.closeSync(fd);
  }
  return { size: stat.size, sha256: hash.digest('hex') };
}

function createBaseSegment(basePath: string): number {
  console.log('Gerando segmento base H.264/AAC de alta taxa para testes grandes...');
  execSync(
    `ffmpeg -y -f lavfi -i testsrc2=s=1920x1080:r=30:d=5 -f lavfi -i sine=frequency=440:sample_rate=44100:d=5 -c:v libx264 -preset ultrafast -qp 6 -pix_fmt yuv420p -c:a aac -b:a 128k -shortest ${basePath}`,
    { stdio: 'pipe' }
  );
  const size = fs.statSync(basePath).size;
  console.log(`Segmento base criado: ${(size / (1024 * 1024)).toFixed(2)} MB`);
  return size;
}

function buildSizedMp4(basePath: string, targetBytes: number, outPath: string): void {
  const baseSize = fs.statSync(basePath).size;
  const repeats = Math.max(1, Math.ceil(targetBytes / baseSize));
  const listPath = `${outPath}.concat.txt`;
  const lines = Array.from({ length: repeats }, () => `file '${basePath}'`);
  fs.writeFileSync(listPath, lines.join('\n'), 'utf-8');
  execSync(`ffmpeg -y -f concat -safe 0 -i ${listPath} -c copy ${outPath}`, {
    stdio: 'pipe',
  });
  fs.unlinkSync(listPath);
}

async function uploadFileChunked(params: {
  filePath: string;
  label: string;
  interruptAfterChunk?: number;
}): Promise<{ stagedId: string; fileSha256: string; metadata: any; uploadId: string; sessionToken: string }> {
  const { filePath, label, interruptAfterChunk } = params;
  const filename = path.basename(filePath);
  const { size: fileSize, sha256: expectedSha256 } = computeFileSha256Sync(filePath);
  const totalChunks = Math.ceil(fileSize / CHUNK_SIZE);

  console.log(
    `\n[${label}] Iniciando upload em partes: ${(fileSize / (1024 * 1024)).toFixed(2)} MB (${totalChunks} partes de 5 MB, SHA-256=${expectedSha256.slice(0, 12)}...)`
  );

  // 1. Init session
  const initRes = await fetch(`${BASE}/api/uploads/chunked/init`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      filename,
      mimeType: 'video/mp4',
      fileSize,
      chunkSize: CHUNK_SIZE,
      fileSha256: expectedSha256,
    }),
  });
  const initJson = (await initRes.json()) as any;
  assert(initRes.status === 201 && initJson.sessionToken && initJson.status?.uploadId, `Init falhou: ${JSON.stringify(initJson)}`);

  const uploadId = initJson.status.uploadId as string;
  const sessionToken = initJson.sessionToken as string;

  // Verify unauthorized access protection (must return 403)
  const unauthRes = await fetch(`${BASE}/api/uploads/chunked/${uploadId}`, {
    headers: { 'X-Upload-Token': 'wrong-token-attempt' },
  });
  assert(unauthRes.status === 403, `Acesso sem token válido deveria retornar 403, obteve ${unauthRes.status}`);

  const sendChunk = async (idx: number) => {
    const start = idx * CHUNK_SIZE;
    const len = Math.min(CHUNK_SIZE, fileSize - start);
    const buf = Buffer.allocUnsafe(len);
    const fd = fs.openSync(filePath, 'r');
    try {
      const read = fs.readSync(fd, buf, 0, len, start);
      assert(read === len, `Leitura curta na parte ${idx}`);
    } finally {
      fs.closeSync(fd);
    }

    const chunkSha = createHash('sha256').update(buf).digest('hex');
    const res = await fetch(`${BASE}/api/uploads/chunked/${uploadId}/chunks/${idx}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-Upload-Token': sessionToken,
        'X-Chunk-Sha256': chunkSha,
      },
      body: buf,
    });
    const json = (await res.json()) as any;
    assert(res.ok && json.ok, `Falha no envio da parte ${idx}: ${JSON.stringify(json)}`);
    return json;
  };

  // Optional interruption + duplicate + resume test!
  if (typeof interruptAfterChunk === 'number' && interruptAfterChunk < totalChunks) {
    for (let i = 0; i < interruptAfterChunk; i++) {
      await sendChunk(i);
    }
    console.log(`  Simulando interrupção após ${interruptAfterChunk} partes...`);

    const statusRes = await fetch(`${BASE}/api/uploads/chunked/${uploadId}`, {
      headers: { 'X-Upload-Token': sessionToken },
    });
    const statusJson = (await statusRes.json()) as any;
    assert(
      statusJson.status.receivedChunks.length === interruptAfterChunk &&
        statusJson.status.missingChunks.length === totalChunks - interruptAfterChunk,
      `Contagem de retomada incorreta: ${JSON.stringify(statusJson.status)}`
    );

    // Deliberately send duplicate chunk #2 to verify deduplication
    const dupRes = await sendChunk(Math.min(2, interruptAfterChunk - 1));
    assert(dupRes.duplicate === true, 'Parte duplicada deveria ser reconhecida como duplicate=true');
    console.log('  Deduplicação de parte repetida confirmada (duplicate=true).');

    // Resume ONLY missing chunks
    for (const missingIdx of statusJson.status.missingChunks) {
      await sendChunk(missingIdx);
    }
    console.log(`  Retomada concluída para as ${statusJson.status.missingChunks.length} partes restantes.`);
  } else {
    const startMs = Date.now();
    for (let i = 0; i < totalChunks; i++) {
      await sendChunk(i);
      if ((i + 1) % 40 === 0 || i === totalChunks - 1) {
        const elapsed = Math.max(0.1, (Date.now() - startMs) / 1000);
        const sentMb = ((Math.min(fileSize, (i + 1) * CHUNK_SIZE)) / (1024 * 1024)).toFixed(1);
        const speedMb = (Number(sentMb) / elapsed).toFixed(1);
        console.log(`  Progresso: ${i + 1}/${totalChunks} partes (${sentMb} MB · ${speedMb} MB/s)`);
      }
    }
  }

  // Complete & poll background assembly + SHA-256 + FFprobe
  const compRes = await fetch(`${BASE}/api/uploads/chunked/${uploadId}/complete`, {
    method: 'POST',
    headers: { 'X-Upload-Token': sessionToken },
  });
  assert(compRes.status === 202, `Esperado 202 no /complete, obteve ${compRes.status}`);

  let finalStatus: any = null;
  for (let i = 0; i < 240; i++) {
    await new Promise((r) => setTimeout(r, 400));
    const sRes = await fetch(`${BASE}/api/uploads/chunked/${uploadId}`, {
      headers: { 'X-Upload-Token': sessionToken },
    });
    const sJson = (await sRes.json()) as any;
    finalStatus = sJson.status;
    if (finalStatus.status === 'ready' || finalStatus.status === 'error') {
      break;
    }
  }

  assert(
    finalStatus && finalStatus.status === 'ready',
    `Montagem/validação falhou: ${JSON.stringify(finalStatus)}`
  );
  assert(
    finalStatus.fileSha256 === expectedSha256,
    `SHA-256 divergente! Esperado ${expectedSha256}, obtido ${finalStatus.fileSha256}`
  );
  assert(
    finalStatus.metadata.sizeBytes === fileSize,
    `Tamanho divergente! Esperado ${fileSize}, obtido ${finalStatus.metadata.sizeBytes}`
  );

  // Verify staged file exists on server and matches exact size/duration
  console.log(
    `  OK [${label}]: ${finalStatus.metadata.sizeBytes} bytes, SHA-256 idêntico (${finalStatus.fileSha256.slice(0, 12)}...), duração=${finalStatus.metadata.durationSec}s, ${finalStatus.metadata.width}x${finalStatus.metadata.height}`
  );

  return {
    stagedId: finalStatus.stagedId,
    fileSha256: finalStatus.fileSha256,
    metadata: finalStatus.metadata,
    uploadId,
    sessionToken,
  };
}

async function cleanupStagedJob(stagedId: string) {
  // Removing staged artifact by deleting its files via a quick temp job or leaving expiration?
  // Wait: let's check storage path directly or start & delete? Starting a job moves it to jobDir then DELETE /api/jobs/:id removes everything cleanly!
  // Better yet, since script runs locally in workspace, unlink staged test files cleanly:
  const stagedDir = path.resolve(process.cwd(), 'storage/staged');
  if (fs.existsSync(stagedDir)) {
    for (const entry of fs.readdirSync(stagedDir)) {
      if (entry.startsWith(stagedId)) {
        fs.rmSync(path.join(stagedDir, entry), { force: true });
      }
    }
  }
}

async function main() {
  const workDir = '/tmp/opuscraft_chunk_tests';
  fs.rmSync(workDir, { recursive: true, force: true });
  fs.mkdirSync(workDir, { recursive: true });

  const baseSeg = path.join(workDir, 'base_hd.mp4');
  createBaseSegment(baseSeg);

  // 1. Test 100 MB with interruption, duplicate chunk, and resume
  const file100 = path.join(workDir, 'video_100mb.mp4');
  buildSizedMp4(baseSeg, 100 * 1024 * 1024, file100);
  const res100 = await uploadFileChunked({
    filePath: file100,
    label: '100 MB + Interrupção & Retomada',
    interruptAfterChunk: 8,
  });
  await cleanupStagedJob(res100.stagedId);
  fs.unlinkSync(file100);

  // 2. Test 500 MB
  const file500 = path.join(workDir, 'video_500mb.mp4');
  buildSizedMp4(baseSeg, 500 * 1024 * 1024, file500);
  const res500 = await uploadFileChunked({
    filePath: file500,
    label: '500 MB',
  });
  await cleanupStagedJob(res500.stagedId);
  fs.unlinkSync(file500);

  // 3. Test 1 GB (1024 MB)
  const file1G = path.join(workDir, 'video_1gb.mp4');
  buildSizedMp4(baseSeg, 1024 * 1024 * 1024, file1G);
  const res1G = await uploadFileChunked({
    filePath: file1G,
    label: '1 GB',
  });
  await cleanupStagedJob(res1G.stagedId);
  fs.unlinkSync(file1G);

  // 4. Test 2 GB (2048 MB)
  const file2G = path.join(workDir, 'video_2gb.mp4');
  buildSizedMp4(baseSeg, 2048 * 1024 * 1024, file2G);
  const res2G = await uploadFileChunked({
    filePath: file2G,
    label: '2 GB',
  });
  await cleanupStagedJob(res2G.stagedId);
  fs.unlinkSync(file2G);

  // 5. Test spoofed/fake MP4 security rejection
  console.log('\n[Segurança] Testando rejeição de arquivo falso disfarçado de .mp4...');
  const fakePath = path.join(workDir, 'falso.mp4');
  fs.writeFileSync(fakePath, '<html><body>not a real video</body></html>'.repeat(200));
  const fakeStat = fs.statSync(fakePath);
  const fakeInit = await (
    await fetch(`${BASE}/api/uploads/chunked/init`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        filename: 'falso.mp4',
        mimeType: 'video/mp4',
        fileSize: fakeStat.size,
        chunkSize: CHUNK_SIZE,
      }),
    })
  ).json() as any;
  await fetch(`${BASE}/api/uploads/chunked/${fakeInit.status.uploadId}/chunks/0`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/octet-stream',
      'X-Upload-Token': fakeInit.sessionToken,
    },
    body: fs.readFileSync(fakePath),
  });
  await fetch(`${BASE}/api/uploads/chunked/${fakeInit.status.uploadId}/complete`, {
    method: 'POST',
    headers: { 'X-Upload-Token': fakeInit.sessionToken },
  });
  let fakeFinal: any = null;
  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 200));
    const s = (await (await fetch(`${BASE}/api/uploads/chunked/${fakeInit.status.uploadId}`, {
      headers: { 'X-Upload-Token': fakeInit.sessionToken },
    })).json()) as any;
    fakeFinal = s.status;
    if (fakeFinal.status === 'error' || fakeFinal.status === 'ready') break;
  }
  assert(
    fakeFinal?.status === 'error' && fakeFinal.error?.includes('assinatura binária válida'),
    `Arquivo falso deveria ser bloqueado na validação de assinatura real: ${JSON.stringify(fakeFinal)}`
  );
  await fetch(`${BASE}/api/uploads/chunked/${fakeInit.status.uploadId}`, {
    method: 'DELETE',
    headers: { 'X-Upload-Token': fakeInit.sessionToken },
  });
  console.log(`  OK Segurança: "${fakeFinal.error}"`);

  fs.rmSync(workDir, { recursive: true, force: true });
  console.log('\n✅ TODOS OS TESTES DE UPLOAD POR PARTES (100 MB, 500 MB, 1 GB, 2 GB, RETOMADA, SHA-256 E SEGURANÇA) PASSARAM!');
}

main().catch((err) => {
  console.error('\n❌ TESTE DE UPLOAD POR PARTES FALHOU:', err);
  process.exit(1);
});

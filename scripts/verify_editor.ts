import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const BASE_URL = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';
const TEMP_VIDEO = '/tmp/opuscraft_editor_test_source.mp4';
const TEMP_DL = '/tmp/opuscraft_editor_test_download.mp4';

function assert(cond: unknown, msg: string): void {
  if (!cond) {
    throw new Error(`ASSERTION FAILED: ${msg}`);
  }
}

function runCmd(cmd: string, args: string[]): { code: number; stdout: string; stderr: string } {
  const res = spawnSync(cmd, args, { encoding: 'utf-8' });
  return {
    code: res.status ?? -1,
    stdout: res.stdout || '',
    stderr: res.stderr || '',
  };
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const text = await res.text();
  let parsed: Record<string, unknown> = {};
  try {
    parsed = text ? JSON.parse(text) : {};
  } catch {
    throw new Error(`Non-JSON response (${res.status}) from ${url}: ${text.slice(0, 200)}`);
  }
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} from ${url}: ${parsed.error || text}`);
  }
  return parsed as T;
}

async function main() {
  console.log('1. Generating 12s synthetic H.264/AAC source MP4...');
  const gen = runCmd('ffmpeg', [
    '-y',
    '-f',
    'lavfi',
    '-i',
    'testsrc=duration=12:size=1280x720:rate=30',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:duration=12:sample_rate=44100',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-b:a',
    '128k',
    '-movflags',
    '+faststart',
    TEMP_VIDEO,
  ]);
  assert(gen.code === 0 && fs.existsSync(TEMP_VIDEO), `FFmpeg source gen failed: ${gen.stderr}`);

  const stat = fs.statSync(TEMP_VIDEO);
  console.log(`   Source generated: ${stat.size} bytes`);

  console.log('2. Uploading source via chunked upload API...');
  const initData = await fetchJson<{
    sessionToken: string;
    status: { uploadId: string; chunkSize: number; totalChunks: number };
  }>(`${BASE_URL}/api/uploads/chunked/init`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      filename: 'editor_test_source.mp4',
      mimeType: 'video/mp4',
      fileSize: stat.size,
      chunkSize: 5 * 1024 * 1024,
    }),
  });

  const buf = fs.readFileSync(TEMP_VIDEO);
  for (let i = 0; i < initData.status.totalChunks; i++) {
    const start = i * initData.status.chunkSize;
    const end = Math.min(buf.length, start + initData.status.chunkSize);
    const chunkRes = await fetch(
      `${BASE_URL}/api/uploads/chunked/${initData.status.uploadId}/chunks/${i}`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream',
          'X-Upload-Token': initData.sessionToken,
        },
        body: buf.subarray(start, end),
      }
    );
    assert(chunkRes.ok, `Chunk ${i} upload failed (${chunkRes.status})`);
  }

  await fetchJson(`${BASE_URL}/api/uploads/chunked/${initData.status.uploadId}/complete`, {
    method: 'POST',
    headers: { 'X-Upload-Token': initData.sessionToken },
  });

  let stagedId = '';
  for (let i = 0; i < 40; i++) {
    const st = await fetchJson<{
      status: { status: string; stagedId?: string; error?: string };
    }>(`${BASE_URL}/api/uploads/chunked/${initData.status.uploadId}`, {
      headers: { 'X-Upload-Token': initData.sessionToken },
    });
    if (st.status.status === 'ready' && st.status.stagedId) {
      stagedId = st.status.stagedId;
      break;
    }
    if (st.status.status === 'error') {
      throw new Error(`Chunk assembly failed: ${st.status.error}`);
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  assert(stagedId, 'Staged ID was not produced');

  console.log('3. Starting processing job...');
  const startJob = await fetchJson<{ job: { id: string } }>(`${BASE_URL}/api/jobs/start`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      stagedId,
      config: {
        clipDurationSec: 11,
        minDuration: 10,
        maxDuration: 12,
        clipCount: 1,
        selectionMode: 'sequential',
        aspectRatio: '9:16',
      },
    }),
  });
  const jobId = startJob.job.id;
  console.log(`   Job started: ${jobId}`);

  let jobRecord: any = null;
  for (let i = 0; i < 120; i++) {
    const res = await fetchJson<{ job: any }>(`${BASE_URL}/api/jobs/${jobId}`);
    if (res.job.status === 'completed') {
      jobRecord = res.job;
      break;
    }
    if (res.job.status === 'failed') {
      throw new Error(`Job failed: ${res.job.error?.message}`);
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  assert(jobRecord && jobRecord.clips.length >= 1, 'Job did not complete with clips');

  const clip = jobRecord.clips[0];
  const origDuration = clip.durationSec;
  const origTitle = clip.title;
  console.log(`   Original clip ready: ${clip.id} ("${origTitle}", ${origDuration}s)`);

  const backupPath = path.resolve('storage', 'jobs', jobId, clip.originalOutputFilename || `clip_${clip.index}.original.mp4`);
  assert(fs.existsSync(backupPath), `Original backup MP4 missing at ${backupPath}`);
  assert(Boolean(clip.originalSnapshot), 'originalSnapshot was not captured');

  console.log('4. Synthesizing studio BGM preset & verifying stream...');
  const bgmResp = await fetchJson<{ track: any }>(`${BASE_URL}/api/jobs/${jobId}/audio-presets`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ presetId: 'lofi' }),
  });
  assert(bgmResp.track?.filename, 'BGM track filename missing');
  const audioStreamRes = await fetch(`${BASE_URL}/api/jobs/${jobId}/audio/${bgmResp.track.filename}`);
  assert(audioStreamRes.ok, `Audio stream HTTP ${audioStreamRes.status}`);
  const audioBytes = await audioStreamRes.arrayBuffer();
  assert(audioBytes.byteLength > 10000, `Audio stream too small: ${audioBytes.byteLength}`);
  console.log(`   BGM preset "${bgmResp.track.name}" verified (${audioBytes.byteLength} bytes)`);

  console.log('5. Testing draft autosave (PATCH /draft) & reload (GET /draft)...');
  const splitSegments = [
    { id: 'vseg_a', sourceStart: 0, sourceEnd: 3.2, removed: false },
    { id: 'vseg_mid', sourceStart: 3.2, sourceEnd: 7.2, removed: true },
    { id: 'vseg_b', sourceStart: 7.2, sourceEnd: 11.0, removed: false },
  ];
  const draftPayload = {
    title: 'Corte Editado E2E',
    description: 'Teste de rascunho e renderização',
    aspectRatio: '9:16',
    framing: { mode: 'custom', zoom: 1.25, cropTop: 0.04, cropBottom: 0.04, panX: 0.1, panY: -0.05, fitWithBlur: false },
    subtitleStyle: {
      ...clip.subtitleStyle,
      enabled: true,
      deliveryMode: 'burned',
      fontSize: 44,
      alignment: 'left',
    },
    subtitles: [
      { id: 'sub_1', start: 0.3, end: 2.8, text: 'Legenda corrigida manualmente', keywords: ['corrigida'] },
      { id: 'sub_2', start: 3.1, end: 6.4, text: 'Segunda frase após corte do meio', keywords: ['meio'] },
    ],
    segments: splitSegments,
    textOverlays: [
      {
        id: 'txt_1',
        text: 'TITULO NO TOPO',
        start: 0.2,
        end: 6.5,
        xPct: 50,
        yPct: 18,
        fontSize: 36,
        fontFamily: 'Liberation Sans',
        color: '#FFFFFF',
        backgroundColor: '#7C3AED',
        bold: true,
        alignment: 'center',
      },
    ],
    audioSettings: {
      videoVolume: 0.75,
      videoMuted: false,
      bgm: { ...bgmResp.track, volume: 0.35, startOffsetSec: 0, fadeOutSec: 1.2, loop: true },
    },
  };

  await fetchJson(`${BASE_URL}/api/jobs/${jobId}/clips/${clip.id}/draft`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(draftPayload),
  });

  const editFilePath = path.resolve('storage', 'jobs', jobId, 'edits', `${clip.id}.json`);
  assert(fs.existsSync(editFilePath), `Draft file missing at ${editFilePath}`);

  const loadedDraft = await fetchJson<{ draft: any; originalSnapshot: any }>(
    `${BASE_URL}/api/jobs/${jobId}/clips/${clip.id}/draft`
  );
  assert(loadedDraft.draft?.title === 'Corte Editado E2E', 'Draft title mismatch on reload');
  assert(loadedDraft.draft?.subtitleStyle?.alignment === 'left', 'Draft alignment mismatch');
  assert(loadedDraft.draft?.subtitleStyle?.fontSize === 44, 'Draft fontSize mismatch');
  assert(loadedDraft.originalSnapshot?.title === origTitle, 'Original snapshot mutated!');
  console.log('   Draft isolation & reload verified.');

  console.log('6. Exporting edited MP4 (multi-segment concat + BGM + overlays + subtitles)...');
  const exportRes = await fetchJson<{ clip: any; job: any }>(
    `${BASE_URL}/api/jobs/${jobId}/clips/${clip.id}`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(draftPayload),
    }
  );

  const exportedClip = exportRes.clip;
  assert(exportedClip.status === 'ready', `Exported clip status: ${exportedClip.status}`);
  assert(exportedClip.validation?.valid === true, `Exported MP4 invalid: ${exportedClip.validation?.error}`);
  assert(exportedClip.validation?.subtitlesBurned === true, 'Subtitles not burned');
  assert(exportedClip.validation?.overlaysBurned === true, 'Text overlays not burned');
  assert(
    Math.abs(exportedClip.validation.durationSec - 7.0) < 0.7,
    `Expected ~7.0s edited duration after removing 4s middle segment, got ${exportedClip.validation.durationSec}s`
  );

  console.log(`   Exported MP4 verified: ${exportedClip.validation.width}x${exportedClip.validation.height}, duration=${exportedClip.validation.durationSec}s, size=${exportedClip.validation.sizeBytes}B`);

  console.log('7. Downloading exported MP4 & decoding with FFmpeg...');
  const dlRes = await fetch(`${BASE_URL}/api/jobs/${jobId}/clips/${clip.id}/download`);
  assert(dlRes.ok, `Download failed HTTP ${dlRes.status}`);
  const dlBuf = Buffer.from(await dlRes.arrayBuffer());
  fs.writeFileSync(TEMP_DL, dlBuf);
  assert(dlBuf.subarray(4, 8).toString('ascii') === 'ftyp', 'Downloaded file missing ftyp signature');
  const decCheck = runCmd('ffmpeg', ['-v', 'error', '-i', TEMP_DL, '-f', 'null', '-']);
  assert(decCheck.code === 0, `FFmpeg decode check failed: ${decCheck.stderr}`);
  console.log('   Download & FFmpeg full decode check passed.');

  console.log('8. Restoring original clip (POST /restore)...');
  const restoreRes = await fetchJson<{ clip: any }>(
    `${BASE_URL}/api/jobs/${jobId}/clips/${clip.id}/restore`,
    { method: 'POST' }
  );
  assert(!fs.existsSync(editFilePath), 'Draft file was not deleted upon restore');
  assert(restoreRes.clip.title === origTitle, `Title not restored: ${restoreRes.clip.title}`);
  assert(restoreRes.clip.hasSavedDraft === false, 'hasSavedDraft should be false after restore');
  assert(restoreRes.clip.validation?.valid === true, 'Restored MP4 failed integrity check');
  assert(
    Math.abs(restoreRes.clip.validation.durationSec - origDuration) < 0.7,
    `Restored duration ${restoreRes.clip.validation.durationSec}s != original ${origDuration}s`
  );
  console.log('   Original clip restored cleanly.');

  console.log('9. Cleaning up test job and temp files...');
  await fetchJson(`${BASE_URL}/api/jobs/${jobId}`, { method: 'DELETE' });
  if (fs.existsSync(TEMP_VIDEO)) fs.unlinkSync(TEMP_VIDEO);
  if (fs.existsSync(TEMP_DL)) fs.unlinkSync(TEMP_DL);

  console.log('ALL EDITOR E2E VERIFICATIONS PASSED!');
}

main().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});

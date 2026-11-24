import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import fs from 'node:fs';
import path from 'node:path';
import {
  extractAudioSegmentMp3,
  extractSampleFramesJpeg,
} from './ffmpegService.ts';
import type {
  ClipFraming,
  CutConfig,
  VideoMetadata,
  ViralAnalysis,
} from '../types.ts';

export const VIRAL_DISCLAIMER =
  'Estimativa baseada em critérios editoriais de retenção e estrutura de conteúdo. Não representa garantia de alcance nem previsão real do algoritmo das plataformas.';

function getAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error(
      'GEMINI_API_KEY não configurada no servidor. Configure sua chave no painel Secrets ou no arquivo .env para habilitar transcrição e análise com IA.'
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function classifyGeminiError(err: unknown): Error {
  const msg = err instanceof Error ? err.message : String(err);
  if (
    msg.includes('API_KEY_INVALID') ||
    msg.includes('PERMISSION_DENIED') ||
    msg.includes('403') ||
    msg.includes('401')
  ) {
    return new Error(
      'Chave da API Gemini inválida ou sem permissão. Verifique a variável GEMINI_API_KEY no painel Settings > Secrets.'
    );
  }
  if (msg.includes('RESOURCE_EXHAUSTED') || msg.includes('429')) {
    return new Error(
      'Limite de requisições da API Gemini atingido (429). Aguarde alguns instantes e tente novamente.'
    );
  }
  if (msg.includes('NOT_FOUND') || msg.includes('404')) {
    return new Error(
      `Modelo de IA solicitado não encontrado na API Gemini (${msg}).`
    );
  }
  return new Error(`Falha na comunicação com a IA: ${msg}`);
}

async function withRetry<T>(fn: () => Promise<T>, retries = 2): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      const msg = err instanceof Error ? err.message : String(err);
      const isRateLimit = msg.includes('429') || msg.includes('RESOURCE_EXHAUSTED');
      const isTransient =
        isRateLimit ||
        msg.includes('503') ||
        msg.includes('UNAVAILABLE') ||
        msg.includes('500') ||
        msg.includes('ECONNRESET') ||
        msg.includes('fetch failed');
      if (!isTransient || attempt === retries) {
        break;
      }
      const delayMs = isRateLimit ? 4000 * (attempt + 1) : 2000 * (attempt + 1);
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
  throw classifyGeminiError(lastErr);
}

async function generateWithFallback(
  ai: GoogleGenAI,
  models: string[],
  buildRequest: (model: string) => Parameters<typeof ai.models.generateContent>[0]
) {
  let lastErr: unknown;
  for (let i = 0; i < models.length; i++) {
    const model = models[i];
    try {
      return await withRetry(
        () => ai.models.generateContent(buildRequest(model)),
        1
      );
    } catch (err) {
      lastErr = err;
      const msg = err instanceof Error ? err.message : String(err);
      const canFallback =
        i < models.length - 1 &&
        (msg.includes('404') ||
          msg.includes('NOT_FOUND') ||
          msg.includes('não encontrado') ||
          msg.includes('503') ||
          msg.includes('UNAVAILABLE') ||
          msg.includes('429') ||
          msg.includes('RESOURCE_EXHAUSTED') ||
          msg.includes('Limite de requisições'));
      if (!canFallback) {
        throw err;
      }
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

async function buildAudioPart(ai: GoogleGenAI, audioPath: string) {
  const stat = fs.statSync(audioPath);
  if (stat.size <= 14 * 1024 * 1024) {
    const base64 = fs.readFileSync(audioPath).toString('base64');
    return {
      inlineData: {
        mimeType: 'audio/mp3',
        data: base64,
      },
    };
  }
  const uploaded = await ai.files.upload({
    file: audioPath,
    config: { mimeType: 'audio/mp3' },
  });
  return {
    fileData: {
      fileUri: uploaded.uri,
      mimeType: uploaded.mimeType || 'audio/mp3',
    },
  };
}

export async function transcribePortugueseAudio(
  audioPath: string,
  durationSec?: number,
  workDir?: string
): Promise<string> {
  const ai = getAiClient();
  if (!fs.existsSync(audioPath)) {
    return '';
  }

  // For very long videos (> 15 min), transcribe in 7-minute chunks for reliable full-video coverage
  const totalDur = durationSec || 0;
  if (totalDur > 900 && workDir) {
    const chunkSec = 420;
    const transcripts: string[] = [];
    for (let start = 0; start < totalDur; start += chunkSec) {
      const segLen = Math.min(chunkSec, totalDur - start);
      const segPath = path.join(workDir, `transcribe_chunk_${Math.round(start)}.mp3`);
      const ok = await extractAudioSegmentMp3(audioPath, start, segLen, segPath);
      if (!ok) continue;
      try {
        const audioPart = await buildAudioPart(ai, segPath);
        const response = await generateWithFallback(
          ai,
          ['gemini-4-hydrogen', 'gemini-3.1-flash-lite', 'gemini-2.5-flash'],
          (model) => ({
            model,
            contents: {
              parts: [
                audioPart,
                {
                  text: 'Transcreva todo o áudio falado de forma fiel, preferencialmente em português brasileiro quando houver fala nesse idioma, com pontuação natural. Se não houver nenhuma fala audível, responda apenas "[SEM FALA AUDÍVEL]".',
                },
              ],
            },
          })
        );
        const text = (response.text || '').trim();
        if (text && text !== '[SEM FALA AUDÍVEL]') {
          transcripts.push(`[${Math.round(start)}s-${Math.round(start + segLen)}s] ${text}`);
        }
      } catch {
        // Skip failed chunk without breaking remaining timeline chunks
      } finally {
        try {
          fs.unlinkSync(segPath);
        } catch {
          // ignore
        }
      }
    }
    return transcripts.join('\n');
  }

  const audioPart = await buildAudioPart(ai, audioPath);
  const prompt =
    'Transcreva todo o áudio falado em português brasileiro de forma fiel, com pontuação natural. Se não houver fala audível, responda apenas "[SEM FALA AUDÍVEL]".';

  const response = await generateWithFallback(
    ai,
    ['gemini-4-hydrogen', 'gemini-3.1-flash-lite', 'gemini-2.5-flash'],
    (model) => ({
      model,
      contents: {
        parts: [audioPart, { text: prompt }],
      },
    })
  );

  const text = (response.text || '').trim();
  if (text === '[SEM FALA AUDÍVEL]') return '';
  return text;
}

export interface AnalyzedClipProposal {
  title: string;
  description: string;
  startTime: number;
  endTime: number;
  transcript: string;
  justification: string;
  viralAnalysis: ViralAnalysis;
}

export interface AnalyzedSegment {
  start: number;
  end: number;
  text: string;
  keywords: string[];
}

export interface AiAnalysisOutput {
  segments: AnalyzedSegment[];
  clips: AnalyzedClipProposal[];
  warningMessage?: string;
}

export async function transcribeClipSubtitlesTimed(params: {
  audioPath: string;
  clipIndex: number;
  startTime: number;
  endTime: number;
  maxWordsPerBlock?: number;
  workDir: string;
}): Promise<{ segments: AnalyzedSegment[]; transcript: string }> {
  const {
    audioPath,
    clipIndex,
    startTime,
    endTime,
    maxWordsPerBlock = 5,
    workDir,
  } = params;
  const clipDuration = Math.max(1, endTime - startTime);
  if (!fs.existsSync(audioPath)) {
    return { segments: [], transcript: '' };
  }

  const segMp3 = path.join(workDir, `clip_sub_${clipIndex}_${Date.now()}.mp3`);
  const ok = await extractAudioSegmentMp3(
    audioPath,
    startTime,
    clipDuration,
    segMp3
  );
  if (!ok) {
    return { segments: [], transcript: '' };
  }

  try {
    const ai = getAiClient();
    const audioPart = await buildAudioPart(ai, segMp3);
    const wordCap = Math.max(2, Math.min(8, Math.round(maxWordsPerBlock)));
    const prompt = `Você é um especialista em legendagem e sincronização precisa de fala para vídeos curtos.

Este arquivo de áudio tem duração EXATA de ${clipDuration.toFixed(2)} segundos (de 0.00s até ${clipDuration.toFixed(2)}s).

TAREFA:
Ouça o áudio frame a frame e gere legendas exatamente sincronizadas com a fala audível:
1. "transcript": transcrição integral fiel do trecho falado. Se não houver fala audível, retorne "".
2. "segments": array de blocos curtos de legenda (2 a ${wordCap} palavras por bloco) cobrindo TODAS as frases faladas do início ao fim deste áudio:
   - "start": tempo exato de início da fala do bloco em segundos (0.00 <= start < end <= ${clipDuration.toFixed(2)}).
   - "end": tempo exato de término da fala do bloco em segundos (sem sobrepor o próximo bloco).
   - "text": palavras exatamente como foram ditas (com pontuação natural e acentuação correta).
   - "keywords": 1 a 2 palavras-chave impactantes presentes exatamente dentro de "text" para destaque visual.

REGRAS DE PRECISÃO:
- Nunca copie frases fora deste áudio.
- Não antecipe nem atrase os timestamps em relação ao som falado real.
- Se houver pausas ou silêncio, respeite os intervalos reais entre falas.
- Se não houver nenhuma fala audível, retorne transcript: "" e segments: [].`;

    const response = await generateWithFallback(
      ai,
      ['gemini-4-hydrogen', 'gemini-3.1-flash-lite', 'gemini-2.5-flash'],
      (model) => ({
        model,
        contents: { parts: [audioPart, { text: prompt }] },
        config: {
          ...(model === 'gemini-4-hydrogen'
            ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
            : {}),
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              transcript: { type: Type.STRING },
              segments: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    start: { type: Type.NUMBER },
                    end: { type: Type.NUMBER },
                    text: { type: Type.STRING },
                    keywords: {
                      type: Type.ARRAY,
                      items: { type: Type.STRING },
                    },
                  },
                  required: ['start', 'end', 'text', 'keywords'],
                },
              },
            },
            required: ['transcript', 'segments'],
          },
        },
      })
    );

    const rawText = (response.text || '').trim();
    if (!rawText) return { segments: [], transcript: '' };
    const parsed = JSON.parse(rawText) as {
      transcript?: string;
      segments?: Array<Partial<AnalyzedSegment>>;
    };

    const rawSegs = (parsed.segments || [])
      .map((s) => ({
        start: Math.max(0, Math.min(clipDuration - 0.15, Number(s.start) || 0)),
        end: Math.max(0.15, Math.min(clipDuration, Number(s.end) || 0.5)),
        text: String(s.text || '').trim().replace(/\s+/g, ' '),
        keywords: Array.isArray(s.keywords)
          ? s.keywords.map((k) => String(k).trim()).filter(Boolean)
          : [],
      }))
      .filter((s) => s.text.length > 0 && s.end > s.start + 0.08)
      .sort((a, b) => a.start - b.start);

    // Ensure non-overlapping monotonic timestamps within clipDuration
    const cleanSegs: AnalyzedSegment[] = [];
    for (const seg of rawSegs) {
      const prev = cleanSegs[cleanSegs.length - 1];
      let start = seg.start;
      let end = seg.end;
      if (prev && start < prev.end) {
        if (prev.end - prev.start > 0.35 && start > prev.start + 0.25) {
          prev.end = Math.round(start * 100) / 100;
        } else {
          start = prev.end;
        }
      }
      if (end <= start + 0.1) {
        end = Math.min(clipDuration, start + 0.4);
      }
      if (end > start + 0.08) {
        cleanSegs.push({
          start: Math.round(start * 100) / 100,
          end: Math.round(end * 100) / 100,
          text: seg.text,
          keywords: seg.keywords,
        });
      }
    }

    const joinedTranscript =
      (parsed.transcript || '').trim() ||
      cleanSegs.map((s) => s.text).join(' ');

    return {
      segments: cleanSegs,
      transcript: joinedTranscript,
    };
  } finally {
    try {
      fs.unlinkSync(segMp3);
    } catch {
      // ignore
    }
  }
}

function normalizeViralAnalysis(raw: Partial<ViralAnalysis> | undefined): ViralAnalysis {
  const score = Math.max(0, Math.min(100, Math.round(Number(raw?.score) || 65)));
  const reasons = Array.isArray(raw?.reasons)
    ? raw!.reasons.map((r) => String(r).trim()).filter(Boolean)
    : [];
  const suggestions = Array.isArray(raw?.suggestions)
    ? raw!.suggestions.map((s) => String(s).trim()).filter(Boolean)
    : [];

  return {
    score,
    reasons:
      reasons.length > 0
        ? reasons
        : ['Estrutura narrativa compatível com vídeos curtos.'],
    suggestions:
      suggestions.length > 0
        ? suggestions
        : score < 75
        ? ['Adicione uma frase de gancho mais direta nos 3 primeiros segundos para elevar a retenção.']
        : ['Mantenha as legendas visíveis nos primeiros segundos para reforçar o gancho.'],
    disclaimer: VIRAL_DISCLAIMER,
  };
}

async function analyzeWindowWithAi(params: {
  ai: GoogleGenAI;
  audioPart?: Record<string, unknown>;
  windowStart: number;
  windowEnd: number;
  totalDuration: number;
  clipDurationSec: number;
  targetClipsInWindow: number;
  verbatimTranscript: string;
  sequentialSlices?: Array<{ startTime: number; endTime: number }>;
}): Promise<{ segments: AnalyzedSegment[]; clips: AnalyzedClipProposal[] }> {
  const {
    ai,
    audioPart,
    windowStart,
    windowEnd,
    clipDurationSec,
    targetClipsInWindow,
    verbatimTranscript,
    sequentialSlices,
  } = params;

  const isSequential = Boolean(sequentialSlices && sequentialSlices.length > 0);

  const prompt = isSequential
    ? `Você é um editor sênior de vídeos curtos (YouTube Shorts, TikTok, Reels).

Analise o intervalo de ${windowStart.toFixed(2)}s até ${windowEnd.toFixed(2)}s do vídeo.
Transcrição disponível:
"""
${verbatimTranscript || '(Vídeo sem fala ou áudio instrumental)'}
"""

Os cortes SEQUENCIAIS já estão definidos nos intervalos exatos abaixo:
${sequentialSlices!
  .map((s, i) => `- Parte ${i + 1}: startTime=${s.startTime.toFixed(2)}, endTime=${s.endTime.toFixed(2)}`)
  .join('\n')}

TAREFAS OBRIGATÓRIAS:
1. "segments": Gere legendas sincronizadas em português alinhadas aos trechos falados dentro de [${windowStart.toFixed(2)}, ${windowEnd.toFixed(2)}]. Blocos curtos de 3 a 7 palavras, "start" e "end" em segundos absolutos do vídeo, e 1-2 "keywords" por bloco. Se não houver fala, retorne [].
2. "clips": Para CADA UMA das ${sequentialSlices!.length} partes listadas acima (mantendo exatamente os mesmos startTime e endTime):
   - "title": título claro e atrativo em português (máx 65 chars).
   - "description": descrição para Shorts/Reels/TikTok.
   - "startTime" e "endTime": exatamente os da parte correspondente.
   - "transcript": transcrição daquele trecho.
   - "justification": resumo do assunto abordado nesta parte.
   - "viralAnalysis": avaliação de Potencial de Viralização (0 a 100%) considerando força dos primeiros segundos, curiosidade, pergunta/situação interessante, retenção, clareza, ritmo da fala, surpresa, comentários, compartilhamento e começo/conclusão coerentes:
     - "score": inteiro de 0 a 100
     - "reasons": 2 a 4 motivos objetivos ligados ao conteúdo
     - "suggestions": 1 a 3 sugestões práticas de melhoria (especialmente se score < 75)`
    : `Você é um editor sênior de vídeos curtos (YouTube Shorts, TikTok, Reels).

Analise o trecho do vídeo entre ${windowStart.toFixed(2)}s e ${windowEnd.toFixed(2)}s (duração da janela: ${(windowEnd - windowStart).toFixed(2)}s).
Transcrição disponível:
"""
${verbatimTranscript || '(Vídeo sem fala ou áudio instrumental)'}
"""

REGRAS OBRIGATÓRIAS (MODO SELEÇÃO INTELIGENTE):
1. "segments": Gere legendas sincronizadas em português alinhadas exatamente ao áudio falado dentro de [${windowStart.toFixed(2)}, ${windowEnd.toFixed(2)}], em blocos curtos (3 a 7 palavras), com tempos absolutos "start" e "end" e 1-2 "keywords". Se não houver fala, retorne [].
2. "clips": Selecione ${targetClipsInWindow} melhores momentos DISTINTOS dentro da janela [${windowStart.toFixed(2)}, ${windowEnd.toFixed(2)}]:
   - NÃO selecione trechos repetitivos nem praticamente iguais ou sobrepostos.
   - Distribua as escolhas ao longo de toda a janela [${windowStart.toFixed(2)}s..${windowEnd.toFixed(2)}s], evitando concentrar tudo só no começo.
   - Respeite a duração configurada de aproximadamente ${clipDurationSec} segundos por corte (tolerância de +/- 20%, sempre dentro da janela).
   - Priorize trechos com início claro/gancho forte, desenvolvimento e conclusão coerente.
   - Para cada corte forneça:
     - "title": título atrativo em português (máx 65 chars)
     - "description": descrição pronta para publicar
     - "startTime" e "endTime": números em segundos dentro de [${windowStart.toFixed(2)}, ${windowEnd.toFixed(2)}]
     - "transcript": transcrição do trecho
     - "justification": justificativa editorial do corte
     - "viralAnalysis": pontuação de 0 a 100% baseada em força dos primeiros segundos, curiosidade, pergunta/situação interessante, retenção, clareza, ritmo, surpresa, potencial de comentários/compartilhamento e coerência início-fim, com "score" (0..100), "reasons" (lista) e "suggestions" (lista).`;

  const parts: Array<Record<string, unknown>> = [];
  if (audioPart) parts.push(audioPart);
  parts.push({ text: prompt });

  const response = await generateWithFallback(
    ai,
    ['gemini-4-hydrogen', 'gemini-3.1-flash-lite', 'gemini-2.5-flash'],
    (model) => ({
      model,
      contents: { parts },
      config: {
        ...(model === 'gemini-4-hydrogen'
          ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
          : {}),
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            segments: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  start: { type: Type.NUMBER },
                  end: { type: Type.NUMBER },
                  text: { type: Type.STRING },
                  keywords: {
                    type: Type.ARRAY,
                    items: { type: Type.STRING },
                  },
                },
                required: ['start', 'end', 'text', 'keywords'],
              },
            },
            clips: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  title: { type: Type.STRING },
                  description: { type: Type.STRING },
                  startTime: { type: Type.NUMBER },
                  endTime: { type: Type.NUMBER },
                  transcript: { type: Type.STRING },
                  justification: { type: Type.STRING },
                  viralAnalysis: {
                    type: Type.OBJECT,
                    properties: {
                      score: { type: Type.NUMBER },
                      reasons: {
                        type: Type.ARRAY,
                        items: { type: Type.STRING },
                      },
                      suggestions: {
                        type: Type.ARRAY,
                        items: { type: Type.STRING },
                      },
                    },
                    required: ['score', 'reasons', 'suggestions'],
                  },
                },
                required: [
                  'title',
                  'description',
                  'startTime',
                  'endTime',
                  'transcript',
                  'justification',
                  'viralAnalysis',
                ],
              },
            },
          },
          required: ['segments', 'clips'],
        },
      },
    })
  );

  const rawText = (response.text || '').trim();
  if (!rawText) {
    throw new Error('A IA retornou resposta vazia durante a análise.');
  }

  const parsed = JSON.parse(rawText) as {
    segments?: Array<Partial<AnalyzedSegment>>;
    clips?: Array<Partial<AnalyzedClipProposal>>;
  };

  const segments: AnalyzedSegment[] = (parsed.segments || [])
    .map((seg) => ({
      start: Math.max(windowStart, Math.min(windowEnd - 0.1, Number(seg.start) || windowStart)),
      end: Math.max(windowStart + 0.15, Math.min(windowEnd, Number(seg.end) || windowStart + 1)),
      text: String(seg.text || '').trim(),
      keywords: Array.isArray(seg.keywords)
        ? seg.keywords.map((k) => String(k).trim()).filter(Boolean)
        : [],
    }))
    .filter((s) => s.text.length > 0 && s.end > s.start);

  const clips: AnalyzedClipProposal[] = (parsed.clips || []).map((c, idx) => {
    const seqTarget = sequentialSlices?.[idx];
    const startTime = seqTarget
      ? seqTarget.startTime
      : Math.max(windowStart, Math.min(windowEnd - 2, Number(c.startTime) || windowStart));
    const endTime = seqTarget
      ? seqTarget.endTime
      : Math.max(startTime + 2, Math.min(windowEnd, Number(c.endTime) || Math.min(windowEnd, startTime + clipDurationSec)));

    return {
      title: String(c.title || `Corte ${idx + 1}`).trim().slice(0, 80),
      description: String(c.description || '').trim(),
      startTime: Math.round(startTime * 100) / 100,
      endTime: Math.round(endTime * 100) / 100,
      transcript: String(c.transcript || '').trim(),
      justification: String(c.justification || '').trim(),
      viralAnalysis: normalizeViralAnalysis(c.viralAnalysis),
    };
  });

  return { segments, clips };
}

export async function analyzeAndIdentifyClips(params: {
  audioPath?: string;
  hasAudio: boolean;
  verbatimTranscript: string;
  sourceMeta: VideoMetadata;
  config: CutConfig;
  workDir: string;
}): Promise<AiAnalysisOutput> {
  const ai = getAiClient();
  const {
    audioPath,
    hasAudio,
    verbatimTranscript,
    sourceMeta,
    config,
    workDir,
  } = params;
  const duration = sourceMeta.durationSec;

  const targetClipDur = Math.max(
    5,
    Math.min(
      duration,
      config.clipDurationSec || config.customDuration || config.minDuration || 60
    )
  );

  // Max non-overlapping cuts of targetClipDur possible in the video
  const maxPossibleSequential = Math.max(1, Math.floor(duration / targetClipDur));
  const hasTrailingRemainder =
    duration - maxPossibleSequential * targetClipDur >= Math.max(5, targetClipDur * 0.35);
  const totalPossibleSequential = hasTrailingRemainder
    ? maxPossibleSequential + 1
    : maxPossibleSequential;

  let desiredCount: number;
  if (config.clipCount === 'all') {
    desiredCount = totalPossibleSequential;
  } else if (config.clipCount === 'auto') {
    desiredCount = Math.max(1, Math.min(12, Math.round(duration / Math.max(25, targetClipDur))));
  } else {
    desiredCount = Math.max(1, Math.round(config.clipCount));
  }

  let warningMessage: string | undefined;

  // MODE 1: SEQUENTIAL DIVISION (consecutive non-skipping slices)
  if (config.selectionMode === 'sequential') {
    const slices: Array<{ startTime: number; endTime: number }> = [];
    for (let cursor = 0; cursor < duration && slices.length < desiredCount; cursor += targetClipDur) {
      const end = Math.min(duration, cursor + targetClipDur);
      if (end - cursor < 3 && slices.length > 0) break;
      slices.push({
        startTime: Math.round(cursor * 100) / 100,
        endTime: Math.round(end * 100) / 100,
      });
    }

    if (
      config.clipCount !== 'all' &&
      config.clipCount !== 'auto' &&
      slices.length < desiredCount
    ) {
      warningMessage = `Foram solicitados ${desiredCount} cortes de ${targetClipDur}s, mas a duração total do vídeo (${Math.round(duration)}s) comportou ${slices.length} partes sequenciais.`;
    }

    // Batch AI analysis in groups of up to 10 sequential slices across full timeline
    const batchSize = 10;
    const allSegments: AnalyzedSegment[] = [];
    const allClips: AnalyzedClipProposal[] = [];

    for (let i = 0; i < slices.length; i += batchSize) {
      if (i > 0) {
        await new Promise((r) => setTimeout(r, 1000));
      }
      const group = slices.slice(i, i + batchSize);
      const wStart = group[0].startTime;
      const wEnd = group[group.length - 1].endTime;

      let audioPart: Record<string, unknown> | undefined;
      // Only attach audio segment if speech transcript exists and audio is useful for timestamping subtitles
      if (
        hasAudio &&
        audioPath &&
        fs.existsSync(audioPath) &&
        verbatimTranscript.trim().length > 0
      ) {
        const segMp3 = path.join(workDir, `win_seq_${i}.mp3`);
        const extracted = await extractAudioSegmentMp3(
          audioPath,
          wStart,
          Math.max(1, wEnd - wStart),
          segMp3
        );
        if (extracted) {
          audioPart = await buildAudioPart(ai, segMp3);
          try {
            fs.unlinkSync(segMp3);
          } catch {
            // ignore
          }
        }
      }

      const batchOut = await analyzeWindowWithAi({
        ai,
        audioPart,
        windowStart: wStart,
        windowEnd: wEnd,
        totalDuration: duration,
        clipDurationSec: targetClipDur,
        targetClipsInWindow: group.length,
        verbatimTranscript,
        sequentialSlices: group,
      });

      allSegments.push(...batchOut.segments);
      allClips.push(...batchOut.clips);
    }

    return {
      segments: allSegments.sort((a, b) => a.start - b.start),
      clips: allClips,
      warningMessage,
    };
  }

  // MODE 2: SMART FULL-VIDEO SELECTION (distributed across entire video, non-repetitive)
  const feasibleSmartCount = Math.min(desiredCount, Math.max(1, Math.floor(duration / Math.max(8, targetClipDur * 0.7))));
  if (
    config.clipCount !== 'auto' &&
    config.clipCount !== 'all' &&
    desiredCount > feasibleSmartCount
  ) {
    warningMessage = `O vídeo de ${Math.round(duration)}s não possui extensão suficiente para ${desiredCount} cortes distintos de ${targetClipDur}s sem repetir ou sobrepor trechos. Foram selecionados ${feasibleSmartCount} melhores momentos distribuídos pelo vídeo inteiro.`;
  }

  const targetCount = feasibleSmartCount;
  // Split entire video into balanced temporal windows so beginning, middle, and end are all analyzed!
  const desiredWindows =
    duration >= 180 && targetCount >= 6
      ? 3
      : Math.ceil(targetCount / 5);
  const windowCount = Math.min(
    4,
    Math.max(1, desiredWindows),
    Math.max(1, Math.floor(duration / Math.max(20, targetClipDur)))
  );
  const windowDuration = duration / windowCount;

  const allSegments: AnalyzedSegment[] = [];
  const candidateClips: AnalyzedClipProposal[] = [];

  for (let w = 0; w < windowCount; w++) {
    if (w > 0) {
      await new Promise((r) => setTimeout(r, 800));
    }
    const wStart = w * windowDuration;
    const wEnd = w === windowCount - 1 ? duration : (w + 1) * windowDuration;
    const remainingNeeded = targetCount - candidateClips.length;
    const remainingWindows = windowCount - w;
    const clipsForWindow = Math.max(
      1,
      Math.ceil(remainingNeeded / remainingWindows)
    );

    let audioPart: Record<string, unknown> | undefined;
    if (
      hasAudio &&
      audioPath &&
      fs.existsSync(audioPath) &&
      (verbatimTranscript.trim().length > 0 || duration <= 120)
    ) {
      const segMp3 = path.join(workDir, `win_smart_${w}.mp3`);
      const extracted = await extractAudioSegmentMp3(
        audioPath,
        wStart,
        Math.max(1, wEnd - wStart),
        segMp3
      );
      if (extracted) {
        audioPart = await buildAudioPart(ai, segMp3);
        try {
          fs.unlinkSync(segMp3);
        } catch {
          // ignore
        }
      }
    }

    const windowOut = await analyzeWindowWithAi({
      ai,
      audioPart,
      windowStart: wStart,
      windowEnd: wEnd,
      totalDuration: duration,
      clipDurationSec: targetClipDur,
      targetClipsInWindow: clipsForWindow,
      verbatimTranscript,
    });

    allSegments.push(...windowOut.segments);

    // Deduplicate against previously accepted clips (prevent heavy overlap > 30%)
    for (const proposed of windowOut.clips) {
      const overlaps = candidateClips.some((existing) => {
        const overlapStart = Math.max(existing.startTime, proposed.startTime);
        const overlapEnd = Math.min(existing.endTime, proposed.endTime);
        const overlapLen = Math.max(0, overlapEnd - overlapStart);
        const minLen = Math.min(
          existing.endTime - existing.startTime,
          proposed.endTime - proposed.startTime
        );
        return overlapLen > minLen * 0.3;
      });
      if (!overlaps) {
        candidateClips.push(proposed);
      }
    }
  }

  // Clamp durations neatly around requested targetClipDur
  const finalClips = candidateClips
    .slice(0, targetCount)
    .map((clip) => {
      let s = Math.max(0, Math.min(duration - 3, clip.startTime));
      let e = Math.max(s + 3, Math.min(duration, clip.endTime));
      const curDur = e - s;
      const minAllow = Math.max(5, targetClipDur * 0.75);
      const maxAllow = Math.min(duration, targetClipDur * 1.25);

      if (curDur < minAllow && duration >= minAllow) {
        e = Math.min(duration, s + targetClipDur);
        if (e - s < minAllow) {
          s = Math.max(0, e - targetClipDur);
        }
      } else if (curDur > maxAllow) {
        e = s + targetClipDur;
      }

      return {
        ...clip,
        startTime: Math.round(s * 100) / 100,
        endTime: Math.round(e * 100) / 100,
      };
    })
    .sort((a, b) => a.startTime - b.startTime);

  if (finalClips.length === 0) {
    throw new Error(
      'Não foi possível identificar momentos distintos suficientes dentro da duração do vídeo para a configuração escolhida.'
    );
  }

  return {
    segments: allSegments.sort((a, b) => a.start - b.start),
    clips: finalClips,
    warningMessage,
  };
}

export async function detectSmartVerticalFraming(params: {
  videoPath: string;
  startTime: number;
  endTime: number;
  workDir: string;
  sourceMeta: VideoMetadata;
}): Promise<ClipFraming> {
  const { videoPath, startTime, endTime, workDir, sourceMeta } = params;
  const fallback: ClipFraming = {
    mode: 'auto',
    zoom: sourceMeta.width > sourceMeta.height ? 1.12 : 1.04,
    cropTop: 0.04,
    cropBottom: 0.04,
    panX: 0,
    panY: -0.1,
    fitWithBlur: false,
  };

  try {
    const ai = getAiClient();
    const mid = startTime + (endTime - startTime) * 0.5;
    const t1 = startTime + (endTime - startTime) * 0.15;
    const framePaths = await extractSampleFramesJpeg(
      videoPath,
      [t1, mid],
      workDir
    );
    if (framePaths.length === 0) return fallback;

    const imageParts = framePaths.map((fp) => ({
      inlineData: {
        mimeType: 'image/jpeg',
        data: fs.readFileSync(fp).toString('base64'),
      },
    }));

    const response = await generateWithFallback(
      ai,
      ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'],
      (model) => ({
        model,
        contents: {
          parts: [
            ...imageParts,
            {
              text: 'Analise estes frames de vídeo para recorte vertical 9:16. Identifique a posição horizontal do assunto/rosto principal ("centerX" de 0.0 esquerda a 1.0 direita, 0.5 centro), posição vertical da cabeça/assunto ("centerY" de 0.0 topo a 1.0 base), e se há texto importante no topo ("hasTopText") ou na base ("hasBottomText"). Responda em JSON.',
            },
          ],
        },
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              centerX: { type: Type.NUMBER },
              centerY: { type: Type.NUMBER },
              hasTopText: { type: Type.BOOLEAN },
              hasBottomText: { type: Type.BOOLEAN },
            },
            required: ['centerX', 'centerY', 'hasTopText', 'hasBottomText'],
          },
        },
      })
    );

    for (const fp of framePaths) {
      try {
        fs.unlinkSync(fp);
      } catch {
        // ignore
      }
    }

    const parsed = JSON.parse((response.text || '{}').trim()) as {
      centerX?: number;
      centerY?: number;
      hasTopText?: boolean;
      hasBottomText?: boolean;
    };

    const cx = Math.max(0.15, Math.min(0.85, Number(parsed.centerX ?? 0.5)));
    const cy = Math.max(0.15, Math.min(0.85, Number(parsed.centerY ?? 0.4)));
    const panX = Math.round((cx - 0.5) * 2 * 100) / 100;
    const panY = Math.round((cy - 0.5) * 2 * 100) / 100;

    return {
      mode: 'auto',
      zoom: parsed.hasTopText || parsed.hasBottomText ? 1.02 : 1.12,
      cropTop: parsed.hasTopText ? 0 : 0.04,
      cropBottom: parsed.hasBottomText ? 0 : 0.04,
      panX,
      panY,
      fitWithBlur: false,
    };
  } catch {
    return fallback;
  }
}

import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Camera,
  Captions,
  Copy,
  Film,
  Loader2,
  Music,
  Plus,
  RotateCcw,
  Scissors,
  Trash2,
  Type,
  Upload,
  Volume2,
  VolumeX,
} from 'lucide-react';
import React, { useRef, useState } from 'react';
import {
  createStudioBgmPreset,
  updateClipCoverFromFrame,
  uploadClipAudioAsset,
  uploadClipCoverImage,
} from '../../services/apiClient';
import {
  DEFAULT_FRAMING,
  DEFAULT_SUBTITLE_STYLE,
  type AspectRatioOption,
  type BgmPresetId,
  type ClipAudioSettings,
  type ClipFraming,
  type FramingMode,
  type SubtitleAlignment,
  type SubtitleAnimation,
  type SubtitleDeliveryMode,
  type SubtitleFont,
  type SubtitleHighlightMode,
  type SubtitlePosition,
  type SubtitlePreset,
  type SubtitleSegment,
  type SubtitleStyle,
  type TextOverlayItem,
  type TimelineVideoSegment,
} from '../../types/opuscraft';

export type InspectorTab = 'video' | 'subtitles' | 'texts' | 'audio';

interface EditorPropertiesPanelProps {
  jobId: string;
  clipId?: string;
  coverImageUrl?: string;
  currentSourceTimeSec?: number;
  onCoverUpdated?: (job: import('../../types/opuscraft').JobRecord) => void;
  activeTab: InspectorTab;
  onChangeTab: (tab: InspectorTab) => void;
  fixedBannerTitle?: string;
  title: string;
  onChangeTitle: (v: string) => void;
  description: string;
  onChangeDescription: (v: string) => void;
  aspectRatio: AspectRatioOption;
  onChangeAspectRatio: (ratio: AspectRatioOption) => void;
  framing: ClipFraming;
  onChangeFraming: (f: ClipFraming) => void;
  segments: TimelineVideoSegment[];
  selectedSegmentId: string | null;
  onSelectSegment: (id: string) => void;
  onUpdateSegmentRange: (id: string, sourceStart: number, sourceEnd: number) => void;
  onSplitAtPlayhead: () => void;
  onRemoveSegment: (id: string) => void;
  onRestoreSegment: (id: string) => void;
  maxSourceDuration: number;
  clipDuration: number;
  subtitleStyle: SubtitleStyle;
  onChangeSubtitleStyle: (style: SubtitleStyle) => void;
  subtitles: SubtitleSegment[];
  selectedSubtitleId: string | null;
  onSelectSubtitle: (id: string) => void;
  onSeek: (timeSec: number) => void;
  onAddSubtitle: () => void;
  onUpdateSubtitle: (id: string, patch: Partial<SubtitleSegment>) => void;
  onRemoveSubtitle: (id: string) => void;
  textOverlays: TextOverlayItem[];
  selectedOverlayId: string | null;
  onSelectOverlay: (id: string) => void;
  onAddTextOverlay: () => void;
  onDuplicateOverlay: (id: string) => void;
  onUpdateOverlay: (id: string, patch: Partial<TextOverlayItem>) => void;
  onRemoveOverlay: (id: string) => void;
  audioSettings: ClipAudioSettings;
  onChangeAudioSettings: (audio: ClipAudioSettings) => void;
  onNotifyError: (msg: string) => void;
}

export const EditorPropertiesPanel: React.FC<EditorPropertiesPanelProps> = ({
  jobId,
  clipId,
  coverImageUrl,
  currentSourceTimeSec = 0,
  onCoverUpdated,
  activeTab,
  onChangeTab,
  fixedBannerTitle,
  title,
  onChangeTitle,
  description,
  onChangeDescription,
  aspectRatio,
  onChangeAspectRatio,
  framing,
  onChangeFraming,
  segments,
  selectedSegmentId,
  onSelectSegment,
  onUpdateSegmentRange,
  onSplitAtPlayhead,
  onRemoveSegment,
  onRestoreSegment,
  maxSourceDuration,
  clipDuration,
  subtitleStyle,
  onChangeSubtitleStyle,
  subtitles,
  selectedSubtitleId,
  onSelectSubtitle,
  onSeek,
  onAddSubtitle,
  onUpdateSubtitle,
  onRemoveSubtitle,
  textOverlays,
  selectedOverlayId,
  onSelectOverlay,
  onAddTextOverlay,
  onDuplicateOverlay,
  onUpdateOverlay,
  onRemoveOverlay,
  audioSettings,
  onChangeAudioSettings,
  onNotifyError,
}) => {
  const audioInputRef = useRef<HTMLInputElement>(null);
  const coverInputRef = useRef<HTMLInputElement>(null);
  const [loadingAudio, setLoadingAudio] = useState(false);
  const [updatingCover, setUpdatingCover] = useState(false);

  const activeSegments = segments.filter((s) => !s.removed);
  const selectedSegment =
    segments.find((s) => s.id === selectedSegmentId) ||
    activeSegments[0] ||
    segments[0];

  const selectedOverlay =
    textOverlays.find((o) => o.id === selectedOverlayId) || textOverlays[0] || null;

  const applyFramingPreset = (mode: FramingMode) => {
    if (mode === 'auto') {
      onChangeFraming({
        ...framing,
        mode: 'auto',
        zoom: 1.08,
        cropTop: 0.04,
        cropBottom: 0.04,
        panX: 0,
        panY: -0.05,
      });
    } else if (mode === 'closeup') {
      onChangeFraming({
        ...framing,
        mode: 'closeup',
        zoom: 1.25,
        cropTop: 0.06,
        cropBottom: 0.06,
        panX: 0,
        panY: -0.08,
      });
    } else {
      onChangeFraming({ ...framing, mode: 'custom' });
    }
  };

  const handleUploadBgm = async (file: File) => {
    setLoadingAudio(true);
    try {
      const { track } = await uploadClipAudioAsset(jobId, file);
      onChangeAudioSettings({
        ...audioSettings,
        bgm: track,
      });
    } catch (err) {
      onNotifyError(
        err instanceof Error ? err.message : 'Erro ao enviar áudio de fundo.'
      );
    } finally {
      setLoadingAudio(false);
    }
  };

  const handleSelectStudioPreset = async (presetId: BgmPresetId) => {
    setLoadingAudio(true);
    try {
      const { track } = await createStudioBgmPreset(jobId, presetId);
      onChangeAudioSettings({
        ...audioSettings,
        bgm: track,
      });
    } catch (err) {
      onNotifyError(
        err instanceof Error ? err.message : 'Erro ao gerar trilha do estúdio.'
      );
    } finally {
      setLoadingAudio(false);
    }
  };

  const handleCaptureFrameCover = async () => {
    if (!clipId) return;
    setUpdatingCover(true);
    try {
      const { job } = await updateClipCoverFromFrame(
        jobId,
        clipId,
        currentSourceTimeSec
      );
      onCoverUpdated?.(job);
    } catch (err) {
      onNotifyError(
        err instanceof Error ? err.message : 'Erro ao capturar frame da capa.'
      );
    } finally {
      setUpdatingCover(false);
    }
  };

  const handleUploadCoverFile = async (file: File) => {
    if (!clipId) return;
    setUpdatingCover(true);
    try {
      const { job } = await uploadClipCoverImage(jobId, clipId, file);
      onCoverUpdated?.(job);
    } catch (err) {
      onNotifyError(
        err instanceof Error ? err.message : 'Erro ao enviar imagem de capa.'
      );
    } finally {
      setUpdatingCover(false);
    }
  };

  return (
    <div className="flex h-full flex-col rounded-xl border border-white/10 bg-[#0F1117] overflow-hidden">
      {/* Segmented Inspector Tabs */}
      <div className="grid grid-cols-4 border-b border-white/10 bg-[#141720] p-1 gap-1">
        {(
          [
            { id: 'video', label: 'Vídeo', icon: Film },
            { id: 'subtitles', label: 'Legendas', icon: Captions },
            { id: 'texts', label: 'Textos', icon: Type },
            { id: 'audio', label: 'Áudio', icon: Music },
          ] as const
        ).map((tab) => {
          const Icon = tab.icon;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => onChangeTab(tab.id)}
              className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-2 py-2 text-xs font-medium whitespace-nowrap cursor-pointer transition-colors ${
                activeTab === tab.id
                  ? 'bg-violet-600 text-white'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              <Icon className="h-3.5 w-3.5 shrink-0" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* Scrollable Inspector Body */}
      <div className="flex-1 overflow-y-auto p-4 space-y-5 max-h-[620px]">
        {activeTab === 'video' && (
          <div className="space-y-4">
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-slate-300">
                Título do Corte
              </label>
              <input
                type="text"
                value={title}
                onChange={(e) => onChangeTitle(e.target.value)}
                className="w-full rounded-lg border border-white/15 bg-[#141720] px-3 py-2 text-sm text-white focus:border-violet-500 focus:outline-none"
              />
              {aspectRatio === '9:16' && fixedBannerTitle && (
                <p className="text-[11px] leading-snug text-amber-300/90">
                  A faixa vermelha central do 9:16 exibe o título fixo do vídeo original:{' '}
                  <strong className="uppercase">{fixedBannerTitle}</strong>
                </p>
              )}
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium text-slate-300">
                Descrição / Legenda Social
              </label>
              <textarea
                rows={2}
                value={description}
                onChange={(e) => onChangeDescription(e.target.value)}
                className="w-full rounded-lg border border-white/15 bg-[#141720] px-3 py-1.5 text-xs text-slate-200 focus:border-violet-500 focus:outline-none resize-none"
              />
            </div>

            {/* Segment Trim & Split Controls */}
            <div className="space-y-2.5 border-t border-white/10 pt-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-200">
                  Trechos de Vídeo ({activeSegments.length} ativos)
                </span>
                <button
                  type="button"
                  onClick={onSplitAtPlayhead}
                  className="inline-flex items-center gap-1 rounded-md border border-white/15 bg-white/5 px-2 py-1 text-[11px] font-medium text-violet-200 hover:bg-violet-600/20 cursor-pointer"
                >
                  <Scissors className="h-3 w-3" />
                  Dividir no cursor
                </button>
              </div>

              <div className="space-y-1.5 max-h-36 overflow-y-auto pr-0.5">
                {segments.map((seg, idx) => {
                  const isSel = selectedSegment?.id === seg.id;
                  return (
                    <div
                      key={seg.id}
                      onClick={() => onSelectSegment(seg.id)}
                      className={`flex items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-xs cursor-pointer ${
                        seg.removed
                          ? 'border-white/5 bg-black/30 text-slate-500 line-through'
                          : isSel
                          ? 'border-violet-500 bg-violet-600/15 text-white'
                          : 'border-white/10 bg-[#141720] text-slate-300'
                      }`}
                    >
                      <span className="font-mono text-[11px] tabular-nums">
                        #{idx + 1} · {seg.sourceStart.toFixed(1)}s → {seg.sourceEnd.toFixed(1)}s
                      </span>
                      {seg.removed ? (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onRestoreSegment(seg.id);
                          }}
                          className="text-[11px] text-amber-300 hover:underline cursor-pointer"
                        >
                          Restaurar
                        </button>
                      ) : activeSegments.length > 1 ? (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onRemoveSegment(seg.id);
                          }}
                          aria-label="Remover trecho"
                          className="text-slate-400 hover:text-rose-400 cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      ) : null}
                    </div>
                  );
                })}
              </div>

              {selectedSegment && !selectedSegment.removed && (
                <div className="grid grid-cols-2 gap-3 pt-1">
                  <div className="space-y-1">
                    <label className="text-[11px] text-slate-400">
                      Entrada (s)
                    </label>
                    <input
                      type="number"
                      step={0.2}
                      min={0}
                      max={Math.max(0, selectedSegment.sourceEnd - 0.5)}
                      value={selectedSegment.sourceStart}
                      onChange={(e) =>
                        onUpdateSegmentRange(
                          selectedSegment.id,
                          Number(e.target.value) || 0,
                          selectedSegment.sourceEnd
                        )
                      }
                      className="w-full rounded-lg border border-white/15 bg-[#141720] px-2.5 py-1.5 font-mono text-xs text-white tabular-nums"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] text-slate-400">
                      Saída (s)
                    </label>
                    <input
                      type="number"
                      step={0.2}
                      min={selectedSegment.sourceStart + 0.5}
                      max={maxSourceDuration}
                      value={selectedSegment.sourceEnd}
                      onChange={(e) =>
                        onUpdateSegmentRange(
                          selectedSegment.id,
                          selectedSegment.sourceStart,
                          Number(e.target.value) || selectedSegment.sourceStart + 1
                        )
                      }
                      className="w-full rounded-lg border border-white/15 bg-[#141720] px-2.5 py-1.5 font-mono text-xs text-white tabular-nums"
                    />
                  </div>
                </div>
              )}
            </div>

            {/* Aspect Ratio */}
            <div className="space-y-2 border-t border-white/10 pt-3">
              <label className="text-xs font-medium text-slate-300">
                Proporção de Exportação
              </label>
              <div className="grid grid-cols-3 gap-2">
                {(['9:16', '1:1', '16:9'] as const).map((ratio) => (
                  <button
                    key={ratio}
                    type="button"
                    onClick={() => onChangeAspectRatio(ratio)}
                    className={`rounded-lg border py-1.5 text-xs font-semibold cursor-pointer ${
                      aspectRatio === ratio
                        ? 'border-violet-500 bg-violet-600/20 text-white'
                        : 'border-white/10 bg-[#141720] text-slate-300'
                    }`}
                  >
                    {ratio}
                  </button>
                ))}
              </div>
            </div>

            {/* Static Cover Image (44% bottom zone in 9:16) */}
            {aspectRatio === '9:16' && clipId && (
              <div className="space-y-2.5 border-t border-white/10 pt-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-200">
                    Imagem de Capa (44% Inferior)
                  </span>
                  <span className="text-[10px] font-mono text-slate-400">
                    Estática
                  </span>
                </div>
                <div className="flex items-center gap-3">
                  <div className="h-16 w-20 shrink-0 overflow-hidden rounded-lg border border-white/10 bg-black">
                    {coverImageUrl && (
                      <img
                        src={coverImageUrl}
                        alt="Capa atual do corte"
                        className="h-full w-full object-cover"
                      />
                    )}
                  </div>
                  <div className="flex flex-1 flex-col gap-1.5">
                    <button
                      type="button"
                      disabled={updatingCover}
                      onClick={() => void handleCaptureFrameCover()}
                      className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-white/15 bg-white/5 px-2.5 py-1.5 text-[11px] font-medium text-slate-200 hover:bg-white/10 disabled:opacity-50 cursor-pointer"
                    >
                      {updatingCover ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <Camera className="h-3 w-3 text-violet-400" />
                      )}
                      Capturar frame atual
                    </button>
                    <input
                      ref={coverInputRef}
                      type="file"
                      accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp"
                      className="hidden"
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) void handleUploadCoverFile(f);
                        e.target.value = '';
                      }}
                    />
                    <button
                      type="button"
                      disabled={updatingCover}
                      onClick={() => coverInputRef.current?.click()}
                      className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-white/15 bg-white/5 px-2.5 py-1.5 text-[11px] font-medium text-slate-200 hover:bg-white/10 disabled:opacity-50 cursor-pointer"
                    >
                      <Upload className="h-3 w-3 text-blue-400" />
                      Enviar imagem
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* Framing & Zoom */}
            <div className="space-y-3 border-t border-white/10 pt-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-200">
                  Enquadramento & Zoom
                </span>
                <button
                  type="button"
                  onClick={() => onChangeFraming({ ...DEFAULT_FRAMING })}
                  className="inline-flex items-center gap-1 text-[11px] text-slate-400 hover:text-white cursor-pointer"
                >
                  <RotateCcw className="h-3 w-3" />
                  Restaurar
                </button>
              </div>

              <div className="grid grid-cols-3 gap-2">
                {(
                  [
                    { id: 'auto', label: 'Automático' },
                    { id: 'closeup', label: 'Close-up' },
                    { id: 'custom', label: 'Manual' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => applyFramingPreset(opt.id)}
                    className={`rounded-lg border py-1.5 text-xs font-medium cursor-pointer ${
                      framing.mode === opt.id
                        ? 'border-blue-500 bg-blue-600/20 text-white'
                        : 'border-white/10 bg-[#141720] text-slate-300'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(framing.fitWithBlur)}
                  onChange={(e) =>
                    onChangeFraming({ ...framing, fitWithBlur: e.target.checked })
                  }
                  className="accent-blue-500"
                />
                Quadro completo com fundo desfocado
              </label>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <div className="flex justify-between text-[11px] text-slate-400">
                    <span>Zoom</span>
                    <span className="font-mono tabular-nums text-white">
                      {framing.zoom.toFixed(2)}x
                    </span>
                  </div>
                  <input
                    type="range"
                    min={1}
                    max={2.2}
                    step={0.05}
                    value={framing.zoom}
                    onChange={(e) =>
                      onChangeFraming({
                        ...framing,
                        mode: 'custom',
                        zoom: Number(e.target.value),
                      })
                    }
                    className="w-full accent-violet-500"
                  />
                </div>

                <div className="space-y-1">
                  <div className="flex justify-between text-[11px] text-slate-400">
                    <span>Posição X</span>
                    <span className="font-mono tabular-nums text-white">
                      {Math.round(framing.panX * 100)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={-1}
                    max={1}
                    step={0.05}
                    value={framing.panX}
                    onChange={(e) =>
                      onChangeFraming({
                        ...framing,
                        mode: 'custom',
                        panX: Number(e.target.value),
                      })
                    }
                    className="w-full accent-blue-500"
                  />
                </div>

                <div className="space-y-1">
                  <div className="flex justify-between text-[11px] text-slate-400">
                    <span>Posição Y</span>
                    <span className="font-mono tabular-nums text-white">
                      {Math.round(framing.panY * 100)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={-1}
                    max={1}
                    step={0.05}
                    value={framing.panY}
                    onChange={(e) =>
                      onChangeFraming({
                        ...framing,
                        mode: 'custom',
                        panY: Number(e.target.value),
                      })
                    }
                    className="w-full accent-blue-500"
                  />
                </div>

                <div className="space-y-1">
                  <div className="flex justify-between text-[11px] text-slate-400">
                    <span>Recorte Sup.</span>
                    <span className="font-mono tabular-nums text-white">
                      {Math.round(framing.cropTop * 100)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={0.25}
                    step={0.01}
                    value={framing.cropTop}
                    onChange={(e) =>
                      onChangeFraming({
                        ...framing,
                        mode: 'custom',
                        cropTop: Number(e.target.value),
                      })
                    }
                    className="w-full accent-violet-500"
                  />
                </div>

                <div className="space-y-1 col-span-2">
                  <div className="flex justify-between text-[11px] text-slate-400">
                    <span>Recorte Inferior</span>
                    <span className="font-mono tabular-nums text-white">
                      {Math.round(framing.cropBottom * 100)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={0.25}
                    step={0.01}
                    value={framing.cropBottom}
                    onChange={(e) =>
                      onChangeFraming({
                        ...framing,
                        mode: 'custom',
                        cropBottom: Number(e.target.value),
                      })
                    }
                    className="w-full accent-violet-500"
                  />
                </div>
              </div>
            </div>
          </div>
        )}

        {activeTab === 'subtitles' && (
          <div className="space-y-4">
            <label className="flex items-center justify-between text-xs font-medium text-slate-200 cursor-pointer">
              <span>Exibir legendas neste corte</span>
              <input
                type="checkbox"
                checked={subtitleStyle.enabled}
                onChange={(e) =>
                  onChangeSubtitleStyle({
                    ...subtitleStyle,
                    enabled: e.target.checked,
                  })
                }
                className="h-4 w-4 accent-violet-500"
              />
            </label>

            {/* Font size slider - prominent */}
            <div className="space-y-1.5 rounded-lg border border-white/10 bg-[#141720] p-3">
              <div className="flex justify-between text-xs text-slate-200">
                <span className="font-medium">Tamanho da Fonte</span>
                <span className="font-mono font-semibold text-violet-300 tabular-nums">
                  {subtitleStyle.fontSize}px
                </span>
              </div>
              <input
                type="range"
                aria-label="Tamanho da fonte da legenda"
                min={20}
                max={56}
                step={1}
                value={subtitleStyle.fontSize}
                onChange={(e) =>
                  onChangeSubtitleStyle({
                    ...subtitleStyle,
                    fontSize: Number(e.target.value),
                  })
                }
                className="w-full accent-violet-500 cursor-pointer"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="text-[11px] font-medium text-slate-300">
                  Família da Fonte
                </label>
                <select
                  value={subtitleStyle.fontFamily}
                  onChange={(e) =>
                    onChangeSubtitleStyle({
                      ...subtitleStyle,
                      fontFamily: e.target.value as SubtitleFont,
                    })
                  }
                  className="w-full rounded-lg border border-white/15 bg-[#141720] px-2.5 py-1.5 text-xs text-white"
                >
                  <option value="Liberation Sans">Sans Moderna</option>
                  <option value="DejaVu Sans">DejaVu Sans</option>
                  <option value="JetBrains Mono">JetBrains Mono</option>
                  <option value="Liberation Serif">Serif Editorial</option>
                </select>
              </div>

              <div className="space-y-1">
                <label className="text-[11px] font-medium text-slate-300">
                  Modelo Visual
                </label>
                <select
                  value={subtitleStyle.preset}
                  onChange={(e) =>
                    onChangeSubtitleStyle({
                      ...subtitleStyle,
                      preset: e.target.value as SubtitlePreset,
                    })
                  }
                  className="w-full rounded-lg border border-white/15 bg-[#141720] px-2.5 py-1.5 text-xs text-white"
                >
                  <option value="viral">Viral Dinâmico</option>
                  <option value="box">Caixa Destaque</option>
                  <option value="clean">Clássico Limpo</option>
                  <option value="mono">Editorial Mono</option>
                </select>
              </div>

              <div className="space-y-1">
                <label className="text-[11px] font-medium text-slate-300">
                  Posição Vertical
                </label>
                <select
                  value={subtitleStyle.position}
                  onChange={(e) =>
                    onChangeSubtitleStyle({
                      ...subtitleStyle,
                      position: e.target.value as SubtitlePosition,
                    })
                  }
                  className="w-full rounded-lg border border-white/15 bg-[#141720] px-2.5 py-1.5 text-xs text-white"
                >
                  <option value="bottom">Inferior</option>
                  <option value="middle">Centro</option>
                  <option value="top">Superior</option>
                </select>
              </div>

              <div className="space-y-1">
                <label className="text-[11px] font-medium text-slate-300">
                  Alinhamento
                </label>
                <div className="grid grid-cols-3 gap-1 rounded-lg border border-white/15 bg-[#141720] p-0.5">
                  {(
                    [
                      { id: 'left', icon: AlignLeft, label: 'Esquerda' },
                      { id: 'center', icon: AlignCenter, label: 'Centro' },
                      { id: 'right', icon: AlignRight, label: 'Direita' },
                    ] as const
                  ).map((al) => {
                    const Icon = al.icon;
                    const active = (subtitleStyle.alignment || 'center') === al.id;
                    return (
                      <button
                        key={al.id}
                        type="button"
                        aria-label={`Alinhar legenda à ${al.label}`}
                        onClick={() =>
                          onChangeSubtitleStyle({
                            ...subtitleStyle,
                            alignment: al.id as SubtitleAlignment,
                          })
                        }
                        className={`flex items-center justify-center rounded py-1 cursor-pointer ${
                          active
                            ? 'bg-violet-600 text-white'
                            : 'text-slate-400 hover:text-white'
                        }`}
                      >
                        <Icon className="h-3.5 w-3.5" />
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-1">
                <label className="text-[11px] font-medium text-slate-300">
                  Destaque
                </label>
                <select
                  value={subtitleStyle.highlightMode || 'keyword'}
                  onChange={(e) =>
                    onChangeSubtitleStyle({
                      ...subtitleStyle,
                      highlightMode: e.target.value as SubtitleHighlightMode,
                    })
                  }
                  className="w-full rounded-lg border border-white/15 bg-[#141720] px-2.5 py-1.5 text-xs text-white"
                >
                  <option value="keyword">Palavras-chave</option>
                  <option value="active-word">Palavra ativa</option>
                  <option value="box-word">Bloco destaque</option>
                  <option value="none">Sem destaque</option>
                </select>
              </div>

              <div className="space-y-1">
                <label className="text-[11px] font-medium text-slate-300">
                  Animação
                </label>
                <select
                  value={subtitleStyle.animation || 'pop'}
                  onChange={(e) =>
                    onChangeSubtitleStyle({
                      ...subtitleStyle,
                      animation: e.target.value as SubtitleAnimation,
                    })
                  }
                  className="w-full rounded-lg border border-white/15 bg-[#141720] px-2.5 py-1.5 text-xs text-white"
                >
                  <option value="pop">Pop Dinâmico</option>
                  <option value="fade">Fade Suave</option>
                  <option value="slide-up">Entrada Sutil</option>
                  <option value="none">Sem Animação</option>
                </select>
              </div>
            </div>

            {/* Delivery mode & Words per block */}
            <div className="grid grid-cols-3 gap-1.5">
              {(
                [
                  { id: 'burned', label: 'No Vídeo' },
                  { id: 'both', label: 'MP4 + SRT' },
                  { id: 'srt', label: 'Só SRT' },
                ] as const
              ).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() =>
                    onChangeSubtitleStyle({
                      ...subtitleStyle,
                      deliveryMode: m.id as SubtitleDeliveryMode,
                    })
                  }
                  className={`rounded-lg border py-1.5 text-[11px] font-medium cursor-pointer ${
                    (subtitleStyle.deliveryMode || 'burned') === m.id
                      ? 'border-blue-500 bg-blue-600/20 text-white'
                      : 'border-white/10 bg-[#141720] text-slate-300'
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>

            <div className="grid grid-cols-3 gap-3">
              <div className="space-y-1">
                <div className="flex justify-between text-[11px] text-slate-400">
                  <span>Palavras</span>
                  <span className="font-mono text-white tabular-nums">
                    {subtitleStyle.maxWordsPerBlock || DEFAULT_SUBTITLE_STYLE.maxWordsPerBlock}
                  </span>
                </div>
                <input
                  type="range"
                  min={2}
                  max={8}
                  step={1}
                  value={subtitleStyle.maxWordsPerBlock || 5}
                  onChange={(e) =>
                    onChangeSubtitleStyle({
                      ...subtitleStyle,
                      maxWordsPerBlock: Number(e.target.value),
                    })
                  }
                  className="w-full accent-blue-500"
                />
              </div>
              <div className="space-y-1">
                <div className="flex justify-between text-[11px] text-slate-400">
                  <span>Contorno</span>
                  <span className="font-mono text-white tabular-nums">
                    {subtitleStyle.outlineWidth ?? 3}px
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={6}
                  step={1}
                  value={subtitleStyle.outlineWidth ?? 3}
                  onChange={(e) =>
                    onChangeSubtitleStyle({
                      ...subtitleStyle,
                      outlineWidth: Number(e.target.value),
                    })
                  }
                  className="w-full accent-violet-500"
                />
              </div>
              <div className="space-y-1">
                <div className="flex justify-between text-[11px] text-slate-400">
                  <span>Sombra</span>
                  <span className="font-mono text-white tabular-nums">
                    {subtitleStyle.shadowDepth ?? 1}px
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={4}
                  step={1}
                  value={subtitleStyle.shadowDepth ?? 1}
                  onChange={(e) =>
                    onChangeSubtitleStyle({
                      ...subtitleStyle,
                      shadowDepth: Number(e.target.value),
                    })
                  }
                  className="w-full accent-blue-500"
                />
              </div>
            </div>

            {/* Colors & Uppercase */}
            <div className="grid grid-cols-3 gap-2">
              <label className="flex items-center gap-2 rounded-lg border border-white/10 bg-[#141720] px-2 py-1.5 text-[11px] text-slate-300 cursor-pointer">
                <input
                  type="color"
                  value={subtitleStyle.primaryColor}
                  onChange={(e) =>
                    onChangeSubtitleStyle({
                      ...subtitleStyle,
                      primaryColor: e.target.value,
                    })
                  }
                  className="h-6 w-6 rounded bg-transparent cursor-pointer"
                />
                <span>Texto</span>
              </label>
              <label className="flex items-center gap-2 rounded-lg border border-white/10 bg-[#141720] px-2 py-1.5 text-[11px] text-slate-300 cursor-pointer">
                <input
                  type="color"
                  value={subtitleStyle.highlightColor}
                  onChange={(e) =>
                    onChangeSubtitleStyle({
                      ...subtitleStyle,
                      highlightColor: e.target.value,
                    })
                  }
                  className="h-6 w-6 rounded bg-transparent cursor-pointer"
                />
                <span>Destaque</span>
              </label>
              <label className="flex items-center gap-2 rounded-lg border border-white/10 bg-[#141720] px-2 py-1.5 text-[11px] text-slate-300 cursor-pointer">
                <input
                  type="color"
                  value={subtitleStyle.outlineColor || '#000000'}
                  onChange={(e) =>
                    onChangeSubtitleStyle({
                      ...subtitleStyle,
                      outlineColor: e.target.value,
                    })
                  }
                  className="h-6 w-6 rounded bg-transparent cursor-pointer"
                />
                <span>Borda</span>
              </label>
            </div>

            <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={subtitleStyle.uppercase}
                onChange={(e) =>
                  onChangeSubtitleStyle({
                    ...subtitleStyle,
                    uppercase: e.target.checked,
                  })
                }
                className="accent-violet-500"
              />
              Converter para MAIÚSCULAS
            </label>

            {/* Editable subtitle blocks list */}
            <div className="space-y-2 border-t border-white/10 pt-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-200">
                  Correção Manual de Texto ({subtitles.length})
                </span>
                <button
                  type="button"
                  onClick={onAddSubtitle}
                  className="inline-flex items-center gap-1 rounded-md bg-violet-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-violet-500 cursor-pointer"
                >
                  <Plus className="h-3 w-3" />
                  Bloco
                </button>
              </div>

              <div className="space-y-2 max-h-60 overflow-y-auto pr-0.5">
                {subtitles.map((seg) => {
                  const isSel = selectedSubtitleId === seg.id;
                  return (
                    <div
                      key={seg.id}
                      onClick={() => onSelectSubtitle(seg.id)}
                      className={`rounded-lg border p-2.5 space-y-2 ${
                        isSel
                          ? 'border-blue-500 bg-blue-600/10'
                          : 'border-white/10 bg-[#141720]'
                      }`}
                    >
                      <div className="flex items-center gap-1.5">
                        <input
                          type="number"
                          step={0.1}
                          min={0}
                          max={clipDuration}
                          value={seg.start}
                          onChange={(e) =>
                            onUpdateSubtitle(seg.id, {
                              start: Number(e.target.value) || 0,
                            })
                          }
                          aria-label="Início da legenda"
                          className="w-16 rounded border border-white/15 bg-[#0F1117] px-1.5 py-1 font-mono text-[11px] text-white tabular-nums"
                        />
                        <span className="text-[11px] text-slate-500">→</span>
                        <input
                          type="number"
                          step={0.1}
                          min={0}
                          max={clipDuration + 1}
                          value={seg.end}
                          onChange={(e) =>
                            onUpdateSubtitle(seg.id, {
                              end: Number(e.target.value) || 0.2,
                            })
                          }
                          aria-label="Fim da legenda"
                          className="w-16 rounded border border-white/15 bg-[#0F1117] px-1.5 py-1 font-mono text-[11px] text-white tabular-nums"
                        />
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onSeek(seg.start);
                          }}
                          className="rounded border border-white/10 px-2 py-0.5 text-[10px] text-slate-300 hover:bg-white/10 cursor-pointer"
                        >
                          Ir
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onRemoveSubtitle(seg.id);
                          }}
                          aria-label="Remover legenda"
                          className="ml-auto text-slate-400 hover:text-rose-400 cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                      <input
                        type="text"
                        value={seg.text}
                        onChange={(e) =>
                          onUpdateSubtitle(seg.id, { text: e.target.value })
                        }
                        className="w-full rounded border border-white/15 bg-[#0F1117] px-2 py-1 text-xs text-white focus:border-violet-500 focus:outline-none"
                      />
                      <input
                        type="text"
                        value={(seg.keywords || []).join(', ')}
                        onChange={(e) =>
                          onUpdateSubtitle(seg.id, {
                            keywords: e.target.value
                              .split(',')
                              .map((k) => k.trim())
                              .filter(Boolean),
                          })
                        }
                        placeholder="Palavras destacadas (vírgula)"
                        className="w-full rounded border border-white/10 bg-[#0F1117] px-2 py-1 text-[11px] text-violet-300 placeholder:text-slate-500 focus:border-violet-500 focus:outline-none"
                      />
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        )}

        {activeTab === 'texts' && (
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-200">
                Textos Sobrepostos ({textOverlays.length})
              </span>
              <button
                type="button"
                onClick={onAddTextOverlay}
                className="inline-flex items-center gap-1 rounded-lg bg-violet-600 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-violet-500 cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" />
                Adicionar Texto
              </button>
            </div>

            {textOverlays.length === 0 ? (
              <div className="rounded-xl border border-dashed border-white/15 p-5 text-center text-xs text-slate-400">
                Adicione títulos, chamadas ou ganchos visuais sobre o vídeo. Você pode arrastá-los direto na prévia.
              </div>
            ) : (
              <>
                <div className="space-y-1.5 max-h-32 overflow-y-auto">
                  {textOverlays.map((ov) => (
                    <div
                      key={ov.id}
                      onClick={() => {
                        onSelectOverlay(ov.id);
                        onSeek(ov.start);
                      }}
                      className={`flex items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-xs cursor-pointer ${
                        selectedOverlay?.id === ov.id
                          ? 'border-amber-400 bg-amber-500/15 text-white'
                          : 'border-white/10 bg-[#141720] text-slate-300'
                      }`}
                    >
                      <span className="truncate font-medium">
                        {ov.text || 'Texto sem conteúdo'}
                      </span>
                      <span className="font-mono text-[10px] text-slate-400 shrink-0 tabular-nums">
                        {ov.start.toFixed(1)}s–{ov.end.toFixed(1)}s
                      </span>
                    </div>
                  ))}
                </div>

                {selectedOverlay && (
                  <div className="space-y-3 border-t border-white/10 pt-3">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-amber-200">
                        Editar Texto Selecionado
                      </span>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => onDuplicateOverlay(selectedOverlay.id)}
                          title="Duplicar texto"
                          className="rounded p-1 text-slate-400 hover:text-white cursor-pointer"
                        >
                          <Copy className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => onRemoveOverlay(selectedOverlay.id)}
                          title="Remover texto"
                          className="rounded p-1 text-slate-400 hover:text-rose-400 cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>

                    <textarea
                      rows={2}
                      value={selectedOverlay.text}
                      onChange={(e) =>
                        onUpdateOverlay(selectedOverlay.id, {
                          text: e.target.value,
                        })
                      }
                      className="w-full rounded-lg border border-white/15 bg-[#141720] px-2.5 py-1.5 text-xs text-white focus:border-violet-500 focus:outline-none"
                    />

                    <div className="grid grid-cols-2 gap-3">
                      <div className="space-y-1">
                        <label className="text-[11px] text-slate-400">
                          Aparece em (s)
                        </label>
                        <input
                          type="number"
                          step={0.1}
                          min={0}
                          max={Math.max(0, selectedOverlay.end - 0.2)}
                          value={selectedOverlay.start}
                          onChange={(e) =>
                            onUpdateOverlay(selectedOverlay.id, {
                              start: Number(e.target.value) || 0,
                            })
                          }
                          className="w-full rounded-lg border border-white/15 bg-[#141720] px-2 py-1 font-mono text-xs text-white tabular-nums"
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="text-[11px] text-slate-400">
                          Termina em (s)
                        </label>
                        <input
                          type="number"
                          step={0.1}
                          min={selectedOverlay.start + 0.2}
                          max={clipDuration}
                          value={selectedOverlay.end}
                          onChange={(e) =>
                            onUpdateOverlay(selectedOverlay.id, {
                              end: Number(e.target.value) || selectedOverlay.start + 1,
                            })
                          }
                          className="w-full rounded-lg border border-white/15 bg-[#141720] px-2 py-1 font-mono text-xs text-white tabular-nums"
                        />
                      </div>

                      <div className="space-y-1">
                        <div className="flex justify-between text-[11px] text-slate-400">
                          <span>Posição X</span>
                          <span className="font-mono text-white tabular-nums">
                            {Math.round(selectedOverlay.xPct)}%
                          </span>
                        </div>
                        <input
                          type="range"
                          min={10}
                          max={90}
                          value={selectedOverlay.xPct}
                          onChange={(e) =>
                            onUpdateOverlay(selectedOverlay.id, {
                              xPct: Number(e.target.value),
                            })
                          }
                          className="w-full accent-amber-500"
                        />
                      </div>

                      <div className="space-y-1">
                        <div className="flex justify-between text-[11px] text-slate-400">
                          <span>Posição Y</span>
                          <span className="font-mono text-white tabular-nums">
                            {Math.round(selectedOverlay.yPct)}%
                          </span>
                        </div>
                        <input
                          type="range"
                          min={10}
                          max={90}
                          value={selectedOverlay.yPct}
                          onChange={(e) =>
                            onUpdateOverlay(selectedOverlay.id, {
                              yPct: Number(e.target.value),
                            })
                          }
                          className="w-full accent-amber-500"
                        />
                      </div>

                      <div className="space-y-1">
                        <div className="flex justify-between text-[11px] text-slate-400">
                          <span>Tamanho</span>
                          <span className="font-mono text-white tabular-nums">
                            {selectedOverlay.fontSize}px
                          </span>
                        </div>
                        <input
                          type="range"
                          min={18}
                          max={64}
                          value={selectedOverlay.fontSize}
                          onChange={(e) =>
                            onUpdateOverlay(selectedOverlay.id, {
                              fontSize: Number(e.target.value),
                            })
                          }
                          className="w-full accent-violet-500"
                        />
                      </div>

                      <div className="space-y-1">
                        <label className="text-[11px] text-slate-400">
                          Fonte
                        </label>
                        <select
                          value={selectedOverlay.fontFamily}
                          onChange={(e) =>
                            onUpdateOverlay(selectedOverlay.id, {
                              fontFamily: e.target.value as SubtitleFont,
                            })
                          }
                          className="w-full rounded-lg border border-white/15 bg-[#141720] px-2 py-1 text-xs text-white"
                        >
                          <option value="Liberation Sans">Sans Moderna</option>
                          <option value="DejaVu Sans">DejaVu Sans</option>
                          <option value="JetBrains Mono">JetBrains Mono</option>
                          <option value="Liberation Serif">Serif Editorial</option>
                        </select>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-2">
                      <label className="flex items-center gap-2 rounded-lg border border-white/10 bg-[#141720] px-2 py-1.5 text-[11px] text-slate-300 cursor-pointer">
                        <input
                          type="color"
                          value={selectedOverlay.color}
                          onChange={(e) =>
                            onUpdateOverlay(selectedOverlay.id, {
                              color: e.target.value,
                            })
                          }
                          className="h-5 w-5 rounded bg-transparent cursor-pointer"
                        />
                        <span>Cor do Texto</span>
                      </label>
                      <label className="flex items-center gap-2 rounded-lg border border-white/10 bg-[#141720] px-2 py-1.5 text-[11px] text-slate-300 cursor-pointer">
                        <input
                          type="color"
                          value={
                            selectedOverlay.backgroundColor === 'transparent'
                              ? '#090A0F'
                              : selectedOverlay.backgroundColor
                          }
                          onChange={(e) =>
                            onUpdateOverlay(selectedOverlay.id, {
                              backgroundColor: e.target.value,
                            })
                          }
                          className="h-5 w-5 rounded bg-transparent cursor-pointer"
                        />
                        <span>Cor do Fundo</span>
                      </label>
                    </div>

                    <div className="flex items-center justify-between gap-2 text-xs text-slate-300">
                      <label className="flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={selectedOverlay.backgroundColor !== 'transparent'}
                          onChange={(e) =>
                            onUpdateOverlay(selectedOverlay.id, {
                              backgroundColor: e.target.checked
                                ? '#090A0F'
                                : 'transparent',
                            })
                          }
                          className="accent-violet-500"
                        />
                        Fundo sólido
                      </label>
                      <label className="flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={selectedOverlay.bold}
                          onChange={(e) =>
                            onUpdateOverlay(selectedOverlay.id, {
                              bold: e.target.checked,
                            })
                          }
                          className="accent-violet-500"
                        />
                        Negrito
                      </label>
                      <div className="inline-flex items-center gap-0.5 rounded-lg border border-white/15 bg-[#141720] p-0.5">
                        {(
                          [
                            { id: 'left', icon: AlignLeft, label: 'Esquerda' },
                            { id: 'center', icon: AlignCenter, label: 'Centro' },
                            { id: 'right', icon: AlignRight, label: 'Direita' },
                          ] as const
                        ).map((al) => {
                          const Icon = al.icon;
                          const active = (selectedOverlay.alignment || 'center') === al.id;
                          return (
                            <button
                              key={al.id}
                              type="button"
                              aria-label={`Alinhar texto à ${al.label}`}
                              onClick={() =>
                                onUpdateOverlay(selectedOverlay.id, {
                                  alignment: al.id as SubtitleAlignment,
                                })
                              }
                              className={`flex items-center justify-center rounded p-1 cursor-pointer ${
                                active
                                  ? 'bg-amber-500 text-black'
                                  : 'text-slate-400 hover:text-white'
                              }`}
                            >
                              <Icon className="h-3 w-3" />
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {activeTab === 'audio' && (
          <div className="space-y-5">
            {/* Original Audio Gain */}
            <div className="space-y-3 rounded-xl border border-white/10 bg-[#141720] p-3.5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-xs font-semibold text-white">
                  {audioSettings.videoMuted ? (
                    <VolumeX className="h-4 w-4 text-rose-400" />
                  ) : (
                    <Volume2 className="h-4 w-4 text-emerald-400" />
                  )}
                  <span>Áudio Original do Vídeo</span>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    onChangeAudioSettings({
                      ...audioSettings,
                      videoMuted: !audioSettings.videoMuted,
                    })
                  }
                  className={`rounded-md border px-2.5 py-1 text-[11px] font-medium cursor-pointer ${
                    audioSettings.videoMuted
                      ? 'border-rose-500/40 bg-rose-500/15 text-rose-200'
                      : 'border-white/10 bg-white/5 text-slate-300'
                  }`}
                >
                  {audioSettings.videoMuted ? 'Silenciado' : 'Ativo'}
                </button>
              </div>

              <div className="space-y-1">
                <div className="flex justify-between text-[11px] text-slate-400">
                  <span>Volume da fala original</span>
                  <span className="font-mono text-white tabular-nums">
                    {audioSettings.videoMuted
                      ? '0%'
                      : `${Math.round((audioSettings.videoVolume ?? 1) * 100)}%`}
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={2}
                  step={0.05}
                  disabled={audioSettings.videoMuted}
                  value={audioSettings.videoVolume ?? 1}
                  onChange={(e) =>
                    onChangeAudioSettings({
                      ...audioSettings,
                      videoVolume: Number(e.target.value),
                    })
                  }
                  className="w-full accent-emerald-500 disabled:opacity-40 cursor-pointer"
                />
              </div>
            </div>

            {/* Background Music */}
            <div className="space-y-3 border-t border-white/10 pt-4">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-200">
                  Música de Fundo
                </span>
                <input
                  ref={audioInputRef}
                  type="file"
                  accept="audio/*,.mp3,.wav,.m4a,.aac,.ogg"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) void handleUploadBgm(file);
                    e.target.value = '';
                  }}
                />
                <button
                  type="button"
                  disabled={loadingAudio}
                  onClick={() => audioInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-white/5 px-2.5 py-1.5 text-[11px] font-medium text-white hover:bg-white/10 disabled:opacity-40 cursor-pointer"
                >
                  {loadingAudio ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Upload className="h-3.5 w-3.5 text-blue-400" />
                  )}
                  Enviar MP3/WAV
                </button>
              </div>

              <div className="space-y-1.5">
                <span className="text-[11px] text-slate-400">
                  Trilhas do Estúdio (sintetizadas via FFmpeg)
                </span>
                <div className="grid grid-cols-3 gap-2">
                  {(
                    [
                      { id: 'lofi', label: 'Lo-fi Beat' },
                      { id: 'pulse', label: 'Pulso Tech' },
                      { id: 'ambient', label: 'Ambiente' },
                    ] as const
                  ).map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      disabled={loadingAudio}
                      onClick={() => void handleSelectStudioPreset(p.id)}
                      className={`rounded-lg border py-2 text-[11px] font-medium cursor-pointer disabled:opacity-40 ${
                        audioSettings.bgm?.presetId === p.id
                          ? 'border-violet-500 bg-violet-600/20 text-white'
                          : 'border-white/10 bg-[#141720] text-slate-300 hover:text-white'
                      }`}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>

              {audioSettings.bgm && (
                <div className="rounded-xl border border-violet-500/30 bg-violet-600/10 p-3.5 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="truncate text-xs font-semibold text-white">
                        ♫ {audioSettings.bgm.name}
                      </div>
                      <div className="font-mono text-[10px] text-slate-400 tabular-nums">
                        Duração {audioSettings.bgm.durationSec.toFixed(1)}s
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        onChangeAudioSettings({
                          ...audioSettings,
                          bgm: null,
                        })
                      }
                      aria-label="Remover música de fundo"
                      className="rounded p-1 text-slate-400 hover:text-rose-400 cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1 col-span-2">
                      <div className="flex justify-between text-[11px] text-slate-300">
                        <span>Volume da Música</span>
                        <span className="font-mono text-white tabular-nums">
                          {Math.round(audioSettings.bgm.volume * 100)}%
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={1}
                        step={0.02}
                        value={audioSettings.bgm.volume}
                        onChange={(e) =>
                          onChangeAudioSettings({
                            ...audioSettings,
                            bgm: audioSettings.bgm
                              ? {
                                  ...audioSettings.bgm,
                                  volume: Number(e.target.value),
                                }
                              : null,
                          })
                        }
                        className="w-full accent-violet-500"
                      />
                    </div>

                    <div className="space-y-1">
                      <label className="text-[11px] text-slate-400">
                        Início (s)
                      </label>
                      <input
                        type="number"
                        step={0.5}
                        min={0}
                        max={Math.max(0, clipDuration - 1)}
                        value={audioSettings.bgm.startOffsetSec}
                        onChange={(e) =>
                          onChangeAudioSettings({
                            ...audioSettings,
                            bgm: audioSettings.bgm
                              ? {
                                  ...audioSettings.bgm,
                                  startOffsetSec: Math.max(0, Number(e.target.value) || 0),
                                }
                              : null,
                          })
                        }
                        className="w-full rounded border border-white/15 bg-[#0F1117] px-2 py-1 font-mono text-xs text-white tabular-nums"
                      />
                    </div>

                    <div className="space-y-1">
                      <label className="text-[11px] text-slate-400">
                        Fade-out (s)
                      </label>
                      <input
                        type="number"
                        step={0.5}
                        min={0}
                        max={4}
                        value={audioSettings.bgm.fadeOutSec}
                        onChange={(e) =>
                          onChangeAudioSettings({
                            ...audioSettings,
                            bgm: audioSettings.bgm
                              ? {
                                  ...audioSettings.bgm,
                                  fadeOutSec: Math.max(0, Math.min(4, Number(e.target.value) || 0)),
                                }
                              : null,
                          })
                        }
                        className="w-full rounded border border-white/15 bg-[#0F1117] px-2 py-1 font-mono text-xs text-white tabular-nums"
                      />
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

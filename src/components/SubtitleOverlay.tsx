import { motion, AnimatePresence } from 'motion/react';
import React, { useMemo } from 'react';
import {
  normalizeSubtitleStyle,
  rechunkSubtitlesForBlockSize,
  type SubtitleSegment,
  type SubtitleStyle,
} from '../types/opuscraft';

interface SubtitleOverlayProps {
  segments: SubtitleSegment[];
  styleConfig: SubtitleStyle;
  currentTime: number; // relative to clip start (0..duration)
  containerScale?: number;
}

export const SubtitleOverlay: React.FC<SubtitleOverlayProps> = ({
  segments,
  styleConfig,
  currentTime,
  containerScale = 1,
}) => {
  const style = useMemo(() => normalizeSubtitleStyle(styleConfig), [styleConfig]);

  const blocks = useMemo(
    () => rechunkSubtitlesForBlockSize(segments, style.maxWordsPerBlock),
    [segments, style.maxWordsPerBlock]
  );

  if (!style.enabled) return null;

  const active = blocks.find(
    (seg) => currentTime >= seg.start && currentTime <= seg.end
  );
  if (!active || !active.text.trim()) return null;

  const positionClass =
    style.position === 'top'
      ? 'top-[10%]'
      : style.position === 'middle'
      ? 'top-1/2 -translate-y-1/2'
      : 'bottom-[13%]';

  const displayText = style.uppercase ? active.text.toUpperCase() : active.text;

  const keywords = (active.keywords || [])
    .map((k) => k.trim())
    .filter((k) => k.length >= 2);

  const fontStack =
    style.fontFamily === 'JetBrains Mono'
      ? '"JetBrains Mono", monospace'
      : style.fontFamily === 'Liberation Serif'
      ? 'Georgia, "Liberation Serif", serif'
      : style.fontFamily === 'DejaVu Sans'
      ? '"DejaVu Sans", sans-serif'
      : '"Plus Jakarta Sans", "Liberation Sans", sans-serif';

  const renderWords = () => {
    if (style.highlightMode === 'active-word') {
      const words = displayText.split(/\s+/).filter(Boolean);
      const segDur = Math.max(0.2, active.end - active.start);
      const progress = Math.max(
        0,
        Math.min(0.999, (currentTime - active.start) / segDur)
      );
      const activeIdx = Math.min(
        words.length - 1,
        Math.floor(progress * words.length)
      );
      return words.map((word, i) => {
        const isCurrent = i === activeIdx;
        const isSpoken = i <= activeIdx;
        return (
          <span
            key={i}
            style={{
              color: isSpoken ? style.highlightColor : style.primaryColor,
              transform: isCurrent ? 'scale(1.06)' : undefined,
              display: 'inline-block',
              marginRight: i < words.length - 1 ? '0.28em' : 0,
            }}
            className={`transition-transform duration-100 ${
              isCurrent ? 'font-black' : ''
            }`}
          >
            {word}
          </span>
        );
      });
    }

    if (style.highlightMode === 'none' || keywords.length === 0) {
      return displayText;
    }

    const escaped = keywords.map((k) =>
      k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    );
    const regex = new RegExp(`(${escaped.join('|')})`, 'gi');
    const parts = displayText.split(regex);
    return parts.map((part, i) => {
      const isMatch = keywords.some(
        (k) => k.toLowerCase() === part.toLowerCase()
      );
      if (isMatch) {
        if (style.highlightMode === 'box-word') {
          return (
            <span
              key={i}
              style={{
                backgroundColor: style.highlightColor,
                color: '#FFFFFF',
              }}
              className="mx-0.5 inline-block rounded px-1.5 py-0.5 font-extrabold"
            >
              {part}
            </span>
          );
        }
        return (
          <span
            key={i}
            style={{ color: style.highlightColor }}
            className="font-extrabold"
          >
            {part}
          </span>
        );
      }
      return <React.Fragment key={i}>{part}</React.Fragment>;
    });
  };

  const fontSizePx = Math.max(
    14,
    Math.round(style.fontSize * 0.74 * containerScale)
  );

  const outlineColor = style.outlineColor || '#000000';
  const outlinePx =
    style.preset === 'box'
      ? 0
      : Math.max(0, Math.min(4, (style.outlineWidth ?? 3) * 0.45 * containerScale));
  const shadowPx = Math.max(
    0,
    Math.min(4, (style.shadowDepth ?? 1) * 1.4 * containerScale)
  );

  const textShadow =
    style.preset === 'box'
      ? undefined
      : `0 ${shadowPx}px ${shadowPx * 2 + 2}px ${outlineColor}, 0 0 ${Math.max(1, outlinePx * 2)}px ${outlineColor}`;

  const presetClasses =
    style.preset === 'box'
      ? 'px-3 py-1.5 rounded-md shadow-lg'
      : style.preset === 'viral'
      ? 'font-extrabold tracking-tight'
      : 'font-semibold';

  const motionInitial =
    style.animation === 'pop'
      ? { opacity: 0.75, scale: 0.88 }
      : style.animation === 'slide-up'
      ? { opacity: 0.6, y: 8 }
      : style.animation === 'fade'
      ? { opacity: 0.35 }
      : { opacity: 1 };

  const motionAnimate = { opacity: 1, scale: 1, y: 0 };

  const alignClass =
    style.alignment === 'left'
      ? 'justify-start text-left'
      : style.alignment === 'right'
      ? 'justify-end text-right'
      : 'justify-center text-center';

  return (
    <div
      className={`pointer-events-none absolute inset-x-3 z-20 flex ${alignClass} ${positionClass}`}
    >
      <AnimatePresence mode="wait">
        <motion.div
          key={active.id}
          initial={motionInitial}
          animate={motionAnimate}
          transition={{ duration: style.animation === 'none' ? 0 : 0.14 }}
          className={`max-w-[92%] break-words leading-snug ${presetClasses}`}
          style={{
            fontFamily: fontStack,
            fontSize: `${fontSizePx}px`,
            color: style.primaryColor,
            backgroundColor:
              style.preset === 'box'
                ? `${style.backgroundColor}E8`
                : 'transparent',
            WebkitTextStroke:
              outlinePx > 0 ? `${outlinePx.toFixed(2)}px ${outlineColor}` : undefined,
            paintOrder: 'stroke fill',
            textShadow,
          }}
        >
          {renderWords()}
        </motion.div>
      </AnimatePresence>
    </div>
  );
};

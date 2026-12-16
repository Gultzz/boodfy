import React, { useEffect, useRef, useState } from 'react';
import { ArrowsClockwiseIcon } from '@phosphor-icons/react/ArrowsClockwise';
import { BookmarkSimpleIcon } from '@phosphor-icons/react/BookmarkSimple';
import { BrainIcon } from '@phosphor-icons/react/Brain';
import { CheckCircleIcon } from '@phosphor-icons/react/CheckCircle';
import { CloudArrowDownIcon } from '@phosphor-icons/react/CloudArrowDown';
import { FireIcon } from '@phosphor-icons/react/Fire';
import { HeadphonesIcon } from '@phosphor-icons/react/Headphones';
import { HighlighterIcon } from '@phosphor-icons/react/Highlighter';
import { TrophyIcon } from '@phosphor-icons/react/Trophy';
import { XCircleIcon } from '@phosphor-icons/react/XCircle';
import './AnimatedIcons.css';

function duotoneStyle(opacity: number): React.CSSProperties {
  return { '--boodfy-duotone-opacity': opacity } as React.CSSProperties;
}

/**
 * Organic breathing & swaying streak flame running on GPU compositor.
 */
export const AnimatedFlameIcon = React.memo(function AnimatedFlameIcon({
  size = 16,
  color = 'currentColor',
  active = false,
  className,
}: {
  size?: number;
  color?: string;
  active?: boolean;
  className?: string;
}) {
  return (
    <span
      className={`boodfy-anim-wrap boodfy-anim-flame ${active ? 'is-active' : ''} ${className ?? ''}`}
      aria-hidden="true"
    >
      <FireIcon
        size={size}
        color={color}
        weight={active ? 'duotone' : 'regular'}
        className={active ? 'boodfy-icon boodfy-icon-duotone' : 'boodfy-icon'}
        style={active ? duotoneStyle(0.38) : undefined}
      />
    </span>
  );
});

/**
 * Tactile ribbon-drop pop bookmark icon for Reader controls.
 */
export const AnimatedBookmarkIcon = React.memo(function AnimatedBookmarkIcon({
  size = 18,
  color = 'currentColor',
  bookmarked,
  className,
}: {
  size?: number;
  color?: string;
  bookmarked: boolean;
  className?: string;
}) {
  const prevRef = useRef(bookmarked);
  const [popping, setPopping] = useState(false);

  useEffect(() => {
    if (bookmarked && !prevRef.current) {
      setPopping(true);
      const timer = setTimeout(() => setPopping(false), 400);
      prevRef.current = bookmarked;
      return () => clearTimeout(timer);
    }
    prevRef.current = bookmarked;
    return undefined;
  }, [bookmarked]);

  return (
    <span
      className={`boodfy-anim-wrap boodfy-anim-bookmark ${popping ? 'is-popping' : ''} ${className ?? ''}`}
      aria-hidden="true"
    >
      <BookmarkSimpleIcon
        size={size}
        color={color}
        weight={bookmarked ? 'fill' : 'duotone'}
        className={bookmarked ? 'boodfy-icon' : 'boodfy-icon boodfy-icon-duotone'}
        style={bookmarked ? undefined : duotoneStyle(0.22)}
      />
    </span>
  );
});

/**
 * Highlighter nib tilts into writing posture when highlight mode activates.
 */
export const AnimatedHighlighterIcon = React.memo(function AnimatedHighlighterIcon({
  size = 18,
  color = 'currentColor',
  active,
  className,
}: {
  size?: number;
  color?: string;
  active: boolean;
  className?: string;
}) {
  return (
    <span
      className={`boodfy-anim-wrap boodfy-anim-highlighter ${active ? 'is-active' : ''} ${className ?? ''}`}
      aria-hidden="true"
    >
      <HighlighterIcon
        size={size}
        color={color}
        weight={active ? 'fill' : 'duotone'}
        className={active ? 'boodfy-icon' : 'boodfy-icon boodfy-icon-duotone'}
        style={active ? undefined : duotoneStyle(0.25)}
      />
    </span>
  );
});

/**
 * Brain icon with calm neural breathe when quiz generation is running.
 */
export const AnimatedBrainIcon = React.memo(function AnimatedBrainIcon({
  size = 24,
  color = 'currentColor',
  pulsing = false,
  className,
}: {
  size?: number;
  color?: string;
  pulsing?: boolean;
  className?: string;
}) {
  return (
    <span
      className={`boodfy-anim-wrap boodfy-anim-brain ${pulsing ? 'is-pulsing' : ''} ${className ?? ''}`}
      aria-hidden="true"
    >
      <BrainIcon
        size={size}
        color={color}
        weight="duotone"
        className="boodfy-icon boodfy-icon-duotone"
        style={duotoneStyle(0.26)}
      />
    </span>
  );
});

/**
 * Celebratory shimmer-tilt trophy icon on reveal.
 */
export const AnimatedTrophyIcon = React.memo(function AnimatedTrophyIcon({
  size = 18,
  color = 'currentColor',
  className,
}: {
  size?: number;
  color?: string;
  className?: string;
}) {
  return (
    <span className={`boodfy-anim-wrap boodfy-anim-trophy ${className ?? ''}`} aria-hidden="true">
      <TrophyIcon
        size={size}
        color={color}
        weight="duotone"
        className="boodfy-icon boodfy-icon-duotone"
        style={duotoneStyle(0.32)}
      />
    </span>
  );
});

/**
 * Continuous 360deg spinning refresh icon while sync/check is active.
 */
export const AnimatedRefreshIcon = React.memo(function AnimatedRefreshIcon({
  size = 16,
  color = 'currentColor',
  spinning = false,
  className,
}: {
  size?: number;
  color?: string;
  spinning?: boolean;
  className?: string;
}) {
  return (
    <span
      className={`boodfy-anim-wrap boodfy-anim-refresh ${spinning ? 'is-spinning' : ''} ${className ?? ''}`}
      aria-hidden="true"
    >
      <ArrowsClockwiseIcon size={size} color={color} weight="bold" className="boodfy-icon" />
    </span>
  );
});

/**
 * Gently bobbing cloud download icon for offline TTS model download.
 */
export const AnimatedCloudDownloadIcon = React.memo(function AnimatedCloudDownloadIcon({
  size = 18,
  color = 'currentColor',
  bobbing = true,
  className,
}: {
  size?: number;
  color?: string;
  bobbing?: boolean;
  className?: string;
}) {
  return (
    <span
      className={`boodfy-anim-wrap boodfy-anim-cloud ${bobbing ? 'is-bobbing' : ''} ${className ?? ''}`}
      aria-hidden="true"
    >
      <CloudArrowDownIcon
        size={size}
        color={color}
        weight="duotone"
        className="boodfy-icon boodfy-icon-duotone"
        style={duotoneStyle(0.28)}
      />
    </span>
  );
});

/**
 * Celebratory hit pop / crisp miss wobble outcome icon for Quiz feedback.
 */
export const AnimatedOutcomeIcon = React.memo(function AnimatedOutcomeIcon({
  variant,
  size = 18,
  color = 'currentColor',
  className,
}: {
  variant: 'hit' | 'miss';
  size?: number;
  color?: string;
  className?: string;
}) {
  return (
    <span
      className={`boodfy-anim-wrap boodfy-anim-outcome ${variant === 'hit' ? 'is-hit' : 'is-miss'} ${className ?? ''}`}
      aria-hidden="true"
    >
      {variant === 'hit' ? (
        <CheckCircleIcon
          size={size}
          color={color}
          weight="duotone"
          className="boodfy-icon boodfy-icon-duotone"
          style={duotoneStyle(0.3)}
        />
      ) : (
        <XCircleIcon
          size={size}
          color={color}
          weight="duotone"
          className="boodfy-icon boodfy-icon-duotone"
          style={duotoneStyle(0.3)}
        />
      )}
    </span>
  );
});

/**
 * Tactile headphones icon with subtle rhythmic pulse while audiobook narration is active.
 */
export const AnimatedHeadphonesIcon = React.memo(function AnimatedHeadphonesIcon({
  size = 18,
  color = 'currentColor',
  active = false,
  className,
}: {
  size?: number;
  color?: string;
  active?: boolean;
  className?: string;
}) {
  return (
    <span
      className={`boodfy-anim-wrap boodfy-anim-headphones ${active ? 'is-active' : ''} ${className ?? ''}`}
      aria-hidden="true"
    >
      <HeadphonesIcon
        size={size}
        color={color}
        weight={active ? 'fill' : 'duotone'}
        className={active ? 'boodfy-icon' : 'boodfy-icon boodfy-icon-duotone'}
        style={active ? undefined : duotoneStyle(0.26)}
      />
    </span>
  );
});

/**
 * GPU 60/120 FPS 4-bar organic audio equalizer for Header, MiniBar & Audiobook Sheet.
 */
export const AnimatedEqualizerBars = React.memo(function AnimatedEqualizerBars({
  active,
  color = 'currentColor',
  height = 16,
  barWidth = 2.5,
  gap = 2,
  className,
}: {
  active: boolean;
  color?: string;
  height?: number;
  barWidth?: number;
  gap?: number;
  className?: string;
}) {
  const barStyle: React.CSSProperties = {
    width: barWidth,
    height,
    borderRadius: barWidth / 2,
    backgroundColor: color,
  };

  return (
    <span
      className={`boodfy-eq-row ${active ? 'is-active' : ''} ${className ?? ''}`}
      style={{ height, gap }}
      aria-hidden="true"
    >
      <span className="boodfy-eq-bar" style={barStyle} />
      <span className="boodfy-eq-bar" style={barStyle} />
      <span className="boodfy-eq-bar" style={barStyle} />
      <span className="boodfy-eq-bar" style={barStyle} />
    </span>
  );
});

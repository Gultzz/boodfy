import { useEffect, useState } from 'react';
import './AnimatedCharts.css';

interface AnimatedRingProps {
  /** Primary ratio 0..1 (e.g. completion or correct ratio) */
  value: number;
  /** Optional secondary ratio 0..1 for dual-arc ring (e.g. misses in rose) */
  secondaryValue?: number;
  size?: number;
  strokeWidth?: number;
  primaryColor?: string;
  secondaryColor?: string;
  centerLabel: string;
  centerSublabel?: string;
}

/**
 * Anel SVG circular / duplo-arco em 60-120 FPS (GPU stroke-dashoffset)
 * fiel ao guia visual ui-ux-audit-boodfy.md.
 */
export function AnimatedRing({
  value,
  secondaryValue = 0,
  size = 92,
  strokeWidth = 9,
  primaryColor = 'var(--primary)',
  secondaryColor = 'var(--danger)',
  centerLabel,
  centerSublabel,
}: AnimatedRingProps) {
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    const id = requestAnimationFrame(() => setMounted(true));
    return () => cancelAnimationFrame(id);
  }, []);

  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const clampedPrimary = Math.max(0, Math.min(1, value));
  const clampedSecondary = Math.max(0, Math.min(1 - clampedPrimary, secondaryValue));

  const primaryOffset = mounted ? circumference * (1 - clampedPrimary) : circumference;
  const secondaryOffset = mounted ? circumference * (1 - clampedSecondary) : circumference;
  const secondaryRotate = -90 + clampedPrimary * 360;

  return (
    <div className="animated-ring-wrap" style={{ width: size, height: size }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke="var(--border)"
          strokeWidth={strokeWidth}
          opacity={0.55}
        />
        {clampedSecondary > 0 && (
          <circle
            className="animated-ring-arc"
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            stroke={secondaryColor}
            strokeWidth={strokeWidth}
            strokeLinecap="round"
            strokeDasharray={circumference}
            strokeDashoffset={secondaryOffset}
            transform={`rotate(${secondaryRotate} ${size / 2} ${size / 2})`}
          />
        )}
        <circle
          className="animated-ring-arc"
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke={primaryColor}
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={primaryOffset}
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
        />
      </svg>
      <div className="animated-ring-center">
        <strong className="animated-ring-value">{centerLabel}</strong>
        {centerSublabel && <span className="animated-ring-sub">{centerSublabel}</span>}
      </div>
    </div>
  );
}

interface AnimatedSplitBarProps {
  leftCount: number;
  rightCount: number;
  leftLabel: string;
  rightLabel: string;
}

/** Barra proporcional GPU (scaleX) comparando Acertos (esmeralda) vs. Erros (rosa) */
export function AnimatedSplitBar({
  leftCount,
  rightCount,
  leftLabel,
  rightLabel,
}: AnimatedSplitBarProps) {
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    const id = requestAnimationFrame(() => setMounted(true));
    return () => cancelAnimationFrame(id);
  }, []);

  const total = Math.max(0, leftCount + rightCount);
  const leftRatio = total > 0 ? leftCount / total : 0;
  const rightRatio = total > 0 ? rightCount / total : 0;

  return (
    <div className="animated-split-bar-wrap">
      <div className="animated-split-legend">
        <span className="split-legend-item good">
          <span className="split-dot good" />
          {leftLabel}: <strong>{leftCount}</strong> ({Math.round(leftRatio * 100)}%)
        </span>
        <span className="split-legend-item bad">
          <span className="split-dot bad" />
          {rightLabel}: <strong>{rightCount}</strong> ({Math.round(rightRatio * 100)}%)
        </span>
      </div>
      <div className="animated-split-track">
        <div
          className="animated-split-seg good"
          style={{
            width: `${leftRatio * 100}%`,
            transform: `scaleX(${mounted ? 1 : 0})`,
          }}
        />
        <div
          className="animated-split-seg bad"
          style={{
            width: `${rightRatio * 100}%`,
            transform: `scaleX(${mounted ? 1 : 0})`,
          }}
        />
      </div>
    </div>
  );
}

export interface BarChartDatum {
  id: string;
  label: string;
  value: number; // 0..100
  displayValue: string;
  tone: 'good' | 'mid' | 'low';
}

/** Gráfico de barras verticais GPU (scaleY com spring curve) para últimas sessões */
export function AnimatedBarChart({
  data,
  title,
}: {
  data: BarChartDatum[];
  title?: string;
}) {
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    const id = requestAnimationFrame(() => setMounted(true));
    return () => cancelAnimationFrame(id);
  }, []);

  if (data.length === 0) return null;

  return (
    <div className="animated-bar-chart">
      {title && <span className="bar-chart-title">{title}</span>}
      <div className="bar-chart-cols">
        {data.map((item, idx) => {
          const pct = Math.max(8, Math.min(100, Math.round(item.value)));
          return (
            <div key={item.id} className="bar-chart-col" title={`${item.label}: ${item.displayValue}`}>
              <span className="bar-chart-val">{item.displayValue}</span>
              <div className="bar-chart-track">
                <div
                  className={`bar-chart-fill ${item.tone}`}
                  style={{
                    height: `${pct}%`,
                    transform: `scaleY(${mounted ? 1 : 0})`,
                    transitionDelay: `${idx * 45}ms`,
                  }}
                />
              </div>
              <span className="bar-chart-label truncate">{item.label}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** Gradiente radial SVG ultraleve adaptado ao tema ativo */
export function AmbientCardGlow({ color = 'var(--primary)' }: { color?: string }) {
  return (
    <div className="ambient-card-glow" aria-hidden="true">
      <div
        className="ambient-card-glow-orb"
        style={{
          background: `radial-gradient(circle at top right, ${color}, transparent 68%)`,
        }}
      />
    </div>
  );
}

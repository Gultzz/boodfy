import { useState, useEffect, useRef, useMemo } from 'react';
import {
  AlertCircle,
  AnimatedFlameIcon,
  AnimatedTrophyIcon,
  Calendar,
  CheckCircle2,
} from '@/components/icons';
import { storage } from '@/services/storage';
import { calculateReadingStreak } from '@/lib/streak-calculator';
import { AnimatedRing } from '@/components/ui/AnimatedCharts';
import { useTranslation } from '@/stores/useI18nStore';
import type { HistoryEntry, StreakInfo } from '@/types';
import './ReadingStreakBadge.css';

export function ReadingStreakBadge() {
  const { t, locale } = useTranslation();
  const [streak, setStreak] = useState<StreakInfo>({
    currentStreak: 0,
    longestStreak: 0,
    readToday: false,
    lastReadDate: null,
  });
  const [entries, setEntries] = useState<HistoryEntry[]>([]);
  const [showPopover, setShowPopover] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    storage.getHistory().then((history) => {
      setEntries(history.entries);
      const info = calculateReadingStreak(history.entries);
      setStreak(info);
    });
  }, []);

  const weekDays = useMemo(() => {
    const activeDates = new Set<string>();
    for (const e of entries) {
      const iso = e.lastActivityAt || e.openedAt;
      if (!iso) continue;
      const d = new Date(iso);
      if (!Number.isNaN(d.getTime())) {
        activeDates.add(
          `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`,
        );
      }
    }
    const today = new Date();
    return Array.from({ length: 7 }, (_, i) => {
      const d = new Date(today);
      d.setDate(today.getDate() - (6 - i));
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      return {
        key,
        label: d.toLocaleDateString(locale, { weekday: 'short' }).replace(/\.$/, '').slice(0, 2),
        active: activeDates.has(key),
      };
    });
  }, [entries, locale]);

  const activeWeekCount = weekDays.filter((d) => d.active).length;

  // Close popover when clicking outside
  useEffect(() => {
    if (!showPopover) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setShowPopover(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [showPopover]);

  const isActive = streak.currentStreak > 0;
  const dayUnit = (n: number) => (n === 1 ? t('streak.day') : t('streak.days'));

  return (
    <div ref={containerRef} className="reading-streak-container">
      <button
        type="button"
        className={`reading-streak-badge ${isActive ? 'active' : ''}`}
        onClick={() => setShowPopover((prev) => !prev)}
        title={t('streak.title')}
      >
        <AnimatedFlameIcon size={16} active={isActive} className="streak-flame" />
        <span>
          {streak.currentStreak} {dayUnit(streak.currentStreak)}
        </span>
      </button>

      {showPopover && (
        <div className="streak-popover">
          <div className="streak-popover-title">
            <AnimatedFlameIcon size={18} active={isActive} className="streak-flame" />
            <span>{t('streak.title')}</span>
          </div>

          <div style={{ display: 'flex', justifyContent: 'center', margin: '8px 0 12px' }}>
            <AnimatedRing
              value={activeWeekCount / 7}
              size={84}
              strokeWidth={8}
              primaryColor="var(--success)"
              centerLabel={`${activeWeekCount}/7`}
              centerSublabel={t('dashboard.last7Days')}
            />
          </div>

          <div className="streak-week-strip">
            {weekDays.map((day) => (
              <div key={day.key} className="streak-week-day">
                <span className={`streak-week-dot ${day.active ? 'active' : ''}`} />
                <span className="streak-week-label">{day.label}</span>
              </div>
            ))}
          </div>

          <div className="streak-popover-stats">
            <div className="streak-stat-row">
              <span>{t('streak.current')}</span>
              <span className="streak-stat-value">
                {streak.currentStreak} {dayUnit(streak.currentStreak)}
              </span>
            </div>
            <div className="streak-stat-row">
              <span style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                <AnimatedTrophyIcon size={14} color="var(--warning)" /> {t('streak.record')}
              </span>
              <span className="streak-stat-value">
                {streak.longestStreak} {dayUnit(streak.longestStreak)}
              </span>
            </div>
            {streak.lastReadDate && (
              <div className="streak-stat-row">
                <span style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                  <Calendar size={13} /> {t('streak.lastRead')}
                </span>
                <span className="streak-stat-value">{streak.lastReadDate}</span>
              </div>
            )}
          </div>

          <div className={`streak-status-msg ${streak.readToday ? 'done' : 'pending'}`}>
            {streak.readToday ? (
              <>
                <CheckCircle2 size={15} style={{ flexShrink: 0 }} />
                <span>{t('streak.doneToday')}</span>
              </>
            ) : (
              <>
                <AlertCircle size={15} style={{ flexShrink: 0 }} />
                <span>{t('streak.pendingToday')}</span>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

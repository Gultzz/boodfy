import { useMemo } from 'react';
import { Award, CheckCircle2, XCircle } from '@/components/icons';
import {
  AmbientCardGlow,
  AnimatedBarChart,
  AnimatedRing,
  AnimatedSplitBar,
  type BarChartDatum,
} from '@/components/ui/AnimatedCharts';
import { getAllAttemptsHistory, type GlobalStudyStats } from '@/services/study-service';
import { useTranslation } from '@/stores/useI18nStore';
import type { StudyData } from '@/types';
import './StudyDashboardCard.css';

interface StudyDashboardCardProps {
  studyData: StudyData;
  globalStats: GlobalStudyStats;
  totalBooks: number;
}

/**
 * Dashboard animado do Modo Estudante (ui-ux-audit-boodfy.md):
 * Anel duplo-arco (acertos em esmeralda + erros em rosa), KPIs reais,
 * barra proporcional Acertos vs. Erros e gráfico de barras das últimas 7 sessões.
 */
export function StudyDashboardCard({
  studyData,
  globalStats,
  totalBooks,
}: StudyDashboardCardProps) {
  const { t, locale } = useTranslation();

  const wrongCount = Math.max(0, globalStats.total - globalStats.correct);
  const correctRatio = globalStats.total > 0 ? globalStats.correct / globalStats.total : 0;
  const wrongRatio = globalStats.total > 0 ? wrongCount / globalStats.total : 0;

  const recentSessions = useMemo<BarChartDatum[]>(() => {
    const history = getAllAttemptsHistory(studyData).slice(0, 7).reverse();
    return history.map((item, idx) => {
      const pct = Math.round(item.accuracy * 100);
      const tone: 'good' | 'mid' | 'low' = pct >= 70 ? 'good' : pct >= 50 ? 'mid' : 'low';
      let label = `#${idx + 1}`;
      try {
        if (item.attempt.finishedAt) {
          label = new Date(item.attempt.finishedAt).toLocaleDateString(locale, {
            day: '2-digit',
            month: '2-digit',
          });
        }
      } catch {
        // keep fallback
      }
      return {
        id: item.attempt.id,
        label,
        value: pct,
        displayValue: `${pct}%`,
        tone,
      };
    });
  }, [studyData, locale]);

  return (
    <section className="study-dashboard-card card">
      <AmbientCardGlow color="var(--success)" />

      <div className="study-dash-top">
        <div className="study-dash-ring-col">
          <AnimatedRing
            value={correctRatio}
            secondaryValue={wrongRatio}
            size={104}
            strokeWidth={10}
            primaryColor="var(--success)"
            secondaryColor="var(--danger)"
            centerLabel={globalStats.total > 0 ? `${Math.round(correctRatio * 100)}%` : '—'}
            centerSublabel={t('study.avgAccuracy')}
          />
        </div>

        <div className="study-dash-kpis">
          <div className="study-dash-kpi">
            <span className="dash-kpi-label">
              <CheckCircle2 size={13} className="good" /> {t('dashboard.hits')}
            </span>
            <strong className="good">{globalStats.correct}</strong>
          </div>
          <div className="study-dash-kpi">
            <span className="dash-kpi-label">
              <XCircle size={13} className="bad" /> {t('dashboard.misses')}
            </span>
            <strong className="bad">{wrongCount}</strong>
          </div>
          <div className="study-dash-kpi">
            <span className="dash-kpi-label">
              <Award size={13} className="primary" /> {t('study.chaptersMastered')}
            </span>
            <strong>
              {globalStats.chaptersMastered}
              <small>/{globalStats.chaptersStudied}</small>
            </strong>
          </div>
          <div className="study-dash-kpi">
            <span className="dash-kpi-label">{t('study.totalAttempts')}</span>
            <strong>
              {globalStats.attempts}
              <small> · {globalStats.booksStudied}/{totalBooks}</small>
            </strong>
          </div>
        </div>
      </div>

      {globalStats.total > 0 && (
        <div className="study-dash-charts">
          <AnimatedSplitBar
            leftCount={globalStats.correct}
            rightCount={wrongCount}
            leftLabel={t('dashboard.hits')}
            rightLabel={t('dashboard.misses')}
          />

          {recentSessions.length > 0 && (
            <AnimatedBarChart
              data={recentSessions}
              title={t('dashboard.recentSessions')}
            />
          )}
        </div>
      )}
    </section>
  );
}

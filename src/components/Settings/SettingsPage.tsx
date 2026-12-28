import { useState, useEffect } from 'react';
import {
  AnimatedCloudDownloadIcon,
  ArrowLeft,
  Check,
  Coffee,
  Folder,
  Globe,
  HardDrive,
  Headphones,
  Sun,
  Moon,
  Monitor,
  Sparkles,
  Trash2,
  Type,
  WifiOff,
  Settings2,
} from '@/components/icons';
import { PALETTE } from '@/lib/colors';
import { SUPERTONIC_TOTAL_BYTES } from '@/services/audiobook-voices';
import { storage } from '@/services/storage';
import { libraryService } from '@/services/library-service';
import { useThemeStore } from '@/stores/useThemeStore';
import { useLibraryStore } from '@/stores/useLibraryStore';
import { useAppStore } from '@/stores/useAppStore';
import { useReaderSettingsStore } from '@/stores/useReaderSettingsStore';
import { useAudiobookStore } from '@/stores/useAudiobookStore';
import { useTranslation } from '@/stores/useI18nStore';
import { SUPPORTED_LANGUAGES } from '@/i18n/translations';
import { AiConfigModal } from '@/components/Study/AiConfigModal';
import type { AppSettings, FitMode, LineSpacing } from '@/types';
import './SettingsPage.css';

interface SettingsPageProps {
  onBack?: () => void;
}

const LINE_HEIGHT_PREVIEW: Record<LineSpacing, number> = {
  compact: 1.48,
  comfortable: 1.78,
  wide: 2.12,
};

function formatTransferMb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function SettingsPage({ onBack }: SettingsPageProps) {
  const { t, language, setLanguage } = useTranslation();
  const theme = useThemeStore((s) => s.theme);
  const setTheme = useThemeStore((s) => s.setTheme);
  const readerSettings = useReaderSettingsStore((s) => s.settings);
  const setFontSize = useReaderSettingsStore((s) => s.setFontSize);
  const setLineSpacing = useReaderSettingsStore((s) => s.setLineSpacing);
  const setDefaultViewMode = useReaderSettingsStore((s) => s.setDefaultViewMode);
  const setReadingTheme = useReaderSettingsStore((s) => s.setReadingTheme);
  const initAudiobook = useAudiobookStore((s) => s.initialize);
  const ttsStatus = useAudiobookStore((s) => s.modelStatus);
  const ttsProgress = useAudiobookStore((s) => s.downloadProgress);
  const downloadTtsModel = useAudiobookStore((s) => s.downloadModel);
  const cancelTtsDownload = useAudiobookStore((s) => s.cancelDownload);
  const deleteTtsModel = useAudiobookStore((s) => s.deleteModel);
  const backToLibrary = useAppStore((s) => s.backToLibrary);
  const handleBack = onBack || backToLibrary;

  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [dataPath, setDataPath] = useState<string>('');
  const [version, setVersion] = useState<string>('');
  const [showAiConfig, setShowAiConfig] = useState(false);

  useEffect(() => {
    storage.getSettings().then(setSettings);
    window.electronAPI.getDataPath().then(setDataPath);
    window.electronAPI.getVersion().then(setVersion);
    void initAudiobook();
  }, [initAudiobook]);

  const handleSelectFolder = async () => {
    if (!settings) return;
    const folder = await window.electronAPI.openFolderDialog();
    if (folder) {
      const updated = { ...settings, watchFolder: folder };
      setSettings(updated);
      await storage.saveSettings(updated);
      const lib = await storage.getLibrary();
      lib.watchFolder = folder;
      await storage.saveLibrary(lib);
      await libraryService.scanWatchFolder(folder);
      await useLibraryStore.getState().loadLibrary();
    }
  };

  const handleClearFolder = async () => {
    if (!settings) return;
    const updated = { ...settings, watchFolder: null };
    setSettings(updated);
    await storage.saveSettings(updated);
    const lib = await storage.getLibrary();
    lib.watchFolder = null;
    await storage.saveLibrary(lib);
    await useLibraryStore.getState().loadLibrary();
  };

  const handleFitModeChange = async (mode: FitMode) => {
    if (!settings) return;
    const updated = { ...settings, defaultFitMode: mode };
    setSettings(updated);
    await storage.saveSettings(updated);
  };

  const handleOpenDataFolder = () => {
    if (dataPath) {
      window.electronAPI.openPath(dataPath);
    }
  };

  const spacingOptions: { key: LineSpacing; label: string }[] = [
    { key: 'compact', label: t('reader.spacing.compact') },
    { key: 'comfortable', label: t('reader.spacing.comfortable') },
    { key: 'wide', label: t('reader.spacing.wide') },
  ];

  return (
    <div className="settings-page">
      <header className="settings-header">
        <div className="settings-header-left">
          <button className="btn btn-ghost btn-icon" onClick={handleBack} title={t('common.back')}>
            <ArrowLeft size={18} />
          </button>
          <h2>{t('settings.title')}</h2>
        </div>
      </header>

      <div className="settings-content">
        <div className="settings-container">
          {/* 6 Idiomas Nativos com Troca Instantânea */}
          <section className="settings-section card">
            <h3 className="settings-heading-icon">
              <Globe size={17} /> {t('settings.language')}
            </h3>
            <p className="settings-desc">{t('settings.languageDesc')}</p>
            <div className="language-grid">
              {SUPPORTED_LANGUAGES.map((lang) => {
                const active = language === lang.code;
                return (
                  <button
                    key={lang.code}
                    type="button"
                    className={`lang-btn ${active ? 'active' : ''}`}
                    onClick={() => void setLanguage(lang.code)}
                  >
                    <span>{lang.nativeName}</span>
                  </button>
                );
              })}
            </div>
          </section>

          {/* Aparência do Aplicativo (Menus, Estante e Janelas) */}
          <section className="settings-section card">
            <h3>{t('reader.theme')}</h3>
            <p className="settings-desc">{t('settings.appearanceDesc')}</p>
            <div className="theme-options">
              {(
                [
                  {
                    id: 'dark',
                    label: t('settings.theme.dark'),
                    icon: Moon,
                    palette: PALETTE.dark,
                  },
                  {
                    id: 'light',
                    label: t('settings.theme.light'),
                    icon: Sun,
                    palette: PALETTE.light,
                  },
                  {
                    id: 'sepia',
                    label: t('settings.theme.sepia'),
                    icon: Coffee,
                    palette: PALETTE.sepia,
                  },
                  {
                    id: 'system',
                    label: t('settings.theme.system'),
                    icon: Monitor,
                    palette: null,
                  },
                ] as const
              ).map((opt) => {
                const active = theme === opt.id;
                const IconComp = opt.icon;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    aria-pressed={active}
                    className={`theme-preview-card ${active ? 'active' : ''}`}
                    onClick={() => void setTheme(opt.id)}
                  >
                    {active && (
                      <span className="theme-preview-check" aria-hidden="true">
                        <Check size={11} />
                      </span>
                    )}

                    {opt.palette ? (
                      <div
                        className="theme-mini-screen"
                        style={{
                          backgroundColor: opt.palette.bg,
                          borderColor: opt.palette.border,
                        }}
                        aria-hidden="true"
                      >
                        <div
                          className="theme-mini-topbar"
                          style={{
                            backgroundColor: opt.palette.surface,
                            borderBottomColor: opt.palette.border,
                          }}
                        >
                          <span
                            className="theme-mini-brand"
                            style={{ backgroundColor: opt.palette.primary }}
                          />
                          <span
                            className="theme-mini-pill"
                            style={{ backgroundColor: opt.palette.primarySoft }}
                          />
                        </div>
                        <div className="theme-mini-body">
                          <div
                            className="theme-mini-card"
                            style={{
                              backgroundColor: opt.palette.surface,
                              borderColor: opt.palette.border,
                            }}
                          >
                            <span
                              className="theme-mini-line strong"
                              style={{ backgroundColor: opt.palette.text }}
                            />
                            <span
                              className="theme-mini-line muted"
                              style={{ backgroundColor: opt.palette.textSecondary }}
                            />
                            <span
                              className="theme-mini-progress"
                              style={{ backgroundColor: opt.palette.accent }}
                            />
                          </div>
                        </div>
                      </div>
                    ) : (
                      <div className="theme-mini-screen is-split" aria-hidden="true">
                        <div
                          className="theme-mini-half"
                          style={{ backgroundColor: PALETTE.light.bg }}
                        >
                          <div
                            className="theme-mini-half-card"
                            style={{
                              backgroundColor: PALETTE.light.surface,
                              borderColor: PALETTE.light.border,
                            }}
                          >
                            <span
                              className="theme-mini-line strong"
                              style={{ backgroundColor: PALETTE.light.text }}
                            />
                            <span
                              className="theme-mini-progress"
                              style={{ backgroundColor: PALETTE.light.primary }}
                            />
                          </div>
                        </div>
                        <div
                          className="theme-mini-half"
                          style={{ backgroundColor: PALETTE.dark.bg }}
                        >
                          <div
                            className="theme-mini-half-card"
                            style={{
                              backgroundColor: PALETTE.dark.surface,
                              borderColor: PALETTE.dark.border,
                            }}
                          >
                            <span
                              className="theme-mini-line strong"
                              style={{ backgroundColor: PALETTE.dark.text }}
                            />
                            <span
                              className="theme-mini-progress"
                              style={{ backgroundColor: PALETTE.dark.primary }}
                            />
                          </div>
                        </div>
                      </div>
                    )}

                    <div className="theme-preview-footer">
                      <IconComp size={15} />
                      <span className="truncate">{opt.label}</span>
                    </div>
                  </button>
                );
              })}
            </div>
          </section>

          {/* Tema da Leitura (PDF e Texto — independente do aplicativo) */}
          <section className="settings-section card">
            <h3>{t('reader.readingTheme')}</h3>
            <p className="settings-desc">{t('reader.readingThemeDesc')}</p>
            <div className="theme-options reading-theme-options">
              {(
                [
                  {
                    id: 'original',
                    label: t('reader.readingTheme.original'),
                    icon: Sun,
                    paperBg: '#ffffff',
                    paperBorder: '#e2e8f0',
                    inkPrimary: '#0f172a',
                    inkMuted: '#64748b',
                    hlColor: 'rgba(250, 204, 21, 0.45)',
                    accent: '#4f46e5',
                  },
                  {
                    id: 'sepia',
                    label: t('reader.readingTheme.sepia'),
                    icon: Coffee,
                    paperBg: '#fbf0d9',
                    paperBorder: '#dec99d',
                    inkPrimary: '#433422',
                    inkMuted: '#786144',
                    hlColor: 'rgba(217, 119, 6, 0.28)',
                    accent: '#9c5b24',
                  },
                  {
                    id: 'dark',
                    label: t('reader.readingTheme.dark'),
                    icon: Moon,
                    paperBg: '#09090b',
                    paperBorder: '#27272a',
                    inkPrimary: '#f4f4f5',
                    inkMuted: '#a1a1aa',
                    hlColor: 'rgba(99, 102, 241, 0.36)',
                    accent: '#6366f1',
                  },
                ] as const
              ).map((opt) => {
                const active = readerSettings.readingTheme === opt.id;
                const IconComp = opt.icon;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    aria-pressed={active}
                    className={`theme-preview-card ${active ? 'active' : ''}`}
                    onClick={() => void setReadingTheme(opt.id)}
                  >
                    {active && (
                      <span className="theme-preview-check" aria-hidden="true">
                        <Check size={11} />
                      </span>
                    )}

                    <div
                      className="theme-mini-page"
                      style={{
                        backgroundColor: opt.paperBg,
                        borderColor: opt.paperBorder,
                      }}
                      aria-hidden="true"
                    >
                      <span
                        className="theme-mini-page-heading"
                        style={{ backgroundColor: opt.inkPrimary }}
                      />
                      <span
                        className="theme-mini-page-rule"
                        style={{ backgroundColor: opt.accent }}
                      />
                      <span
                        className="theme-mini-page-line"
                        style={{ backgroundColor: opt.inkMuted }}
                      />
                      <span
                        className="theme-mini-page-hl"
                        style={{ backgroundColor: opt.hlColor }}
                      >
                        <span
                          className="theme-mini-page-line"
                          style={{ backgroundColor: opt.inkPrimary, width: '100%' }}
                        />
                      </span>
                      <span
                        className="theme-mini-page-line short"
                        style={{ backgroundColor: opt.inkMuted }}
                      />
                    </div>

                    <div className="theme-preview-footer">
                      <IconComp size={15} />
                      <span className="truncate">{opt.label}</span>
                    </div>
                  </button>
                );
              })}
            </div>
          </section>

          {/* Tipografia Padrão de Leitura com Prévia ao Vivo */}
          <section className="settings-section card">
            <h3 className="settings-heading-icon">
              <Type size={17} /> {t('settings.typography')}
            </h3>
            <p className="settings-desc">{t('settings.typographyDesc')}</p>

            <div className="typography-controls-row">
              <div className="typography-control">
                <span className="typography-control-label">
                  {t('reader.fontSize')}: <strong>{readerSettings.fontSize}px</strong>
                </span>
                <div className="typography-stepper">
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => void setFontSize(readerSettings.fontSize - 1)}
                    disabled={readerSettings.fontSize <= 14}
                  >
                    A-
                  </button>
                  <input
                    type="range"
                    min={14}
                    max={28}
                    value={readerSettings.fontSize}
                    onChange={(e) => void setFontSize(Number(e.target.value))}
                    className="typography-range"
                  />
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => void setFontSize(readerSettings.fontSize + 1)}
                    disabled={readerSettings.fontSize >= 28}
                  >
                    A+
                  </button>
                </div>
              </div>

              <div className="typography-control">
                <span className="typography-control-label">{t('reader.lineSpacing')}</span>
                <div className="typography-spacing-pills">
                  {spacingOptions.map((opt) => (
                    <button
                      key={opt.key}
                      type="button"
                      className={`btn btn-sm ${
                        readerSettings.lineSpacing === opt.key ? 'btn-primary' : 'btn-secondary'
                      }`}
                      onClick={() => void setLineSpacing(opt.key)}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div
              className="typography-live-preview"
              data-reading-theme={readerSettings.readingTheme}
              style={{
                fontSize: `${readerSettings.fontSize}px`,
                lineHeight: LINE_HEIGHT_PREVIEW[readerSettings.lineSpacing],
              }}
            >
              {t('settings.typographyPreview')}
            </div>
          </section>

          {/* Audiolivro Offline (Sherpa-ONNX + Supertonic 3 Int8 · ~138.6 MB) */}
          <section className="settings-section card">
            <h3 className="settings-heading-icon">
              <Headphones size={17} /> {t('settings.audiobookSection')}
            </h3>
            <p className="settings-desc">{t('settings.audiobookDesc')}</p>

            {(() => {
              const isInstalled = Boolean(ttsStatus?.installed);
              const isDownloading = Boolean(
                ttsStatus?.downloading || ttsProgress?.status === 'downloading',
              );
              const dlPercent = Math.max(0, Math.min(100, Math.round(ttsProgress?.percent ?? 0)));
              const dlTotal = Math.max(1, ttsProgress?.totalBytes ?? SUPERTONIC_TOTAL_BYTES);
              const dlDone = Math.min(Math.max(0, ttsProgress?.downloadedBytes ?? 0), dlTotal);
              const sizeLabel = formatTransferMb(
                ttsStatus?.installedBytes || SUPERTONIC_TOTAL_BYTES,
              );

              return (
                <div className={`settings-tts-tier-card ${isDownloading ? 'downloading' : ''}`}>
                  <div className="settings-tts-tier-head">
                    <strong>Sherpa-ONNX · Supertonic 3 Int8</strong>
                    {isDownloading ? (
                      <span className="settings-tts-pct-pill" aria-live="polite">
                        {dlPercent}%
                      </span>
                    ) : (
                      <span className={`settings-tts-badge ${isInstalled ? 'ready' : 'muted'}`}>
                        {isInstalled
                          ? `${t('audiobook.modelInstalled')} (${sizeLabel})`
                          : `~${formatTransferMb(SUPERTONIC_TOTAL_BYTES)}`}
                      </span>
                    )}
                  </div>

                  <span className="settings-tts-tier-desc">
                    {isInstalled
                      ? t('audiobook.modelReadyDesc')
                      : t('audiobook.modelDownloadDesc')}
                  </span>

                  <div className="settings-tts-tier-actions">
                    {isDownloading ? (
                      <div className="settings-tts-dl-box">
                        <div
                          className="settings-tts-dl-track"
                          role="progressbar"
                          aria-label={t('audiobook.downloading')}
                          aria-valuemin={0}
                          aria-valuemax={100}
                          aria-valuenow={dlPercent}
                        >
                          <div
                            className="settings-tts-dl-fill"
                            style={{ width: `${Math.max(2, dlPercent)}%` }}
                          />
                        </div>
                        <div className="settings-tts-dl-footer">
                          <span className="settings-tts-dl-bytes truncate">
                            {ttsProgress?.fileIndex && ttsProgress?.totalFiles
                              ? `${ttsProgress.fileIndex}/${ttsProgress.totalFiles} · `
                              : ''}
                            {formatTransferMb(dlDone)} / {formatTransferMb(dlTotal)}
                            {ttsProgress?.currentFile ? ` (${ttsProgress.currentFile})` : ''}
                          </span>
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            onClick={() => void cancelTtsDownload()}
                          >
                            {t('common.cancel')}
                          </button>
                        </div>
                      </div>
                    ) : isInstalled ? (
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => void deleteTtsModel()}
                      >
                        <Trash2 size={14} />
                        {t('audiobook.deleteModel')}
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={() => void downloadTtsModel()}
                      >
                        <AnimatedCloudDownloadIcon size={15} bobbing />
                        {t('audiobook.downloadModel')} (~{formatTransferMb(SUPERTONIC_TOTAL_BYTES)})
                      </button>
                    )}
                  </div>
                </div>
              );
            })()}

            {ttsProgress?.status === 'error' && ttsProgress.error && (
              <p className="settings-tts-error">{ttsProgress.error}</p>
            )}
          </section>

          {/* Modo Estudante e IA */}
          <section className="settings-section card">
            <h3>{t('settings.aiSection')}</h3>
            <p className="settings-desc">{t('settings.aiDesc')}</p>
            <div className="folder-setting">
              <div className="folder-path truncate">
                {settings?.ai.enabled ? (
                  <>
                    <Sparkles size={18} />
                    <span>
                      <strong>{t('study.aiActive')}:</strong> {settings.ai.model} (
                      {settings.ai.baseUrl})
                    </span>
                  </>
                ) : (
                  <>
                    <WifiOff size={18} />
                    <span>
                      <strong>{t('study.offlineActive')}</strong>
                    </span>
                  </>
                )}
              </div>
              <div className="folder-actions">
                <button className="btn btn-primary" onClick={() => setShowAiConfig(true)}>
                  <Settings2 size={16} />
                  {t('study.configureAi')}
                </button>
              </div>
            </div>
          </section>

          {/* Comportamento do Leitor */}
          <section className="settings-section card">
            <h3>{t('settings.readerDefault')}</h3>
            <p className="settings-desc">{t('settings.readerDefaultDesc')}</p>
            <div className="fit-options">
              <button
                type="button"
                className={`btn btn-secondary ${readerSettings.defaultViewMode === 'pdf' ? 'btn-primary' : ''}`}
                onClick={() => void setDefaultViewMode('pdf')}
              >
                {t('reader.modePdf')}
              </button>
              <button
                type="button"
                className={`btn btn-secondary ${readerSettings.defaultViewMode === 'fluid' ? 'btn-primary' : ''}`}
                onClick={() => void setDefaultViewMode('fluid')}
              >
                {t('reader.modeFluid')}
              </button>
            </div>
            <div className="fit-options">
              <button
                type="button"
                className={`btn btn-secondary ${settings?.defaultFitMode === 'height' ? 'btn-primary' : ''}`}
                onClick={() => void handleFitModeChange('height')}
              >
                {t('reader.fitHeight')}
              </button>
              <button
                type="button"
                className={`btn btn-secondary ${settings?.defaultFitMode === 'width' ? 'btn-primary' : ''}`}
                onClick={() => void handleFitModeChange('width')}
              >
                {t('reader.fitWidth')}
              </button>
            </div>
          </section>

          {/* Pasta Monitorada */}
          <section className="settings-section card">
            <h3>{t('settings.watchFolder')}</h3>
            <div className="folder-setting">
              <div className="folder-path truncate">
                <Folder size={18} />
                <span>
                  {settings?.watchFolder ||
                    useLibraryStore.getState().library.watchFolder ||
                    'Nenhuma pasta configurada'}
                </span>
              </div>
              <div className="folder-actions">
                <button className="btn btn-secondary" onClick={() => void handleSelectFolder()}>
                  {t('library.addFolder')}
                </button>
                {(settings?.watchFolder || useLibraryStore.getState().library.watchFolder) && (
                  <button className="btn btn-ghost" onClick={() => void handleClearFolder()}>
                    {t('common.remove')}
                  </button>
                )}
              </div>
            </div>
          </section>

          {/* Armazenamento Local e Privacidade */}
          <section className="settings-section card">
            <h3>{t('settings.localStorage')}</h3>
            <p className="settings-desc">{t('settings.localStorageDesc')}</p>
            <div className="data-path-box">
              <HardDrive size={18} />
              <span className="truncate">{dataPath}</span>
              <button className="btn btn-secondary btn-sm" onClick={handleOpenDataFolder}>
                Abrir Pasta
              </button>
            </div>
          </section>

          {/* Sobre */}
          <section className="settings-section card">
            <h3>{t('settings.about')}</h3>
            <div className="about-info">
              <p>
                <strong>Versão:</strong> {version || '1.0.9'}
              </p>
            </div>
          </section>
        </div>
      </div>

      <AiConfigModal
        isOpen={showAiConfig}
        onClose={() => setShowAiConfig(false)}
        onSaved={(updated) => setSettings(updated)}
      />
    </div>
  );
}

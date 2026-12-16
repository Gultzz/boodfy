import { useState } from 'react';
import {
  AnimatedRefreshIcon,
  Search,
  Plus,
  FolderOpen,
  History,
  GraduationCap,
  Settings,
} from '@/components/icons';
import { useLibraryStore } from '@/stores/useLibraryStore';
import { useAppStore } from '@/stores/useAppStore';
import { useTranslation } from '@/stores/useI18nStore';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ICON_MD } from '@/components/ui/icon';
import { ReadingStreakBadge } from './ReadingStreakBadge';

export function LibraryHeader() {
  const { t } = useTranslation();
  const search = useLibraryStore((s) => s.search);
  const setSearch = useLibraryStore((s) => s.setSearch);
  const addFiles = useLibraryStore((s) => s.addFiles);
  const addFolder = useLibraryStore((s) => s.addFolder);
  const refreshWatchFolder = useLibraryStore((s) => s.refreshWatchFolder);
  const watchFolder = useLibraryStore((s) => s.library.watchFolder);
  const navigateTo = useAppStore((s) => s.navigateTo);
  const [refreshing, setRefreshing] = useState(false);

  const handleRefreshFolder = async () => {
    setRefreshing(true);
    try {
      await refreshWatchFolder();
    } finally {
      setTimeout(() => setRefreshing(false), 450);
    }
  };

  return (
    <header className="app-header library-header">
      <div className="app-header-left">
        <h1 className="app-header-title">
          <img
            src="./logo-extended.png"
            alt="Boodfy"
            className="app-header-logo"
          />
        </h1>
      </div>
      <div className="library-header-center">
        <div className="search-box">
          <Search size={ICON_MD} className="search-icon" />
          <Input
            className="search-input"
            placeholder={t('library.searchPlaceholder')}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
      </div>
      <div className="app-header-right">
        <ReadingStreakBadge />
        <Button onClick={addFiles} title={t('library.addFilesTitle')}>
          <Plus size={ICON_MD} />
          {t('library.addFiles')}
        </Button>
        <Button variant="ghost" size="icon" onClick={addFolder} title={t('library.addFolder')}>
          <FolderOpen size={ICON_MD} />
        </Button>
        {watchFolder && (
          <Button
            variant="ghost"
            size="icon"
            onClick={() => void handleRefreshFolder()}
            title={t('library.refreshFolder')}
          >
            <AnimatedRefreshIcon size={ICON_MD} spinning={refreshing} />
          </Button>
        )}
        <Button variant="ghost" size="icon" onClick={() => navigateTo('study')} title={t('nav.study')}>
          <GraduationCap size={ICON_MD} />
        </Button>
        <Button variant="ghost" size="icon" onClick={() => navigateTo('history')} title={t('nav.history')}>
          <History size={ICON_MD} />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          onClick={() => navigateTo('settings')}
          title={t('nav.settings')}
        >
          <Settings size={ICON_MD} />
        </Button>
      </div>
    </header>
  );
}

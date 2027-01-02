import { useEffect, useRef, useState } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';
import { useAppBootstrap } from '../../../app/bootstrap/AppBootstrapProvider';
import { useTheme } from '../../../app/theme/useTheme';
import type { SidebarShellProps, ThemeId } from '../../../app/theme/types';
import { getNavigationSections, isNavItemActive, type NavSectionId } from '../../../components/layout/navigation';
import { NavIcon } from '../../../components/layout/NavIcon';
import { AtlasClock } from './AtlasClock';
import { AtlasMark } from './AtlasMark';
import { PluginNavigation } from '../../../features/plugins/components/PluginNavigation';
import { FailoverNotice } from '../../../features/connections/FailoverNotice';
import { RuntimePowerButton } from '../../../features/system/components/RuntimePowerButton';
import { useDevMode } from '../../../features/settings/hooks/useWebUIPreferences';
import { useI18n } from '../../../i18n/i18n';

const sectionNumbers: Record<NavSectionId, string> = {
  monitor: '01', jobs: '02', content: '03', people: '04', platform: '05', settings: '06',
};

export function Sidebar({ isOpen, onClose, statusText }: SidebarShellProps) {
  const location = useLocation();
  const devMode = useDevMode();
  const { t } = useI18n();
  return (
    <>
      <button className={`atlas-overlay ${isOpen ? 'is-open' : ''}`} onClick={onClose} aria-label={t('shell.closeNavigation')} tabIndex={isOpen ? 0 : -1} />
      <aside id="atlas-navigation" className={`atlas-sidebar ${isOpen ? 'is-open' : ''}`}>
        <NavLink className="atlas-brand" to="/" onClick={onClose} aria-label={t('shell.dashboardLink')}>
          <AtlasMark />
          <span><strong>ULTIMA</strong><small>{t('shell.brandTagline')}</small></span>
        </NavLink>
        <nav aria-label={t('shell.primaryNavigation')}>
          {getNavigationSections(devMode).map((section) => (
            <section key={section.id}>
              <h2>{sectionNumbers[section.id]} // {t(`shell.sidebarSections.${section.id}`)}</h2>
              {section.items.map((item) => (
                <NavLink key={item.path} to={item.path} end={item.exact ?? false} onClick={onClose}
                  className={({ isActive }) => `atlas-nav-link ${isNavItemActive(item, location.pathname, location.search, isActive) ? 'is-active' : ''}`}>
                  <NavIcon name={item.icon} /><span>{item.label}</span>
                </NavLink>
              ))}
            </section>
          ))}
          {devMode && <PluginNavigation onNavigate={onClose} />}
        </nav>
        <footer><span>US-CT // ULTIMA ATLAS</span><small>{statusText}</small></footer>
      </aside>
    </>
  );
}

export function AppShell() {
  const [open, setOpen] = useState(false);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const sidebarRef = useRef<HTMLDivElement>(null);
  const location = useLocation();
  const { statusText } = useAppBootstrap();
  const { theme, themes, setTheme } = useTheme();
  const { t } = useI18n();
  const close = () => { setOpen(false); toggleRef.current?.focus(); };

  useEffect(() => {
    const frame = requestAnimationFrame(() => setOpen(false));
    return () => cancelAnimationFrame(frame);
  }, [location.pathname, location.search]);

  useEffect(() => {
    const desktop = window.matchMedia('(min-width: 1024px)');
    const resize = () => { if (desktop.matches) setOpen(false); };
    desktop.addEventListener('change', resize);
    return () => desktop.removeEventListener('change', resize);
  }, []);

  useEffect(() => {
    if (!open) return;
    const oldOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    sidebarRef.current?.querySelector<HTMLAnchorElement>('a')?.focus();
    const keydown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { setOpen(false); toggleRef.current?.focus(); }
      if (event.key !== 'Tab') return;
      const controls = Array.from(sidebarRef.current?.querySelectorAll<HTMLElement>('a, button') ?? []).filter((element) => element.offsetParent !== null);
      const first = controls[0];
      const last = controls.at(-1);
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    };
    document.addEventListener('keydown', keydown);
    return () => { document.body.style.overflow = oldOverflow; document.removeEventListener('keydown', keydown); };
  }, [open]);

  return (
    <div className="atlas-layout">
      <a href="#atlas-main" className="atlas-skip">{t('shell.skipToContent')}</a>
      <div ref={sidebarRef}><Sidebar isOpen={open} onClose={close} statusText={statusText} /></div>
      <div className="atlas-workspace">
        <header className="atlas-shell-header">
          <button ref={toggleRef} className="atlas-menu" type="button" aria-label={open ? t('shell.closeMenu') : t('shell.openMenu')} aria-expanded={open} aria-controls="atlas-navigation" onClick={() => setOpen(!open)}>
            <NavIcon name="logs" />
          </button>
          <span>ULTIMASCRAPER <small>{t('shell.headerTagline')}</small></span>
          <div className="atlas-shell-header__actions">
            <AtlasClock />
            <FailoverNotice />
            <RuntimePowerButton />
            {/* Matches the Settings appearance section: a single theme offers no choice. */}
            {themes.length > 1 && (
              <label className="atlas-theme"><span className="sr-only">{t('shell.activeTheme')}</span>
                <select aria-label={t('shell.activeTheme')} value={theme.id} onChange={(event) => setTheme(event.target.value as ThemeId)}>
                  {themes.map((entry) => <option key={entry.id} value={entry.id}>{entry.label}</option>)}
                </select>
              </label>
            )}
          </div>
        </header>
        <main id="atlas-main" className="atlas-main" tabIndex={-1} inert={open}><Outlet /></main>
        <footer className="atlas-shell-footer"><span>ULTIMA // CONTROL</span><span>{t('shell.footerMotto')}</span></footer>
      </div>
    </div>
  );
}

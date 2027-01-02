import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';

import { getDocumentTitle } from '../../src/components/layout/navigation';
import { AppearanceSettingsSection } from '../../src/features/settings/components/AppearanceSettingsSection';
import { SecuritySettingsSection } from '../../src/features/settings/components/SecuritySettingsSection';
import { MIN_WEBUI_PASSWORD_LENGTH } from '../../src/api/webui';
import { en } from '../../src/i18n/catalogs/en';
import { initialLocale, setLocale, t, type Catalog } from '../../src/i18n/i18n';
import { LOCALES, matchLocale } from '../../src/i18n/locales';
import { Sidebar } from '../../src/themes/ultima-atlas/layout/AppShell';
import { renderWithProviders } from './testUtils';

type Node = string | { [key: string]: Node };

function messages(node: Node, prefix = ''): Map<string, string[]> {
  const found = new Map<string, string[]>();
  if (typeof node === 'string') return found;
  for (const [key, value] of Object.entries(node)) {
    const path = `${prefix}${key}`;
    if (typeof value === 'string') {
      found.set(path, [value]);
    } else if ('other' in value && typeof value.other === 'string') {
      // A plural message: its forms count as one message.
      found.set(path, Object.values(value) as string[]);
    } else {
      for (const [child, texts] of messages(value, `${path}.`)) found.set(child, texts);
    }
  }
  return found;
}

function placeholders(texts: string[]): string[] {
  return [...new Set(texts.flatMap((text) => text.match(/\{\w+\}/g) ?? []))].sort();
}

async function loadCatalog(code: string): Promise<Catalog> {
  return (await import(`../../src/i18n/catalogs/${code}.ts`)).default as Catalog;
}

describe('catalogues', () => {
  const source = messages(en as unknown as Node);

  it.each(LOCALES.filter((locale) => locale.code !== 'en').map((locale) => locale.code))(
    '%s has every English message, no extras, and the same placeholders',
    async (code) => {
      const catalog = messages((await loadCatalog(code)) as unknown as Node);
      expect([...catalog.keys()].sort()).toEqual([...source.keys()].sort());
      for (const [key, texts] of source) {
        expect(placeholders(catalog.get(key) ?? []), `${code} ${key}`).toEqual(placeholders(texts));
        for (const text of catalog.get(key) ?? []) expect(text.trim(), `${code} ${key}`).not.toBe('');
      }
    },
  );
});

describe('choosing a language', () => {
  it('matches browser languages exactly, by language, or falls back to English', () => {
    expect(matchLocale(['ja-JP', 'en'])).toBe('ja');
    expect(matchLocale(['zh-TW'])).toBe('zh-CN');
    expect(matchLocale(['pt-BR', 'de-AT'])).toBe('de');
    expect(matchLocale(['pt-BR'])).toBe('en');
  });

  it('prefers the stored choice over the browser', () => {
    localStorage.setItem('usr_locale', 'hi');
    expect(initialLocale()).toBe('hi');
    localStorage.setItem('usr_locale', 'klingon');
    expect(initialLocale()).toBe(matchLocale(navigator.languages));
  });
});

describe('translating', () => {
  it('fills placeholders, groups numbers and picks plural forms for the language', async () => {
    expect(t('confirmDialog.historyRows', { count: 1, table: 'jobs' })).toBe('1 history row removed; cleaning jobs.');
    expect(t('confirmDialog.historyRows', { count: 2155035, table: 'jobs' })).toBe(
      '2,155,035 history rows removed; cleaning jobs.',
    );

    await act(() => setLocale('de', { persist: false }));
    expect(t('confirmDialog.historyRows', { count: 2155035, table: 'jobs' })).toBe(
      '2.155.035 Verlaufszeilen entfernt; jobs wird bereinigt.',
    );
    expect(getDocumentTitle('/settings')).toBe('Einstellungen | UltimaScraper');
  });

  it('switches the sidebar, page language and stored choice together', async () => {
    render(
      <MemoryRouter>
        <Sidebar isOpen={false} onClose={() => {}} statusText="Ready" />
      </MemoryRouter>,
    );
    expect(screen.getByRole('heading', { name: '06 // Configuration' })).toBeInTheDocument();

    await act(() => setLocale('ja'));

    expect(screen.getByRole('heading', { name: '06 // 構成' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '設定' })).toHaveAttribute('href', '/settings');
    expect(screen.getByRole('navigation', { name: 'メインナビゲーション' })).toBeInTheDocument();
    expect(document.documentElement.lang).toBe('ja');
    expect(localStorage.getItem('usr_locale')).toBe('ja');
  });

  it('offers every language in Settings and flags drafts that are not reviewed', async () => {
    renderWithProviders(<AppearanceSettingsSection />, { withRouter: false });
    const picker = screen.getByLabelText('Language');
    expect(Array.from((picker as HTMLSelectElement).options, (option) => option.value)).toEqual(
      LOCALES.map((locale) => locale.code),
    );
    expect(screen.queryByRole('note')).not.toBeInTheDocument();

    fireEvent.change(picker, { target: { value: 'fr' } });

    expect(await screen.findByRole('heading', { name: 'Apparence et affichage' })).toBeInTheDocument();
    expect(screen.getByRole('note')).toHaveTextContent('brouillon automatique');
    await waitFor(() => expect(screen.getByLabelText('Langue')).toHaveValue('fr'));
  });

  it('words Security & Access messages in the chosen language', async () => {
    await act(() => setLocale('es', { persist: false }));
    renderWithProviders(<SecuritySettingsSection />, { withRouter: false });

    expect(screen.getByRole('heading', { name: 'Seguridad y acceso' })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Nueva contraseña'), { target: { value: 'x' } });
    fireEvent.change(screen.getByLabelText('Confirmar la nueva contraseña'), { target: { value: 'x' } });
    fireEvent.click(screen.getByRole('button', { name: 'Actualizar contraseña' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      `La nueva contraseña debe tener al menos ${MIN_WEBUI_PASSWORD_LENGTH} caracteres.`,
    );
  });
});

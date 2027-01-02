import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  type SearchEngine,
  buildGoogleSearchUrl,
  buildUserSearchQuery,
  buildUserSearchUrl,
  buildYandexSearchUrl,
} from '../lib/userProfileUtils';

interface UserSearchSplitButtonProps {
  username: string;
  site?: string | null;
  className?: string;
  disabled?: boolean;
}

const SEARCH_ENGINE_STORAGE_KEY = 'usv_user_profile_search_engine';

export function UserSearchSplitButton({
  username,
  site,
  className = '',
  disabled = false,
}: UserSearchSplitButtonProps) {
  const [engine, setEngine] = useState<SearchEngine>(() => {
    try {
      const saved = localStorage.getItem(SEARCH_ENGINE_STORAGE_KEY);
      if (saved === 'google' || saved === 'yandex') {
        return saved;
      }
    } catch {
      // Ignore localStorage access failures
    }
    return 'google';
  });

  const [menuOpen, setMenuOpen] = useState(false);
  const [menuPosition, setMenuPosition] = useState({ top: 0, left: 0, minWidth: 0 });
  const wrapperRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const query = buildUserSearchQuery(username, site);
  const isSearchDisabled = disabled || !query;

  const currentUrl = buildUserSearchUrl(engine, username, site);
  const googleUrl = buildGoogleSearchUrl(query);
  const yandexUrl = buildYandexSearchUrl(query);

  const engineLabel = engine === 'yandex' ? 'Yandex' : 'Google';

  const selectEngine = (selected: SearchEngine) => {
    setEngine(selected);
    try {
      localStorage.setItem(SEARCH_ENGINE_STORAGE_KEY, selected);
    } catch {
      // Ignore
    }
  };

  useEffect(() => {
    if (!menuOpen) return;

    const updatePosition = () => {
      if (wrapperRef.current) {
        const rect = wrapperRef.current.getBoundingClientRect();
        setMenuPosition({
          top: rect.bottom + 4,
          left: rect.left,
          minWidth: Math.max(120, rect.width),
        });
      }
    };

    updatePosition();
    window.addEventListener('scroll', updatePosition, true);
    window.addEventListener('resize', updatePosition);
    return () => {
      window.removeEventListener('scroll', updatePosition, true);
      window.removeEventListener('resize', updatePosition);
    };
  }, [menuOpen]);

  useEffect(() => {
    if (!menuOpen) return;

    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (wrapperRef.current?.contains(target)) return;
      if (menuRef.current?.contains(target)) return;
      setMenuOpen(false);
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMenuOpen(false);
      }
    };

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [menuOpen]);

  const handleToggleClick = () => {
    if (isSearchDisabled) return;
    setMenuOpen((previous) => !previous);
  };

  return (
    <div
      className={`split-action split-action--search ${className}`.trim()}
      ref={wrapperRef}
    >
      {isSearchDisabled ? (
        <button
          type="button"
          className="btn-secondary split-action__primary"
          disabled
          title="Username required to search"
        >
          Search
        </button>
      ) : (
        <a
          href={currentUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="btn-secondary split-action__primary"
          title={`Search for "${query}" on ${engineLabel}`}
          aria-label={`Search for ${query} on ${engineLabel}`}
        >
          Search
        </a>
      )}

      <button
        type="button"
        className="btn-secondary split-action__toggle"
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        aria-label="Choose search engine"
        title={`Search engine: ${engineLabel} (click to change)`}
        onClick={handleToggleClick}
        disabled={isSearchDisabled}
      >
        <span aria-hidden="true">▾</span>
      </button>

      {menuOpen
        ? createPortal(
            <div
              ref={menuRef}
              className="split-action__menu"
              role="menu"
              aria-label="Search engines"
              style={{
                position: 'fixed',
                top: menuPosition.top,
                left: menuPosition.left,
                minWidth: menuPosition.minWidth,
              }}
            >
              <a
                href={googleUrl}
                target="_blank"
                rel="noopener noreferrer"
                className={`split-action__menu-item${engine === 'google' ? ' active' : ''}`}
                role="menuitem"
                onClick={() => {
                  selectEngine('google');
                  setMenuOpen(false);
                }}
              >
                <span>Google</span>
                {engine === 'google' && (
                  <span className="menu-item-check" aria-hidden="true">
                    ✓
                  </span>
                )}
              </a>
              <a
                href={yandexUrl}
                target="_blank"
                rel="noopener noreferrer"
                className={`split-action__menu-item${engine === 'yandex' ? ' active' : ''}`}
                role="menuitem"
                onClick={() => {
                  selectEngine('yandex');
                  setMenuOpen(false);
                }}
              >
                <span>Yandex</span>
                {engine === 'yandex' && (
                  <span className="menu-item-check" aria-hidden="true">
                    ✓
                  </span>
                )}
              </a>
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}

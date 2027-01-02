import { useState } from 'react';

import type { SettingsResponse } from '../../../api/types/settings';
import { SITES, siteLabel } from '../../../shared/lib/sites';
import { requestErrorMessage } from '../lib/systemUtils';

type FolderAliases = Record<string, string[]>;
type SaveNotice = { kind: 'status' | 'alert'; text: string };

interface SiteFolderAliasesSectionProps {
  settings: SettingsResponse;
  onSaveSettings: (settings: Partial<SettingsResponse>) => Promise<SettingsResponse>;
}

/** Trimmed, without blanks or repeats (ignoring case), and sites left with none dropped. */
function cleaned(aliases: FolderAliases): FolderAliases {
  const result: FolderAliases = {};
  for (const [site, folders] of Object.entries(aliases)) {
    const seen = new Set<string>();
    const kept = folders
      .map((folder) => folder.trim())
      .filter((folder) => {
        const key = folder.toLowerCase();
        if (!folder || seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    if (kept.length > 0) result[site] = kept;
  }
  return result;
}

export function SiteFolderAliasesSection({ settings, onSaveSettings }: SiteFolderAliasesSectionProps) {
  // Null until edited, so the list follows saved settings until someone changes it.
  const [draft, setDraft] = useState<FolderAliases | null>(null);
  const [newFolders, setNewFolders] = useState<Record<string, string>>({});
  const [isSaving, setIsSaving] = useState(false);
  const [notice, setNotice] = useState<SaveNotice | null>(null);
  const aliases = draft ?? settings.download_setup.site_directory_aliases ?? {};
  const sites = [
    ...SITES.map((site) => site.key as string),
    ...Object.keys(aliases).filter((key) => !SITES.some((site) => site.key === key)),
  ];

  const change = (site: string, folders: string[]) => {
    setDraft({ ...aliases, [site]: folders });
    setNotice(null);
  };

  const add = (site: string) => {
    const folder = (newFolders[site] ?? '').trim();
    if (!folder) return;
    const current = aliases[site] ?? [];
    if (!current.some((value) => value.trim().toLowerCase() === folder.toLowerCase()))
      change(site, [...current, folder]);
    setNewFolders((previous) => ({ ...previous, [site]: '' }));
  };

  const save = async () => {
    const next = cleaned(aliases);
    // A folder that is no longer an alias can't stay find-only.
    const findOnly = Object.fromEntries(
      Object.entries(settings.download_setup.find_only_site_directories ?? {}).map(([site, folders]) => [
        site,
        folders.filter((folder) => (next[site] ?? []).some((alias) => alias.toLowerCase() === folder.toLowerCase())),
      ]),
    );
    setIsSaving(true);
    setNotice(null);
    try {
      const response = await onSaveSettings({
        download_setup: {
          ...settings.download_setup,
          site_directory_aliases: next,
          find_only_site_directories: findOnly,
        },
      });
      setDraft(null);
      const propagation = response.storage_propagation;
      setNotice({
        kind: 'status',
        text: propagation
          ? `Site folder aliases saved on ${propagation.target_backend_id}; ${propagation.message}`
          : 'Site folder aliases saved; worker confirmation was not available.',
      });
    } catch (error) {
      setNotice({
        kind: 'alert',
        text: requestErrorMessage(error, 'Failed to save site folder aliases'),
      });
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <section className="fleet-register-panel fleet-staging" aria-labelledby="fleet-site-aliases-title">
      <div className="fleet-register-panel-header">
        <div>
          <h3 id="fleet-site-aliases-title">Site folder aliases</h3>
          <p>
            Applies to every mount. Other folder names a site's performers are kept under, besides the site's own. Each
            is a single folder name, not a path. Downloads and Merge Performers look in all of them.
          </p>
        </div>
      </div>
      <div className="fleet-staging-body">
        {sites.map((site) => {
          const label = siteLabel(site);
          const folders = aliases[site] ?? [];
          return (
            <div key={site} className="fleet-find-only-site">
              <h4>{label}</h4>
              <div className="fleet-site-alias-list">
                {folders.length === 0 && <p className="fleet-staging-empty">Only the {label} folder.</p>}
                {folders.map((folder, index) => (
                  <div key={`${site}-${index}`} className="fleet-site-alias-row">
                    <input
                      type="text"
                      aria-label={`${label} folder alias ${index + 1}`}
                      value={folder}
                      onChange={(event) =>
                        change(
                          site,
                          folders.map((value, at) => (at === index ? event.target.value : value)),
                        )
                      }
                    />
                    <button
                      type="button"
                      className="fleet-register-button"
                      aria-label={`Remove ${label} folder alias ${folder}`}
                      onClick={() =>
                        change(
                          site,
                          folders.filter((_, at) => at !== index),
                        )
                      }
                    >
                      Remove
                    </button>
                  </div>
                ))}
                <div className="fleet-site-alias-row">
                  <input
                    type="text"
                    aria-label={`New ${label} folder alias`}
                    placeholder={`e.g. ${label}Images`}
                    value={newFolders[site] ?? ''}
                    onChange={(event) =>
                      setNewFolders((previous) => ({
                        ...previous,
                        [site]: event.target.value,
                      }))
                    }
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault();
                        add(site);
                      }
                    }}
                  />
                  <button type="button" className="fleet-register-button" onClick={() => add(site)}>
                    Add {label} alias
                  </button>
                </div>
              </div>
            </div>
          );
        })}
        <div className="fleet-staging-actions">
          <button
            type="button"
            className="fleet-register-button"
            onClick={() => void save()}
            disabled={isSaving || draft === null}
          >
            {isSaving ? 'Saving...' : 'Save site folder aliases'}
          </button>
          {notice && <p role={notice.kind}>{notice.text}</p>}
        </div>
      </div>
    </section>
  );
}

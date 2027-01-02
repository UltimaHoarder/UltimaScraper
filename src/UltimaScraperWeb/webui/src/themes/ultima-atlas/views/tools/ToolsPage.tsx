import { useEffect, useState, type ComponentType } from 'react';
import { useSearchParams } from 'react-router-dom';

import { APIRequestsTool } from '../../../../features/tools/components/APIRequestsTool';
import { DuplicateMediaTool } from '../../../../features/tools/components/DuplicateMediaTool';
import { MPSTool } from '../../../../features/tools/components/MPSTool';
import { SplitPerformersTool } from '../../../../features/tools/components/SplitPerformersTool';
import { UploadTool } from '../../../../features/tools/components/UploadTool';
import { WorkspacePageHeader } from '../../../../shared/ui/WorkspacePageHeader';
import './ToolsPage.css';

interface ToolEntry {
  id: string;
  name: string;
  kicker: string;
  description: string;
  /** Shown under the name in the open tool's dialog, for tools without a header of their own. */
  subtitle?: string;
  icon: string;
  Component: ComponentType;
}

const TOOLS: readonly ToolEntry[] = [
  {
    id: 'mps',
    name: 'Mass Profile Scraper',
    kicker: 'Discovery',
    description: 'Analyze profile ID ranges, preview candidates, then create a bounded job.',
    icon: '◎',
    Component: MPSTool,
  },
  {
    id: 'api',
    name: 'API Requests',
    kicker: 'Developer',
    description: 'Execute API methods on an authenticated session and inspect the response.',
    icon: '{ }',
    Component: APIRequestsTool,
  },
  {
    id: 'split',
    name: 'Merge Performers',
    kicker: 'Storage',
    description: 'Find performers with folders on several drives or under old usernames, and merge them into one.',
    subtitle:
      'Performers with folders on several drives or under old usernames. Ticked ones merge in order, each onto its best drive with room.',
    icon: '⇄',
    Component: SplitPerformersTool,
  },
  {
    id: 'dedupe',
    name: 'Duplicate Media',
    kicker: 'Storage',
    description: 'Find media saved under more than one path and hardlink the copies to free their space.',
    icon: '⧉',
    Component: DuplicateMediaTool,
  },
  {
    id: 'upload',
    name: 'Upload',
    kicker: 'Storage',
    description: 'Upload a performer to Mega or Gofile, split into parts across accounts, optionally re-encoded.',
    icon: '⇪',
    Component: UploadTool,
  },
];

export function ToolsPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const [toolSearch, setToolSearch] = useState('');
  const openTool = TOOLS.find((tool) => tool.id === searchParams.get('tool')) ?? null;

  const query = toolSearch.trim().toLowerCase();
  const visibleTools = TOOLS.filter((tool) =>
    `${tool.name} ${tool.id} ${tool.kicker} ${tool.description}`.toLowerCase().includes(query)
  );

  const open = (id: string) => {
    const next = new URLSearchParams(searchParams);
    next.set('tool', id);
    setSearchParams(next);
  };
  const close = () => {
    const next = new URLSearchParams(searchParams);
    next.delete('tool');
    setSearchParams(next);
  };

  // Escape closes the tool, unless a dialog the tool opened is on top. Tools
  // use both ARIA dialogs and native <dialog> elements, which carry no aria-modal.
  useEffect(() => {
    if (!openTool) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (document.querySelectorAll('[role="dialog"][aria-modal="true"], dialog[open]').length > 1) return;
      setSearchParams((current) => {
        const next = new URLSearchParams(current);
        next.delete('tool');
        return next;
      });
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [openTool, setSearchParams]);

  const OpenComponent = openTool?.Component;

  return (
    <div className="tools-page">
      <section className="tools-catalog" aria-labelledby="tools-heading">
        <WorkspacePageHeader
          eyebrow="Platform"
          title="Tools"
          subtitle="Utilities for discovery, inspection and storage. Open one to start."
          icon="⛭"
          headingId="tools-heading"
          meta={<div className="tools-stamp"><strong>{String(TOOLS.length).padStart(2, '0')}</strong><span>TOOLS<br />AVAILABLE</span></div>}
        />

        <div className="tools-search-row">
          <label className="tools-search" title="Search available tools">
            <span className="tools-search-icon" aria-hidden="true">🔍</span>
            <input
              type="text"
              aria-label="Search tools"
              aria-controls="tools-card-list"
              placeholder="Search tools"
              value={toolSearch}
              onChange={(event) => setToolSearch(event.target.value)}
            />
            {toolSearch ? (
              <button type="button" className="tools-search-clear" aria-label="Clear tool search" onClick={() => setToolSearch('')}>
                ×
              </button>
            ) : null}
          </label>
        </div>

        {visibleTools.length > 0 ? (
          <ul id="tools-card-list" className="tools-card-grid" aria-label="Tools">
            {visibleTools.map((tool) => (
              <li key={tool.id}>
                <button type="button" className="tools-card" aria-label={tool.name} onClick={() => open(tool.id)}>
                  <span className="tools-card-top">
                    <span className="tools-card-icon" aria-hidden="true">{tool.icon}</span>
                    <span className="tools-card-kicker">{tool.kicker}</span>
                  </span>
                  <span className="tools-card-name">{tool.name}</span>
                  <span className="tools-card-description">{tool.description}</span>
                  <span className="tools-card-open" aria-hidden="true">Open ↗</span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p id="tools-card-list" className="tools-no-results" role="status">No tools match “{toolSearch.trim()}”.</p>
        )}
      </section>

      {openTool && OpenComponent ? (
        <div className="modal-overlay tools-modal-overlay" onClick={close}>
          <section
            className="modal-content modal-content--wide tools-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="tools-modal-title"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="modal-header">
              <div>
                <span className="tools-modal-kicker">Tools · {openTool.kicker}</span>
                <h3 id="tools-modal-title">{openTool.name}</h3>
                {openTool.subtitle && <p className="tools-modal-subtitle">{openTool.subtitle}</p>}
              </div>
              <button type="button" className="modal-close" aria-label={`Close ${openTool.name}`} onClick={close}>
                ×
              </button>
            </div>
            <div className="modal-body tools-modal-body">
              <OpenComponent />
            </div>
          </section>
        </div>
      ) : null}
    </div>
  );
}

import { Component, type ErrorInfo, type ReactNode } from 'react';
import { t } from '../i18n/i18n';
import './AppErrorBoundary.css';

export class AppErrorBoundary extends Component<
  { children: ReactNode },
  { error: Error | null }
> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error('Uncaught error:', error, errorInfo);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;

    return (
      <main className="app-incident" aria-label={t('errorBoundary.label')} role="alert">
        <header className="app-incident__identity">
          <strong>ULTIMASCRAPER</strong>
          <span>{t('errorBoundary.systemRecord')}</span>
        </header>
        <div className="app-incident__report">
          <span className="app-incident__status">{t('errorBoundary.status')}</span>
          <h1>{t('errorBoundary.title')}</h1>
          <pre className="app-incident__message">{error.message}</pre>
          <button type="button" onClick={() => window.location.reload()}>{t('errorBoundary.reload')}</button>
          <details className="app-incident__details">
            <summary>{t('errorBoundary.details')}</summary>
            <pre>{error.stack ?? error.toString()}</pre>
          </details>
        </div>
      </main>
    );
  }
}

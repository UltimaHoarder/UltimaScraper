import { StartupBrand } from '../components/StartupBrand';
import { useI18n } from '../i18n/i18n';

export function RouteFallback() {
  const { t } = useI18n();
  return (
    <div className="route-loading" role="status" aria-live="polite" aria-busy="true">
      <div className="route-loading__inner">
        <div className="route-loading__identity" aria-hidden="true"><StartupBrand /></div>
        <span className="route-loading__label">{t('common.loadingWorkspace')}</span>
        <div className="route-loading__pulse" aria-hidden="true" />
      </div>
    </div>
  );
}

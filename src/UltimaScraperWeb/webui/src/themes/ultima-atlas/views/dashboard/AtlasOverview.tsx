import { useI18n } from '../../../../i18n/i18n';
import { AtlasMark } from '../../layout/AtlasMark';
export function AtlasOverview() {
  const { t } = useI18n();
  return (
    <>
      <div className="atlas-dashboard-identity">
        <div><span>{t('dashboard.overview.classification')}</span><h1>{t('dashboard.overview.headline')}</h1><p>{t('dashboard.overview.tagline')}</p></div>
        <AtlasMark className="atlas-dashboard-mark" />
      </div>
    </>
  );
}

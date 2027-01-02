import { useI18n } from '../../../../i18n/i18n';

interface JobCreatorScheduleSectionProps {
  scheduleEnabled: boolean;
  onScheduleEnabledChange: (value: boolean) => void;
  scheduleType: 'once' | 'interval' | 'cron';
  onScheduleTypeChange: (value: 'once' | 'interval' | 'cron') => void;
  scheduleAt: string;
  onScheduleAtChange: (value: string) => void;
  intervalValue: number;
  onIntervalValueChange: (value: number) => void;
  intervalUnit: 'minutes' | 'hours' | 'days';
  onIntervalUnitChange: (value: 'minutes' | 'hours' | 'days') => void;
  startImmediately: boolean;
  onStartImmediatelyChange: (value: boolean) => void;
  cronExpression: string;
  onCronExpressionChange: (value: string) => void;
}

export function JobCreatorScheduleSection({
  scheduleEnabled,
  onScheduleEnabledChange,
  scheduleType,
  onScheduleTypeChange,
  scheduleAt,
  onScheduleAtChange,
  intervalValue,
  onIntervalValueChange,
  intervalUnit,
  onIntervalUnitChange,
  startImmediately,
  onStartImmediatelyChange,
  cronExpression,
  onCronExpressionChange,
}: JobCreatorScheduleSectionProps) {
  const { t } = useI18n();
  return (
    <div className="creator-section">
      <h3 className="section-title">
        <span className="section-icon">⏰</span>
        {t('jobs.creator.schedule.title')}
      </h3>
      <div className="form-field">
        <label className="checkbox-label">
          <input
            type="checkbox"
            checked={scheduleEnabled}
            onChange={(event) => onScheduleEnabledChange(event.target.checked)}
            className="field-checkbox"
          />
          <span>{t('jobs.creator.schedule.enable')}</span>
        </label>
        <span className="field-hint">
          {t('jobs.creator.schedule.enableHint')}
        </span>
      </div>

      {scheduleEnabled && (
        <>
          <div className="form-field">
            <label className="field-label">{t('jobs.creator.schedule.type')}</label>
            <select
              value={scheduleType}
              onChange={(event) =>
                onScheduleTypeChange(event.target.value as 'once' | 'interval' | 'cron')
              }
              className="field-select"
            >
              <option value="interval">{t('jobs.creator.schedule.every')}</option>
              <option value="once">{t('jobs.creator.schedule.once')}</option>
              <option value="cron">{t('jobs.creator.schedule.cron')}</option>
            </select>
          </div>

          {scheduleType === 'once' ? (
            <div className="form-field">
              <label className="field-label">{t('jobs.creator.schedule.runAt')}</label>
              <input
                type="datetime-local"
                value={scheduleAt}
                onChange={(event) => onScheduleAtChange(event.target.value)}
                className="field-input"
              />
              <span className="field-hint">{t('jobs.creator.schedule.runAtHint')}</span>
            </div>
          ) : scheduleType === 'interval' ? (
            <div className="form-field">
              <label className="field-label">{t('jobs.creator.schedule.runEvery')}</label>
              <div className="schedule-row">
                <input
                  type="number"
                  min={1}
                  value={intervalValue}
                  onChange={(event) => onIntervalValueChange(Number(event.target.value))}
                  className="field-input"
                />
                <select
                  value={intervalUnit}
                  onChange={(event) =>
                    onIntervalUnitChange(event.target.value as 'minutes' | 'hours' | 'days')
                  }
                  className="field-select"
                >
                  <option value="minutes">{t('jobs.creator.schedule.minutes')}</option>
                  <option value="hours">{t('jobs.creator.schedule.hours')}</option>
                  <option value="days">{t('jobs.creator.schedule.days')}</option>
                </select>
              </div>
              <label className="checkbox-label">
                <input
                  type="checkbox"
                  checked={startImmediately}
                  onChange={(event) => onStartImmediatelyChange(event.target.checked)}
                  className="field-checkbox"
                />
                <span>{t('jobs.creator.schedule.startImmediately')}</span>
              </label>
              <span className="field-hint">
                {t('jobs.creator.schedule.intervalHint')}
              </span>
            </div>
          ) : (
            <div className="form-field">
              <label className="field-label">{t('jobs.creator.schedule.cron')}</label>
              <input
                type="text"
                value={cronExpression}
                onChange={(event) => onCronExpressionChange(event.target.value)}
                placeholder={t('jobs.creator.schedule.cronPlaceholder')}
                className="field-input"
              />
              <span className="field-hint">
                {t('jobs.creator.schedule.cronHint')}
              </span>
            </div>
          )}
        </>
      )}
    </div>
  );
}

import { useI18n } from '../../../../i18n/i18n';

interface JobCreatorDetailsSectionProps {
  creatorMode: 'tasks' | 'template';
  mode: 'create' | 'edit';
  jobName: string;
  onJobNameChange: (value: string) => void;
  saveAsTemplate: boolean;
  onSaveAsTemplateChange: (checked: boolean) => void;
  templateName: string;
  onTemplateNameChange: (value: string) => void;
  templateDescription: string;
  onTemplateDescriptionChange: (value: string) => void;
  selectedTemplateName: string | null;
  templateUsernames: string[];
}

export function JobCreatorDetailsSection({
  creatorMode,
  mode,
  jobName,
  onJobNameChange,
  saveAsTemplate,
  onSaveAsTemplateChange,
  templateName,
  onTemplateNameChange,
  templateDescription,
  onTemplateDescriptionChange,
  selectedTemplateName,
  templateUsernames,
}: JobCreatorDetailsSectionProps) {
  const { t } = useI18n();
  const placeholder =
    creatorMode === 'template' && selectedTemplateName
      ? t('jobs.creator.details.autoPlaceholder', { name: `${selectedTemplateName}${
          templateUsernames.length > 0
            ? ` — ${templateUsernames.slice(0, 2).join(', ')}${
                templateUsernames.length > 2 ? ` +${templateUsernames.length - 2}` : ''
              }`
            : ''
        }` })
      : t('jobs.creator.details.namePlaceholder');

  return (
    <div className="creator-section">
      <h3 className="section-title">
        <span className="section-icon">📝</span>
        {t('jobs.creator.details.title')}
      </h3>
      <div className="form-field">
        <label className="field-label">
          {t('jobs.creator.details.name')}{creatorMode === 'tasks' && <span className="field-required"> *</span>}
        </label>
        <input
          type="text"
          value={jobName}
          onChange={(event) => onJobNameChange(event.target.value)}
          placeholder={placeholder}
          className="field-input"
        />
        <span className="field-hint">
          {creatorMode === 'template'
            ? t('jobs.creator.details.autoHint')
            : t('jobs.creator.details.nameHint')}
        </span>
      </div>

      {mode === 'create' && creatorMode === 'tasks' && (
        <>
          <div className="form-field">
            <label className="checkbox-label">
              <input
                type="checkbox"
                checked={saveAsTemplate}
                onChange={(event) => onSaveAsTemplateChange(event.target.checked)}
                className="field-checkbox"
              />
              <span>{t('jobs.creator.details.saveAsTemplate')}</span>
            </label>
            <span className="field-hint">{t('jobs.creator.details.saveAsTemplateHint')}</span>
          </div>

          {saveAsTemplate && (
            <>
              <div className="form-field">
                <label className="field-label">
                  {t('jobs.creator.details.templateName')} <span className="field-required">*</span>
                </label>
                <input
                  type="text"
                  value={templateName}
                  onChange={(event) => onTemplateNameChange(event.target.value)}
                  placeholder={t('jobs.creator.details.templateNamePlaceholder')}
                  className="field-input"
                />
              </div>
              <div className="form-field">
                <label className="field-label">{t('jobs.creator.details.templateDescription')}</label>
                <input
                  type="text"
                  value={templateDescription}
                  onChange={(event) => onTemplateDescriptionChange(event.target.value)}
                  placeholder={t('jobs.creator.details.templateDescriptionPlaceholder')}
                  className="field-input"
                />
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}

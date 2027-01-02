import { useI18n } from '../../../../i18n/i18n';

interface JobCreatorFooterProps {
  creatorMode: 'tasks' | 'template';
  selectedTemplateId: string;
  selectedTemplateName: string | null;
  templateUsesUsernameParam: boolean;
  templateUsernames: string[];
  selectedAuthId: number | 'all';
  activeAuthCount: number;
  taskCount: number;
  onCancel?: () => void;
  onSubmit: () => void;
  isSubmitting: boolean;
  isSubmitDisabled: boolean;
  submitLabel?: string;
  mode: 'create' | 'edit';
}

export function JobCreatorFooter({
  creatorMode,
  selectedTemplateId,
  selectedTemplateName,
  templateUsesUsernameParam,
  templateUsernames,
  selectedAuthId,
  activeAuthCount,
  taskCount,
  onCancel,
  onSubmit,
  isSubmitting,
  isSubmitDisabled,
  submitLabel,
  mode,
}: JobCreatorFooterProps) {
  const { t } = useI18n();
  const infoText =
    creatorMode === 'template'
      ? !selectedTemplateId
        ? t('jobs.creator.footer.selectTemplate')
        : templateUsesUsernameParam && templateUsernames.length === 0
          ? t('jobs.creator.errors.addUsername')
          : templateUsesUsernameParam
            ? t('jobs.creator.footer.templateUsernames', {
                template: selectedTemplateName ?? t('jobs.creator.footer.templateFallback'),
                count: templateUsernames.length,
              })
            : t('jobs.creator.footer.templateAuths', {
                template: selectedTemplateName ?? t('jobs.creator.footer.templateFallback'),
                count: selectedAuthId === 'all' ? activeAuthCount : 1,
              })
      : mode === 'edit'
        ? t('jobs.creator.footer.readyToSave')
        : taskCount === 0
        ? t('jobs.creator.footer.addTasks')
        : t('jobs.creator.footer.readyToCreate', { count: taskCount });

  return (
    <div className="creator-footer">
      <div className="footer-info">
        <span className="info-icon">💡</span>
        <span className="info-text">{infoText}</span>
      </div>
      <div className="footer-actions">
        {onCancel && (
          <button className="btn btn-secondary" onClick={onCancel}>
            {t('common.cancel')}
          </button>
        )}
        <button className="btn btn-primary" onClick={onSubmit} disabled={isSubmitDisabled}>
          {isSubmitting ? (
            <>
              <span className="btn-spinner" />
              {submitLabel ? t('jobs.creator.footer.saving') : t('jobs.creator.footer.creating')}
            </>
          ) : (
            <>
              <span>🚀</span>
              {submitLabel || (mode === 'edit' ? t('jobs.creator.footer.saveChanges') : t('jobs.creator.footer.createJob'))}
            </>
          )}
        </button>
      </div>
    </div>
  );
}

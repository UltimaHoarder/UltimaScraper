import type { ReactNode } from 'react';

import type { AuthCredential } from '../../../../api/types/auths';
import type { TaskDefinition } from '../../../../api/types/jobs';
import { useI18n } from '../../../../i18n/i18n';

interface JobCreatorTaskBuilderSectionProps {
  taskTypes: TaskDefinition[];
  selectedTaskType: string;
  onTaskTypeChange: (taskId: string) => void;
  selectedTaskDef?: TaskDefinition;
  taskSupportsAuth: boolean;
  selectedAuthId: number | 'all';
  onSelectedAuthIdChange: (value: number | 'all') => void;
  activeAuths: AuthCredential[];
  loadingAuths: boolean;
  currentSite: string;
  renderParamInput: (
    param: TaskDefinition['parameters'][0],
    paramValues?: Record<string, unknown>,
    onChangeParam?: (name: string, value: unknown) => void
  ) => ReactNode;
  onAddTask: () => void;
}

export function JobCreatorTaskBuilderSection({
  taskTypes,
  selectedTaskType,
  onTaskTypeChange,
  selectedTaskDef,
  taskSupportsAuth,
  selectedAuthId,
  onSelectedAuthIdChange,
  activeAuths,
  loadingAuths,
  currentSite,
  renderParamInput,
  onAddTask,
}: JobCreatorTaskBuilderSectionProps) {
  const { t } = useI18n();
  return (
    <div className="creator-section">
      <h3 className="section-title">
        <span className="section-icon">⚙️</span>
        {t('jobs.creator.taskBuilder.title')}
      </h3>

      <div className="form-field">
        <label className="field-label">{t('jobs.creator.taskBuilder.taskType')}</label>
        <select
          value={selectedTaskType}
          onChange={(event) => onTaskTypeChange(event.target.value)}
          className="field-select"
        >
          {taskTypes.map((task) => (
            <option key={task.task_id} value={task.task_id}>
              {task.name} — {task.category}
            </option>
          ))}
        </select>
      </div>

      {selectedTaskDef && (
        <>
          <div className="task-description-box">
            <span className="description-icon">ℹ️</span>
            {selectedTaskDef.description}
          </div>

          {taskSupportsAuth && (
            <div className="form-field">
              <label className="field-label">{t('jobs.creator.taskBuilder.authAccount')}</label>
              <select
                value={String(selectedAuthId)}
                onChange={(event) => {
                  const value = event.target.value;
                  onSelectedAuthIdChange(value === 'all' ? 'all' : Number(value));
                }}
                className="field-select"
                disabled={loadingAuths}
              >
                <option value="all">{t('jobs.creator.taskBuilder.allAuths', { count: activeAuths.length })}</option>
                {activeAuths.map((auth) => (
                  <option key={`${auth.site}-${auth.id}`} value={auth.id}>
                    {auth.username || t('jobs.creator.taskBuilder.authFallback', { id: auth.user_id })} {t('jobs.creator.taskBuilder.authId', { id: auth.user_id })}
                  </option>
                ))}
              </select>
              <span className="field-hint">
                {loadingAuths
                  ? t('jobs.creator.taskBuilder.loadingAuths')
                  : activeAuths.length === 0
                    ? t('jobs.creator.taskBuilder.noAuths', { site: currentSite })
                    : selectedAuthId === 'all'
                      ? t('jobs.creator.taskBuilder.duplicated', { count: activeAuths.length })
                      : t('jobs.creator.taskBuilder.filteredByAuth')}
              </span>
            </div>
          )}

          <div className="task-params-grid">
            {selectedTaskDef.parameters.map((param) => (
              <div key={param.name} className="form-field">
                {param.param_type !== 'boolean' && (
                  <label className="field-label">
                    {param.label}
                    {param.required && <span className="field-required">*</span>}
                  </label>
                )}
                {renderParamInput(param)}
                {param.description && param.param_type !== 'boolean' && (
                  <span className="field-hint">{param.description}</span>
                )}
              </div>
            ))}
          </div>

          <button className="btn btn-secondary btn-add-task" onClick={onAddTask}>
            <span>➕</span>
            {t('jobs.creator.taskBuilder.addTask')}
          </button>
        </>
      )}
    </div>
  );
}

import type { TaskPayload } from '../../../../api/types/jobs';
import { useI18n } from '../../../../i18n/i18n';

interface JobCreatorTaskQueueSidebarProps {
  tasks: TaskPayload[];
  onRemoveTask: (index: number) => void;
}

export function JobCreatorTaskQueueSidebar({
  tasks,
  onRemoveTask,
}: JobCreatorTaskQueueSidebarProps) {
  const { t } = useI18n();
  return (
    <div className="creator-sidebar">
      <div className="creator-section">
        <h3 className="section-title">
          <span className="section-icon">📋</span>
          {t('jobs.creator.queue.title')}
          <span className="task-count-badge">{tasks.length}</span>
        </h3>

        {tasks.length === 0 ? (
          <div className="empty-queue">
            <span className="empty-icon">📭</span>
            <p className="empty-title">{t('jobs.creator.queue.emptyTitle')}</p>
            <p className="empty-hint">{t('jobs.creator.queue.emptyHint')}</p>
          </div>
        ) : (
          <div className="task-queue">
            {tasks.map((task, index) => (
              <div key={index} className="queue-task-card">
                <div className="queue-task-header">
                  <span className="queue-task-number">#{index + 1}</span>
                  <span className="queue-task-type">{task.task_type}</span>
                  <button
                    className="queue-task-remove"
                    onClick={() => onRemoveTask(index)}
                    title={t('jobs.creator.queue.removeTask')}
                  >
                    ×
                  </button>
                </div>
                <div className="queue-task-params">
                  {Object.entries(task.params)
                    .filter(([, value]) => value !== null && value !== undefined && value !== '')
                    .map(([key, value]) => (
                      <div key={key} className="queue-param">
                        <span className="queue-param-key">{key}:</span>
                        <span className="queue-param-value">
                          {Array.isArray(value) ? value.join(', ') : String(value)}
                        </span>
                      </div>
                    ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

import type { Deployment } from '../../api/webui';
import { hasDatabase } from './lib/databaseBackup';

/** Whether an upgrade backs up the database first. The server remembers the choice. */
export function BackupChoice({
  deployments,
  checked,
  onChange,
}: {
  deployments: Deployment[];
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  const databases = deployments.filter(hasDatabase);
  if (databases.length === 0) {
    if (!deployments.some((deployment) => deployment.details.components?.backend)) return null;
    return (
      <p className="deploy-note">
        The database isn&apos;t part of {deployments.length === 1 ? 'this install' : 'these installs'}, so this upgrade
        can&apos;t back it up. Back it up yourself first.
      </p>
    );
  }
  return (
    <>
      <label className="connections-checkbox">
        <input type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} />
        <span>Back up the database first</span>
      </label>
      <p className="deploy-note">
        {checked ? (
          <>
            Saved in {databases.map((deployment) => `${deployment.details.install_dir}/backups`).join(', ')}. A large
            database can take hours. Older backups are kept until you delete them.
          </>
        ) : (
          'If the new version changes the database, going back to the old one may not work without a backup.'
        )}
      </p>
    </>
  );
}

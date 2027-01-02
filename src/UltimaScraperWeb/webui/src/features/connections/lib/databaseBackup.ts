import type { Deployment } from '../../../api/webui';

export const hasDatabase = (deployment: Deployment) => Boolean(deployment.details.components?.postgres);

/** Ticked unless it was unticked at the last upgrade of one of these deployments. */
export const backsUpDatabase = (deployments: Deployment[]) =>
  deployments.filter(hasDatabase).every((deployment) => deployment.details.backup_before_upgrade !== false);

/** What to send: the choice, or nothing when none of them runs the database. */
export const backupRequest = (deployments: Deployment[], checked: boolean) =>
  deployments.some(hasDatabase) ? { backup_database: checked } : {};

import type { ScheduledTaskHandler } from '../types';
import {
  probeActiveLivePlaygrounds,
  sweepExpiredAndPurgeArchived,
} from '#app/models/playgrounds.server';

export const checkLivePlaygroundsHandler: ScheduledTaskHandler = async () => {
  const stats = await probeActiveLivePlaygrounds();
  return {
    status: 'completed',
    message: `checked=${stats.checked} online=${stats.online} offline=${stats.offline}`,
    data: stats,
  };
};

export const expirePlaygroundsHandler: ScheduledTaskHandler = async () => {
  const stats = await sweepExpiredAndPurgeArchived();
  return {
    status: 'completed',
    message: `archived=${stats.archivedCount} purgedRevisions=${stats.purgedRevisions}`,
    data: stats,
  };
};

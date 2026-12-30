import type { ScheduledTaskDefinition } from './types';
import {
  checkLivePlaygroundsHandler,
  expirePlaygroundsHandler,
} from './handlers';

export const scheduledTasks: ScheduledTaskDefinition[] = [
  {
    name: 'daedalus-check-live-playgrounds',
    cron: '0 * * * *', // Hourly (on-demand + proxy-error updates cover real-time changes)
    description: 'Probe registered live web servers and refresh online/offline status',
    handler: checkLivePlaygroundsHandler,
    enabled: true,
    timezone: 'UTC',
  },
  {
    name: 'daedalus-expire-playgrounds',
    cron: '15 * * * *', // Hourly
    description: 'Archive expired unpinned playgrounds and purge HTML from long-archived revisions',
    handler: expirePlaygroundsHandler,
    enabled: true,
    timezone: 'UTC',
  },
];

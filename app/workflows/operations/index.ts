import { logStartHandler, processDataHandler, generateReportHandler } from './dummy';

export const operationHandlers = {
  dummy: {
    logStart: logStartHandler,
    processData: processDataHandler,
    generateReport: generateReportHandler,
  },
} as const;

export { logStartHandler, processDataHandler, generateReportHandler } from './dummy';

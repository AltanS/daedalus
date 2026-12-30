import type { WorkflowOrchestrator, WorkflowTemplate, OperationHandler } from '@sprqvntrs/workflows';
import type { WorkflowTemplateWithHandlers } from './types';

export { workflowTemplates, dummyWorkflowTemplate } from './templates';
export { operationHandlers } from './operations';
export { WORKFLOW_TYPES } from './types';
export type {
  WorkflowTemplateWithHandlers,
  OperationWithHandler,
  StageWithHandlers,
  WorkflowType,
  DummyWorkflowContext,
} from './types';

import { workflowTemplates } from './templates';

function extractBaseTemplate(template: WorkflowTemplateWithHandlers): WorkflowTemplate {
  return {
    ...template,
    stages: template.stages.map((stage) => ({
      ...stage,
      operations: stage.operations.map(({ handler: _, ...op }) => op),
    })),
  };
}

function extractOperationHandlers(templates: WorkflowTemplateWithHandlers[]) {
  const handlers = new Map<string, OperationHandler>();
  for (const template of templates) {
    for (const stage of template.stages) {
      for (const operation of stage.operations) {
        handlers.set(operation.type, operation.handler);
      }
    }
  }
  return Object.fromEntries(handlers);
}

export function registerAllWorkflows(orchestrator: WorkflowOrchestrator): void {
  const baseTemplates = workflowTemplates.map(extractBaseTemplate);
  const handlers = extractOperationHandlers(workflowTemplates);
  orchestrator.registerTemplates(baseTemplates);
  orchestrator.registerOperations(handlers);
}

import type { OperationHandler, WorkflowTemplate as BaseWorkflowTemplate } from '@sprqvntrs/workflows';
import { z } from 'zod';

export const WORKFLOW_TYPES = {
  DUMMY: 'dummy-workflow',
} as const;

export type WorkflowType = (typeof WORKFLOW_TYPES)[keyof typeof WORKFLOW_TYPES];

export interface OperationWithHandler {
  type: string;
  handler: OperationHandler;
  timeout?: number;
  maxAttempts?: number;
  critical?: boolean;
}

export interface StageWithHandlers {
  name: string;
  description?: string;
  operations: OperationWithHandler[];
}

export interface WorkflowTemplateWithHandlers extends Omit<BaseWorkflowTemplate, 'stages'> {
  stages: StageWithHandlers[];
}

export const dummyWorkflowContextSchema = z.object({
  message: z.string().optional(),
  userId: z.string().optional(),
});

export type DummyWorkflowContext = z.infer<typeof dummyWorkflowContextSchema>;

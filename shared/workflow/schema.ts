import { z } from "zod";
import { PORT_TYPES } from "./ports.js";

/** Contract name and version of the portable workflow document. */
export const WORKFLOW_SCHEMA_ID = "imggen2.workflow/1" as const;

export const PortTypeSchema = z.enum(PORT_TYPES);

const IdSchema = z.string().min(1).max(256);
const PortNameSchema = z.string().min(1).max(64);

export const WorkflowNodeSchema = z.object({
  id: IdSchema,
  type: z.string().min(1).max(64),
  typeVersion: z.number().int().min(1),
  params: z.record(z.string(), z.unknown()),
  ui: z.object({ x: z.number().finite(), y: z.number().finite() }).catchall(z.unknown()),
});

export const WorkflowEdgeSchema = z.object({
  from: z.object({ node: IdSchema, port: PortNameSchema }),
  to: z.object({ node: IdSchema, port: PortNameSchema }),
  /** Position among the edges entering the same `to` port; 0 for single-input ports. */
  index: z.number().int().min(0),
});

export const WorkflowExposedSchema = z.object({
  key: z.string().min(1).max(128),
  node: IdSchema,
  param: z.string().min(1).max(128),
});

export const WorkflowSchema = z.object({
  schema: z.literal(WORKFLOW_SCHEMA_ID),
  nodes: z.array(WorkflowNodeSchema),
  edges: z.array(WorkflowEdgeSchema),
  exposed: z.array(WorkflowExposedSchema),
});

export type WorkflowNode = z.infer<typeof WorkflowNodeSchema>;
export type WorkflowEdge = z.infer<typeof WorkflowEdgeSchema>;
export type WorkflowExposed = z.infer<typeof WorkflowExposedSchema>;
export type Workflow = z.infer<typeof WorkflowSchema>;

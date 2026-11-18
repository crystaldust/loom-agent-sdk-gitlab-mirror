import type {
  AdeTurnResult,
  SubsessionActivity,
} from "../acp/adeTurnCollector.js";
import type {
  AdeSubsessionErrorCode,
  SubsessionEnv,
  SubsessionIdentity,
} from "../../tools/AdeSubsessionTool/types.js";

export type {
  AdeSubsessionErrorCode,
  AdeTurnResult,
  SubsessionActivity,
  SubsessionEnv,
  SubsessionIdentity,
};

export type IntegrationCapability = {
  name: string;
  summary: string;
  description: string;
};

export type IntegrationCapabilityIssueReason =
  | "not_object"
  | "invalid_name_type"
  | "invalid_name"
  | "invalid_summary_type"
  | "empty_summary"
  | "summary_too_long"
  | "invalid_description_type"
  | "empty_description"
  | "description_too_large";

export type IntegrationCapabilityIssue = {
  index: number;
  name: string | null;
  reason: IntegrationCapabilityIssueReason;
};

export type IntegrationToolInput = {
  task: string;
  context?: Record<string, unknown>;
  target?: Record<string, unknown>;
};

export type IntegrationCapabilitiesParseResult = {
  capabilities: readonly IntegrationCapability[];
  droppedItems: number;
  droppedIssues?: readonly IntegrationCapabilityIssue[];
  rejectedReason?: "too_many" | "too_large" | "duplicate_name";
};

export interface RemoteIntegrationInvoker {
  invoke(
    capabilityName: string,
    requestId: string,
    input: IntegrationToolInput,
    options: {
      signal: AbortSignal;
      onActivity?: (activity: SubsessionActivity) => void;
    },
  ): Promise<AdeTurnResult>;
}

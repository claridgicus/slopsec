/**
 * Public SDK surface for `slopsec` configuration files and plugin authors.
 *
 * Users write:
 *   import { defineConfig } from "slopsec/config";
 */

export type {
  AgentPluginRef,
  AnalysisEntry,
  Confidence,
  ExecutorLaunchRequest,
  ExecutorProvider,
  ExecutorStatus,
  FileRecord,
  FileStatus,
  // Domain types
  Finding,
  FindingNotification,
  FocusDefinition,
  NotifierPlugin,
  NotifyParams,
  OwnershipApprover,
  OwnershipContributor,
  OwnershipData,
  OwnershipEscalationTeam,
  OwnershipProvider,
  PeopleProvider,
  Person,
  ProjectConfig,
  ProjectDeclaration,
  RefusalReport,
  Revalidation,
  RevalidationVerdict,
  RunMeta,
  Severity,
  // Config
  SlopsecConfig,
  // Plugin contract
  SlopsecPlugin,
  Triage,
  TriagePriority,
} from "@slopsec/core";
export {
  defineConfig,
  findProject,
  getConfig,
  getConfigPath,
  getRegistry,
  PluginRegistry,
  setLoadedConfig,
} from "@slopsec/core";

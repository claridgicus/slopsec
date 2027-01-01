import type { FileRecord, Finding, OwnershipData } from "./types.js";

// --- People / ownership ---

/**
 * Generic person record returned by a `PeopleProvider`. Plugin-specific fields
 * (Slack ID, GitHub handle, etc.) live under `extra`.
 */
export interface Person {
  name: string;
  email: string;
  title?: string | null;
  department?: string | null;
  profileUrl?: string | null;
  /** Identifier the provider would use to look up this person's manager. */
  managerKey?: string | null;
  extra?: Record<string, unknown>;
}

export interface OwnershipProvider {
  name: string;
  /**
   * Look up ownership data for a file in a repository. Returning `null` is
   * a "not configured / not available" signal — callers should treat it as
   * a soft failure, not an error.
   */
  fetchOwnership(args: { filePath: string; repo: string }): Promise<OwnershipData | null>;
}

export interface PeopleProvider {
  name: string;
  lookup(query: string): Promise<Person | null>;
  lookupManager?(person: Person): Promise<Person | null>;
}

// --- Notifiers ---

export interface NotifyParams {
  finding: Finding;
  record: FileRecord;
  projectId: string;
}

/** Generic record describing where a finding has been reported. */
export interface FindingNotification {
  notifierName: string;
  notifiedAt: string;
  /** Notifier-defined identifier — Slack message ts, GitHub issue id, etc. */
  externalId?: string;
  externalUrl?: string;
  extra?: Record<string, unknown>;
}

export interface NotifierPlugin {
  name: string;
  notify(params: NotifyParams): Promise<FindingNotification>;
}

// --- Agent backends ---
// AgentPlugin is defined in @slopsec/processor and re-shipped via plugins by
// reference — the field below intentionally accepts any shape so core stays
// dependency-free. The processor validates the actual contract at use site.

export type AgentPluginRef = unknown;

// --- Umbrella plugin ---

export interface SlopsecPlugin {
  name: string;
  agents?: AgentPluginRef[];
  notifiers?: NotifierPlugin[];
  /** Last plugin to declare this wins. */
  ownership?: OwnershipProvider;
  /** Last plugin to declare this wins. */
  people?: PeopleProvider;
  /**
   * Hook for plugins to register their own CLI subcommands. Receives a
   * Commander program (typed loosely to avoid a commander dep in core).
   */
  commands?: (program: unknown) => void;
}

import { join } from "node:path";
import { loadEnvFile } from "../env-file.js";
import {
  applyResolvedModelRoute,
  type ModelRoute,
  type ModelRouteVerifier,
  resolveModelRoute,
  verifyModelRouteWithFetch,
} from "./model-route.js";

export interface ConnectionVerificationCheckpoint {
  route: ModelRoute;
  agentTypes: string[];
  modelVerifiedAt: string;
}

export interface EnsureConnectedWorkspaceOptions {
  workspaceDir: string;
  modelRoute: ModelRoute;
  agentType: string;
  env?: NodeJS.ProcessEnv;
  previous?: ConnectionVerificationCheckpoint;
  dependencies?: {
    resolveRoute?: typeof resolveModelRoute;
    verifyModelRoute?: ModelRouteVerifier;
    now?: () => Date;
  };
}

const VERIFICATION_TTL_MS = 24 * 60 * 60 * 1000;

function canReuse(
  previous: ConnectionVerificationCheckpoint | undefined,
  route: ModelRoute,
  agentTypes: string[],
  now: Date,
): previous is ConnectionVerificationCheckpoint {
  if (!previous) return false;
  const age = now.getTime() - Date.parse(previous.modelVerifiedAt);
  return (
    JSON.stringify([previous.route, previous.agentTypes]) === JSON.stringify([route, agentTypes]) &&
    age >= 0 &&
    age < VERIFICATION_TTL_MS
  );
}

/** Set up the model route's credential and check that it works. */
export async function ensureConnectedWorkspace(
  options: EnsureConnectedWorkspaceOptions,
): Promise<ConnectionVerificationCheckpoint> {
  const { agentType, modelRoute, previous } = options;
  const env = options.env ?? process.env;
  const deps = options.dependencies ?? {};
  const now = (deps.now ?? (() => new Date()))();
  const modelVerifiedAt = now.toISOString();
  const agentTypes = [agentType];

  // The agent's own login on this machine. There is nothing to read or verify.
  if (modelRoute.mode === "local") return { route: modelRoute, agentTypes, modelVerifiedAt };

  await loadEnvFile(join(options.workspaceDir, ".env.local"), env);
  const resolved = await (deps.resolveRoute ?? resolveModelRoute)(modelRoute, { agentType, env });
  applyResolvedModelRoute(resolved, env);
  const { route } = resolved;
  // The proxy can stop or lose a login at any time, so check it on every run.
  if (route.mode !== "proxy" && canReuse(previous, route, agentTypes, now)) {
    return { route, agentTypes, modelVerifiedAt: previous.modelVerifiedAt };
  }
  await (deps.verifyModelRoute ?? verifyModelRouteWithFetch)(resolved);
  return { route, agentTypes, modelVerifiedAt };
}

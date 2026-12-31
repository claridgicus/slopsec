import { join } from "node:path";
import { getVercelOidcToken } from "@vercel/oidc";
import { updateEnvFile } from "../env-file.js";
import { assertSandboxCredential } from "../preflight.js";
import {
  applyResolvedModelRoute,
  type ModelRoute,
  type ModelRouteVerifier,
  resolveModelRoute,
  verifyModelRouteWithFetch,
} from "./model-route.js";
import {
  type EnsureVercelLinkOptions,
  ensureVercelLink,
  type PlatformLinkResult,
} from "./vercel-link.js";

export interface ConnectionVerificationCheckpoint {
  /** Absent for local-subscription and proxy routes, which never link a project. */
  project?: { teamId: string; projectId: string };
  route: ModelRoute;
  agentTypes: string[];
  modelVerifiedAt: string;
}

export interface EnsureConnectedWorkspaceDependencies {
  ensureLink?: (options: EnsureVercelLinkOptions) => Promise<PlatformLinkResult>;
  resolveRoute?: typeof resolveModelRoute;
  verifyModelRoute?: ModelRouteVerifier;
  now?: () => Date;
}

export interface EnsureConnectedWorkspaceOptions {
  workspaceDir: string;
  interactive: boolean;
  modelRoute: ModelRoute;
  agentType: string;
  env?: NodeJS.ProcessEnv;
  teamId?: string;
  projectId?: string;
  allowCreate?: boolean;
  projectName?: string;
  previous?: ConnectionVerificationCheckpoint;
  onLog?: (message: string) => void;
  dependencies?: EnsureConnectedWorkspaceDependencies;
}

const VERIFICATION_TTL_MS = 24 * 60 * 60 * 1000;

function sameRoute(left: ModelRoute, right: ModelRoute): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function fresh(at: string, now: Date): boolean {
  const age = now.getTime() - Date.parse(at);
  return age >= 0 && age < VERIFICATION_TTL_MS;
}

function canReuseModel(
  previous: ConnectionVerificationCheckpoint | undefined,
  platform: PlatformLinkResult,
  route: ModelRoute,
  agentType: string,
  now: Date,
): boolean {
  return Boolean(
    previous &&
      previous.project?.teamId === platform.project.teamId &&
      previous.project?.projectId === platform.project.projectId &&
      sameRoute(previous.route, route) &&
      JSON.stringify(previous.agentTypes) === JSON.stringify([agentType]) &&
      fresh(previous.modelVerifiedAt, now),
  );
}

/** Reconcile the exact workspace link and explicit model route. */
export async function ensureConnectedWorkspace(
  options: EnsureConnectedWorkspaceOptions,
): Promise<ConnectionVerificationCheckpoint> {
  const { agentType, modelRoute } = options;
  const env = options.env ?? process.env;
  const deps = options.dependencies ?? {};
  const resolveRoute = deps.resolveRoute ?? resolveModelRoute;
  const verifyModelRoute = deps.verifyModelRoute ?? verifyModelRouteWithFetch;
  const now = (deps.now ?? (() => new Date()))();
  const modelVerifiedAt = now.toISOString();
  const agentTypes = [agentType];

  if (modelRoute.mode === "local") {
    // Local subscriptions delegate model auth to the machine-wide
    // claude/codex/pi logins, and nothing else in host-side setup needs the
    // platform. Linking anyway would prompt for the Vercel login the user
    // just declined and leave a VERCEL_OIDC_TOKEN in .env.local that every
    // later run expands into ANTHROPIC_BASE_URL / ANTHROPIC_AUTH_TOKEN,
    // routing past the login they chose. Sandbox commands do need the
    // platform and assert their own credential when they run.
    return { route: modelRoute, agentTypes, modelVerifiedAt };
  }

  if (modelRoute.mode === "proxy") {
    // Same reasoning as local mode: host-side setup needs only the proxy. It
    // is checked on every run because it can stop or lose a login at any time.
    const resolved = await resolveRoute(modelRoute, { agentType, env });
    applyResolvedModelRoute(resolved, env);
    await verifyModelRoute(resolved);
    return { route: resolved.route, agentTypes, modelVerifiedAt };
  }

  const platform = await (deps.ensureLink ?? ensureVercelLink)({
    workspaceDir: options.workspaceDir,
    interactive: options.interactive,
    env,
    teamId: options.teamId,
    projectId: options.projectId,
    allowCreate: options.allowCreate,
    projectName: options.projectName,
    onLog: options.onLog,
  });

  if (options.interactive && env.VERCEL_OIDC_TOKEN) {
    const refreshed = await getVercelOidcToken({
      expirationBufferMs: 60 * 60 * 1000,
      team: platform.project.teamId,
      project: platform.project.projectId,
    });
    if (refreshed !== env.VERCEL_OIDC_TOKEN) {
      env.VERCEL_OIDC_TOKEN = refreshed;
      await updateEnvFile(join(options.workspaceDir, ".env.local"), {
        VERCEL_OIDC_TOKEN: refreshed,
      });
    }
  }

  // Link success is not enough: the credential must still be available now.
  assertSandboxCredential({ env });

  const resolved = await resolveRoute(modelRoute, {
    agentType,
    env,
    vercelTeam: platform.project.teamId,
    vercelProject: platform.project.projectId,
  });
  applyResolvedModelRoute(resolved, env);

  const { previous } = options;
  const reuse = canReuseModel(previous, platform, resolved.route, agentType, now);
  if (!reuse) await verifyModelRoute(resolved);
  return {
    project: platform.project,
    route: resolved.route,
    agentTypes,
    modelVerifiedAt: reuse ? previous!.modelVerifiedAt : modelVerifiedAt,
  };
}

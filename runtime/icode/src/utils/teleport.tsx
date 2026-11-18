import axios from 'axios';
import chalk from 'chalk';
import { randomUUID } from 'crypto';
import React from 'react';
import { LOOM_CLI_COMMAND, LOOM_PRODUCT_NAME } from '../constants/product.js';
import { getOriginalCwd, getSessionId } from 'src/bootstrap/state.js';
import { checkGate_CACHED_OR_BLOCKING } from 'src/services/analytics/growthbook.js';
import { type AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS, logEvent } from 'src/services/analytics/index.js';
import { isPolicyAllowed } from 'src/services/policyLimits/index.js';
import { z } from 'zod/v4';
import { getTeleportErrors, TeleportError, type TeleportLocalErrorType } from '../components/TeleportError.js';
import { getOauthConfig } from '../constants/oauth.js';
import type { SDKMessage } from '../entrypoints/agentSdkTypes.js';
import type { Root } from '../ink.js';
import { KeybindingSetup } from '../keybindings/KeybindingProviderSetup.js';
import { queryHaiku } from '../services/api/claude.js';
import { getSessionLogsViaOAuth, getTeleportEvents } from '../services/api/sessionIngress.js';
import { getOrganizationUUID } from '../services/oauth/client.js';
import { AppStateProvider } from '../state/AppState.js';
import type { Message, SystemMessage } from '../types/message.js';
import type { PermissionMode } from '../types/permissions.js';
import { checkAndRefreshOAuthTokenIfNeeded, getClaudeAIOAuthTokens } from './auth.js';
import { checkGithubAppInstalled } from './background/remote/preconditions.js';
import { deserializeMessages, type TeleportRemoteResponse } from './conversationRecovery.js';
import { getCwd } from './cwd.js';
import { logForDebugging } from './debug.js';
import { detectCurrentRepositoryWithHost, parseGitHubRepository, parseGitRemote } from './detectRepository.js';
import { isEnvTruthy } from './envUtils.js';
import { TeleportOperationError, toError } from './errors.js';
import { execFileNoThrow } from './execFileNoThrow.js';
import { truncateToWidth } from './format.js';
import { findGitRoot, getDefaultBranch, getIsClean, gitExe } from './git.js';
import { safeParseJSON } from './json.js';
import { logError } from './log.js';
import { createSystemMessage, createUserMessage } from './messages.js';
import { getMainLoopModel } from './model/model.js';
import { isTranscriptMessage } from './sessionStorage.js';
import { getSettings_DEPRECATED } from './settings/settings.js';
import { jsonStringify } from './slowOperations.js';
import { asSystemPrompt } from './systemPromptType.js';
import { fetchSession, type GitRepositoryOutcome, type GitSource, getBranchFromSession, getOAuthHeaders, type SessionResource } from './teleport/api.js';
import { fetchEnvironments } from './teleport/environments.js';
import { createAndUploadGitBundle } from './teleport/gitBundle.js';
export type TeleportResult = {
  messages: Message[];
  branchName: string;
};
export type TeleportProgressStep = 'validating' | 'fetching_logs' | 'fetching_branch' | 'checking_out' | 'done';
export type TeleportProgressCallback = (step: TeleportProgressStep) => void;

/**
 * Creates a system message to inform about teleport session resume
 * @returns SystemMessage indicating session was resumed from another machine
 */
function createTeleportResumeSystemMessage(branchError: Error | null): SystemMessage {
  if (branchError === null) {
    return createSystemMessage('Session resumed', 'suggestion');
  }
  const formattedError = branchError instanceof TeleportOperationError ? branchError.formattedMessage : branchError.message;
  return createSystemMessage(`Session resumed without branch: ${formattedError}`, 'warning');
}

/**
 * Creates a user message to inform the model about teleport session resume
 * @returns User message indicating session was resumed from another machine
 */
function createTeleportResumeUserMessage() {
  return createUserMessage({
    content: `This session is being continued from another machine. Application state may have changed. The updated working directory is ${getOriginalCwd()}`,
    isMeta: true
  });
}
type TeleportToRemoteResponse = {
  id: string;
  title: string;
};
const SESSION_TITLE_AND_BRANCH_PROMPT = `You are coming up with a succinct title and git branch name for a coding session based on the provided description. The title should be clear, concise, and accurately reflect the content of the coding task.
You should keep it short and simple, ideally no more than 6 words. Avoid using jargon or overly technical terms unless absolutely necessary. The title should be easy to understand for anyone reading it.
Use sentence case for the title (capitalize only the first word and proper nouns), not Title Case.

The branch name should be clear, concise, and accurately reflect the content of the coding task.
You should keep it short and simple, ideally no more than 4 words. The branch should always start with "claude/" and should be all lower case, with words separated by dashes.

Return a JSON object with "title" and "branch" fields.

Example 1: {"title": "Fix login button not working on mobile", "branch": "claude/fix-mobile-login-button"}
Example 2: {"title": "Update README with installation instructions", "branch": "claude/update-readme"}
Example 3: {"title": "Improve performance of data processing script", "branch": "claude/improve-data-processing"}

Here is the session description:
<description>{description}</description>
Please generate a title and branch name for this session.`;
type TitleAndBranch = {
  title: string;
  branchName: string;
};

/**
 * Generates a title and branch name for a coding session using Claude Haiku
 * @param description The description/prompt for the session
 * @returns Promise<TitleAndBranch> The generated title and branch name
 */
async function generateTitleAndBranch(description: string, signal: AbortSignal): Promise<TitleAndBranch> {
  const fallbackTitle = truncateToWidth(description, 75);
  const fallbackBranch = 'claude/task';
  try {
    const userPrompt = SESSION_TITLE_AND_BRANCH_PROMPT.replace('{description}', description);
    const response = await queryHaiku({
      systemPrompt: asSystemPrompt([]),
      userPrompt,
      outputFormat: {
        type: 'json_schema',
        schema: {
          type: 'object',
          properties: {
            title: {
              type: 'string'
            },
            branch: {
              type: 'string'
            }
          },
          required: ['title', 'branch'],
          additionalProperties: false
        }
      },
      signal,
      options: {
        querySource: 'teleport_generate_title',
        agents: [],
        isNonInteractiveSession: false,
        hasAppendSystemPrompt: false,
        mcpTools: []
      }
    });

    // Extract text from the response
    const firstBlock = response.message.content[0];
    if (firstBlock?.type !== 'text') {
      return {
        title: fallbackTitle,
        branchName: fallbackBranch
      };
    }
    const parsed = safeParseJSON(firstBlock.text.trim());
    const parseResult = z.object({
      title: z.string(),
      branch: z.string()
    }).safeParse(parsed);
    if (parseResult.success) {
      return {
        title: parseResult.data.title || fallbackTitle,
        branchName: parseResult.data.branch || fallbackBranch
      };
    }
    return {
      title: fallbackTitle,
      branchName: fallbackBranch
    };
  } catch (error) {
    logError(new Error(`Error generating title and branch: ${error}`));
    return {
      title: fallbackTitle,
      branchName: fallbackBranch
    };
  }
}

/**
 * Validates that the git working directory is clean (ignoring untracked files)
 * Untracked files are ignored because they won't be lost during branch switching
 */
export async function validateGitState(): Promise<void> {
  const isClean = await getIsClean({
    ignoreUntracked: true
  });
  if (!isClean) {
    logEvent('tengu_teleport_error_git_not_clean', {});
    const error = new TeleportOperationError('Git working directory is not clean. Please commit or stash your changes before using --teleport.', chalk.red('Error: Git working directory is not clean. Please commit or stash your changes before using --teleport.\n'));
    throw error;
  }
}

/**
 * Fetches a specific branch from remote origin
 * @param branch The branch to fetch. If not specified, fetches all branches.
 */
async function fetchFromOrigin(branch?: string): Promise<void> {
  const fetchArgs = branch ? ['fetch', 'origin', `${branch}:${branch}`] : ['fetch', 'origin'];
  const {
    code: fetchCode,
    stderr: fetchStderr
  } = await execFileNoThrow(gitExe(), fetchArgs);
  if (fetchCode !== 0) {
    // If fetching a specific branch fails, it might not exist locally yet
    // Try fetching just the ref without mapping to local branch
    if (branch && fetchStderr.includes('refspec')) {
      logForDebugging(`Specific branch fetch failed, trying to fetch ref: ${branch}`);
      const {
        code: refFetchCode,
        stderr: refFetchStderr
      } = await execFileNoThrow(gitExe(), ['fetch', 'origin', branch]);
      if (refFetchCode !== 0) {
        logError(new Error(`Failed to fetch from remote origin: ${refFetchStderr}`));
      }
    } else {
      logError(new Error(`Failed to fetch from remote origin: ${fetchStderr}`));
    }
  }
}

/**
 * Ensures that the current branch has an upstream set
 * If not, sets it to origin/<branchName> if that remote branch exists
 */
async function ensureUpstreamIsSet(branchName: string): Promise<void> {
  // Check if upstream is already set
  const {
    code: upstreamCheckCode
  } = await execFileNoThrow(gitExe(), ['rev-parse', '--abbrev-ref', `${branchName}@{upstream}`]);
  if (upstreamCheckCode === 0) {
    // Upstream is already set
    logForDebugging(`Branch '${branchName}' already has upstream set`);
    return;
  }

  // Check if origin/<branchName> exists
  const {
    code: remoteCheckCode
  } = await execFileNoThrow(gitExe(), ['rev-parse', '--verify', `origin/${branchName}`]);
  if (remoteCheckCode === 0) {
    // Remote branch exists, set upstream
    logForDebugging(`Setting upstream for '${branchName}' to 'origin/${branchName}'`);
    const {
      code: setUpstreamCode,
      stderr: setUpstreamStderr
    } = await execFileNoThrow(gitExe(), ['branch', '--set-upstream-to', `origin/${branchName}`, branchName]);
    if (setUpstreamCode !== 0) {
      logForDebugging(`Failed to set upstream for '${branchName}': ${setUpstreamStderr}`);
      // Don't throw, just log - this is not critical
    } else {
      logForDebugging(`Successfully set upstream for '${branchName}'`);
    }
  } else {
    logForDebugging(`Remote branch 'origin/${branchName}' does not exist, skipping upstream setup`);
  }
}

/**
 * Checks out a specific branch
 */
async function checkoutBranch(branchName: string): Promise<void> {
  // First try to checkout the branch as-is (might be local)
  let {
    code: checkoutCode,
    stderr: checkoutStderr
  } = await execFileNoThrow(gitExe(), ['checkout', branchName]);

  // If that fails, try to checkout from origin
  if (checkoutCode !== 0) {
    logForDebugging(`Local checkout failed, trying to checkout from origin: ${checkoutStderr}`);

    // Try to checkout the remote branch and create a local tracking branch
    const result = await execFileNoThrow(gitExe(), ['checkout', '-b', branchName, '--track', `origin/${branchName}`]);
    checkoutCode = result.code;
    checkoutStderr = result.stderr;

    // If that also fails, try without -b in case the branch exists but isn't checked out
    if (checkoutCode !== 0) {
      logForDebugging(`Remote checkout with -b failed, trying without -b: ${checkoutStderr}`);
      const finalResult = await execFileNoThrow(gitExe(), ['checkout', '--track', `origin/${branchName}`]);
      checkoutCode = finalResult.code;
      checkoutStderr = finalResult.stderr;
    }
  }
  if (checkoutCode !== 0) {
    logEvent('tengu_teleport_error_branch_checkout_failed', {});
    throw new TeleportOperationError(`Failed to checkout branch '${branchName}': ${checkoutStderr}`, chalk.red(`Failed to checkout branch '${branchName}'\n`));
  }

  // After successful checkout, ensure upstream is set
  await ensureUpstreamIsSet(branchName);
}

/**
 * Gets the current branch name
 */
async function getCurrentBranch(): Promise<string> {
  const {
    stdout: currentBranch
  } = await execFileNoThrow(gitExe(), ['branch', '--show-current']);
  return currentBranch.trim();
}

/**
 * Processes messages for teleport resume, removing incomplete tool_use blocks
 * and adding teleport notice messages
 * @param messages The conversation messages
 * @param error Optional error from branch checkout
 * @returns Processed messages ready for resume
 */
export function processMessagesForTeleportResume(messages: Message[], error: Error | null): Message[] {
  // Shared logic with resume for handling interruped session transcripts
  const deserializedMessages = deserializeMessages(messages);

  // Add user message about teleport resume (visible to model)
  const messagesWithTeleportNotice = [...deserializedMessages, createTeleportResumeUserMessage(), createTeleportResumeSystemMessage(error)];
  return messagesWithTeleportNotice;
}

/**
 * Checks out the specified branch for a teleported session
 * @param branch Optional branch to checkout
 * @returns The current branch name and any error that occurred
 */
export async function checkOutTeleportedSessionBranch(branch?: string): Promise<{
  branchName: string;
  branchError: Error | null;
}> {
  try {
    const currentBranch = await getCurrentBranch();
    logForDebugging(`Current branch before teleport: '${currentBranch}'`);
    if (branch) {
      logForDebugging(`Switching to branch '${branch}'...`);
      await fetchFromOrigin(branch);
      await checkoutBranch(branch);
      const newBranch = await getCurrentBranch();
      logForDebugging(`Branch after checkout: '${newBranch}'`);
    } else {
      logForDebugging('No branch specified, staying on current branch');
    }
    const branchName = await getCurrentBranch();
    return {
      branchName,
      branchError: null
    };
  } catch (error) {
    const branchName = await getCurrentBranch();
    const branchError = toError(error);
    return {
      branchName,
      branchError
    };
  }
}

/**
 * Result of repository validation for teleport
 */
export type RepoValidationResult = {
  status: 'match' | 'mismatch' | 'not_in_repo' | 'no_repo_required' | 'error';
  sessionRepo?: string;
  currentRepo?: string | null;
  /** Host of the session repo (e.g. "github.com" or "ghe.corp.com") — for display only */
  sessionHost?: string;
  /** Host of the current repo (e.g. "github.com" or "ghe.corp.com") — for display only */
  currentHost?: string;
  errorMessage?: string;
};

/**
 * Validates that the current repository matches the session's repository.
 * Returns a result object instead of throwing, allowing the caller to handle mismatches.
 *
 * @param sessionData The session resource to validate against
 * @returns Validation result with status and repo information
 */
export async function validateSessionRepository(sessionData: SessionResource): Promise<RepoValidationResult> {
  const currentParsed = await detectCurrentRepositoryWithHost();
  const currentRepo = currentParsed ? `${currentParsed.owner}/${currentParsed.name}` : null;
  const gitSource = sessionData.session_context.sources.find((source): source is GitSource => source.type === 'git_repository');
  if (!gitSource?.url) {
    // Session has no repo requirement
    logForDebugging(currentRepo ? 'Session has no associated repository, proceeding without validation' : 'Session has no repo requirement and not in git directory, proceeding');
    return {
      status: 'no_repo_required'
    };
  }
  const sessionParsed = parseGitRemote(gitSource.url);
  const sessionRepo = sessionParsed ? `${sessionParsed.owner}/${sessionParsed.name}` : parseGitHubRepository(gitSource.url);
  if (!sessionRepo) {
    return {
      status: 'no_repo_required'
    };
  }
  logForDebugging(`Session is for repository: ${sessionRepo}, current repo: ${currentRepo ?? 'none'}`);
  if (!currentRepo) {
    // Not in a git repo, but session requires one
    return {
      status: 'not_in_repo',
      sessionRepo,
      sessionHost: sessionParsed?.host,
      currentRepo: null
    };
  }

  // Compare both owner/repo and host to avoid cross-instance mismatches.
  // Strip ports before comparing hosts — SSH remotes omit the port while
  // HTTPS remotes may include a non-standard port (e.g. ghe.corp.com:8443),
  // which would cause a false mismatch.
  const stripPort = (host: string): string => host.replace(/:\d+$/, '');
  const repoMatch = currentRepo.toLowerCase() === sessionRepo.toLowerCase();
  const hostMatch = !currentParsed || !sessionParsed || stripPort(currentParsed.host.toLowerCase()) === stripPort(sessionParsed.host.toLowerCase());
  if (repoMatch && hostMatch) {
    return {
      status: 'match',
      sessionRepo,
      currentRepo
    };
  }

  // Repo mismatch — keep sessionRepo/currentRepo as plain "owner/repo" so
  // downstream consumers (e.g. getKnownPathsForRepo) can use them as lookup keys.
  // Include host information in separate fields for display purposes.
  return {
    status: 'mismatch',
    sessionRepo,
    currentRepo,
    sessionHost: sessionParsed?.host,
    currentHost: currentParsed?.host
  };
}

/**
 * Handles teleporting from a code session ID.
 * Fetches session logs and validates repo.
 * @param sessionId The session ID to resume
 * @param onProgress Optional callback for progress updates
 * @returns The raw session log and branch name
 */
export async function teleportResumeCodeSession(sessionId: string, onProgress?: TeleportProgressCallback): Promise<TeleportRemoteResponse> {
  if (!isPolicyAllowed('allow_remote_sessions')) {
    throw new Error("Remote sessions are disabled by your organization's policy.");
  }
  logForDebugging(`Resuming code session ID: ${sessionId}`);
  try {
    const accessToken = getClaudeAIOAuthTokens()?.accessToken;
    if (!accessToken) {
      logEvent('tengu_teleport_resume_error', {
        error_type: 'no_access_token' as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS
      });
      throw new Error(`${LOOM_PRODUCT_NAME} web sessions require authentication with a Loom account. API key authentication is not sufficient. Please run /login to authenticate, or check your authentication status with /status.`);
    }

    // Get organization UUID
    const orgUUID = await getOrganizationUUID();
    if (!orgUUID) {
      logEvent('tengu_teleport_resume_error', {
        error_type: 'no_org_uuid' as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS
      });
      throw new Error('Unable to get organization UUID for constructing session URL');
    }

    // Fetch and validate repository matches before resuming
    onProgress?.('validating');
    const sessionData = await fetchSession(sessionId);
    const repoValidation = await validateSessionRepository(sessionData);
    switch (repoValidation.status) {
      case 'match':
      case 'no_repo_required':
        // Proceed with teleport
        break;
      case 'not_in_repo':
        {
          logEvent('tengu_teleport_error_repo_not_in_git_dir_sessions_api', {
            sessionId: sessionId as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS
          });
          // Include host for GHE users so they know which instance the repo is on
          const notInRepoDisplay = repoValidation.sessionHost && repoValidation.sessionHost.toLowerCase() !== 'github.com' ? `${repoValidation.sessionHost}/${repoValidation.sessionRepo}` : repoValidation.sessionRepo;
          throw new TeleportOperationError(`You must run ${LOOM_CLI_COMMAND} --teleport ${sessionId} from a checkout of ${notInRepoDisplay}.`, chalk.red(`You must run ${LOOM_CLI_COMMAND} --teleport ${sessionId} from a checkout of ${chalk.bold(notInRepoDisplay)}.\n`));
        }
      case 'mismatch':
        {
          logEvent('tengu_teleport_error_repo_mismatch_sessions_api', {
            sessionId: sessionId as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS
          });
          // Only include host prefix when hosts actually differ to disambiguate
          // cross-instance mismatches; for same-host mismatches the host is noise.
          const hostsDiffer = repoValidation.sessionHost && repoValidation.currentHost && repoValidation.sessionHost.replace(/:\d+$/, '').toLowerCase() !== repoValidation.currentHost.replace(/:\d+$/, '').toLowerCase();
          const sessionDisplay = hostsDiffer ? `${repoValidation.sessionHost}/${repoValidation.sessionRepo}` : repoValidation.sessionRepo;
          const currentDisplay = hostsDiffer ? `${repoValidation.currentHost}/${repoValidation.currentRepo}` : repoValidation.currentRepo;
          throw new TeleportOperationError(`You must run ${LOOM_CLI_COMMAND} --teleport ${sessionId} from a checkout of ${sessionDisplay}.\nThis repo is ${currentDisplay}.`, chalk.red(`You must run ${LOOM_CLI_COMMAND} --teleport ${sessionId} from a checkout of ${chalk.bold(sessionDisplay)}.\nThis repo is ${chalk.bold(currentDisplay)}.\n`));
        }
      case 'error':
        throw new TeleportOperationError(repoValidation.errorMessage || 'Failed to validate session repository', chalk.red(`Error: ${repoValidation.errorMessage || 'Failed to validate session repository'}\n`));
      default:
        {
          const _exhaustive: never = repoValidation.status;
          throw new Error(`Unhandled repo validation status: ${_exhaustive}`);
        }
    }
    return await teleportFromSessionsAPI(sessionId, orgUUID, accessToken, onProgress, sessionData);
  } catch (error) {
    if (error instanceof TeleportOperationError) {
      throw error;
    }
    const err = toError(error);
    logError(err);
    logEvent('tengu_teleport_resume_error', {
      error_type: 'resume_session_id_catch' as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS
    });
    throw new TeleportOperationError(err.message, chalk.red(`Error: ${err.message}\n`));
  }
}

/**
 * Helper function to handle teleport prerequisites (authentication and git state)
 * Shows TeleportError dialog rendered into the existing root if needed
 */
async function handleTeleportPrerequisites(root: Root, errorsToIgnore?: Set<TeleportLocalErrorType>): Promise<void> {
  const errors = await getTeleportErrors();
  if (errors.size > 0) {
    // Log teleport errors detected
    logEvent('tengu_teleport_errors_detected', {
      error_types: Array.from(errors).join(',') as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
      errors_ignored: Array.from(errorsToIgnore || []).join(',') as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS
    });

    // Show TeleportError dialog for user interaction
    await new Promise<void>(resolve => {
      root.render(<AppStateProvider>
          <KeybindingSetup>
            <TeleportError errorsToIgnore={errorsToIgnore} onComplete={() => {
            // Log when errors are resolved
            logEvent('tengu_teleport_errors_resolved', {
              error_types: Array.from(errors).join(',') as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS
            });
            void resolve();
          }} />
          </KeybindingSetup>
        </AppStateProvider>);
    });
  }
}

/**
 * Creates a remote Loom session with error handling and UI feedback.
 * Shows prerequisite error dialog in the existing root if needed.
 * @param root The existing Ink root to render dialogs into
 * @param description The description/prompt for the new session (null for no initial prompt)
 * @param signal AbortSignal for cancellation
 * @param branchName Optional branch name for the remote session to use
 * @returns Promise<TeleportToRemoteResponse | null> The created session or null if creation fails
 */
export async function teleportToRemoteWithErrorHandling(root: Root, description: string | null, signal: AbortSignal, branchName?: string): Promise<TeleportToRemoteResponse | null> {
  const errorsToIgnore = new Set<TeleportLocalErrorType>(['needsGitStash']);
  await handleTeleportPrerequisites(root, errorsToIgnore);
  return teleportToRemote({
    initialMessage: description,
    signal,
    branchName,
    onBundleFail: msg => process.stderr.write(`\n${msg}\n`)
  });
}

/**
 * Fetches session data from the session ingress API (/v1/session_ingress/)
 * Uses session logs instead of SDK events to get the correct message structure
 * @param sessionId The session ID to fetch
 * @param orgUUID The organization UUID
 * @param accessToken The OAuth access token
 * @param onProgress Optional callback for progress updates
 * @param sessionData Optional session data (used to extract branch info)
 * @returns TeleportRemoteResponse with session logs as Message[]
 */
export async function teleportFromSessionsAPI(sessionId: string, orgUUID: string, accessToken: string, onProgress?: TeleportProgressCallback, sessionData?: SessionResource): Promise<TeleportRemoteResponse> {
  const startTime = Date.now();
  try {
    // Fetch session logs via session ingress
    logForDebugging(`[teleport] Starting fetch for session: ${sessionId}`);
    onProgress?.('fetching_logs');
    const logsStartTime = Date.now();
    // Try CCR v2 first (GetTeleportEvents — server dispatches Spanner/
    // threadstore). Fall back to session-ingress if it returns null
    // (endpoint not yet deployed, or transient error). Once session-ingress
    // is gone, the fallback becomes a no-op — getSessionLogsViaOAuth will
    // return null too and we fail with "Failed to fetch session logs".
    let logs = await getTeleportEvents(sessionId, accessToken, orgUUID);
    if (logs === null) {
      logForDebugging('[teleport] v2 endpoint returned null, trying session-ingress');
      logs = await getSessionLogsViaOAuth(sessionId, accessToken, orgUUID);
    }
    logForDebugging(`[teleport] Session logs fetched in ${Date.now() - logsStartTime}ms`);
    if (logs === null) {
      throw new Error('Failed to fetch session logs');
    }

    // Filter to get only transcript messages, excluding sidechain messages
    const filterStartTime = Date.now();
    const messages = logs.filter(entry => isTranscriptMessage(entry) && !entry.isSidechain) as Message[];
    logForDebugging(`[teleport] Filtered ${logs.length} entries to ${messages.length} messages in ${Date.now() - filterStartTime}ms`);

    // Extract branch info from session data
    onProgress?.('fetching_branch');
    const branch = sessionData ? getBranchFromSession(sessionData) : undefined;
    if (branch) {
      logForDebugging(`[teleport] Found branch: ${branch}`);
    }
    logForDebugging(`[teleport] Total teleportFromSessionsAPI time: ${Date.now() - startTime}ms`);
    return {
      log: messages,
      branch
    };
  } catch (error) {
    const err = toError(error);

    // Handle 404 specifically
    if (axios.isAxiosError(error) && error.response?.status === 404) {
      logEvent('tengu_teleport_error_session_not_found_404', {
        sessionId: sessionId as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS
      });
      throw new TeleportOperationError(`${sessionId} not found.`, `${sessionId} not found.\n${chalk.dim(`Run /status in ${LOOM_PRODUCT_NAME} to check your account.`)}`);
    }
    logError(err);
    throw new Error(`Failed to fetch session from Sessions API: ${err.message}`);
  }
}

/**
 * Response type for polling remote session events (uses SDK events format)
 */
export type PollRemoteSessionResponse = {
  newEvents: SDKMessage[];
  lastEventId: string | null;
  branch?: string;
  sessionStatus?: 'idle' | 'running' | 'requires_action' | 'archived';
};

/**
 * Polls remote session events. Pass the previous response's `lastEventId`
 * as `afterId` to fetch only the delta. Set `skipMetadata` to avoid the
 * per-call GET /v1/sessions/{id} when branch/status aren't needed.
 */
export async function pollRemoteSessionEvents(sessionId: string, afterId: string | null = null, opts?: {
  skipMetadata?: boolean;
}): Promise<PollRemoteSessionResponse> {
  const accessToken = getClaudeAIOAuthTokens()?.accessToken;
  if (!accessToken) {
    throw new Error('No access token for polling');
  }
  const orgUUID = await getOrganizationUUID();
  if (!orgUUID) {
    throw new Error('No org UUID for polling');
  }
  const headers = {
    ...getOAuthHeaders(accessToken),
    'anthropic-beta': 'ccr-byoc-2025-07-29',
    'x-organization-uuid': orgUUID
  };
  const eventsUrl = `${getOauthConfig().BASE_API_URL}/v1/sessions/${sessionId}/events`;
  type EventsResponse = {
    data: unknown[];
    has_more: boolean;
    first_id: string | null;
    last_id: string | null;
  };

  // Cap is a safety valve against stuck cursors; steady-state is 0–1 pages.
  const MAX_EVENT_PAGES = 50;
  const sdkMessages: SDKMessage[] = [];
  let cursor = afterId;
  for (let page = 0; page < MAX_EVENT_PAGES; page++) {
    const eventsResponse = await axios.get(eventsUrl, {
      headers,
      params: cursor ? {
        after_id: cursor
      } : undefined,
      timeout: 30000
    });
    if (eventsResponse.status !== 200) {
      throw new Error(`Failed to fetch session events: ${eventsResponse.statusText}`);
    }
    const eventsData: EventsResponse = eventsResponse.data;
    if (!eventsData?.data || !Array.isArray(eventsData.data)) {
      throw new Error('Invalid events response');
    }
    for (const event of eventsData.data) {
      if (event && typeof event === 'object' && 'type' in event) {
        if (event.type === 'env_manager_log' || event.type === 'control_response') {
          continue;
        }
        if ('session_id' in event) {
          sdkMessages.push(event as SDKMessage);
        }
      }
    }
    if (!eventsData.last_id) break;
    cursor = eventsData.last_id;
    if (!eventsData.has_more) break;
  }
  if (opts?.skipMetadata) {
    return {
      newEvents: sdkMessages,
      lastEventId: cursor
    };
  }

  // Fetch session metadata (branch, status)
  let branch: string | undefined;
  let sessionStatus: PollRemoteSessionResponse['sessionStatus'];
  try {
    const sessionData = await fetchSession(sessionId);
    branch = getBranchFromSession(sessionData);
    sessionStatus = sessionData.session_status as PollRemoteSessionResponse['sessionStatus'];
  } catch (e) {
    logForDebugging(`teleport: failed to fetch session ${sessionId} metadata: ${e}`, {
      level: 'debug'
    });
  }
  return {
    newEvents: sdkMessages,
    lastEventId: cursor,
    branch,
    sessionStatus
  };
}

/**
 * Creates a remote Loom session using the Sessions API.
 *
 * Two source modes:
 * - GitHub (default): backend clones from the repo's origin URL. Requires a
 *   GitHub remote + CCR-side GitHub connection. 43% of CLI sessions have an
 *   origin remote; far fewer pass the full precondition chain.
 * - Bundle (CCR_FORCE_BUNDLE=1): CLI creates `git bundle --all`, uploads via Files
 *   API, passes file_id as seed_bundle_file_id on the session context. CCR
 *   downloads it and clones from the bundle. No GitHub dependency — works for
 *   local-only repos. Reach: 54% of CLI sessions (anything with .git/).
 *   Backend: anthropic#303856.
 */
export async function teleportToRemote(options: {
  initialMessage: string | null;
  branchName?: string;
  title?: string;
  /**
   * The description of the session. This is used to generate the title and
   * session branch name (unless they are explicitly provided).
   */
  description?: string;
  model?: string;
  permissionMode?: PermissionMode;
  ultraplan?: boolean;
  signal: AbortSignal;
  useDefaultEnvironment?: boolean;
  /**
   * Explicit environment_id (e.g. the code_review synthetic env). Bypasses
   * fetchEnvironments; the usual repo-detection → git source still runs so
   * the container gets the repo checked out (orchestrator reads --repo-dir
   * from pwd, it doesn't clone).
   */
  environmentId?: string;
  /**
   * Per-session env vars merged into session_context.environment_variables.
   * Write-only at the API layer (stripped from Get/List responses). When
   * environmentId is set, LOOM_OAUTH_TOKEN is auto-injected from the
   * caller's accessToken so the container's hook can hit inference (the
   * server only passes through what the caller sends; bughunter.go mints
   * its own, user sessions don't get one automatically).
   */
  environmentVariables?: Record<string, string>;
  /**
   * When set with environmentId, creates and uploads a git bundle of the
   * local working tree (createAndUploadGitBundle handles the stash-create
   * for uncommitted changes) and passes it as seed_bundle_file_id. Backend
   * clones from the bundle instead of GitHub — container gets the caller's
   * exact local state. Needs .git/ only, not a GitHub remote.
   */
  useBundle?: boolean;
  /**
   * Called with a user-facing message when the bundle path is attempted but
   * fails. The wrapper stderr.writes it (pre-REPL). Remote-agent callers
   * capture it to include in their throw (in-REPL, Ink-rendered).
   */
  onBundleFail?: (message: string) => void;
  /**
   * When true, disables the git-bundle fallback entirely. Use for flows like
   * autofix where CCR must push to GitHub — a bundle can't do that.
   */
  skipBundle?: boolean;
  /**
   * When set, reuses this branch as the outcome branch instead of generating
   * a new claude/ branch. Sets allow_unrestricted_git_push on the source and
   * reuse_outcome_branches on the session context so the remote pushes to the
   * caller's branch directly.
   */
  reuseOutcomeBranch?: string;
  /**
   * GitHub PR to attach to the session context. Backend uses this to
   * identify the PR associated with this session.
   */
  githubPr?: {
    owner: string;
    repo: string;
    number: number;
  };
}): Promise<TeleportToRemoteResponse | null> {
  const {
    initialMessage,
    signal
  } = options;
  try {
    // Check authentication
    await checkAndRefreshOAuthTokenIfNeeded();
    const accessToken = getClaudeAIOAuthTokens()?.accessToken;
    if (!accessToken) {
      logError(new Error('No access token found for remote session creation'));
      return null;
    }

    // Get organization UUID
    const orgUUID = await getOrganizationUUID();
    if (!orgUUID) {
      logError(new Error('Unable to get organization UUID for remote session creation'));
      return null;
    }

    // Explicit environmentId short-circuits Haiku title-gen + env selection.
    // Still runs repo detection so the container gets a working directory —
    // the code_review orchestrator reads --repo-dir $(pwd), it doesn't clone
    // (bughunter.go:520 sets a git source too; env-manager does the checkout
    // before the SessionStart hook fires).
    if (options.environmentId) {
      const url = `${getOauthConfig().BASE_API_URL}/v1/sessions`;
      const headers = {
        ...getOAuthHeaders(accessToken),
        'anthropic-beta': 'ccr-byoc-2025-07-29',
        'x-organization-uuid': orgUUID
      };
      const envVars = {
        LOOM_OAUTH_TOKEN: accessToken,
        ...(options.environmentVariables ?? {})
      };

      // Bundle mode: upload local working tree (uncommitted changes via
      // refs/seed/stash), container clones from the bundle. No GitHub.
      // Otherwise: github.com source — caller checked eligibility.
      let gitSource: GitSource | null = null;
      let seedBundleFileId: string | null = null;
      if (options.useBundle) {
        const bundle = await createAndUploadGitBundle({
          oauthToken: accessToken,
          sessionId: getSessionId(),
          baseUrl: getOauthConfig().BASE_API_URL
        }, {
          signal
        });
        if (!bundle.success) {
          logError(new Error(`Bundle upload failed: ${bundle.error}`));
          return null;
        }
        seedBundleFileId = bundle.fileId;
        logEvent('tengu_teleport_bundle_mode', {
          size_bytes: bundle.bundleSizeBytes,
          scope: bundle.scope as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
          has_wip: bundle.hasWip,
          reason: 'explicit_env_bundle' as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS
        });
      } else {
        const repoInfo = await detectCurrentRepositoryWithHost();
        if (repoInfo) {
          gitSource = {
            type: 'git_repository',
            url: `https://${repoInfo.host}/${repoInfo.owner}/${repoInfo.name}`,
            revision: options.branchName
          };
        }
      }
      const requestBody = {
        title: options.title || options.description || 'Remote task',
        events: [],
        session_context: {
          sources: gitSource ? [gitSource] : [],
          ...(seedBundleFileId && {
            seed_bundle_file_id: seedBundleFileId
          }),
          outcomes: [],
          environment_variables: envVars
        },
        environment_id: options.environmentId
      };
      logForDebugging(`[teleportToRemote] explicit env ${options.environmentId}, ${Object.keys(envVars).length} env vars, ${seedBundleFileId ? `bundle=${seedBundleFileId}` : `source=${gitSource?.url ?? 'none'}@${options.branchName ?? 'default'}`}`);
      const response = await axios.post(url, requestBody, {
        headers,
        signal
      });
      if (response.status !== 200 && response.status !== 201) {
        logError(new Error(`CreateSession ${response.status}: ${jsonStringify(response.data)}`));
        return null;
      }
      const sessionData = response.data as SessionResource;
      if (!sessionData || typeof sessionData.id !== 'string') {
        logError(new Error(`No session id in response: ${jsonStringify(response.data)}`));
        return null;
      }
      return {
        id: sessionData.id,
        title: sessionData.title || requestBody.title
      };
    }
    let gitSource: GitSource | null = null;
    let gitOutcome: GitRepositoryOutcome | null = null;
    let seedBundleFileId: string | null = null;

    // Source selection ladder: GitHub clone (if CCR can actually pull it) →
    // bundle fallback (if .git exists) → empty sandbox.
    //
    // The preflight is the same code path the container's git-proxy clone
    // will hit (get_github_client_with_user_auth → no_sync_user_token_found).
    // 50% of users who reach the "install GitHub App" step never finish it;
    // without the preflight, every one of them gets a container that 401s
    // on clone. With it, they silently fall back to bundle.
    //
    // CCR_FORCE_BUNDLE=1 skips the preflight entirely — useful for testing
    // or when you know your GitHub auth is busted. Read here (not in the
    // caller) so it works for remote-agent too, not just --remote.

    const repoInfo = await detectCurrentRepositoryWithHost();

    // Generate title and branch name for the session. Skip the Haiku call
    // when both title and outcome branch are explicitly provided.
    let sessionTitle: string;
    let sessionBranch: string;
    if (options.title && options.reuseOutcomeBranch) {
      sessionTitle = options.title;
      sessionBranch = options.reuseOutcomeBranch;
    } else {
      const generated = await generateTitleAndBranch(options.description || initialMessage || 'Background task', signal);
      sessionTitle = options.title || generated.title;
      sessionBranch = options.reuseOutcomeBranch || generated.branchName;
    }

    // Preflight: does CCR have a token that can clone this repo?
    // Only checked for github.com — GHES needs ghe_configuration_id which
    // we don't have, and GHES users are power users who probably finished
    // setup. For them (and for non-GitHub hosts that parseGitRemote
    // somehow accepted), fall through optimistically; if the backend
    // rejects the host, bundle next time.
    let ghViable = false;
    let sourceReason: 'github_preflight_ok' | 'ghes_optimistic' | 'github_preflight_failed' | 'no_github_remote' | 'forced_bundle' | 'no_git_at_all' = 'no_git_at_all';

    // gitRoot gates both bundle creation and the gate check itself — no
    // point awaiting GrowthBook when there's nothing to bundle.
    const gitRoot = findGitRoot(getCwd());
    const forceBundle = !options.skipBundle && isEnvTruthy(process.env.CCR_FORCE_BUNDLE);
    const bundleSeedGateOn = !options.skipBundle && gitRoot !== null && (isEnvTruthy(process.env.CCR_ENABLE_BUNDLE) || (await checkGate_CACHED_OR_BLOCKING('tengu_ccr_bundle_seed_enabled')));
    if (repoInfo && !forceBundle) {
      if (repoInfo.host === 'github.com') {
        ghViable = await checkGithubAppInstalled(repoInfo.owner, repoInfo.name, signal);
        sourceReason = ghViable ? 'github_preflight_ok' : 'github_preflight_failed';
      } else {
        ghViable = true;
        sourceReason = 'ghes_optimistic';
      }
    } else if (forceBundle) {
      sourceReason = 'forced_bundle';
    } else if (gitRoot) {
      sourceReason = 'no_github_remote';
    }

    // Preflight failed but bundle is off — fall through optimistically like
    // pre-preflight behavior. Backend reports the real auth error.
    if (!ghViable && !bundleSeedGateOn && repoInfo) {
      ghViable = true;
    }
    if (ghViable && repoInfo) {
      const {
        host,
        owner,
        name
      } = repoInfo;
      // Resolve the base branch: prefer explicit branchName, fall back to default branch
      const revision = options.branchName ?? (await getDefaultBranch()) ?? undefined;
      logForDebugging(`[teleportToRemote] Git source: ${host}/${owner}/${name}, revision: ${revision ?? 'none'}`);
      gitSource = {
        type: 'git_repository',
        url: `https://${host}/${owner}/${name}`,
        // The revision specifies which ref to checkout as the base branch
        revision,
        ...(options.reuseOutcomeBranch && {
          allow_unrestricted_git_push: true
        })
      };
      // type: 'github' is used for all GitHub-compatible hosts (github.com and GHE).
      // The CLI can't distinguish GHE from non-GitHub hosts (GitLab, Bitbucket)
      // client-side — the backend validates the URL against configured GHE instances
      // and ignores git_info for unrecognized hosts.
      gitOutcome = {
        type: 'git_repository',
        git_info: {
          type: 'github',
          repo: `${owner}/${name}`,
          branches: [sessionBranch]
        }
      };
    }

    // Bundle fallback. Only try bundle if GitHub wasn't viable, the gate is
    // on, and there's a .git/ to bundle from. Reaching here with
    // ghViable=false and repoInfo non-null means the preflight failed —
    // .git definitely exists (detectCurrentRepositoryWithHost read the
    // remote from it).
    if (!gitSource && bundleSeedGateOn) {
      logForDebugging(`[teleportToRemote] Bundling (reason: ${sourceReason})`);
      const bundle = await createAndUploadGitBundle({
        oauthToken: accessToken,
        sessionId: getSessionId(),
        baseUrl: getOauthConfig().BASE_API_URL
      }, {
        signal
      });
      if (!bundle.success) {
        logError(new Error(`Bundle upload failed: ${bundle.error}`));
        // Only steer users to GitHub setup when there's a remote to clone from.
        const setup = repoInfo ? '. Please setup GitHub on https://loom.aicoda.tech/code' : '';
        let msg: string;
        switch (bundle.failReason) {
          case 'empty_repo':
            msg = 'Repository has no commits — run `git add . && git commit -m "initial"` then retry';
            break;
          case 'too_large':
            msg = `Repo is too large to teleport${setup}`;
            break;
          case 'git_error':
            msg = `Failed to create git bundle (${bundle.error})${setup}`;
            break;
          case undefined:
            msg = `Bundle upload failed: ${bundle.error}${setup}`;
            break;
          default:
            {
              const _exhaustive: never = bundle.failReason;
              void _exhaustive;
              msg = `Bundle upload failed: ${bundle.error}`;
            }
        }
        options.onBundleFail?.(msg);
        return null;
      }
      seedBundleFileId = bundle.fileId;
      logEvent('tengu_teleport_bundle_mode', {
        size_bytes: bundle.bundleSizeBytes,
        scope: bundle.scope as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
        has_wip: bundle.hasWip,
        reason: sourceReason as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS
      });
    }
    logEvent('tengu_teleport_source_decision', {
      reason: sourceReason as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
      path: (gitSource ? 'github' : seedBundleFileId ? 'bundle' : 'empty') as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS
    });
    if (!gitSource && !seedBundleFileId) {
      logForDebugging('[teleportToRemote] No repository detected — session will have an empty sandbox');
    }

    // Fetch available environments
    let environments = await fetchEnvironments();
    if (!environments || environments.length === 0) {
      logError(new Error('No environments available for session creation'));
      return null;
    }
    logForDebugging(`Available environments: ${environments.map(e => `${e.environment_id} (${e.name}, ${e.kind})`).join(', ')}`);

    // Select environment based on settings, then anthropic_cloud preference, then first available.
    // Prefer anthropic_cloud environments over byoc: anthropic_cloud environments (e.g. "Default")
    // are the standard compute environments with full repo access, whereas byoc environments
    // (e.g. "monorepo") are user-owned compute that may not support the current repository.
    const settings = getSettings_DEPRECATED();
    const defaultEnvironmentId = options.useDefaultEnvironment ? undefined : settings?.remote?.defaultEnvironmentId;
    let cloudEnv = environments.find(env => env.kind === 'anthropic_cloud');
    // When the caller opts out of their configured default, do not fall
    // through to a BYOC env that may not support the current repo or the
    // requested permission mode. Retry once for eventual consistency,
    // then fail loudly.
    if (options.useDefaultEnvironment && !cloudEnv) {
      logForDebugging(`No anthropic_cloud in env list (${environments.length} envs); retrying fetchEnvironments`);
      const retried = await fetchEnvironments();
      cloudEnv = retried?.find(env => env.kind === 'anthropic_cloud');
      if (!cloudEnv) {
        logError(new Error(`No anthropic_cloud environment available after retry (got: ${(retried ?? environments).map(e => `${e.name} (${e.kind})`).join(', ')}). Silent byoc fallthrough would launch into a dead env — fail fast instead.`));
        return null;
      }
      if (retried) environments = retried;
    }
    const selectedEnvironment = defaultEnvironmentId && environments.find(env => env.environment_id === defaultEnvironmentId) || cloudEnv || environments.find(env => env.kind !== 'bridge') || environments[0];
    if (!selectedEnvironment) {
      logError(new Error('No environments available for session creation'));
      return null;
    }
    if (defaultEnvironmentId) {
      const matchedDefault = selectedEnvironment.environment_id === defaultEnvironmentId;
      logForDebugging(matchedDefault ? `Using configured default environment: ${defaultEnvironmentId}` : `Configured default environment ${defaultEnvironmentId} not found, using first available`);
    }
    const environmentId = selectedEnvironment.environment_id;
    logForDebugging(`Selected environment: ${environmentId} (${selectedEnvironment.name}, ${selectedEnvironment.kind})`);

    // Prepare API request for Sessions API
    const url = `${getOauthConfig().BASE_API_URL}/v1/sessions`;
    const headers = {
      ...getOAuthHeaders(accessToken),
      'anthropic-beta': 'ccr-byoc-2025-07-29',
      'x-organization-uuid': orgUUID
    };
    const sessionContext = {
      sources: gitSource ? [gitSource] : [],
      ...(seedBundleFileId && {
        seed_bundle_file_id: seedBundleFileId
      }),
      outcomes: gitOutcome ? [gitOutcome] : [],
      model: options.model ?? getMainLoopModel(),
      ...(options.reuseOutcomeBranch && {
        reuse_outcome_branches: true
      }),
      ...(options.githubPr && {
        github_pr: options.githubPr
      })
    };

    // CreateCCRSessionPayload has no permission_mode field — a top-level
    // body entry is silently dropped by the proto parser server-side.
    // Instead prepend a set_permission_mode control_request event. Initial
    // events are written to threadstore before the container connects, so
    // the CLI applies the mode before the first user turn — no readiness race.
    const events: Array<{
      type: 'event';
      data: Record<string, unknown>;
    }> = [];
    if (options.permissionMode) {
      events.push({
        type: 'event',
        data: {
          type: 'control_request',
          request_id: `set-mode-${randomUUID()}`,
          request: {
            subtype: 'set_permission_mode',
            mode: options.permissionMode,
            ultraplan: options.ultraplan
          }
        }
      });
    }
    if (initialMessage) {
      events.push({
        type: 'event',
        data: {
          uuid: randomUUID(),
          session_id: '',
          type: 'user',
          parent_tool_use_id: null,
          message: {
            role: 'user',
            content: initialMessage
          }
        }
      });
    }
    const requestBody = {
      title: options.ultraplan ? `ultraplan: ${sessionTitle}` : sessionTitle,
      events,
      session_context: sessionContext,
      environment_id: environmentId
    };
    logForDebugging(`Creating session with payload: ${jsonStringify(requestBody, null, 2)}`);

    // Make API call
    const response = await axios.post(url, requestBody, {
      headers,
      signal
    });
    const isSuccess = response.status === 200 || response.status === 201;
    if (!isSuccess) {
      logError(new Error(`API request failed with status ${response.status}: ${response.statusText}\n\nResponse data: ${jsonStringify(response.data, null, 2)}`));
      return null;
    }

    // Parse response as SessionResource
    const sessionData = response.data as SessionResource;
    if (!sessionData || typeof sessionData.id !== 'string') {
      logError(new Error(`Cannot determine session ID from API response: ${jsonStringify(response.data)}`));
      return null;
    }
    logForDebugging(`Successfully created remote session: ${sessionData.id}`);
    return {
      id: sessionData.id,
      title: sessionData.title || requestBody.title
    };
  } catch (error) {
    const err = toError(error);
    logError(err);
    return null;
  }
}

/**
 * Best-effort session archive. POST /v1/sessions/{id}/archive has no
 * running-status check (unlike DELETE which 409s on RUNNING), so it works
 * mid-implementation. Archived sessions reject new events (send_events.go),
 * so the remote stops on its next write. 409 (already archived) treated as
 * success. Fire-and-forget; failure leaks a visible session until the
 * reaper collects it.
 */
export async function archiveRemoteSession(sessionId: string): Promise<void> {
  const accessToken = getClaudeAIOAuthTokens()?.accessToken;
  if (!accessToken) return;
  const orgUUID = await getOrganizationUUID();
  if (!orgUUID) return;
  const headers = {
    ...getOAuthHeaders(accessToken),
    'anthropic-beta': 'ccr-byoc-2025-07-29',
    'x-organization-uuid': orgUUID
  };
  const url = `${getOauthConfig().BASE_API_URL}/v1/sessions/${sessionId}/archive`;
  try {
    const resp = await axios.post(url, {}, {
      headers,
      timeout: 10000,
      validateStatus: s => s < 500
    });
    if (resp.status === 200 || resp.status === 409) {
      logForDebugging(`[archiveRemoteSession] archived ${sessionId}`);
    } else {
      logForDebugging(`[archiveRemoteSession] ${sessionId} failed ${resp.status}: ${jsonStringify(resp.data)}`);
    }
  } catch (err) {
    logError(err);
  }
}
//# sourceMappingURL=data:application/json;charset=utf-8;base64,eyJ2ZXJzaW9uIjozLCJuYW1lcyI6WyJheGlvcyIsImNoYWxrIiwicmFuZG9tVVVJRCIsIlJlYWN0IiwiZ2V0T3JpZ2luYWxDd2QiLCJnZXRTZXNzaW9uSWQiLCJjaGVja0dhdGVfQ0FDSEVEX09SX0JMT0NLSU5HIiwiQW5hbHl0aWNzTWV0YWRhdGFfSV9WRVJJRklFRF9USElTX0lTX05PVF9DT0RFX09SX0ZJTEVQQVRIUyIsImxvZ0V2ZW50IiwiaXNQb2xpY3lBbGxvd2VkIiwieiIsImdldFRlbGVwb3J0RXJyb3JzIiwiVGVsZXBvcnRFcnJvciIsIlRlbGVwb3J0TG9jYWxFcnJvclR5cGUiLCJnZXRPYXV0aENvbmZpZyIsIlNES01lc3NhZ2UiLCJSb290IiwiS2V5YmluZGluZ1NldHVwIiwicXVlcnlIYWlrdSIsImdldFNlc3Npb25Mb2dzVmlhT0F1dGgiLCJnZXRUZWxlcG9ydEV2ZW50cyIsImdldE9yZ2FuaXphdGlvblVVSUQiLCJBcHBTdGF0ZVByb3ZpZGVyIiwiTWVzc2FnZSIsIlN5c3RlbU1lc3NhZ2UiLCJQZXJtaXNzaW9uTW9kZSIsImNoZWNrQW5kUmVmcmVzaE9BdXRoVG9rZW5JZk5lZWRlZCIsImdldENsYXVkZUFJT0F1dGhUb2tlbnMiLCJjaGVja0dpdGh1YkFwcEluc3RhbGxlZCIsImRlc2VyaWFsaXplTWVzc2FnZXMiLCJUZWxlcG9ydFJlbW90ZVJlc3BvbnNlIiwiZ2V0Q3dkIiwibG9nRm9yRGVidWdnaW5nIiwiZGV0ZWN0Q3VycmVudFJlcG9zaXRvcnlXaXRoSG9zdCIsInBhcnNlR2l0SHViUmVwb3NpdG9yeSIsInBhcnNlR2l0UmVtb3RlIiwiaXNFbnZUcnV0aHkiLCJUZWxlcG9ydE9wZXJhdGlvbkVycm9yIiwidG9FcnJvciIsImV4ZWNGaWxlTm9UaHJvdyIsInRydW5jYXRlVG9XaWR0aCIsImZpbmRHaXRSb290IiwiZ2V0RGVmYXVsdEJyYW5jaCIsImdldElzQ2xlYW4iLCJnaXRFeGUiLCJzYWZlUGFyc2VKU09OIiwibG9nRXJyb3IiLCJjcmVhdGVTeXN0ZW1NZXNzYWdlIiwiY3JlYXRlVXNlck1lc3NhZ2UiLCJnZXRNYWluTG9vcE1vZGVsIiwiaXNUcmFuc2NyaXB0TWVzc2FnZSIsImdldFNldHRpbmdzX0RFUFJFQ0FURUQiLCJqc29uU3RyaW5naWZ5IiwiYXNTeXN0ZW1Qcm9tcHQiLCJmZXRjaFNlc3Npb24iLCJHaXRSZXBvc2l0b3J5T3V0Y29tZSIsIkdpdFNvdXJjZSIsImdldEJyYW5jaEZyb21TZXNzaW9uIiwiZ2V0T0F1dGhIZWFkZXJzIiwiU2Vzc2lvblJlc291cmNlIiwiZmV0Y2hFbnZpcm9ubWVudHMiLCJjcmVhdGVBbmRVcGxvYWRHaXRCdW5kbGUiLCJUZWxlcG9ydFJlc3VsdCIsIm1lc3NhZ2VzIiwiYnJhbmNoTmFtZSIsIlRlbGVwb3J0UHJvZ3Jlc3NTdGVwIiwiVGVsZXBvcnRQcm9ncmVzc0NhbGxiYWNrIiwic3RlcCIsImNyZWF0ZVRlbGVwb3J0UmVzdW1lU3lzdGVtTWVzc2FnZSIsImJyYW5jaEVycm9yIiwiRXJyb3IiLCJmb3JtYXR0ZWRFcnJvciIsImZvcm1hdHRlZE1lc3NhZ2UiLCJtZXNzYWdlIiwiY3JlYXRlVGVsZXBvcnRSZXN1bWVVc2VyTWVzc2FnZSIsImNvbnRlbnQiLCJpc01ldGEiLCJUZWxlcG9ydFRvUmVtb3RlUmVzcG9uc2UiLCJpZCIsInRpdGxlIiwiU0VTU0lPTl9USVRMRV9BTkRfQlJBTkNIX1BST01QVCIsIlRpdGxlQW5kQnJhbmNoIiwiZ2VuZXJhdGVUaXRsZUFuZEJyYW5jaCIsImRlc2NyaXB0aW9uIiwic2lnbmFsIiwiQWJvcnRTaWduYWwiLCJQcm9taXNlIiwiZmFsbGJhY2tUaXRsZSIsImZhbGxiYWNrQnJhbmNoIiwidXNlclByb21wdCIsInJlcGxhY2UiLCJyZXNwb25zZSIsInN5c3RlbVByb21wdCIsIm91dHB1dEZvcm1hdCIsInR5cGUiLCJzY2hlbWEiLCJwcm9wZXJ0aWVzIiwiYnJhbmNoIiwicmVxdWlyZWQiLCJhZGRpdGlvbmFsUHJvcGVydGllcyIsIm9wdGlvbnMiLCJxdWVyeVNvdXJjZSIsImFnZW50cyIsImlzTm9uSW50ZXJhY3RpdmVTZXNzaW9uIiwiaGFzQXBwZW5kU3lzdGVtUHJvbXB0IiwibWNwVG9vbHMiLCJmaXJzdEJsb2NrIiwicGFyc2VkIiwidGV4dCIsInRyaW0iLCJwYXJzZVJlc3VsdCIsIm9iamVjdCIsInN0cmluZyIsInNhZmVQYXJzZSIsInN1Y2Nlc3MiLCJkYXRhIiwiZXJyb3IiLCJ2YWxpZGF0ZUdpdFN0YXRlIiwiaXNDbGVhbiIsImlnbm9yZVVudHJhY2tlZCIsInJlZCIsImZldGNoRnJvbU9yaWdpbiIsImZldGNoQXJncyIsImNvZGUiLCJmZXRjaENvZGUiLCJzdGRlcnIiLCJmZXRjaFN0ZGVyciIsImluY2x1ZGVzIiwicmVmRmV0Y2hDb2RlIiwicmVmRmV0Y2hTdGRlcnIiLCJlbnN1cmVVcHN0cmVhbUlzU2V0IiwidXBzdHJlYW1DaGVja0NvZGUiLCJyZW1vdGVDaGVja0NvZGUiLCJzZXRVcHN0cmVhbUNvZGUiLCJzZXRVcHN0cmVhbVN0ZGVyciIsImNoZWNrb3V0QnJhbmNoIiwiY2hlY2tvdXRDb2RlIiwiY2hlY2tvdXRTdGRlcnIiLCJyZXN1bHQiLCJmaW5hbFJlc3VsdCIsImdldEN1cnJlbnRCcmFuY2giLCJzdGRvdXQiLCJjdXJyZW50QnJhbmNoIiwicHJvY2Vzc01lc3NhZ2VzRm9yVGVsZXBvcnRSZXN1bWUiLCJkZXNlcmlhbGl6ZWRNZXNzYWdlcyIsIm1lc3NhZ2VzV2l0aFRlbGVwb3J0Tm90aWNlIiwiY2hlY2tPdXRUZWxlcG9ydGVkU2Vzc2lvbkJyYW5jaCIsIm5ld0JyYW5jaCIsIlJlcG9WYWxpZGF0aW9uUmVzdWx0Iiwic3RhdHVzIiwic2Vzc2lvblJlcG8iLCJjdXJyZW50UmVwbyIsInNlc3Npb25Ib3N0IiwiY3VycmVudEhvc3QiLCJlcnJvck1lc3NhZ2UiLCJ2YWxpZGF0ZVNlc3Npb25SZXBvc2l0b3J5Iiwic2Vzc2lvbkRhdGEiLCJjdXJyZW50UGFyc2VkIiwib3duZXIiLCJuYW1lIiwiZ2l0U291cmNlIiwic2Vzc2lvbl9jb250ZXh0Iiwic291cmNlcyIsImZpbmQiLCJzb3VyY2UiLCJ1cmwiLCJzZXNzaW9uUGFyc2VkIiwiaG9zdCIsInN0cmlwUG9ydCIsInJlcG9NYXRjaCIsInRvTG93ZXJDYXNlIiwiaG9zdE1hdGNoIiwidGVsZXBvcnRSZXN1bWVDb2RlU2Vzc2lvbiIsInNlc3Npb25JZCIsIm9uUHJvZ3Jlc3MiLCJhY2Nlc3NUb2tlbiIsImVycm9yX3R5cGUiLCJvcmdVVUlEIiwicmVwb1ZhbGlkYXRpb24iLCJub3RJblJlcG9EaXNwbGF5IiwiYm9sZCIsImhvc3RzRGlmZmVyIiwic2Vzc2lvbkRpc3BsYXkiLCJjdXJyZW50RGlzcGxheSIsIl9leGhhdXN0aXZlIiwidGVsZXBvcnRGcm9tU2Vzc2lvbnNBUEkiLCJlcnIiLCJoYW5kbGVUZWxlcG9ydFByZXJlcXVpc2l0ZXMiLCJyb290IiwiZXJyb3JzVG9JZ25vcmUiLCJTZXQiLCJlcnJvcnMiLCJzaXplIiwiZXJyb3JfdHlwZXMiLCJBcnJheSIsImZyb20iLCJqb2luIiwiZXJyb3JzX2lnbm9yZWQiLCJyZXNvbHZlIiwicmVuZGVyIiwidGVsZXBvcnRUb1JlbW90ZVdpdGhFcnJvckhhbmRsaW5nIiwidGVsZXBvcnRUb1JlbW90ZSIsImluaXRpYWxNZXNzYWdlIiwib25CdW5kbGVGYWlsIiwibXNnIiwicHJvY2VzcyIsIndyaXRlIiwic3RhcnRUaW1lIiwiRGF0ZSIsIm5vdyIsImxvZ3NTdGFydFRpbWUiLCJsb2dzIiwiZmlsdGVyU3RhcnRUaW1lIiwiZmlsdGVyIiwiZW50cnkiLCJpc1NpZGVjaGFpbiIsImxlbmd0aCIsInVuZGVmaW5lZCIsImxvZyIsImlzQXhpb3NFcnJvciIsImRpbSIsIlBvbGxSZW1vdGVTZXNzaW9uUmVzcG9uc2UiLCJuZXdFdmVudHMiLCJsYXN0RXZlbnRJZCIsInNlc3Npb25TdGF0dXMiLCJwb2xsUmVtb3RlU2Vzc2lvbkV2ZW50cyIsImFmdGVySWQiLCJvcHRzIiwic2tpcE1ldGFkYXRhIiwiaGVhZGVycyIsImV2ZW50c1VybCIsIkJBU0VfQVBJX1VSTCIsIkV2ZW50c1Jlc3BvbnNlIiwiaGFzX21vcmUiLCJmaXJzdF9pZCIsImxhc3RfaWQiLCJNQVhfRVZFTlRfUEFHRVMiLCJzZGtNZXNzYWdlcyIsImN1cnNvciIsInBhZ2UiLCJldmVudHNSZXNwb25zZSIsImdldCIsInBhcmFtcyIsImFmdGVyX2lkIiwidGltZW91dCIsInN0YXR1c1RleHQiLCJldmVudHNEYXRhIiwiaXNBcnJheSIsImV2ZW50IiwicHVzaCIsInNlc3Npb25fc3RhdHVzIiwiZSIsImxldmVsIiwibW9kZWwiLCJwZXJtaXNzaW9uTW9kZSIsInVsdHJhcGxhbiIsInVzZURlZmF1bHRFbnZpcm9ubWVudCIsImVudmlyb25tZW50SWQiLCJlbnZpcm9ubWVudFZhcmlhYmxlcyIsIlJlY29yZCIsInVzZUJ1bmRsZSIsInNraXBCdW5kbGUiLCJyZXVzZU91dGNvbWVCcmFuY2giLCJnaXRodWJQciIsInJlcG8iLCJudW1iZXIiLCJlbnZWYXJzIiwiQ0xBVURFX0NPREVfT0FVVEhfVE9LRU4iLCJzZWVkQnVuZGxlRmlsZUlkIiwiYnVuZGxlIiwib2F1dGhUb2tlbiIsImJhc2VVcmwiLCJmaWxlSWQiLCJzaXplX2J5dGVzIiwiYnVuZGxlU2l6ZUJ5dGVzIiwic2NvcGUiLCJoYXNfd2lwIiwiaGFzV2lwIiwicmVhc29uIiwicmVwb0luZm8iLCJyZXZpc2lvbiIsInJlcXVlc3RCb2R5IiwiZXZlbnRzIiwic2VlZF9idW5kbGVfZmlsZV9pZCIsIm91dGNvbWVzIiwiZW52aXJvbm1lbnRfdmFyaWFibGVzIiwiZW52aXJvbm1lbnRfaWQiLCJPYmplY3QiLCJrZXlzIiwicG9zdCIsImdpdE91dGNvbWUiLCJzZXNzaW9uVGl0bGUiLCJzZXNzaW9uQnJhbmNoIiwiZ2VuZXJhdGVkIiwiZ2hWaWFibGUiLCJzb3VyY2VSZWFzb24iLCJnaXRSb290IiwiZm9yY2VCdW5kbGUiLCJlbnYiLCJDQ1JfRk9SQ0VfQlVORExFIiwiYnVuZGxlU2VlZEdhdGVPbiIsIkNDUl9FTkFCTEVfQlVORExFIiwiYWxsb3dfdW5yZXN0cmljdGVkX2dpdF9wdXNoIiwiZ2l0X2luZm8iLCJicmFuY2hlcyIsInNldHVwIiwiZmFpbFJlYXNvbiIsInBhdGgiLCJlbnZpcm9ubWVudHMiLCJtYXAiLCJraW5kIiwic2V0dGluZ3MiLCJkZWZhdWx0RW52aXJvbm1lbnRJZCIsInJlbW90ZSIsImNsb3VkRW52IiwicmV0cmllZCIsInNlbGVjdGVkRW52aXJvbm1lbnQiLCJtYXRjaGVkRGVmYXVsdCIsInNlc3Npb25Db250ZXh0IiwicmV1c2Vfb3V0Y29tZV9icmFuY2hlcyIsImdpdGh1Yl9wciIsInJlcXVlc3RfaWQiLCJyZXF1ZXN0Iiwic3VidHlwZSIsIm1vZGUiLCJ1dWlkIiwic2Vzc2lvbl9pZCIsInBhcmVudF90b29sX3VzZV9pZCIsInJvbGUiLCJpc1N1Y2Nlc3MiLCJhcmNoaXZlUmVtb3RlU2Vzc2lvbiIsInJlc3AiLCJ2YWxpZGF0ZVN0YXR1cyIsInMiXSwic291cmNlcyI6WyJ0ZWxlcG9ydC50c3giXSwic291cmNlc0NvbnRlbnQiOlsiaW1wb3J0IGF4aW9zIGZyb20gJ2F4aW9zJ1xuaW1wb3J0IGNoYWxrIGZyb20gJ2NoYWxrJ1xuaW1wb3J0IHsgcmFuZG9tVVVJRCB9IGZyb20gJ2NyeXB0bydcbmltcG9ydCBSZWFjdCBmcm9tICdyZWFjdCdcbmltcG9ydCB7IGdldE9yaWdpbmFsQ3dkLCBnZXRTZXNzaW9uSWQgfSBmcm9tICdzcmMvYm9vdHN0cmFwL3N0YXRlLmpzJ1xuaW1wb3J0IHsgY2hlY2tHYXRlX0NBQ0hFRF9PUl9CTE9DS0lORyB9IGZyb20gJ3NyYy9zZXJ2aWNlcy9hbmFseXRpY3MvZ3Jvd3RoYm9vay5qcydcbmltcG9ydCB7XG4gIHR5cGUgQW5hbHl0aWNzTWV0YWRhdGFfSV9WRVJJRklFRF9USElTX0lTX05PVF9DT0RFX09SX0ZJTEVQQVRIUyxcbiAgbG9nRXZlbnQsXG59IGZyb20gJ3NyYy9zZXJ2aWNlcy9hbmFseXRpY3MvaW5kZXguanMnXG5pbXBvcnQgeyBpc1BvbGljeUFsbG93ZWQgfSBmcm9tICdzcmMvc2VydmljZXMvcG9saWN5TGltaXRzL2luZGV4LmpzJ1xuaW1wb3J0IHsgeiB9IGZyb20gJ3pvZC92NCdcbmltcG9ydCB7XG4gIGdldFRlbGVwb3J0RXJyb3JzLFxuICBUZWxlcG9ydEVycm9yLFxuICB0eXBlIFRlbGVwb3J0TG9jYWxFcnJvclR5cGUsXG59IGZyb20gJy4uL2NvbXBvbmVudHMvVGVsZXBvcnRFcnJvci5qcydcbmltcG9ydCB7IGdldE9hdXRoQ29uZmlnIH0gZnJvbSAnLi4vY29uc3RhbnRzL29hdXRoLmpzJ1xuaW1wb3J0IHR5cGUgeyBTREtNZXNzYWdlIH0gZnJvbSAnLi4vZW50cnlwb2ludHMvYWdlbnRTZGtUeXBlcy5qcydcbmltcG9ydCB0eXBlIHsgUm9vdCB9IGZyb20gJy4uL2luay5qcydcbmltcG9ydCB7IEtleWJpbmRpbmdTZXR1cCB9IGZyb20gJy4uL2tleWJpbmRpbmdzL0tleWJpbmRpbmdQcm92aWRlclNldHVwLmpzJ1xuaW1wb3J0IHsgcXVlcnlIYWlrdSB9IGZyb20gJy4uL3NlcnZpY2VzL2FwaS9jbGF1ZGUuanMnXG5pbXBvcnQge1xuICBnZXRTZXNzaW9uTG9nc1ZpYU9BdXRoLFxuICBnZXRUZWxlcG9ydEV2ZW50cyxcbn0gZnJvbSAnLi4vc2VydmljZXMvYXBpL3Nlc3Npb25JbmdyZXNzLmpzJ1xuaW1wb3J0IHsgZ2V0T3JnYW5pemF0aW9uVVVJRCB9IGZyb20gJy4uL3NlcnZpY2VzL29hdXRoL2NsaWVudC5qcydcbmltcG9ydCB7IEFwcFN0YXRlUHJvdmlkZXIgfSBmcm9tICcuLi9zdGF0ZS9BcHBTdGF0ZS5qcydcbmltcG9ydCB0eXBlIHsgTWVzc2FnZSwgU3lzdGVtTWVzc2FnZSB9IGZyb20gJy4uL3R5cGVzL21lc3NhZ2UuanMnXG5pbXBvcnQgdHlwZSB7IFBlcm1pc3Npb25Nb2RlIH0gZnJvbSAnLi4vdHlwZXMvcGVybWlzc2lvbnMuanMnXG5pbXBvcnQge1xuICBjaGVja0FuZFJlZnJlc2hPQXV0aFRva2VuSWZOZWVkZWQsXG4gIGdldENsYXVkZUFJT0F1dGhUb2tlbnMsXG59IGZyb20gJy4vYXV0aC5qcydcbmltcG9ydCB7IGNoZWNrR2l0aHViQXBwSW5zdGFsbGVkIH0gZnJvbSAnLi9iYWNrZ3JvdW5kL3JlbW90ZS9wcmVjb25kaXRpb25zLmpzJ1xuaW1wb3J0IHtcbiAgZGVzZXJpYWxpemVNZXNzYWdlcyxcbiAgdHlwZSBUZWxlcG9ydFJlbW90ZVJlc3BvbnNlLFxufSBmcm9tICcuL2NvbnZlcnNhdGlvblJlY292ZXJ5LmpzJ1xuaW1wb3J0IHsgZ2V0Q3dkIH0gZnJvbSAnLi9jd2QuanMnXG5pbXBvcnQgeyBsb2dGb3JEZWJ1Z2dpbmcgfSBmcm9tICcuL2RlYnVnLmpzJ1xuaW1wb3J0IHtcbiAgZGV0ZWN0Q3VycmVudFJlcG9zaXRvcnlXaXRoSG9zdCxcbiAgcGFyc2VHaXRIdWJSZXBvc2l0b3J5LFxuICBwYXJzZUdpdFJlbW90ZSxcbn0gZnJvbSAnLi9kZXRlY3RSZXBvc2l0b3J5LmpzJ1xuaW1wb3J0IHsgaXNFbnZUcnV0aHkgfSBmcm9tICcuL2VudlV0aWxzLmpzJ1xuaW1wb3J0IHsgVGVsZXBvcnRPcGVyYXRpb25FcnJvciwgdG9FcnJvciB9IGZyb20gJy4vZXJyb3JzLmpzJ1xuaW1wb3J0IHsgZXhlY0ZpbGVOb1Rocm93IH0gZnJvbSAnLi9leGVjRmlsZU5vVGhyb3cuanMnXG5pbXBvcnQgeyB0cnVuY2F0ZVRvV2lkdGggfSBmcm9tICcuL2Zvcm1hdC5qcydcbmltcG9ydCB7IGZpbmRHaXRSb290LCBnZXREZWZhdWx0QnJhbmNoLCBnZXRJc0NsZWFuLCBnaXRFeGUgfSBmcm9tICcuL2dpdC5qcydcbmltcG9ydCB7IHNhZmVQYXJzZUpTT04gfSBmcm9tICcuL2pzb24uanMnXG5pbXBvcnQgeyBsb2dFcnJvciB9IGZyb20gJy4vbG9nLmpzJ1xuaW1wb3J0IHsgY3JlYXRlU3lzdGVtTWVzc2FnZSwgY3JlYXRlVXNlck1lc3NhZ2UgfSBmcm9tICcuL21lc3NhZ2VzLmpzJ1xuaW1wb3J0IHsgZ2V0TWFpbkxvb3BNb2RlbCB9IGZyb20gJy4vbW9kZWwvbW9kZWwuanMnXG5pbXBvcnQgeyBpc1RyYW5zY3JpcHRNZXNzYWdlIH0gZnJvbSAnLi9zZXNzaW9uU3RvcmFnZS5qcydcbmltcG9ydCB7IGdldFNldHRpbmdzX0RFUFJFQ0FURUQgfSBmcm9tICcuL3NldHRpbmdzL3NldHRpbmdzLmpzJ1xuaW1wb3J0IHsganNvblN0cmluZ2lmeSB9IGZyb20gJy4vc2xvd09wZXJhdGlvbnMuanMnXG5pbXBvcnQgeyBhc1N5c3RlbVByb21wdCB9IGZyb20gJy4vc3lzdGVtUHJvbXB0VHlwZS5qcydcbmltcG9ydCB7XG4gIGZldGNoU2Vzc2lvbixcbiAgdHlwZSBHaXRSZXBvc2l0b3J5T3V0Y29tZSxcbiAgdHlwZSBHaXRTb3VyY2UsXG4gIGdldEJyYW5jaEZyb21TZXNzaW9uLFxuICBnZXRPQXV0aEhlYWRlcnMsXG4gIHR5cGUgU2Vzc2lvblJlc291cmNlLFxufSBmcm9tICcuL3RlbGVwb3J0L2FwaS5qcydcbmltcG9ydCB7IGZldGNoRW52aXJvbm1lbnRzIH0gZnJvbSAnLi90ZWxlcG9ydC9lbnZpcm9ubWVudHMuanMnXG5pbXBvcnQgeyBjcmVhdGVBbmRVcGxvYWRHaXRCdW5kbGUgfSBmcm9tICcuL3RlbGVwb3J0L2dpdEJ1bmRsZS5qcydcblxuZXhwb3J0IHR5cGUgVGVsZXBvcnRSZXN1bHQgPSB7XG4gIG1lc3NhZ2VzOiBNZXNzYWdlW11cbiAgYnJhbmNoTmFtZTogc3RyaW5nXG59XG5cbmV4cG9ydCB0eXBlIFRlbGVwb3J0UHJvZ3Jlc3NTdGVwID1cbiAgfCAndmFsaWRhdGluZydcbiAgfCAnZmV0Y2hpbmdfbG9ncydcbiAgfCAnZmV0Y2hpbmdfYnJhbmNoJ1xuICB8ICdjaGVja2luZ19vdXQnXG4gIHwgJ2RvbmUnXG5cbmV4cG9ydCB0eXBlIFRlbGVwb3J0UHJvZ3Jlc3NDYWxsYmFjayA9IChzdGVwOiBUZWxlcG9ydFByb2dyZXNzU3RlcCkgPT4gdm9pZFxuXG4vKipcbiAqIENyZWF0ZXMgYSBzeXN0ZW0gbWVzc2FnZSB0byBpbmZvcm0gYWJvdXQgdGVsZXBvcnQgc2Vzc2lvbiByZXN1bWVcbiAqIEByZXR1cm5zIFN5c3RlbU1lc3NhZ2UgaW5kaWNhdGluZyBzZXNzaW9uIHdhcyByZXN1bWVkIGZyb20gYW5vdGhlciBtYWNoaW5lXG4gKi9cbmZ1bmN0aW9uIGNyZWF0ZVRlbGVwb3J0UmVzdW1lU3lzdGVtTWVzc2FnZShcbiAgYnJhbmNoRXJyb3I6IEVycm9yIHwgbnVsbCxcbik6IFN5c3RlbU1lc3NhZ2Uge1xuICBpZiAoYnJhbmNoRXJyb3IgPT09IG51bGwpIHtcbiAgICByZXR1cm4gY3JlYXRlU3lzdGVtTWVzc2FnZSgnU2Vzc2lvbiByZXN1bWVkJywgJ3N1Z2dlc3Rpb24nKVxuICB9XG4gIGNvbnN0IGZvcm1hdHRlZEVycm9yID1cbiAgICBicmFuY2hFcnJvciBpbnN0YW5jZW9mIFRlbGVwb3J0T3BlcmF0aW9uRXJyb3JcbiAgICAgID8gYnJhbmNoRXJyb3IuZm9ybWF0dGVkTWVzc2FnZVxuICAgICAgOiBicmFuY2hFcnJvci5tZXNzYWdlXG4gIHJldHVybiBjcmVhdGVTeXN0ZW1NZXNzYWdlKFxuICAgIGBTZXNzaW9uIHJlc3VtZWQgd2l0aG91dCBicmFuY2g6ICR7Zm9ybWF0dGVkRXJyb3J9YCxcbiAgICAnd2FybmluZycsXG4gIClcbn1cblxuLyoqXG4gKiBDcmVhdGVzIGEgdXNlciBtZXNzYWdlIHRvIGluZm9ybSB0aGUgbW9kZWwgYWJvdXQgdGVsZXBvcnQgc2Vzc2lvbiByZXN1bWVcbiAqIEByZXR1cm5zIFVzZXIgbWVzc2FnZSBpbmRpY2F0aW5nIHNlc3Npb24gd2FzIHJlc3VtZWQgZnJvbSBhbm90aGVyIG1hY2hpbmVcbiAqL1xuZnVuY3Rpb24gY3JlYXRlVGVsZXBvcnRSZXN1bWVVc2VyTWVzc2FnZSgpIHtcbiAgcmV0dXJuIGNyZWF0ZVVzZXJNZXNzYWdlKHtcbiAgICBjb250ZW50OiBgVGhpcyBzZXNzaW9uIGlzIGJlaW5nIGNvbnRpbnVlZCBmcm9tIGFub3RoZXIgbWFjaGluZS4gQXBwbGljYXRpb24gc3RhdGUgbWF5IGhhdmUgY2hhbmdlZC4gVGhlIHVwZGF0ZWQgd29ya2luZyBkaXJlY3RvcnkgaXMgJHtnZXRPcmlnaW5hbEN3ZCgpfWAsXG4gICAgaXNNZXRhOiB0cnVlLFxuICB9KVxufVxuXG50eXBlIFRlbGVwb3J0VG9SZW1vdGVSZXNwb25zZSA9IHtcbiAgaWQ6IHN0cmluZ1xuICB0aXRsZTogc3RyaW5nXG59XG5cbmNvbnN0IFNFU1NJT05fVElUTEVfQU5EX0JSQU5DSF9QUk9NUFQgPSBgWW91IGFyZSBjb21pbmcgdXAgd2l0aCBhIHN1Y2NpbmN0IHRpdGxlIGFuZCBnaXQgYnJhbmNoIG5hbWUgZm9yIGEgY29kaW5nIHNlc3Npb24gYmFzZWQgb24gdGhlIHByb3ZpZGVkIGRlc2NyaXB0aW9uLiBUaGUgdGl0bGUgc2hvdWxkIGJlIGNsZWFyLCBjb25jaXNlLCBhbmQgYWNjdXJhdGVseSByZWZsZWN0IHRoZSBjb250ZW50IG9mIHRoZSBjb2RpbmcgdGFzay5cbllvdSBzaG91bGQga2VlcCBpdCBzaG9ydCBhbmQgc2ltcGxlLCBpZGVhbGx5IG5vIG1vcmUgdGhhbiA2IHdvcmRzLiBBdm9pZCB1c2luZyBqYXJnb24gb3Igb3Zlcmx5IHRlY2huaWNhbCB0ZXJtcyB1bmxlc3MgYWJzb2x1dGVseSBuZWNlc3NhcnkuIFRoZSB0aXRsZSBzaG91bGQgYmUgZWFzeSB0byB1bmRlcnN0YW5kIGZvciBhbnlvbmUgcmVhZGluZyBpdC5cblVzZSBzZW50ZW5jZSBjYXNlIGZvciB0aGUgdGl0bGUgKGNhcGl0YWxpemUgb25seSB0aGUgZmlyc3Qgd29yZCBhbmQgcHJvcGVyIG5vdW5zKSwgbm90IFRpdGxlIENhc2UuXG5cblRoZSBicmFuY2ggbmFtZSBzaG91bGQgYmUgY2xlYXIsIGNvbmNpc2UsIGFuZCBhY2N1cmF0ZWx5IHJlZmxlY3QgdGhlIGNvbnRlbnQgb2YgdGhlIGNvZGluZyB0YXNrLlxuWW91IHNob3VsZCBrZWVwIGl0IHNob3J0IGFuZCBzaW1wbGUsIGlkZWFsbHkgbm8gbW9yZSB0aGFuIDQgd29yZHMuIFRoZSBicmFuY2ggc2hvdWxkIGFsd2F5cyBzdGFydCB3aXRoIFwiY2xhdWRlL1wiIGFuZCBzaG91bGQgYmUgYWxsIGxvd2VyIGNhc2UsIHdpdGggd29yZHMgc2VwYXJhdGVkIGJ5IGRhc2hlcy5cblxuUmV0dXJuIGEgSlNPTiBvYmplY3Qgd2l0aCBcInRpdGxlXCIgYW5kIFwiYnJhbmNoXCIgZmllbGRzLlxuXG5FeGFtcGxlIDE6IHtcInRpdGxlXCI6IFwiRml4IGxvZ2luIGJ1dHRvbiBub3Qgd29ya2luZyBvbiBtb2JpbGVcIiwgXCJicmFuY2hcIjogXCJjbGF1ZGUvZml4LW1vYmlsZS1sb2dpbi1idXR0b25cIn1cbkV4YW1wbGUgMjoge1widGl0bGVcIjogXCJVcGRhdGUgUkVBRE1FIHdpdGggaW5zdGFsbGF0aW9uIGluc3RydWN0aW9uc1wiLCBcImJyYW5jaFwiOiBcImNsYXVkZS91cGRhdGUtcmVhZG1lXCJ9XG5FeGFtcGxlIDM6IHtcInRpdGxlXCI6IFwiSW1wcm92ZSBwZXJmb3JtYW5jZSBvZiBkYXRhIHByb2Nlc3Npbmcgc2NyaXB0XCIsIFwiYnJhbmNoXCI6IFwiY2xhdWRlL2ltcHJvdmUtZGF0YS1wcm9jZXNzaW5nXCJ9XG5cbkhlcmUgaXMgdGhlIHNlc3Npb24gZGVzY3JpcHRpb246XG48ZGVzY3JpcHRpb24+e2Rlc2NyaXB0aW9ufTwvZGVzY3JpcHRpb24+XG5QbGVhc2UgZ2VuZXJhdGUgYSB0aXRsZSBhbmQgYnJhbmNoIG5hbWUgZm9yIHRoaXMgc2Vzc2lvbi5gXG5cbnR5cGUgVGl0bGVBbmRCcmFuY2ggPSB7XG4gIHRpdGxlOiBzdHJpbmdcbiAgYnJhbmNoTmFtZTogc3RyaW5nXG59XG5cbi8qKlxuICogR2VuZXJhdGVzIGEgdGl0bGUgYW5kIGJyYW5jaCBuYW1lIGZvciBhIGNvZGluZyBzZXNzaW9uIHVzaW5nIENsYXVkZSBIYWlrdVxuICogQHBhcmFtIGRlc2NyaXB0aW9uIFRoZSBkZXNjcmlwdGlvbi9wcm9tcHQgZm9yIHRoZSBzZXNzaW9uXG4gKiBAcmV0dXJucyBQcm9taXNlPFRpdGxlQW5kQnJhbmNoPiBUaGUgZ2VuZXJhdGVkIHRpdGxlIGFuZCBicmFuY2ggbmFtZVxuICovXG5hc3luYyBmdW5jdGlvbiBnZW5lcmF0ZVRpdGxlQW5kQnJhbmNoKFxuICBkZXNjcmlwdGlvbjogc3RyaW5nLFxuICBzaWduYWw6IEFib3J0U2lnbmFsLFxuKTogUHJvbWlzZTxUaXRsZUFuZEJyYW5jaD4ge1xuICBjb25zdCBmYWxsYmFja1RpdGxlID0gdHJ1bmNhdGVUb1dpZHRoKGRlc2NyaXB0aW9uLCA3NSlcbiAgY29uc3QgZmFsbGJhY2tCcmFuY2ggPSAnY2xhdWRlL3Rhc2snXG5cbiAgdHJ5IHtcbiAgICBjb25zdCB1c2VyUHJvbXB0ID0gU0VTU0lPTl9USVRMRV9BTkRfQlJBTkNIX1BST01QVC5yZXBsYWNlKFxuICAgICAgJ3tkZXNjcmlwdGlvbn0nLFxuICAgICAgZGVzY3JpcHRpb24sXG4gICAgKVxuXG4gICAgY29uc3QgcmVzcG9uc2UgPSBhd2FpdCBxdWVyeUhhaWt1KHtcbiAgICAgIHN5c3RlbVByb21wdDogYXNTeXN0ZW1Qcm9tcHQoW10pLFxuICAgICAgdXNlclByb21wdCxcbiAgICAgIG91dHB1dEZvcm1hdDoge1xuICAgICAgICB0eXBlOiAnanNvbl9zY2hlbWEnLFxuICAgICAgICBzY2hlbWE6IHtcbiAgICAgICAgICB0eXBlOiAnb2JqZWN0JyxcbiAgICAgICAgICBwcm9wZXJ0aWVzOiB7XG4gICAgICAgICAgICB0aXRsZTogeyB0eXBlOiAnc3RyaW5nJyB9LFxuICAgICAgICAgICAgYnJhbmNoOiB7IHR5cGU6ICdzdHJpbmcnIH0sXG4gICAgICAgICAgfSxcbiAgICAgICAgICByZXF1aXJlZDogWyd0aXRsZScsICdicmFuY2gnXSxcbiAgICAgICAgICBhZGRpdGlvbmFsUHJvcGVydGllczogZmFsc2UsXG4gICAgICAgIH0sXG4gICAgICB9LFxuICAgICAgc2lnbmFsLFxuICAgICAgb3B0aW9uczoge1xuICAgICAgICBxdWVyeVNvdXJjZTogJ3RlbGVwb3J0X2dlbmVyYXRlX3RpdGxlJyxcbiAgICAgICAgYWdlbnRzOiBbXSxcbiAgICAgICAgaXNOb25JbnRlcmFjdGl2ZVNlc3Npb246IGZhbHNlLFxuICAgICAgICBoYXNBcHBlbmRTeXN0ZW1Qcm9tcHQ6IGZhbHNlLFxuICAgICAgICBtY3BUb29sczogW10sXG4gICAgICB9LFxuICAgIH0pXG5cbiAgICAvLyBFeHRyYWN0IHRleHQgZnJvbSB0aGUgcmVzcG9uc2VcbiAgICBjb25zdCBmaXJzdEJsb2NrID0gcmVzcG9uc2UubWVzc2FnZS5jb250ZW50WzBdXG4gICAgaWYgKGZpcnN0QmxvY2s/LnR5cGUgIT09ICd0ZXh0Jykge1xuICAgICAgcmV0dXJuIHsgdGl0bGU6IGZhbGxiYWNrVGl0bGUsIGJyYW5jaE5hbWU6IGZhbGxiYWNrQnJhbmNoIH1cbiAgICB9XG5cbiAgICBjb25zdCBwYXJzZWQgPSBzYWZlUGFyc2VKU09OKGZpcnN0QmxvY2sudGV4dC50cmltKCkpXG4gICAgY29uc3QgcGFyc2VSZXN1bHQgPSB6XG4gICAgICAub2JqZWN0KHsgdGl0bGU6IHouc3RyaW5nKCksIGJyYW5jaDogei5zdHJpbmcoKSB9KVxuICAgICAgLnNhZmVQYXJzZShwYXJzZWQpXG4gICAgaWYgKHBhcnNlUmVzdWx0LnN1Y2Nlc3MpIHtcbiAgICAgIHJldHVybiB7XG4gICAgICAgIHRpdGxlOiBwYXJzZVJlc3VsdC5kYXRhLnRpdGxlIHx8IGZhbGxiYWNrVGl0bGUsXG4gICAgICAgIGJyYW5jaE5hbWU6IHBhcnNlUmVzdWx0LmRhdGEuYnJhbmNoIHx8IGZhbGxiYWNrQnJhbmNoLFxuICAgICAgfVxuICAgIH1cblxuICAgIHJldHVybiB7IHRpdGxlOiBmYWxsYmFja1RpdGxlLCBicmFuY2hOYW1lOiBmYWxsYmFja0JyYW5jaCB9XG4gIH0gY2F0Y2ggKGVycm9yKSB7XG4gICAgbG9nRXJyb3IobmV3IEVycm9yKGBFcnJvciBnZW5lcmF0aW5nIHRpdGxlIGFuZCBicmFuY2g6ICR7ZXJyb3J9YCkpXG4gICAgcmV0dXJuIHsgdGl0bGU6IGZhbGxiYWNrVGl0bGUsIGJyYW5jaE5hbWU6IGZhbGxiYWNrQnJhbmNoIH1cbiAgfVxufVxuXG4vKipcbiAqIFZhbGlkYXRlcyB0aGF0IHRoZSBnaXQgd29ya2luZyBkaXJlY3RvcnkgaXMgY2xlYW4gKGlnbm9yaW5nIHVudHJhY2tlZCBmaWxlcylcbiAqIFVudHJhY2tlZCBmaWxlcyBhcmUgaWdub3JlZCBiZWNhdXNlIHRoZXkgd29uJ3QgYmUgbG9zdCBkdXJpbmcgYnJhbmNoIHN3aXRjaGluZ1xuICovXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gdmFsaWRhdGVHaXRTdGF0ZSgpOiBQcm9taXNlPHZvaWQ+IHtcbiAgY29uc3QgaXNDbGVhbiA9IGF3YWl0IGdldElzQ2xlYW4oeyBpZ25vcmVVbnRyYWNrZWQ6IHRydWUgfSlcbiAgaWYgKCFpc0NsZWFuKSB7XG4gICAgbG9nRXZlbnQoJ3Rlbmd1X3RlbGVwb3J0X2Vycm9yX2dpdF9ub3RfY2xlYW4nLCB7fSlcbiAgICBjb25zdCBlcnJvciA9IG5ldyBUZWxlcG9ydE9wZXJhdGlvbkVycm9yKFxuICAgICAgJ0dpdCB3b3JraW5nIGRpcmVjdG9yeSBpcyBub3QgY2xlYW4uIFBsZWFzZSBjb21taXQgb3Igc3Rhc2ggeW91ciBjaGFuZ2VzIGJlZm9yZSB1c2luZyAtLXRlbGVwb3J0LicsXG4gICAgICBjaGFsay5yZWQoXG4gICAgICAgICdFcnJvcjogR2l0IHdvcmtpbmcgZGlyZWN0b3J5IGlzIG5vdCBjbGVhbi4gUGxlYXNlIGNvbW1pdCBvciBzdGFzaCB5b3VyIGNoYW5nZXMgYmVmb3JlIHVzaW5nIC0tdGVsZXBvcnQuXFxuJyxcbiAgICAgICksXG4gICAgKVxuICAgIHRocm93IGVycm9yXG4gIH1cbn1cblxuLyoqXG4gKiBGZXRjaGVzIGEgc3BlY2lmaWMgYnJhbmNoIGZyb20gcmVtb3RlIG9yaWdpblxuICogQHBhcmFtIGJyYW5jaCBUaGUgYnJhbmNoIHRvIGZldGNoLiBJZiBub3Qgc3BlY2lmaWVkLCBmZXRjaGVzIGFsbCBicmFuY2hlcy5cbiAqL1xuYXN5bmMgZnVuY3Rpb24gZmV0Y2hGcm9tT3JpZ2luKGJyYW5jaD86IHN0cmluZyk6IFByb21pc2U8dm9pZD4ge1xuICBjb25zdCBmZXRjaEFyZ3MgPSBicmFuY2hcbiAgICA/IFsnZmV0Y2gnLCAnb3JpZ2luJywgYCR7YnJhbmNofToke2JyYW5jaH1gXVxuICAgIDogWydmZXRjaCcsICdvcmlnaW4nXVxuXG4gIGNvbnN0IHsgY29kZTogZmV0Y2hDb2RlLCBzdGRlcnI6IGZldGNoU3RkZXJyIH0gPSBhd2FpdCBleGVjRmlsZU5vVGhyb3coXG4gICAgZ2l0RXhlKCksXG4gICAgZmV0Y2hBcmdzLFxuICApXG4gIGlmIChmZXRjaENvZGUgIT09IDApIHtcbiAgICAvLyBJZiBmZXRjaGluZyBhIHNwZWNpZmljIGJyYW5jaCBmYWlscywgaXQgbWlnaHQgbm90IGV4aXN0IGxvY2FsbHkgeWV0XG4gICAgLy8gVHJ5IGZldGNoaW5nIGp1c3QgdGhlIHJlZiB3aXRob3V0IG1hcHBpbmcgdG8gbG9jYWwgYnJhbmNoXG4gICAgaWYgKGJyYW5jaCAmJiBmZXRjaFN0ZGVyci5pbmNsdWRlcygncmVmc3BlYycpKSB7XG4gICAgICBsb2dGb3JEZWJ1Z2dpbmcoXG4gICAgICAgIGBTcGVjaWZpYyBicmFuY2ggZmV0Y2ggZmFpbGVkLCB0cnlpbmcgdG8gZmV0Y2ggcmVmOiAke2JyYW5jaH1gLFxuICAgICAgKVxuICAgICAgY29uc3QgeyBjb2RlOiByZWZGZXRjaENvZGUsIHN0ZGVycjogcmVmRmV0Y2hTdGRlcnIgfSA9XG4gICAgICAgIGF3YWl0IGV4ZWNGaWxlTm9UaHJvdyhnaXRFeGUoKSwgWydmZXRjaCcsICdvcmlnaW4nLCBicmFuY2hdKVxuICAgICAgaWYgKHJlZkZldGNoQ29kZSAhPT0gMCkge1xuICAgICAgICBsb2dFcnJvcihcbiAgICAgICAgICBuZXcgRXJyb3IoYEZhaWxlZCB0byBmZXRjaCBmcm9tIHJlbW90ZSBvcmlnaW46ICR7cmVmRmV0Y2hTdGRlcnJ9YCksXG4gICAgICAgIClcbiAgICAgIH1cbiAgICB9IGVsc2Uge1xuICAgICAgbG9nRXJyb3IobmV3IEVycm9yKGBGYWlsZWQgdG8gZmV0Y2ggZnJvbSByZW1vdGUgb3JpZ2luOiAke2ZldGNoU3RkZXJyfWApKVxuICAgIH1cbiAgfVxufVxuXG4vKipcbiAqIEVuc3VyZXMgdGhhdCB0aGUgY3VycmVudCBicmFuY2ggaGFzIGFuIHVwc3RyZWFtIHNldFxuICogSWYgbm90LCBzZXRzIGl0IHRvIG9yaWdpbi88YnJhbmNoTmFtZT4gaWYgdGhhdCByZW1vdGUgYnJhbmNoIGV4aXN0c1xuICovXG5hc3luYyBmdW5jdGlvbiBlbnN1cmVVcHN0cmVhbUlzU2V0KGJyYW5jaE5hbWU6IHN0cmluZyk6IFByb21pc2U8dm9pZD4ge1xuICAvLyBDaGVjayBpZiB1cHN0cmVhbSBpcyBhbHJlYWR5IHNldFxuICBjb25zdCB7IGNvZGU6IHVwc3RyZWFtQ2hlY2tDb2RlIH0gPSBhd2FpdCBleGVjRmlsZU5vVGhyb3coZ2l0RXhlKCksIFtcbiAgICAncmV2LXBhcnNlJyxcbiAgICAnLS1hYmJyZXYtcmVmJyxcbiAgICBgJHticmFuY2hOYW1lfUB7dXBzdHJlYW19YCxcbiAgXSlcblxuICBpZiAodXBzdHJlYW1DaGVja0NvZGUgPT09IDApIHtcbiAgICAvLyBVcHN0cmVhbSBpcyBhbHJlYWR5IHNldFxuICAgIGxvZ0ZvckRlYnVnZ2luZyhgQnJhbmNoICcke2JyYW5jaE5hbWV9JyBhbHJlYWR5IGhhcyB1cHN0cmVhbSBzZXRgKVxuICAgIHJldHVyblxuICB9XG5cbiAgLy8gQ2hlY2sgaWYgb3JpZ2luLzxicmFuY2hOYW1lPiBleGlzdHNcbiAgY29uc3QgeyBjb2RlOiByZW1vdGVDaGVja0NvZGUgfSA9IGF3YWl0IGV4ZWNGaWxlTm9UaHJvdyhnaXRFeGUoKSwgW1xuICAgICdyZXYtcGFyc2UnLFxuICAgICctLXZlcmlmeScsXG4gICAgYG9yaWdpbi8ke2JyYW5jaE5hbWV9YCxcbiAgXSlcblxuICBpZiAocmVtb3RlQ2hlY2tDb2RlID09PSAwKSB7XG4gICAgLy8gUmVtb3RlIGJyYW5jaCBleGlzdHMsIHNldCB1cHN0cmVhbVxuICAgIGxvZ0ZvckRlYnVnZ2luZyhcbiAgICAgIGBTZXR0aW5nIHVwc3RyZWFtIGZvciAnJHticmFuY2hOYW1lfScgdG8gJ29yaWdpbi8ke2JyYW5jaE5hbWV9J2AsXG4gICAgKVxuICAgIGNvbnN0IHsgY29kZTogc2V0VXBzdHJlYW1Db2RlLCBzdGRlcnI6IHNldFVwc3RyZWFtU3RkZXJyIH0gPVxuICAgICAgYXdhaXQgZXhlY0ZpbGVOb1Rocm93KGdpdEV4ZSgpLCBbXG4gICAgICAgICdicmFuY2gnLFxuICAgICAgICAnLS1zZXQtdXBzdHJlYW0tdG8nLFxuICAgICAgICBgb3JpZ2luLyR7YnJhbmNoTmFtZX1gLFxuICAgICAgICBicmFuY2hOYW1lLFxuICAgICAgXSlcblxuICAgIGlmIChzZXRVcHN0cmVhbUNvZGUgIT09IDApIHtcbiAgICAgIGxvZ0ZvckRlYnVnZ2luZyhcbiAgICAgICAgYEZhaWxlZCB0byBzZXQgdXBzdHJlYW0gZm9yICcke2JyYW5jaE5hbWV9JzogJHtzZXRVcHN0cmVhbVN0ZGVycn1gLFxuICAgICAgKVxuICAgICAgLy8gRG9uJ3QgdGhyb3csIGp1c3QgbG9nIC0gdGhpcyBpcyBub3QgY3JpdGljYWxcbiAgICB9IGVsc2Uge1xuICAgICAgbG9nRm9yRGVidWdnaW5nKGBTdWNjZXNzZnVsbHkgc2V0IHVwc3RyZWFtIGZvciAnJHticmFuY2hOYW1lfSdgKVxuICAgIH1cbiAgfSBlbHNlIHtcbiAgICBsb2dGb3JEZWJ1Z2dpbmcoXG4gICAgICBgUmVtb3RlIGJyYW5jaCAnb3JpZ2luLyR7YnJhbmNoTmFtZX0nIGRvZXMgbm90IGV4aXN0LCBza2lwcGluZyB1cHN0cmVhbSBzZXR1cGAsXG4gICAgKVxuICB9XG59XG5cbi8qKlxuICogQ2hlY2tzIG91dCBhIHNwZWNpZmljIGJyYW5jaFxuICovXG5hc3luYyBmdW5jdGlvbiBjaGVja291dEJyYW5jaChicmFuY2hOYW1lOiBzdHJpbmcpOiBQcm9taXNlPHZvaWQ+IHtcbiAgLy8gRmlyc3QgdHJ5IHRvIGNoZWNrb3V0IHRoZSBicmFuY2ggYXMtaXMgKG1pZ2h0IGJlIGxvY2FsKVxuICBsZXQgeyBjb2RlOiBjaGVja291dENvZGUsIHN0ZGVycjogY2hlY2tvdXRTdGRlcnIgfSA9IGF3YWl0IGV4ZWNGaWxlTm9UaHJvdyhcbiAgICBnaXRFeGUoKSxcbiAgICBbJ2NoZWNrb3V0JywgYnJhbmNoTmFtZV0sXG4gIClcblxuICAvLyBJZiB0aGF0IGZhaWxzLCB0cnkgdG8gY2hlY2tvdXQgZnJvbSBvcmlnaW5cbiAgaWYgKGNoZWNrb3V0Q29kZSAhPT0gMCkge1xuICAgIGxvZ0ZvckRlYnVnZ2luZyhcbiAgICAgIGBMb2NhbCBjaGVja291dCBmYWlsZWQsIHRyeWluZyB0byBjaGVja291dCBmcm9tIG9yaWdpbjogJHtjaGVja291dFN0ZGVycn1gLFxuICAgIClcblxuICAgIC8vIFRyeSB0byBjaGVja291dCB0aGUgcmVtb3RlIGJyYW5jaCBhbmQgY3JlYXRlIGEgbG9jYWwgdHJhY2tpbmcgYnJhbmNoXG4gICAgY29uc3QgcmVzdWx0ID0gYXdhaXQgZXhlY0ZpbGVOb1Rocm93KGdpdEV4ZSgpLCBbXG4gICAgICAnY2hlY2tvdXQnLFxuICAgICAgJy1iJyxcbiAgICAgIGJyYW5jaE5hbWUsXG4gICAgICAnLS10cmFjaycsXG4gICAgICBgb3JpZ2luLyR7YnJhbmNoTmFtZX1gLFxuICAgIF0pXG5cbiAgICBjaGVja291dENvZGUgPSByZXN1bHQuY29kZVxuICAgIGNoZWNrb3V0U3RkZXJyID0gcmVzdWx0LnN0ZGVyclxuXG4gICAgLy8gSWYgdGhhdCBhbHNvIGZhaWxzLCB0cnkgd2l0aG91dCAtYiBpbiBjYXNlIHRoZSBicmFuY2ggZXhpc3RzIGJ1dCBpc24ndCBjaGVja2VkIG91dFxuICAgIGlmIChjaGVja291dENvZGUgIT09IDApIHtcbiAgICAgIGxvZ0ZvckRlYnVnZ2luZyhcbiAgICAgICAgYFJlbW90ZSBjaGVja291dCB3aXRoIC1iIGZhaWxlZCwgdHJ5aW5nIHdpdGhvdXQgLWI6ICR7Y2hlY2tvdXRTdGRlcnJ9YCxcbiAgICAgIClcbiAgICAgIGNvbnN0IGZpbmFsUmVzdWx0ID0gYXdhaXQgZXhlY0ZpbGVOb1Rocm93KGdpdEV4ZSgpLCBbXG4gICAgICAgICdjaGVja291dCcsXG4gICAgICAgICctLXRyYWNrJyxcbiAgICAgICAgYG9yaWdpbi8ke2JyYW5jaE5hbWV9YCxcbiAgICAgIF0pXG4gICAgICBjaGVja291dENvZGUgPSBmaW5hbFJlc3VsdC5jb2RlXG4gICAgICBjaGVja291dFN0ZGVyciA9IGZpbmFsUmVzdWx0LnN0ZGVyclxuICAgIH1cbiAgfVxuXG4gIGlmIChjaGVja291dENvZGUgIT09IDApIHtcbiAgICBsb2dFdmVudCgndGVuZ3VfdGVsZXBvcnRfZXJyb3JfYnJhbmNoX2NoZWNrb3V0X2ZhaWxlZCcsIHt9KVxuICAgIHRocm93IG5ldyBUZWxlcG9ydE9wZXJhdGlvbkVycm9yKFxuICAgICAgYEZhaWxlZCB0byBjaGVja291dCBicmFuY2ggJyR7YnJhbmNoTmFtZX0nOiAke2NoZWNrb3V0U3RkZXJyfWAsXG4gICAgICBjaGFsay5yZWQoYEZhaWxlZCB0byBjaGVja291dCBicmFuY2ggJyR7YnJhbmNoTmFtZX0nXFxuYCksXG4gICAgKVxuICB9XG5cbiAgLy8gQWZ0ZXIgc3VjY2Vzc2Z1bCBjaGVja291dCwgZW5zdXJlIHVwc3RyZWFtIGlzIHNldFxuICBhd2FpdCBlbnN1cmVVcHN0cmVhbUlzU2V0KGJyYW5jaE5hbWUpXG59XG5cbi8qKlxuICogR2V0cyB0aGUgY3VycmVudCBicmFuY2ggbmFtZVxuICovXG5hc3luYyBmdW5jdGlvbiBnZXRDdXJyZW50QnJhbmNoKCk6IFByb21pc2U8c3RyaW5nPiB7XG4gIGNvbnN0IHsgc3Rkb3V0OiBjdXJyZW50QnJhbmNoIH0gPSBhd2FpdCBleGVjRmlsZU5vVGhyb3coZ2l0RXhlKCksIFtcbiAgICAnYnJhbmNoJyxcbiAgICAnLS1zaG93LWN1cnJlbnQnLFxuICBdKVxuICByZXR1cm4gY3VycmVudEJyYW5jaC50cmltKClcbn1cblxuLyoqXG4gKiBQcm9jZXNzZXMgbWVzc2FnZXMgZm9yIHRlbGVwb3J0IHJlc3VtZSwgcmVtb3ZpbmcgaW5jb21wbGV0ZSB0b29sX3VzZSBibG9ja3NcbiAqIGFuZCBhZGRpbmcgdGVsZXBvcnQgbm90aWNlIG1lc3NhZ2VzXG4gKiBAcGFyYW0gbWVzc2FnZXMgVGhlIGNvbnZlcnNhdGlvbiBtZXNzYWdlc1xuICogQHBhcmFtIGVycm9yIE9wdGlvbmFsIGVycm9yIGZyb20gYnJhbmNoIGNoZWNrb3V0XG4gKiBAcmV0dXJucyBQcm9jZXNzZWQgbWVzc2FnZXMgcmVhZHkgZm9yIHJlc3VtZVxuICovXG5leHBvcnQgZnVuY3Rpb24gcHJvY2Vzc01lc3NhZ2VzRm9yVGVsZXBvcnRSZXN1bWUoXG4gIG1lc3NhZ2VzOiBNZXNzYWdlW10sXG4gIGVycm9yOiBFcnJvciB8IG51bGwsXG4pOiBNZXNzYWdlW10ge1xuICAvLyBTaGFyZWQgbG9naWMgd2l0aCByZXN1bWUgZm9yIGhhbmRsaW5nIGludGVycnVwZWQgc2Vzc2lvbiB0cmFuc2NyaXB0c1xuICBjb25zdCBkZXNlcmlhbGl6ZWRNZXNzYWdlcyA9IGRlc2VyaWFsaXplTWVzc2FnZXMobWVzc2FnZXMpXG5cbiAgLy8gQWRkIHVzZXIgbWVzc2FnZSBhYm91dCB0ZWxlcG9ydCByZXN1bWUgKHZpc2libGUgdG8gbW9kZWwpXG4gIGNvbnN0IG1lc3NhZ2VzV2l0aFRlbGVwb3J0Tm90aWNlID0gW1xuICAgIC4uLmRlc2VyaWFsaXplZE1lc3NhZ2VzLFxuICAgIGNyZWF0ZVRlbGVwb3J0UmVzdW1lVXNlck1lc3NhZ2UoKSxcbiAgICBjcmVhdGVUZWxlcG9ydFJlc3VtZVN5c3RlbU1lc3NhZ2UoZXJyb3IpLFxuICBdXG5cbiAgcmV0dXJuIG1lc3NhZ2VzV2l0aFRlbGVwb3J0Tm90aWNlXG59XG5cbi8qKlxuICogQ2hlY2tzIG91dCB0aGUgc3BlY2lmaWVkIGJyYW5jaCBmb3IgYSB0ZWxlcG9ydGVkIHNlc3Npb25cbiAqIEBwYXJhbSBicmFuY2ggT3B0aW9uYWwgYnJhbmNoIHRvIGNoZWNrb3V0XG4gKiBAcmV0dXJucyBUaGUgY3VycmVudCBicmFuY2ggbmFtZSBhbmQgYW55IGVycm9yIHRoYXQgb2NjdXJyZWRcbiAqL1xuZXhwb3J0IGFzeW5jIGZ1bmN0aW9uIGNoZWNrT3V0VGVsZXBvcnRlZFNlc3Npb25CcmFuY2goXG4gIGJyYW5jaD86IHN0cmluZyxcbik6IFByb21pc2U8eyBicmFuY2hOYW1lOiBzdHJpbmc7IGJyYW5jaEVycm9yOiBFcnJvciB8IG51bGwgfT4ge1xuICB0cnkge1xuICAgIGNvbnN0IGN1cnJlbnRCcmFuY2ggPSBhd2FpdCBnZXRDdXJyZW50QnJhbmNoKClcbiAgICBsb2dGb3JEZWJ1Z2dpbmcoYEN1cnJlbnQgYnJhbmNoIGJlZm9yZSB0ZWxlcG9ydDogJyR7Y3VycmVudEJyYW5jaH0nYClcblxuICAgIGlmIChicmFuY2gpIHtcbiAgICAgIGxvZ0ZvckRlYnVnZ2luZyhgU3dpdGNoaW5nIHRvIGJyYW5jaCAnJHticmFuY2h9Jy4uLmApXG4gICAgICBhd2FpdCBmZXRjaEZyb21PcmlnaW4oYnJhbmNoKVxuICAgICAgYXdhaXQgY2hlY2tvdXRCcmFuY2goYnJhbmNoKVxuICAgICAgY29uc3QgbmV3QnJhbmNoID0gYXdhaXQgZ2V0Q3VycmVudEJyYW5jaCgpXG4gICAgICBsb2dGb3JEZWJ1Z2dpbmcoYEJyYW5jaCBhZnRlciBjaGVja291dDogJyR7bmV3QnJhbmNofSdgKVxuICAgIH0gZWxzZSB7XG4gICAgICBsb2dGb3JEZWJ1Z2dpbmcoJ05vIGJyYW5jaCBzcGVjaWZpZWQsIHN0YXlpbmcgb24gY3VycmVudCBicmFuY2gnKVxuICAgIH1cblxuICAgIGNvbnN0IGJyYW5jaE5hbWUgPSBhd2FpdCBnZXRDdXJyZW50QnJhbmNoKClcbiAgICByZXR1cm4geyBicmFuY2hOYW1lLCBicmFuY2hFcnJvcjogbnVsbCB9XG4gIH0gY2F0Y2ggKGVycm9yKSB7XG4gICAgY29uc3QgYnJhbmNoTmFtZSA9IGF3YWl0IGdldEN1cnJlbnRCcmFuY2goKVxuICAgIGNvbnN0IGJyYW5jaEVycm9yID0gdG9FcnJvcihlcnJvcilcbiAgICByZXR1cm4geyBicmFuY2hOYW1lLCBicmFuY2hFcnJvciB9XG4gIH1cbn1cblxuLyoqXG4gKiBSZXN1bHQgb2YgcmVwb3NpdG9yeSB2YWxpZGF0aW9uIGZvciB0ZWxlcG9ydFxuICovXG5leHBvcnQgdHlwZSBSZXBvVmFsaWRhdGlvblJlc3VsdCA9IHtcbiAgc3RhdHVzOiAnbWF0Y2gnIHwgJ21pc21hdGNoJyB8ICdub3RfaW5fcmVwbycgfCAnbm9fcmVwb19yZXF1aXJlZCcgfCAnZXJyb3InXG4gIHNlc3Npb25SZXBvPzogc3RyaW5nXG4gIGN1cnJlbnRSZXBvPzogc3RyaW5nIHwgbnVsbFxuICAvKiogSG9zdCBvZiB0aGUgc2Vzc2lvbiByZXBvIChlLmcuIFwiZ2l0aHViLmNvbVwiIG9yIFwiZ2hlLmNvcnAuY29tXCIpIOKAlCBmb3IgZGlzcGxheSBvbmx5ICovXG4gIHNlc3Npb25Ib3N0Pzogc3RyaW5nXG4gIC8qKiBIb3N0IG9mIHRoZSBjdXJyZW50IHJlcG8gKGUuZy4gXCJnaXRodWIuY29tXCIgb3IgXCJnaGUuY29ycC5jb21cIikg4oCUIGZvciBkaXNwbGF5IG9ubHkgKi9cbiAgY3VycmVudEhvc3Q/OiBzdHJpbmdcbiAgZXJyb3JNZXNzYWdlPzogc3RyaW5nXG59XG5cbi8qKlxuICogVmFsaWRhdGVzIHRoYXQgdGhlIGN1cnJlbnQgcmVwb3NpdG9yeSBtYXRjaGVzIHRoZSBzZXNzaW9uJ3MgcmVwb3NpdG9yeS5cbiAqIFJldHVybnMgYSByZXN1bHQgb2JqZWN0IGluc3RlYWQgb2YgdGhyb3dpbmcsIGFsbG93aW5nIHRoZSBjYWxsZXIgdG8gaGFuZGxlIG1pc21hdGNoZXMuXG4gKlxuICogQHBhcmFtIHNlc3Npb25EYXRhIFRoZSBzZXNzaW9uIHJlc291cmNlIHRvIHZhbGlkYXRlIGFnYWluc3RcbiAqIEByZXR1cm5zIFZhbGlkYXRpb24gcmVzdWx0IHdpdGggc3RhdHVzIGFuZCByZXBvIGluZm9ybWF0aW9uXG4gKi9cbmV4cG9ydCBhc3luYyBmdW5jdGlvbiB2YWxpZGF0ZVNlc3Npb25SZXBvc2l0b3J5KFxuICBzZXNzaW9uRGF0YTogU2Vzc2lvblJlc291cmNlLFxuKTogUHJvbWlzZTxSZXBvVmFsaWRhdGlvblJlc3VsdD4ge1xuICBjb25zdCBjdXJyZW50UGFyc2VkID0gYXdhaXQgZGV0ZWN0Q3VycmVudFJlcG9zaXRvcnlXaXRoSG9zdCgpXG4gIGNvbnN0IGN1cnJlbnRSZXBvID0gY3VycmVudFBhcnNlZFxuICAgID8gYCR7Y3VycmVudFBhcnNlZC5vd25lcn0vJHtjdXJyZW50UGFyc2VkLm5hbWV9YFxuICAgIDogbnVsbFxuXG4gIGNvbnN0IGdpdFNvdXJjZSA9IHNlc3Npb25EYXRhLnNlc3Npb25fY29udGV4dC5zb3VyY2VzLmZpbmQoXG4gICAgKHNvdXJjZSk6IHNvdXJjZSBpcyBHaXRTb3VyY2UgPT4gc291cmNlLnR5cGUgPT09ICdnaXRfcmVwb3NpdG9yeScsXG4gIClcblxuICBpZiAoIWdpdFNvdXJjZT8udXJsKSB7XG4gICAgLy8gU2Vzc2lvbiBoYXMgbm8gcmVwbyByZXF1aXJlbWVudFxuICAgIGxvZ0ZvckRlYnVnZ2luZyhcbiAgICAgIGN1cnJlbnRSZXBvXG4gICAgICAgID8gJ1Nlc3Npb24gaGFzIG5vIGFzc29jaWF0ZWQgcmVwb3NpdG9yeSwgcHJvY2VlZGluZyB3aXRob3V0IHZhbGlkYXRpb24nXG4gICAgICAgIDogJ1Nlc3Npb24gaGFzIG5vIHJlcG8gcmVxdWlyZW1lbnQgYW5kIG5vdCBpbiBnaXQgZGlyZWN0b3J5LCBwcm9jZWVkaW5nJyxcbiAgICApXG4gICAgcmV0dXJuIHsgc3RhdHVzOiAnbm9fcmVwb19yZXF1aXJlZCcgfVxuICB9XG5cbiAgY29uc3Qgc2Vzc2lvblBhcnNlZCA9IHBhcnNlR2l0UmVtb3RlKGdpdFNvdXJjZS51cmwpXG4gIGNvbnN0IHNlc3Npb25SZXBvID0gc2Vzc2lvblBhcnNlZFxuICAgID8gYCR7c2Vzc2lvblBhcnNlZC5vd25lcn0vJHtzZXNzaW9uUGFyc2VkLm5hbWV9YFxuICAgIDogcGFyc2VHaXRIdWJSZXBvc2l0b3J5KGdpdFNvdXJjZS51cmwpXG4gIGlmICghc2Vzc2lvblJlcG8pIHtcbiAgICByZXR1cm4geyBzdGF0dXM6ICdub19yZXBvX3JlcXVpcmVkJyB9XG4gIH1cblxuICBsb2dGb3JEZWJ1Z2dpbmcoXG4gICAgYFNlc3Npb24gaXMgZm9yIHJlcG9zaXRvcnk6ICR7c2Vzc2lvblJlcG99LCBjdXJyZW50IHJlcG86ICR7Y3VycmVudFJlcG8gPz8gJ25vbmUnfWAsXG4gIClcblxuICBpZiAoIWN1cnJlbnRSZXBvKSB7XG4gICAgLy8gTm90IGluIGEgZ2l0IHJlcG8sIGJ1dCBzZXNzaW9uIHJlcXVpcmVzIG9uZVxuICAgIHJldHVybiB7XG4gICAgICBzdGF0dXM6ICdub3RfaW5fcmVwbycsXG4gICAgICBzZXNzaW9uUmVwbyxcbiAgICAgIHNlc3Npb25Ib3N0OiBzZXNzaW9uUGFyc2VkPy5ob3N0LFxuICAgICAgY3VycmVudFJlcG86IG51bGwsXG4gICAgfVxuICB9XG5cbiAgLy8gQ29tcGFyZSBib3RoIG93bmVyL3JlcG8gYW5kIGhvc3QgdG8gYXZvaWQgY3Jvc3MtaW5zdGFuY2UgbWlzbWF0Y2hlcy5cbiAgLy8gU3RyaXAgcG9ydHMgYmVmb3JlIGNvbXBhcmluZyBob3N0cyDigJQgU1NIIHJlbW90ZXMgb21pdCB0aGUgcG9ydCB3aGlsZVxuICAvLyBIVFRQUyByZW1vdGVzIG1heSBpbmNsdWRlIGEgbm9uLXN0YW5kYXJkIHBvcnQgKGUuZy4gZ2hlLmNvcnAuY29tOjg0NDMpLFxuICAvLyB3aGljaCB3b3VsZCBjYXVzZSBhIGZhbHNlIG1pc21hdGNoLlxuICBjb25zdCBzdHJpcFBvcnQgPSAoaG9zdDogc3RyaW5nKTogc3RyaW5nID0+IGhvc3QucmVwbGFjZSgvOlxcZCskLywgJycpXG4gIGNvbnN0IHJlcG9NYXRjaCA9IGN1cnJlbnRSZXBvLnRvTG93ZXJDYXNlKCkgPT09IHNlc3Npb25SZXBvLnRvTG93ZXJDYXNlKClcbiAgY29uc3QgaG9zdE1hdGNoID1cbiAgICAhY3VycmVudFBhcnNlZCB8fFxuICAgICFzZXNzaW9uUGFyc2VkIHx8XG4gICAgc3RyaXBQb3J0KGN1cnJlbnRQYXJzZWQuaG9zdC50b0xvd2VyQ2FzZSgpKSA9PT1cbiAgICAgIHN0cmlwUG9ydChzZXNzaW9uUGFyc2VkLmhvc3QudG9Mb3dlckNhc2UoKSlcblxuICBpZiAocmVwb01hdGNoICYmIGhvc3RNYXRjaCkge1xuICAgIHJldHVybiB7XG4gICAgICBzdGF0dXM6ICdtYXRjaCcsXG4gICAgICBzZXNzaW9uUmVwbyxcbiAgICAgIGN1cnJlbnRSZXBvLFxuICAgIH1cbiAgfVxuXG4gIC8vIFJlcG8gbWlzbWF0Y2gg4oCUIGtlZXAgc2Vzc2lvblJlcG8vY3VycmVudFJlcG8gYXMgcGxhaW4gXCJvd25lci9yZXBvXCIgc29cbiAgLy8gZG93bnN0cmVhbSBjb25zdW1lcnMgKGUuZy4gZ2V0S25vd25QYXRoc0ZvclJlcG8pIGNhbiB1c2UgdGhlbSBhcyBsb29rdXAga2V5cy5cbiAgLy8gSW5jbHVkZSBob3N0IGluZm9ybWF0aW9uIGluIHNlcGFyYXRlIGZpZWxkcyBmb3IgZGlzcGxheSBwdXJwb3Nlcy5cbiAgcmV0dXJuIHtcbiAgICBzdGF0dXM6ICdtaXNtYXRjaCcsXG4gICAgc2Vzc2lvblJlcG8sXG4gICAgY3VycmVudFJlcG8sXG4gICAgc2Vzc2lvbkhvc3Q6IHNlc3Npb25QYXJzZWQ/Lmhvc3QsXG4gICAgY3VycmVudEhvc3Q6IGN1cnJlbnRQYXJzZWQ/Lmhvc3QsXG4gIH1cbn1cblxuLyoqXG4gKiBIYW5kbGVzIHRlbGVwb3J0aW5nIGZyb20gYSBjb2RlIHNlc3Npb24gSUQuXG4gKiBGZXRjaGVzIHNlc3Npb24gbG9ncyBhbmQgdmFsaWRhdGVzIHJlcG8uXG4gKiBAcGFyYW0gc2Vzc2lvbklkIFRoZSBzZXNzaW9uIElEIHRvIHJlc3VtZVxuICogQHBhcmFtIG9uUHJvZ3Jlc3MgT3B0aW9uYWwgY2FsbGJhY2sgZm9yIHByb2dyZXNzIHVwZGF0ZXNcbiAqIEByZXR1cm5zIFRoZSByYXcgc2Vzc2lvbiBsb2cgYW5kIGJyYW5jaCBuYW1lXG4gKi9cbmV4cG9ydCBhc3luYyBmdW5jdGlvbiB0ZWxlcG9ydFJlc3VtZUNvZGVTZXNzaW9uKFxuICBzZXNzaW9uSWQ6IHN0cmluZyxcbiAgb25Qcm9ncmVzcz86IFRlbGVwb3J0UHJvZ3Jlc3NDYWxsYmFjayxcbik6IFByb21pc2U8VGVsZXBvcnRSZW1vdGVSZXNwb25zZT4ge1xuICBpZiAoIWlzUG9saWN5QWxsb3dlZCgnYWxsb3dfcmVtb3RlX3Nlc3Npb25zJykpIHtcbiAgICB0aHJvdyBuZXcgRXJyb3IoXG4gICAgICBcIlJlbW90ZSBzZXNzaW9ucyBhcmUgZGlzYWJsZWQgYnkgeW91ciBvcmdhbml6YXRpb24ncyBwb2xpY3kuXCIsXG4gICAgKVxuICB9XG5cbiAgbG9nRm9yRGVidWdnaW5nKGBSZXN1bWluZyBjb2RlIHNlc3Npb24gSUQ6ICR7c2Vzc2lvbklkfWApXG5cbiAgdHJ5IHtcbiAgICBjb25zdCBhY2Nlc3NUb2tlbiA9IGdldENsYXVkZUFJT0F1dGhUb2tlbnMoKT8uYWNjZXNzVG9rZW5cbiAgICBpZiAoIWFjY2Vzc1Rva2VuKSB7XG4gICAgICBsb2dFdmVudCgndGVuZ3VfdGVsZXBvcnRfcmVzdW1lX2Vycm9yJywge1xuICAgICAgICBlcnJvcl90eXBlOlxuICAgICAgICAgICdub19hY2Nlc3NfdG9rZW4nIGFzIEFuYWx5dGljc01ldGFkYXRhX0lfVkVSSUZJRURfVEhJU19JU19OT1RfQ09ERV9PUl9GSUxFUEFUSFMsXG4gICAgICB9KVxuICAgICAgdGhyb3cgbmV3IEVycm9yKFxuICAgICAgICAnQ2xhdWRlIENvZGUgd2ViIHNlc3Npb25zIHJlcXVpcmUgYXV0aGVudGljYXRpb24gd2l0aCBhIENsYXVkZS5haSBhY2NvdW50LiBBUEkga2V5IGF1dGhlbnRpY2F0aW9uIGlzIG5vdCBzdWZmaWNpZW50LiBQbGVhc2UgcnVuIC9sb2dpbiB0byBhdXRoZW50aWNhdGUsIG9yIGNoZWNrIHlvdXIgYXV0aGVudGljYXRpb24gc3RhdHVzIHdpdGggL3N0YXR1cy4nLFxuICAgICAgKVxuICAgIH1cblxuICAgIC8vIEdldCBvcmdhbml6YXRpb24gVVVJRFxuICAgIGNvbnN0IG9yZ1VVSUQgPSBhd2FpdCBnZXRPcmdhbml6YXRpb25VVUlEKClcbiAgICBpZiAoIW9yZ1VVSUQpIHtcbiAgICAgIGxvZ0V2ZW50KCd0ZW5ndV90ZWxlcG9ydF9yZXN1bWVfZXJyb3InLCB7XG4gICAgICAgIGVycm9yX3R5cGU6XG4gICAgICAgICAgJ25vX29yZ191dWlkJyBhcyBBbmFseXRpY3NNZXRhZGF0YV9JX1ZFUklGSUVEX1RISVNfSVNfTk9UX0NPREVfT1JfRklMRVBBVEhTLFxuICAgICAgfSlcbiAgICAgIHRocm93IG5ldyBFcnJvcihcbiAgICAgICAgJ1VuYWJsZSB0byBnZXQgb3JnYW5pemF0aW9uIFVVSUQgZm9yIGNvbnN0cnVjdGluZyBzZXNzaW9uIFVSTCcsXG4gICAgICApXG4gICAgfVxuXG4gICAgLy8gRmV0Y2ggYW5kIHZhbGlkYXRlIHJlcG9zaXRvcnkgbWF0Y2hlcyBiZWZvcmUgcmVzdW1pbmdcbiAgICBvblByb2dyZXNzPy4oJ3ZhbGlkYXRpbmcnKVxuICAgIGNvbnN0IHNlc3Npb25EYXRhID0gYXdhaXQgZmV0Y2hTZXNzaW9uKHNlc3Npb25JZClcbiAgICBjb25zdCByZXBvVmFsaWRhdGlvbiA9IGF3YWl0IHZhbGlkYXRlU2Vzc2lvblJlcG9zaXRvcnkoc2Vzc2lvbkRhdGEpXG5cbiAgICBzd2l0Y2ggKHJlcG9WYWxpZGF0aW9uLnN0YXR1cykge1xuICAgICAgY2FzZSAnbWF0Y2gnOlxuICAgICAgY2FzZSAnbm9fcmVwb19yZXF1aXJlZCc6XG4gICAgICAgIC8vIFByb2NlZWQgd2l0aCB0ZWxlcG9ydFxuICAgICAgICBicmVha1xuICAgICAgY2FzZSAnbm90X2luX3JlcG8nOiB7XG4gICAgICAgIGxvZ0V2ZW50KCd0ZW5ndV90ZWxlcG9ydF9lcnJvcl9yZXBvX25vdF9pbl9naXRfZGlyX3Nlc3Npb25zX2FwaScsIHtcbiAgICAgICAgICBzZXNzaW9uSWQ6XG4gICAgICAgICAgICBzZXNzaW9uSWQgYXMgQW5hbHl0aWNzTWV0YWRhdGFfSV9WRVJJRklFRF9USElTX0lTX05PVF9DT0RFX09SX0ZJTEVQQVRIUyxcbiAgICAgICAgfSlcbiAgICAgICAgLy8gSW5jbHVkZSBob3N0IGZvciBHSEUgdXNlcnMgc28gdGhleSBrbm93IHdoaWNoIGluc3RhbmNlIHRoZSByZXBvIGlzIG9uXG4gICAgICAgIGNvbnN0IG5vdEluUmVwb0Rpc3BsYXkgPVxuICAgICAgICAgIHJlcG9WYWxpZGF0aW9uLnNlc3Npb25Ib3N0ICYmXG4gICAgICAgICAgcmVwb1ZhbGlkYXRpb24uc2Vzc2lvbkhvc3QudG9Mb3dlckNhc2UoKSAhPT0gJ2dpdGh1Yi5jb20nXG4gICAgICAgICAgICA/IGAke3JlcG9WYWxpZGF0aW9uLnNlc3Npb25Ib3N0fS8ke3JlcG9WYWxpZGF0aW9uLnNlc3Npb25SZXBvfWBcbiAgICAgICAgICAgIDogcmVwb1ZhbGlkYXRpb24uc2Vzc2lvblJlcG9cbiAgICAgICAgdGhyb3cgbmV3IFRlbGVwb3J0T3BlcmF0aW9uRXJyb3IoXG4gICAgICAgICAgYFlvdSBtdXN0IHJ1biAke0xPT01fQ0xJX0NPTU1BTkR9IC0tdGVsZXBvcnQgJHtzZXNzaW9uSWR9IGZyb20gYSBjaGVja291dCBvZiAke25vdEluUmVwb0Rpc3BsYXl9LmAsXG4gICAgICAgICAgY2hhbGsucmVkKFxuICAgICAgICAgICAgYFlvdSBtdXN0IHJ1biAke0xPT01fQ0xJX0NPTU1BTkR9IC0tdGVsZXBvcnQgJHtzZXNzaW9uSWR9IGZyb20gYSBjaGVja291dCBvZiAke2NoYWxrLmJvbGQobm90SW5SZXBvRGlzcGxheSl9LlxcbmAsXG4gICAgICAgICAgKSxcbiAgICAgICAgKVxuICAgICAgfVxuICAgICAgY2FzZSAnbWlzbWF0Y2gnOiB7XG4gICAgICAgIGxvZ0V2ZW50KCd0ZW5ndV90ZWxlcG9ydF9lcnJvcl9yZXBvX21pc21hdGNoX3Nlc3Npb25zX2FwaScsIHtcbiAgICAgICAgICBzZXNzaW9uSWQ6XG4gICAgICAgICAgICBzZXNzaW9uSWQgYXMgQW5hbHl0aWNzTWV0YWRhdGFfSV9WRVJJRklFRF9USElTX0lTX05PVF9DT0RFX09SX0ZJTEVQQVRIUyxcbiAgICAgICAgfSlcbiAgICAgICAgLy8gT25seSBpbmNsdWRlIGhvc3QgcHJlZml4IHdoZW4gaG9zdHMgYWN0dWFsbHkgZGlmZmVyIHRvIGRpc2FtYmlndWF0ZVxuICAgICAgICAvLyBjcm9zcy1pbnN0YW5jZSBtaXNtYXRjaGVzOyBmb3Igc2FtZS1ob3N0IG1pc21hdGNoZXMgdGhlIGhvc3QgaXMgbm9pc2UuXG4gICAgICAgIGNvbnN0IGhvc3RzRGlmZmVyID1cbiAgICAgICAgICByZXBvVmFsaWRhdGlvbi5zZXNzaW9uSG9zdCAmJlxuICAgICAgICAgIHJlcG9WYWxpZGF0aW9uLmN1cnJlbnRIb3N0ICYmXG4gICAgICAgICAgcmVwb1ZhbGlkYXRpb24uc2Vzc2lvbkhvc3QucmVwbGFjZSgvOlxcZCskLywgJycpLnRvTG93ZXJDYXNlKCkgIT09XG4gICAgICAgICAgICByZXBvVmFsaWRhdGlvbi5jdXJyZW50SG9zdC5yZXBsYWNlKC86XFxkKyQvLCAnJykudG9Mb3dlckNhc2UoKVxuICAgICAgICBjb25zdCBzZXNzaW9uRGlzcGxheSA9IGhvc3RzRGlmZmVyXG4gICAgICAgICAgPyBgJHtyZXBvVmFsaWRhdGlvbi5zZXNzaW9uSG9zdH0vJHtyZXBvVmFsaWRhdGlvbi5zZXNzaW9uUmVwb31gXG4gICAgICAgICAgOiByZXBvVmFsaWRhdGlvbi5zZXNzaW9uUmVwb1xuICAgICAgICBjb25zdCBjdXJyZW50RGlzcGxheSA9IGhvc3RzRGlmZmVyXG4gICAgICAgICAgPyBgJHtyZXBvVmFsaWRhdGlvbi5jdXJyZW50SG9zdH0vJHtyZXBvVmFsaWRhdGlvbi5jdXJyZW50UmVwb31gXG4gICAgICAgICAgOiByZXBvVmFsaWRhdGlvbi5jdXJyZW50UmVwb1xuICAgICAgICB0aHJvdyBuZXcgVGVsZXBvcnRPcGVyYXRpb25FcnJvcihcbiAgICAgICAgICBgWW91IG11c3QgcnVuICR7TE9PTV9DTElfQ09NTUFORH0gLS10ZWxlcG9ydCAke3Nlc3Npb25JZH0gZnJvbSBhIGNoZWNrb3V0IG9mICR7c2Vzc2lvbkRpc3BsYXl9LlxcblRoaXMgcmVwbyBpcyAke2N1cnJlbnREaXNwbGF5fS5gLFxuICAgICAgICAgIGNoYWxrLnJlZChcbiAgICAgICAgICAgIGBZb3UgbXVzdCBydW4gJHtMT09NX0NMSV9DT01NQU5EfSAtLXRlbGVwb3J0ICR7c2Vzc2lvbklkfSBmcm9tIGEgY2hlY2tvdXQgb2YgJHtjaGFsay5ib2xkKHNlc3Npb25EaXNwbGF5KX0uXFxuVGhpcyByZXBvIGlzICR7Y2hhbGsuYm9sZChjdXJyZW50RGlzcGxheSl9LlxcbmAsXG4gICAgICAgICAgKSxcbiAgICAgICAgKVxuICAgICAgfVxuICAgICAgY2FzZSAnZXJyb3InOlxuICAgICAgICB0aHJvdyBuZXcgVGVsZXBvcnRPcGVyYXRpb25FcnJvcihcbiAgICAgICAgICByZXBvVmFsaWRhdGlvbi5lcnJvck1lc3NhZ2UgfHxcbiAgICAgICAgICAgICdGYWlsZWQgdG8gdmFsaWRhdGUgc2Vzc2lvbiByZXBvc2l0b3J5JyxcbiAgICAgICAgICBjaGFsay5yZWQoXG4gICAgICAgICAgICBgRXJyb3I6ICR7cmVwb1ZhbGlkYXRpb24uZXJyb3JNZXNzYWdlIHx8ICdGYWlsZWQgdG8gdmFsaWRhdGUgc2Vzc2lvbiByZXBvc2l0b3J5J31cXG5gLFxuICAgICAgICAgICksXG4gICAgICAgIClcbiAgICAgIGRlZmF1bHQ6IHtcbiAgICAgICAgY29uc3QgX2V4aGF1c3RpdmU6IG5ldmVyID0gcmVwb1ZhbGlkYXRpb24uc3RhdHVzXG4gICAgICAgIHRocm93IG5ldyBFcnJvcihgVW5oYW5kbGVkIHJlcG8gdmFsaWRhdGlvbiBzdGF0dXM6ICR7X2V4aGF1c3RpdmV9YClcbiAgICAgIH1cbiAgICB9XG5cbiAgICByZXR1cm4gYXdhaXQgdGVsZXBvcnRGcm9tU2Vzc2lvbnNBUEkoXG4gICAgICBzZXNzaW9uSWQsXG4gICAgICBvcmdVVUlELFxuICAgICAgYWNjZXNzVG9rZW4sXG4gICAgICBvblByb2dyZXNzLFxuICAgICAgc2Vzc2lvbkRhdGEsXG4gICAgKVxuICB9IGNhdGNoIChlcnJvcikge1xuICAgIGlmIChlcnJvciBpbnN0YW5jZW9mIFRlbGVwb3J0T3BlcmF0aW9uRXJyb3IpIHtcbiAgICAgIHRocm93IGVycm9yXG4gICAgfVxuXG4gICAgY29uc3QgZXJyID0gdG9FcnJvcihlcnJvcilcbiAgICBsb2dFcnJvcihlcnIpXG4gICAgbG9nRXZlbnQoJ3Rlbmd1X3RlbGVwb3J0X3Jlc3VtZV9lcnJvcicsIHtcbiAgICAgIGVycm9yX3R5cGU6XG4gICAgICAgICdyZXN1bWVfc2Vzc2lvbl9pZF9jYXRjaCcgYXMgQW5hbHl0aWNzTWV0YWRhdGFfSV9WRVJJRklFRF9USElTX0lTX05PVF9DT0RFX09SX0ZJTEVQQVRIUyxcbiAgICB9KVxuXG4gICAgdGhyb3cgbmV3IFRlbGVwb3J0T3BlcmF0aW9uRXJyb3IoXG4gICAgICBlcnIubWVzc2FnZSxcbiAgICAgIGNoYWxrLnJlZChgRXJyb3I6ICR7ZXJyLm1lc3NhZ2V9XFxuYCksXG4gICAgKVxuICB9XG59XG5cbi8qKlxuICogSGVscGVyIGZ1bmN0aW9uIHRvIGhhbmRsZSB0ZWxlcG9ydCBwcmVyZXF1aXNpdGVzIChhdXRoZW50aWNhdGlvbiBhbmQgZ2l0IHN0YXRlKVxuICogU2hvd3MgVGVsZXBvcnRFcnJvciBkaWFsb2cgcmVuZGVyZWQgaW50byB0aGUgZXhpc3Rpbmcgcm9vdCBpZiBuZWVkZWRcbiAqL1xuYXN5bmMgZnVuY3Rpb24gaGFuZGxlVGVsZXBvcnRQcmVyZXF1aXNpdGVzKFxuICByb290OiBSb290LFxuICBlcnJvcnNUb0lnbm9yZT86IFNldDxUZWxlcG9ydExvY2FsRXJyb3JUeXBlPixcbik6IFByb21pc2U8dm9pZD4ge1xuICBjb25zdCBlcnJvcnMgPSBhd2FpdCBnZXRUZWxlcG9ydEVycm9ycygpXG4gIGlmIChlcnJvcnMuc2l6ZSA+IDApIHtcbiAgICAvLyBMb2cgdGVsZXBvcnQgZXJyb3JzIGRldGVjdGVkXG4gICAgbG9nRXZlbnQoJ3Rlbmd1X3RlbGVwb3J0X2Vycm9yc19kZXRlY3RlZCcsIHtcbiAgICAgIGVycm9yX3R5cGVzOiBBcnJheS5mcm9tKGVycm9ycykuam9pbihcbiAgICAgICAgJywnLFxuICAgICAgKSBhcyBBbmFseXRpY3NNZXRhZGF0YV9JX1ZFUklGSUVEX1RISVNfSVNfTk9UX0NPREVfT1JfRklMRVBBVEhTLFxuICAgICAgZXJyb3JzX2lnbm9yZWQ6IEFycmF5LmZyb20oZXJyb3JzVG9JZ25vcmUgfHwgW10pLmpvaW4oXG4gICAgICAgICcsJyxcbiAgICAgICkgYXMgQW5hbHl0aWNzTWV0YWRhdGFfSV9WRVJJRklFRF9USElTX0lTX05PVF9DT0RFX09SX0ZJTEVQQVRIUyxcbiAgICB9KVxuXG4gICAgLy8gU2hvdyBUZWxlcG9ydEVycm9yIGRpYWxvZyBmb3IgdXNlciBpbnRlcmFjdGlvblxuICAgIGF3YWl0IG5ldyBQcm9taXNlPHZvaWQ+KHJlc29sdmUgPT4ge1xuICAgICAgcm9vdC5yZW5kZXIoXG4gICAgICAgIDxBcHBTdGF0ZVByb3ZpZGVyPlxuICAgICAgICAgIDxLZXliaW5kaW5nU2V0dXA+XG4gICAgICAgICAgICA8VGVsZXBvcnRFcnJvclxuICAgICAgICAgICAgICBlcnJvcnNUb0lnbm9yZT17ZXJyb3JzVG9JZ25vcmV9XG4gICAgICAgICAgICAgIG9uQ29tcGxldGU9eygpID0+IHtcbiAgICAgICAgICAgICAgICAvLyBMb2cgd2hlbiBlcnJvcnMgYXJlIHJlc29sdmVkXG4gICAgICAgICAgICAgICAgbG9nRXZlbnQoJ3Rlbmd1X3RlbGVwb3J0X2Vycm9yc19yZXNvbHZlZCcsIHtcbiAgICAgICAgICAgICAgICAgIGVycm9yX3R5cGVzOiBBcnJheS5mcm9tKGVycm9ycykuam9pbihcbiAgICAgICAgICAgICAgICAgICAgJywnLFxuICAgICAgICAgICAgICAgICAgKSBhcyBBbmFseXRpY3NNZXRhZGF0YV9JX1ZFUklGSUVEX1RISVNfSVNfTk9UX0NPREVfT1JfRklMRVBBVEhTLFxuICAgICAgICAgICAgICAgIH0pXG4gICAgICAgICAgICAgICAgdm9pZCByZXNvbHZlKClcbiAgICAgICAgICAgICAgfX1cbiAgICAgICAgICAgIC8+XG4gICAgICAgICAgPC9LZXliaW5kaW5nU2V0dXA+XG4gICAgICAgIDwvQXBwU3RhdGVQcm92aWRlcj4sXG4gICAgICApXG4gICAgfSlcbiAgfVxufVxuXG4vKipcbiAqIENyZWF0ZXMgYSByZW1vdGUgQ2xhdWRlLmFpIHNlc3Npb24gd2l0aCBlcnJvciBoYW5kbGluZyBhbmQgVUkgZmVlZGJhY2suXG4gKiBTaG93cyBwcmVyZXF1aXNpdGUgZXJyb3IgZGlhbG9nIGluIHRoZSBleGlzdGluZyByb290IGlmIG5lZWRlZC5cbiAqIEBwYXJhbSByb290IFRoZSBleGlzdGluZyBJbmsgcm9vdCB0byByZW5kZXIgZGlhbG9ncyBpbnRvXG4gKiBAcGFyYW0gZGVzY3JpcHRpb24gVGhlIGRlc2NyaXB0aW9uL3Byb21wdCBmb3IgdGhlIG5ldyBzZXNzaW9uIChudWxsIGZvciBubyBpbml0aWFsIHByb21wdClcbiAqIEBwYXJhbSBzaWduYWwgQWJvcnRTaWduYWwgZm9yIGNhbmNlbGxhdGlvblxuICogQHBhcmFtIGJyYW5jaE5hbWUgT3B0aW9uYWwgYnJhbmNoIG5hbWUgZm9yIHRoZSByZW1vdGUgc2Vzc2lvbiB0byB1c2VcbiAqIEByZXR1cm5zIFByb21pc2U8VGVsZXBvcnRUb1JlbW90ZVJlc3BvbnNlIHwgbnVsbD4gVGhlIGNyZWF0ZWQgc2Vzc2lvbiBvciBudWxsIGlmIGNyZWF0aW9uIGZhaWxzXG4gKi9cbmV4cG9ydCBhc3luYyBmdW5jdGlvbiB0ZWxlcG9ydFRvUmVtb3RlV2l0aEVycm9ySGFuZGxpbmcoXG4gIHJvb3Q6IFJvb3QsXG4gIGRlc2NyaXB0aW9uOiBzdHJpbmcgfCBudWxsLFxuICBzaWduYWw6IEFib3J0U2lnbmFsLFxuICBicmFuY2hOYW1lPzogc3RyaW5nLFxuKTogUHJvbWlzZTxUZWxlcG9ydFRvUmVtb3RlUmVzcG9uc2UgfCBudWxsPiB7XG4gIGNvbnN0IGVycm9yc1RvSWdub3JlID0gbmV3IFNldDxUZWxlcG9ydExvY2FsRXJyb3JUeXBlPihbJ25lZWRzR2l0U3Rhc2gnXSlcbiAgYXdhaXQgaGFuZGxlVGVsZXBvcnRQcmVyZXF1aXNpdGVzKHJvb3QsIGVycm9yc1RvSWdub3JlKVxuICByZXR1cm4gdGVsZXBvcnRUb1JlbW90ZSh7XG4gICAgaW5pdGlhbE1lc3NhZ2U6IGRlc2NyaXB0aW9uLFxuICAgIHNpZ25hbCxcbiAgICBicmFuY2hOYW1lLFxuICAgIG9uQnVuZGxlRmFpbDogbXNnID0+IHByb2Nlc3Muc3RkZXJyLndyaXRlKGBcXG4ke21zZ31cXG5gKSxcbiAgfSlcbn1cblxuLyoqXG4gKiBGZXRjaGVzIHNlc3Npb24gZGF0YSBmcm9tIHRoZSBzZXNzaW9uIGluZ3Jlc3MgQVBJICgvdjEvc2Vzc2lvbl9pbmdyZXNzLylcbiAqIFVzZXMgc2Vzc2lvbiBsb2dzIGluc3RlYWQgb2YgU0RLIGV2ZW50cyB0byBnZXQgdGhlIGNvcnJlY3QgbWVzc2FnZSBzdHJ1Y3R1cmVcbiAqIEBwYXJhbSBzZXNzaW9uSWQgVGhlIHNlc3Npb24gSUQgdG8gZmV0Y2hcbiAqIEBwYXJhbSBvcmdVVUlEIFRoZSBvcmdhbml6YXRpb24gVVVJRFxuICogQHBhcmFtIGFjY2Vzc1Rva2VuIFRoZSBPQXV0aCBhY2Nlc3MgdG9rZW5cbiAqIEBwYXJhbSBvblByb2dyZXNzIE9wdGlvbmFsIGNhbGxiYWNrIGZvciBwcm9ncmVzcyB1cGRhdGVzXG4gKiBAcGFyYW0gc2Vzc2lvbkRhdGEgT3B0aW9uYWwgc2Vzc2lvbiBkYXRhICh1c2VkIHRvIGV4dHJhY3QgYnJhbmNoIGluZm8pXG4gKiBAcmV0dXJucyBUZWxlcG9ydFJlbW90ZVJlc3BvbnNlIHdpdGggc2Vzc2lvbiBsb2dzIGFzIE1lc3NhZ2VbXVxuICovXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gdGVsZXBvcnRGcm9tU2Vzc2lvbnNBUEkoXG4gIHNlc3Npb25JZDogc3RyaW5nLFxuICBvcmdVVUlEOiBzdHJpbmcsXG4gIGFjY2Vzc1Rva2VuOiBzdHJpbmcsXG4gIG9uUHJvZ3Jlc3M/OiBUZWxlcG9ydFByb2dyZXNzQ2FsbGJhY2ssXG4gIHNlc3Npb25EYXRhPzogU2Vzc2lvblJlc291cmNlLFxuKTogUHJvbWlzZTxUZWxlcG9ydFJlbW90ZVJlc3BvbnNlPiB7XG4gIGNvbnN0IHN0YXJ0VGltZSA9IERhdGUubm93KClcblxuICB0cnkge1xuICAgIC8vIEZldGNoIHNlc3Npb24gbG9ncyB2aWEgc2Vzc2lvbiBpbmdyZXNzXG4gICAgbG9nRm9yRGVidWdnaW5nKGBbdGVsZXBvcnRdIFN0YXJ0aW5nIGZldGNoIGZvciBzZXNzaW9uOiAke3Nlc3Npb25JZH1gKVxuICAgIG9uUHJvZ3Jlc3M/LignZmV0Y2hpbmdfbG9ncycpXG5cbiAgICBjb25zdCBsb2dzU3RhcnRUaW1lID0gRGF0ZS5ub3coKVxuICAgIC8vIFRyeSBDQ1IgdjIgZmlyc3QgKEdldFRlbGVwb3J0RXZlbnRzIOKAlCBzZXJ2ZXIgZGlzcGF0Y2hlcyBTcGFubmVyL1xuICAgIC8vIHRocmVhZHN0b3JlKS4gRmFsbCBiYWNrIHRvIHNlc3Npb24taW5ncmVzcyBpZiBpdCByZXR1cm5zIG51bGxcbiAgICAvLyAoZW5kcG9pbnQgbm90IHlldCBkZXBsb3llZCwgb3IgdHJhbnNpZW50IGVycm9yKS4gT25jZSBzZXNzaW9uLWluZ3Jlc3NcbiAgICAvLyBpcyBnb25lLCB0aGUgZmFsbGJhY2sgYmVjb21lcyBhIG5vLW9wIOKAlCBnZXRTZXNzaW9uTG9nc1ZpYU9BdXRoIHdpbGxcbiAgICAvLyByZXR1cm4gbnVsbCB0b28gYW5kIHdlIGZhaWwgd2l0aCBcIkZhaWxlZCB0byBmZXRjaCBzZXNzaW9uIGxvZ3NcIi5cbiAgICBsZXQgbG9ncyA9IGF3YWl0IGdldFRlbGVwb3J0RXZlbnRzKHNlc3Npb25JZCwgYWNjZXNzVG9rZW4sIG9yZ1VVSUQpXG4gICAgaWYgKGxvZ3MgPT09IG51bGwpIHtcbiAgICAgIGxvZ0ZvckRlYnVnZ2luZyhcbiAgICAgICAgJ1t0ZWxlcG9ydF0gdjIgZW5kcG9pbnQgcmV0dXJuZWQgbnVsbCwgdHJ5aW5nIHNlc3Npb24taW5ncmVzcycsXG4gICAgICApXG4gICAgICBsb2dzID0gYXdhaXQgZ2V0U2Vzc2lvbkxvZ3NWaWFPQXV0aChzZXNzaW9uSWQsIGFjY2Vzc1Rva2VuLCBvcmdVVUlEKVxuICAgIH1cbiAgICBsb2dGb3JEZWJ1Z2dpbmcoXG4gICAgICBgW3RlbGVwb3J0XSBTZXNzaW9uIGxvZ3MgZmV0Y2hlZCBpbiAke0RhdGUubm93KCkgLSBsb2dzU3RhcnRUaW1lfW1zYCxcbiAgICApXG5cbiAgICBpZiAobG9ncyA9PT0gbnVsbCkge1xuICAgICAgdGhyb3cgbmV3IEVycm9yKCdGYWlsZWQgdG8gZmV0Y2ggc2Vzc2lvbiBsb2dzJylcbiAgICB9XG5cbiAgICAvLyBGaWx0ZXIgdG8gZ2V0IG9ubHkgdHJhbnNjcmlwdCBtZXNzYWdlcywgZXhjbHVkaW5nIHNpZGVjaGFpbiBtZXNzYWdlc1xuICAgIGNvbnN0IGZpbHRlclN0YXJ0VGltZSA9IERhdGUubm93KClcbiAgICBjb25zdCBtZXNzYWdlcyA9IGxvZ3MuZmlsdGVyKFxuICAgICAgZW50cnkgPT4gaXNUcmFuc2NyaXB0TWVzc2FnZShlbnRyeSkgJiYgIWVudHJ5LmlzU2lkZWNoYWluLFxuICAgICkgYXMgTWVzc2FnZVtdXG4gICAgbG9nRm9yRGVidWdnaW5nKFxuICAgICAgYFt0ZWxlcG9ydF0gRmlsdGVyZWQgJHtsb2dzLmxlbmd0aH0gZW50cmllcyB0byAke21lc3NhZ2VzLmxlbmd0aH0gbWVzc2FnZXMgaW4gJHtEYXRlLm5vdygpIC0gZmlsdGVyU3RhcnRUaW1lfW1zYCxcbiAgICApXG5cbiAgICAvLyBFeHRyYWN0IGJyYW5jaCBpbmZvIGZyb20gc2Vzc2lvbiBkYXRhXG4gICAgb25Qcm9ncmVzcz8uKCdmZXRjaGluZ19icmFuY2gnKVxuICAgIGNvbnN0IGJyYW5jaCA9IHNlc3Npb25EYXRhID8gZ2V0QnJhbmNoRnJvbVNlc3Npb24oc2Vzc2lvbkRhdGEpIDogdW5kZWZpbmVkXG4gICAgaWYgKGJyYW5jaCkge1xuICAgICAgbG9nRm9yRGVidWdnaW5nKGBbdGVsZXBvcnRdIEZvdW5kIGJyYW5jaDogJHticmFuY2h9YClcbiAgICB9XG5cbiAgICBsb2dGb3JEZWJ1Z2dpbmcoXG4gICAgICBgW3RlbGVwb3J0XSBUb3RhbCB0ZWxlcG9ydEZyb21TZXNzaW9uc0FQSSB0aW1lOiAke0RhdGUubm93KCkgLSBzdGFydFRpbWV9bXNgLFxuICAgIClcblxuICAgIHJldHVybiB7XG4gICAgICBsb2c6IG1lc3NhZ2VzLFxuICAgICAgYnJhbmNoLFxuICAgIH1cbiAgfSBjYXRjaCAoZXJyb3IpIHtcbiAgICBjb25zdCBlcnIgPSB0b0Vycm9yKGVycm9yKVxuXG4gICAgLy8gSGFuZGxlIDQwNCBzcGVjaWZpY2FsbHlcbiAgICBpZiAoYXhpb3MuaXNBeGlvc0Vycm9yKGVycm9yKSAmJiBlcnJvci5yZXNwb25zZT8uc3RhdHVzID09PSA0MDQpIHtcbiAgICAgIGxvZ0V2ZW50KCd0ZW5ndV90ZWxlcG9ydF9lcnJvcl9zZXNzaW9uX25vdF9mb3VuZF80MDQnLCB7XG4gICAgICAgIHNlc3Npb25JZDpcbiAgICAgICAgICBzZXNzaW9uSWQgYXMgQW5hbHl0aWNzTWV0YWRhdGFfSV9WRVJJRklFRF9USElTX0lTX05PVF9DT0RFX09SX0ZJTEVQQVRIUyxcbiAgICAgIH0pXG4gICAgICB0aHJvdyBuZXcgVGVsZXBvcnRPcGVyYXRpb25FcnJvcihcbiAgICAgICAgYCR7c2Vzc2lvbklkfSBub3QgZm91bmQuYCxcbiAgICAgICAgYCR7c2Vzc2lvbklkfSBub3QgZm91bmQuXFxuJHtjaGFsay5kaW0oJ1J1biAvc3RhdHVzIGluIENsYXVkZSBDb2RlIHRvIGNoZWNrIHlvdXIgYWNjb3VudC4nKX1gLFxuICAgICAgKVxuICAgIH1cblxuICAgIGxvZ0Vycm9yKGVycilcblxuICAgIHRocm93IG5ldyBFcnJvcihgRmFpbGVkIHRvIGZldGNoIHNlc3Npb24gZnJvbSBTZXNzaW9ucyBBUEk6ICR7ZXJyLm1lc3NhZ2V9YClcbiAgfVxufVxuXG4vKipcbiAqIFJlc3BvbnNlIHR5cGUgZm9yIHBvbGxpbmcgcmVtb3RlIHNlc3Npb24gZXZlbnRzICh1c2VzIFNESyBldmVudHMgZm9ybWF0KVxuICovXG5leHBvcnQgdHlwZSBQb2xsUmVtb3RlU2Vzc2lvblJlc3BvbnNlID0ge1xuICBuZXdFdmVudHM6IFNES01lc3NhZ2VbXVxuICBsYXN0RXZlbnRJZDogc3RyaW5nIHwgbnVsbFxuICBicmFuY2g/OiBzdHJpbmdcbiAgc2Vzc2lvblN0YXR1cz86ICdpZGxlJyB8ICdydW5uaW5nJyB8ICdyZXF1aXJlc19hY3Rpb24nIHwgJ2FyY2hpdmVkJ1xufVxuXG4vKipcbiAqIFBvbGxzIHJlbW90ZSBzZXNzaW9uIGV2ZW50cy4gUGFzcyB0aGUgcHJldmlvdXMgcmVzcG9uc2UncyBgbGFzdEV2ZW50SWRgXG4gKiBhcyBgYWZ0ZXJJZGAgdG8gZmV0Y2ggb25seSB0aGUgZGVsdGEuIFNldCBgc2tpcE1ldGFkYXRhYCB0byBhdm9pZCB0aGVcbiAqIHBlci1jYWxsIEdFVCAvdjEvc2Vzc2lvbnMve2lkfSB3aGVuIGJyYW5jaC9zdGF0dXMgYXJlbid0IG5lZWRlZC5cbiAqL1xuZXhwb3J0IGFzeW5jIGZ1bmN0aW9uIHBvbGxSZW1vdGVTZXNzaW9uRXZlbnRzKFxuICBzZXNzaW9uSWQ6IHN0cmluZyxcbiAgYWZ0ZXJJZDogc3RyaW5nIHwgbnVsbCA9IG51bGwsXG4gIG9wdHM/OiB7IHNraXBNZXRhZGF0YT86IGJvb2xlYW4gfSxcbik6IFByb21pc2U8UG9sbFJlbW90ZVNlc3Npb25SZXNwb25zZT4ge1xuICBjb25zdCBhY2Nlc3NUb2tlbiA9IGdldENsYXVkZUFJT0F1dGhUb2tlbnMoKT8uYWNjZXNzVG9rZW5cbiAgaWYgKCFhY2Nlc3NUb2tlbikge1xuICAgIHRocm93IG5ldyBFcnJvcignTm8gYWNjZXNzIHRva2VuIGZvciBwb2xsaW5nJylcbiAgfVxuXG4gIGNvbnN0IG9yZ1VVSUQgPSBhd2FpdCBnZXRPcmdhbml6YXRpb25VVUlEKClcbiAgaWYgKCFvcmdVVUlEKSB7XG4gICAgdGhyb3cgbmV3IEVycm9yKCdObyBvcmcgVVVJRCBmb3IgcG9sbGluZycpXG4gIH1cblxuICBjb25zdCBoZWFkZXJzID0ge1xuICAgIC4uLmdldE9BdXRoSGVhZGVycyhhY2Nlc3NUb2tlbiksXG4gICAgJ2FudGhyb3BpYy1iZXRhJzogJ2Njci1ieW9jLTIwMjUtMDctMjknLFxuICAgICd4LW9yZ2FuaXphdGlvbi11dWlkJzogb3JnVVVJRCxcbiAgfVxuICBjb25zdCBldmVudHNVcmwgPSBgJHtnZXRPYXV0aENvbmZpZygpLkJBU0VfQVBJX1VSTH0vdjEvc2Vzc2lvbnMvJHtzZXNzaW9uSWR9L2V2ZW50c2BcblxuICB0eXBlIEV2ZW50c1Jlc3BvbnNlID0ge1xuICAgIGRhdGE6IHVua25vd25bXVxuICAgIGhhc19tb3JlOiBib29sZWFuXG4gICAgZmlyc3RfaWQ6IHN0cmluZyB8IG51bGxcbiAgICBsYXN0X2lkOiBzdHJpbmcgfCBudWxsXG4gIH1cblxuICAvLyBDYXAgaXMgYSBzYWZldHkgdmFsdmUgYWdhaW5zdCBzdHVjayBjdXJzb3JzOyBzdGVhZHktc3RhdGUgaXMgMOKAkzEgcGFnZXMuXG4gIGNvbnN0IE1BWF9FVkVOVF9QQUdFUyA9IDUwXG4gIGNvbnN0IHNka01lc3NhZ2VzOiBTREtNZXNzYWdlW10gPSBbXVxuICBsZXQgY3Vyc29yID0gYWZ0ZXJJZFxuICBmb3IgKGxldCBwYWdlID0gMDsgcGFnZSA8IE1BWF9FVkVOVF9QQUdFUzsgcGFnZSsrKSB7XG4gICAgY29uc3QgZXZlbnRzUmVzcG9uc2UgPSBhd2FpdCBheGlvcy5nZXQoZXZlbnRzVXJsLCB7XG4gICAgICBoZWFkZXJzLFxuICAgICAgcGFyYW1zOiBjdXJzb3IgPyB7IGFmdGVyX2lkOiBjdXJzb3IgfSA6IHVuZGVmaW5lZCxcbiAgICAgIHRpbWVvdXQ6IDMwMDAwLFxuICAgIH0pXG5cbiAgICBpZiAoZXZlbnRzUmVzcG9uc2Uuc3RhdHVzICE9PSAyMDApIHtcbiAgICAgIHRocm93IG5ldyBFcnJvcihcbiAgICAgICAgYEZhaWxlZCB0byBmZXRjaCBzZXNzaW9uIGV2ZW50czogJHtldmVudHNSZXNwb25zZS5zdGF0dXNUZXh0fWAsXG4gICAgICApXG4gICAgfVxuXG4gICAgY29uc3QgZXZlbnRzRGF0YTogRXZlbnRzUmVzcG9uc2UgPSBldmVudHNSZXNwb25zZS5kYXRhXG4gICAgaWYgKCFldmVudHNEYXRhPy5kYXRhIHx8ICFBcnJheS5pc0FycmF5KGV2ZW50c0RhdGEuZGF0YSkpIHtcbiAgICAgIHRocm93IG5ldyBFcnJvcignSW52YWxpZCBldmVudHMgcmVzcG9uc2UnKVxuICAgIH1cblxuICAgIGZvciAoY29uc3QgZXZlbnQgb2YgZXZlbnRzRGF0YS5kYXRhKSB7XG4gICAgICBpZiAoZXZlbnQgJiYgdHlwZW9mIGV2ZW50ID09PSAnb2JqZWN0JyAmJiAndHlwZScgaW4gZXZlbnQpIHtcbiAgICAgICAgaWYgKFxuICAgICAgICAgIGV2ZW50LnR5cGUgPT09ICdlbnZfbWFuYWdlcl9sb2cnIHx8XG4gICAgICAgICAgZXZlbnQudHlwZSA9PT0gJ2NvbnRyb2xfcmVzcG9uc2UnXG4gICAgICAgICkge1xuICAgICAgICAgIGNvbnRpbnVlXG4gICAgICAgIH1cbiAgICAgICAgaWYgKCdzZXNzaW9uX2lkJyBpbiBldmVudCkge1xuICAgICAgICAgIHNka01lc3NhZ2VzLnB1c2goZXZlbnQgYXMgU0RLTWVzc2FnZSlcbiAgICAgICAgfVxuICAgICAgfVxuICAgIH1cblxuICAgIGlmICghZXZlbnRzRGF0YS5sYXN0X2lkKSBicmVha1xuICAgIGN1cnNvciA9IGV2ZW50c0RhdGEubGFzdF9pZFxuICAgIGlmICghZXZlbnRzRGF0YS5oYXNfbW9yZSkgYnJlYWtcbiAgfVxuXG4gIGlmIChvcHRzPy5za2lwTWV0YWRhdGEpIHtcbiAgICByZXR1cm4geyBuZXdFdmVudHM6IHNka01lc3NhZ2VzLCBsYXN0RXZlbnRJZDogY3Vyc29yIH1cbiAgfVxuXG4gIC8vIEZldGNoIHNlc3Npb24gbWV0YWRhdGEgKGJyYW5jaCwgc3RhdHVzKVxuICBsZXQgYnJhbmNoOiBzdHJpbmcgfCB1bmRlZmluZWRcbiAgbGV0IHNlc3Npb25TdGF0dXM6IFBvbGxSZW1vdGVTZXNzaW9uUmVzcG9uc2VbJ3Nlc3Npb25TdGF0dXMnXVxuICB0cnkge1xuICAgIGNvbnN0IHNlc3Npb25EYXRhID0gYXdhaXQgZmV0Y2hTZXNzaW9uKHNlc3Npb25JZClcbiAgICBicmFuY2ggPSBnZXRCcmFuY2hGcm9tU2Vzc2lvbihzZXNzaW9uRGF0YSlcbiAgICBzZXNzaW9uU3RhdHVzID1cbiAgICAgIHNlc3Npb25EYXRhLnNlc3Npb25fc3RhdHVzIGFzIFBvbGxSZW1vdGVTZXNzaW9uUmVzcG9uc2VbJ3Nlc3Npb25TdGF0dXMnXVxuICB9IGNhdGNoIChlKSB7XG4gICAgbG9nRm9yRGVidWdnaW5nKFxuICAgICAgYHRlbGVwb3J0OiBmYWlsZWQgdG8gZmV0Y2ggc2Vzc2lvbiAke3Nlc3Npb25JZH0gbWV0YWRhdGE6ICR7ZX1gLFxuICAgICAgeyBsZXZlbDogJ2RlYnVnJyB9LFxuICAgIClcbiAgfVxuXG4gIHJldHVybiB7IG5ld0V2ZW50czogc2RrTWVzc2FnZXMsIGxhc3RFdmVudElkOiBjdXJzb3IsIGJyYW5jaCwgc2Vzc2lvblN0YXR1cyB9XG59XG5cbi8qKlxuICogQ3JlYXRlcyBhIHJlbW90ZSBDbGF1ZGUuYWkgc2Vzc2lvbiB1c2luZyB0aGUgU2Vzc2lvbnMgQVBJLlxuICpcbiAqIFR3byBzb3VyY2UgbW9kZXM6XG4gKiAtIEdpdEh1YiAoZGVmYXVsdCk6IGJhY2tlbmQgY2xvbmVzIGZyb20gdGhlIHJlcG8ncyBvcmlnaW4gVVJMLiBSZXF1aXJlcyBhXG4gKiAgIEdpdEh1YiByZW1vdGUgKyBDQ1Itc2lkZSBHaXRIdWIgY29ubmVjdGlvbi4gNDMlIG9mIENMSSBzZXNzaW9ucyBoYXZlIGFuXG4gKiAgIG9yaWdpbiByZW1vdGU7IGZhciBmZXdlciBwYXNzIHRoZSBmdWxsIHByZWNvbmRpdGlvbiBjaGFpbi5cbiAqIC0gQnVuZGxlIChDQ1JfRk9SQ0VfQlVORExFPTEpOiBDTEkgY3JlYXRlcyBgZ2l0IGJ1bmRsZSAtLWFsbGAsIHVwbG9hZHMgdmlhIEZpbGVzXG4gKiAgIEFQSSwgcGFzc2VzIGZpbGVfaWQgYXMgc2VlZF9idW5kbGVfZmlsZV9pZCBvbiB0aGUgc2Vzc2lvbiBjb250ZXh0LiBDQ1JcbiAqICAgZG93bmxvYWRzIGl0IGFuZCBjbG9uZXMgZnJvbSB0aGUgYnVuZGxlLiBObyBHaXRIdWIgZGVwZW5kZW5jeSDigJQgd29ya3MgZm9yXG4gKiAgIGxvY2FsLW9ubHkgcmVwb3MuIFJlYWNoOiA1NCUgb2YgQ0xJIHNlc3Npb25zIChhbnl0aGluZyB3aXRoIC5naXQvKS5cbiAqICAgQmFja2VuZDogYW50aHJvcGljIzMwMzg1Ni5cbiAqL1xuZXhwb3J0IGFzeW5jIGZ1bmN0aW9uIHRlbGVwb3J0VG9SZW1vdGUob3B0aW9uczoge1xuICBpbml0aWFsTWVzc2FnZTogc3RyaW5nIHwgbnVsbFxuICBicmFuY2hOYW1lPzogc3RyaW5nXG4gIHRpdGxlPzogc3RyaW5nXG4gIC8qKlxuICAgKiBUaGUgZGVzY3JpcHRpb24gb2YgdGhlIHNlc3Npb24uIFRoaXMgaXMgdXNlZCB0byBnZW5lcmF0ZSB0aGUgdGl0bGUgYW5kXG4gICAqIHNlc3Npb24gYnJhbmNoIG5hbWUgKHVubGVzcyB0aGV5IGFyZSBleHBsaWNpdGx5IHByb3ZpZGVkKS5cbiAgICovXG4gIGRlc2NyaXB0aW9uPzogc3RyaW5nXG4gIG1vZGVsPzogc3RyaW5nXG4gIHBlcm1pc3Npb25Nb2RlPzogUGVybWlzc2lvbk1vZGVcbiAgdWx0cmFwbGFuPzogYm9vbGVhblxuICBzaWduYWw6IEFib3J0U2lnbmFsXG4gIHVzZURlZmF1bHRFbnZpcm9ubWVudD86IGJvb2xlYW5cbiAgLyoqXG4gICAqIEV4cGxpY2l0IGVudmlyb25tZW50X2lkIChlLmcuIHRoZSBjb2RlX3JldmlldyBzeW50aGV0aWMgZW52KS4gQnlwYXNzZXNcbiAgICogZmV0Y2hFbnZpcm9ubWVudHM7IHRoZSB1c3VhbCByZXBvLWRldGVjdGlvbiDihpIgZ2l0IHNvdXJjZSBzdGlsbCBydW5zIHNvXG4gICAqIHRoZSBjb250YWluZXIgZ2V0cyB0aGUgcmVwbyBjaGVja2VkIG91dCAob3JjaGVzdHJhdG9yIHJlYWRzIC0tcmVwby1kaXJcbiAgICogZnJvbSBwd2QsIGl0IGRvZXNuJ3QgY2xvbmUpLlxuICAgKi9cbiAgZW52aXJvbm1lbnRJZD86IHN0cmluZ1xuICAvKipcbiAgICogUGVyLXNlc3Npb24gZW52IHZhcnMgbWVyZ2VkIGludG8gc2Vzc2lvbl9jb250ZXh0LmVudmlyb25tZW50X3ZhcmlhYmxlcy5cbiAgICogV3JpdGUtb25seSBhdCB0aGUgQVBJIGxheWVyIChzdHJpcHBlZCBmcm9tIEdldC9MaXN0IHJlc3BvbnNlcykuIFdoZW5cbiAgICogZW52aXJvbm1lbnRJZCBpcyBzZXQsIENMQVVERV9DT0RFX09BVVRIX1RPS0VOIGlzIGF1dG8taW5qZWN0ZWQgZnJvbSB0aGVcbiAgICogY2FsbGVyJ3MgYWNjZXNzVG9rZW4gc28gdGhlIGNvbnRhaW5lcidzIGhvb2sgY2FuIGhpdCBpbmZlcmVuY2UgKHRoZVxuICAgKiBzZXJ2ZXIgb25seSBwYXNzZXMgdGhyb3VnaCB3aGF0IHRoZSBjYWxsZXIgc2VuZHM7IGJ1Z2h1bnRlci5nbyBtaW50c1xuICAgKiBpdHMgb3duLCB1c2VyIHNlc3Npb25zIGRvbid0IGdldCBvbmUgYXV0b21hdGljYWxseSkuXG4gICAqL1xuICBlbnZpcm9ubWVudFZhcmlhYmxlcz86IFJlY29yZDxzdHJpbmcsIHN0cmluZz5cbiAgLyoqXG4gICAqIFdoZW4gc2V0IHdpdGggZW52aXJvbm1lbnRJZCwgY3JlYXRlcyBhbmQgdXBsb2FkcyBhIGdpdCBidW5kbGUgb2YgdGhlXG4gICAqIGxvY2FsIHdvcmtpbmcgdHJlZSAoY3JlYXRlQW5kVXBsb2FkR2l0QnVuZGxlIGhhbmRsZXMgdGhlIHN0YXNoLWNyZWF0ZVxuICAgKiBmb3IgdW5jb21taXR0ZWQgY2hhbmdlcykgYW5kIHBhc3NlcyBpdCBhcyBzZWVkX2J1bmRsZV9maWxlX2lkLiBCYWNrZW5kXG4gICAqIGNsb25lcyBmcm9tIHRoZSBidW5kbGUgaW5zdGVhZCBvZiBHaXRIdWIg4oCUIGNvbnRhaW5lciBnZXRzIHRoZSBjYWxsZXInc1xuICAgKiBleGFjdCBsb2NhbCBzdGF0ZS4gTmVlZHMgLmdpdC8gb25seSwgbm90IGEgR2l0SHViIHJlbW90ZS5cbiAgICovXG4gIHVzZUJ1bmRsZT86IGJvb2xlYW5cbiAgLyoqXG4gICAqIENhbGxlZCB3aXRoIGEgdXNlci1mYWNpbmcgbWVzc2FnZSB3aGVuIHRoZSBidW5kbGUgcGF0aCBpcyBhdHRlbXB0ZWQgYnV0XG4gICAqIGZhaWxzLiBUaGUgd3JhcHBlciBzdGRlcnIud3JpdGVzIGl0IChwcmUtUkVQTCkuIFJlbW90ZS1hZ2VudCBjYWxsZXJzXG4gICAqIGNhcHR1cmUgaXQgdG8gaW5jbHVkZSBpbiB0aGVpciB0aHJvdyAoaW4tUkVQTCwgSW5rLXJlbmRlcmVkKS5cbiAgICovXG4gIG9uQnVuZGxlRmFpbD86IChtZXNzYWdlOiBzdHJpbmcpID0+IHZvaWRcbiAgLyoqXG4gICAqIFdoZW4gdHJ1ZSwgZGlzYWJsZXMgdGhlIGdpdC1idW5kbGUgZmFsbGJhY2sgZW50aXJlbHkuIFVzZSBmb3IgZmxvd3MgbGlrZVxuICAgKiBhdXRvZml4IHdoZXJlIENDUiBtdXN0IHB1c2ggdG8gR2l0SHViIOKAlCBhIGJ1bmRsZSBjYW4ndCBkbyB0aGF0LlxuICAgKi9cbiAgc2tpcEJ1bmRsZT86IGJvb2xlYW5cbiAgLyoqXG4gICAqIFdoZW4gc2V0LCByZXVzZXMgdGhpcyBicmFuY2ggYXMgdGhlIG91dGNvbWUgYnJhbmNoIGluc3RlYWQgb2YgZ2VuZXJhdGluZ1xuICAgKiBhIG5ldyBjbGF1ZGUvIGJyYW5jaC4gU2V0cyBhbGxvd191bnJlc3RyaWN0ZWRfZ2l0X3B1c2ggb24gdGhlIHNvdXJjZSBhbmRcbiAgICogcmV1c2Vfb3V0Y29tZV9icmFuY2hlcyBvbiB0aGUgc2Vzc2lvbiBjb250ZXh0IHNvIHRoZSByZW1vdGUgcHVzaGVzIHRvIHRoZVxuICAgKiBjYWxsZXIncyBicmFuY2ggZGlyZWN0bHkuXG4gICAqL1xuICByZXVzZU91dGNvbWVCcmFuY2g/OiBzdHJpbmdcbiAgLyoqXG4gICAqIEdpdEh1YiBQUiB0byBhdHRhY2ggdG8gdGhlIHNlc3Npb24gY29udGV4dC4gQmFja2VuZCB1c2VzIHRoaXMgdG9cbiAgICogaWRlbnRpZnkgdGhlIFBSIGFzc29jaWF0ZWQgd2l0aCB0aGlzIHNlc3Npb24uXG4gICAqL1xuICBnaXRodWJQcj86IHsgb3duZXI6IHN0cmluZzsgcmVwbzogc3RyaW5nOyBudW1iZXI6IG51bWJlciB9XG59KTogUHJvbWlzZTxUZWxlcG9ydFRvUmVtb3RlUmVzcG9uc2UgfCBudWxsPiB7XG4gIGNvbnN0IHsgaW5pdGlhbE1lc3NhZ2UsIHNpZ25hbCB9ID0gb3B0aW9uc1xuICB0cnkge1xuICAgIC8vIENoZWNrIGF1dGhlbnRpY2F0aW9uXG4gICAgYXdhaXQgY2hlY2tBbmRSZWZyZXNoT0F1dGhUb2tlbklmTmVlZGVkKClcbiAgICBjb25zdCBhY2Nlc3NUb2tlbiA9IGdldENsYXVkZUFJT0F1dGhUb2tlbnMoKT8uYWNjZXNzVG9rZW5cbiAgICBpZiAoIWFjY2Vzc1Rva2VuKSB7XG4gICAgICBsb2dFcnJvcihuZXcgRXJyb3IoJ05vIGFjY2VzcyB0b2tlbiBmb3VuZCBmb3IgcmVtb3RlIHNlc3Npb24gY3JlYXRpb24nKSlcbiAgICAgIHJldHVybiBudWxsXG4gICAgfVxuXG4gICAgLy8gR2V0IG9yZ2FuaXphdGlvbiBVVUlEXG4gICAgY29uc3Qgb3JnVVVJRCA9IGF3YWl0IGdldE9yZ2FuaXphdGlvblVVSUQoKVxuICAgIGlmICghb3JnVVVJRCkge1xuICAgICAgbG9nRXJyb3IoXG4gICAgICAgIG5ldyBFcnJvcihcbiAgICAgICAgICAnVW5hYmxlIHRvIGdldCBvcmdhbml6YXRpb24gVVVJRCBmb3IgcmVtb3RlIHNlc3Npb24gY3JlYXRpb24nLFxuICAgICAgICApLFxuICAgICAgKVxuICAgICAgcmV0dXJuIG51bGxcbiAgICB9XG5cbiAgICAvLyBFeHBsaWNpdCBlbnZpcm9ubWVudElkIHNob3J0LWNpcmN1aXRzIEhhaWt1IHRpdGxlLWdlbiArIGVudiBzZWxlY3Rpb24uXG4gICAgLy8gU3RpbGwgcnVucyByZXBvIGRldGVjdGlvbiBzbyB0aGUgY29udGFpbmVyIGdldHMgYSB3b3JraW5nIGRpcmVjdG9yeSDigJRcbiAgICAvLyB0aGUgY29kZV9yZXZpZXcgb3JjaGVzdHJhdG9yIHJlYWRzIC0tcmVwby1kaXIgJChwd2QpLCBpdCBkb2Vzbid0IGNsb25lXG4gICAgLy8gKGJ1Z2h1bnRlci5nbzo1MjAgc2V0cyBhIGdpdCBzb3VyY2UgdG9vOyBlbnYtbWFuYWdlciBkb2VzIHRoZSBjaGVja291dFxuICAgIC8vIGJlZm9yZSB0aGUgU2Vzc2lvblN0YXJ0IGhvb2sgZmlyZXMpLlxuICAgIGlmIChvcHRpb25zLmVudmlyb25tZW50SWQpIHtcbiAgICAgIGNvbnN0IHVybCA9IGAke2dldE9hdXRoQ29uZmlnKCkuQkFTRV9BUElfVVJMfS92MS9zZXNzaW9uc2BcbiAgICAgIGNvbnN0IGhlYWRlcnMgPSB7XG4gICAgICAgIC4uLmdldE9BdXRoSGVhZGVycyhhY2Nlc3NUb2tlbiksXG4gICAgICAgICdhbnRocm9waWMtYmV0YSc6ICdjY3ItYnlvYy0yMDI1LTA3LTI5JyxcbiAgICAgICAgJ3gtb3JnYW5pemF0aW9uLXV1aWQnOiBvcmdVVUlELFxuICAgICAgfVxuICAgICAgY29uc3QgZW52VmFycyA9IHtcbiAgICAgICAgQ0xBVURFX0NPREVfT0FVVEhfVE9LRU46IGFjY2Vzc1Rva2VuLFxuICAgICAgICAuLi4ob3B0aW9ucy5lbnZpcm9ubWVudFZhcmlhYmxlcyA/PyB7fSksXG4gICAgICB9XG5cbiAgICAgIC8vIEJ1bmRsZSBtb2RlOiB1cGxvYWQgbG9jYWwgd29ya2luZyB0cmVlICh1bmNvbW1pdHRlZCBjaGFuZ2VzIHZpYVxuICAgICAgLy8gcmVmcy9zZWVkL3N0YXNoKSwgY29udGFpbmVyIGNsb25lcyBmcm9tIHRoZSBidW5kbGUuIE5vIEdpdEh1Yi5cbiAgICAgIC8vIE90aGVyd2lzZTogZ2l0aHViLmNvbSBzb3VyY2Ug4oCUIGNhbGxlciBjaGVja2VkIGVsaWdpYmlsaXR5LlxuICAgICAgbGV0IGdpdFNvdXJjZTogR2l0U291cmNlIHwgbnVsbCA9IG51bGxcbiAgICAgIGxldCBzZWVkQnVuZGxlRmlsZUlkOiBzdHJpbmcgfCBudWxsID0gbnVsbFxuICAgICAgaWYgKG9wdGlvbnMudXNlQnVuZGxlKSB7XG4gICAgICAgIGNvbnN0IGJ1bmRsZSA9IGF3YWl0IGNyZWF0ZUFuZFVwbG9hZEdpdEJ1bmRsZShcbiAgICAgICAgICB7XG4gICAgICAgICAgICBvYXV0aFRva2VuOiBhY2Nlc3NUb2tlbixcbiAgICAgICAgICAgIHNlc3Npb25JZDogZ2V0U2Vzc2lvbklkKCksXG4gICAgICAgICAgICBiYXNlVXJsOiBnZXRPYXV0aENvbmZpZygpLkJBU0VfQVBJX1VSTCxcbiAgICAgICAgICB9LFxuICAgICAgICAgIHsgc2lnbmFsIH0sXG4gICAgICAgIClcbiAgICAgICAgaWYgKCFidW5kbGUuc3VjY2Vzcykge1xuICAgICAgICAgIGxvZ0Vycm9yKG5ldyBFcnJvcihgQnVuZGxlIHVwbG9hZCBmYWlsZWQ6ICR7YnVuZGxlLmVycm9yfWApKVxuICAgICAgICAgIHJldHVybiBudWxsXG4gICAgICAgIH1cbiAgICAgICAgc2VlZEJ1bmRsZUZpbGVJZCA9IGJ1bmRsZS5maWxlSWRcbiAgICAgICAgbG9nRXZlbnQoJ3Rlbmd1X3RlbGVwb3J0X2J1bmRsZV9tb2RlJywge1xuICAgICAgICAgIHNpemVfYnl0ZXM6IGJ1bmRsZS5idW5kbGVTaXplQnl0ZXMsXG4gICAgICAgICAgc2NvcGU6XG4gICAgICAgICAgICBidW5kbGUuc2NvcGUgYXMgQW5hbHl0aWNzTWV0YWRhdGFfSV9WRVJJRklFRF9USElTX0lTX05PVF9DT0RFX09SX0ZJTEVQQVRIUyxcbiAgICAgICAgICBoYXNfd2lwOiBidW5kbGUuaGFzV2lwLFxuICAgICAgICAgIHJlYXNvbjpcbiAgICAgICAgICAgICdleHBsaWNpdF9lbnZfYnVuZGxlJyBhcyBBbmFseXRpY3NNZXRhZGF0YV9JX1ZFUklGSUVEX1RISVNfSVNfTk9UX0NPREVfT1JfRklMRVBBVEhTLFxuICAgICAgICB9KVxuICAgICAgfSBlbHNlIHtcbiAgICAgICAgY29uc3QgcmVwb0luZm8gPSBhd2FpdCBkZXRlY3RDdXJyZW50UmVwb3NpdG9yeVdpdGhIb3N0KClcbiAgICAgICAgaWYgKHJlcG9JbmZvKSB7XG4gICAgICAgICAgZ2l0U291cmNlID0ge1xuICAgICAgICAgICAgdHlwZTogJ2dpdF9yZXBvc2l0b3J5JyxcbiAgICAgICAgICAgIHVybDogYGh0dHBzOi8vJHtyZXBvSW5mby5ob3N0fS8ke3JlcG9JbmZvLm93bmVyfS8ke3JlcG9JbmZvLm5hbWV9YCxcbiAgICAgICAgICAgIHJldmlzaW9uOiBvcHRpb25zLmJyYW5jaE5hbWUsXG4gICAgICAgICAgfVxuICAgICAgICB9XG4gICAgICB9XG5cbiAgICAgIGNvbnN0IHJlcXVlc3RCb2R5ID0ge1xuICAgICAgICB0aXRsZTogb3B0aW9ucy50aXRsZSB8fCBvcHRpb25zLmRlc2NyaXB0aW9uIHx8ICdSZW1vdGUgdGFzaycsXG4gICAgICAgIGV2ZW50czogW10sXG4gICAgICAgIHNlc3Npb25fY29udGV4dDoge1xuICAgICAgICAgIHNvdXJjZXM6IGdpdFNvdXJjZSA/IFtnaXRTb3VyY2VdIDogW10sXG4gICAgICAgICAgLi4uKHNlZWRCdW5kbGVGaWxlSWQgJiYgeyBzZWVkX2J1bmRsZV9maWxlX2lkOiBzZWVkQnVuZGxlRmlsZUlkIH0pLFxuICAgICAgICAgIG91dGNvbWVzOiBbXSxcbiAgICAgICAgICBlbnZpcm9ubWVudF92YXJpYWJsZXM6IGVudlZhcnMsXG4gICAgICAgIH0sXG4gICAgICAgIGVudmlyb25tZW50X2lkOiBvcHRpb25zLmVudmlyb25tZW50SWQsXG4gICAgICB9XG4gICAgICBsb2dGb3JEZWJ1Z2dpbmcoXG4gICAgICAgIGBbdGVsZXBvcnRUb1JlbW90ZV0gZXhwbGljaXQgZW52ICR7b3B0aW9ucy5lbnZpcm9ubWVudElkfSwgJHtPYmplY3Qua2V5cyhlbnZWYXJzKS5sZW5ndGh9IGVudiB2YXJzLCAke3NlZWRCdW5kbGVGaWxlSWQgPyBgYnVuZGxlPSR7c2VlZEJ1bmRsZUZpbGVJZH1gIDogYHNvdXJjZT0ke2dpdFNvdXJjZT8udXJsID8/ICdub25lJ31AJHtvcHRpb25zLmJyYW5jaE5hbWUgPz8gJ2RlZmF1bHQnfWB9YCxcbiAgICAgIClcbiAgICAgIGNvbnN0IHJlc3BvbnNlID0gYXdhaXQgYXhpb3MucG9zdCh1cmwsIHJlcXVlc3RCb2R5LCB7IGhlYWRlcnMsIHNpZ25hbCB9KVxuICAgICAgaWYgKHJlc3BvbnNlLnN0YXR1cyAhPT0gMjAwICYmIHJlc3BvbnNlLnN0YXR1cyAhPT0gMjAxKSB7XG4gICAgICAgIGxvZ0Vycm9yKFxuICAgICAgICAgIG5ldyBFcnJvcihcbiAgICAgICAgICAgIGBDcmVhdGVTZXNzaW9uICR7cmVzcG9uc2Uuc3RhdHVzfTogJHtqc29uU3RyaW5naWZ5KHJlc3BvbnNlLmRhdGEpfWAsXG4gICAgICAgICAgKSxcbiAgICAgICAgKVxuICAgICAgICByZXR1cm4gbnVsbFxuICAgICAgfVxuICAgICAgY29uc3Qgc2Vzc2lvbkRhdGEgPSByZXNwb25zZS5kYXRhIGFzIFNlc3Npb25SZXNvdXJjZVxuICAgICAgaWYgKCFzZXNzaW9uRGF0YSB8fCB0eXBlb2Ygc2Vzc2lvbkRhdGEuaWQgIT09ICdzdHJpbmcnKSB7XG4gICAgICAgIGxvZ0Vycm9yKFxuICAgICAgICAgIG5ldyBFcnJvcihcbiAgICAgICAgICAgIGBObyBzZXNzaW9uIGlkIGluIHJlc3BvbnNlOiAke2pzb25TdHJpbmdpZnkocmVzcG9uc2UuZGF0YSl9YCxcbiAgICAgICAgICApLFxuICAgICAgICApXG4gICAgICAgIHJldHVybiBudWxsXG4gICAgICB9XG4gICAgICByZXR1cm4ge1xuICAgICAgICBpZDogc2Vzc2lvbkRhdGEuaWQsXG4gICAgICAgIHRpdGxlOiBzZXNzaW9uRGF0YS50aXRsZSB8fCByZXF1ZXN0Qm9keS50aXRsZSxcbiAgICAgIH1cbiAgICB9XG5cbiAgICBsZXQgZ2l0U291cmNlOiBHaXRTb3VyY2UgfCBudWxsID0gbnVsbFxuICAgIGxldCBnaXRPdXRjb21lOiBHaXRSZXBvc2l0b3J5T3V0Y29tZSB8IG51bGwgPSBudWxsXG4gICAgbGV0IHNlZWRCdW5kbGVGaWxlSWQ6IHN0cmluZyB8IG51bGwgPSBudWxsXG5cbiAgICAvLyBTb3VyY2Ugc2VsZWN0aW9uIGxhZGRlcjogR2l0SHViIGNsb25lIChpZiBDQ1IgY2FuIGFjdHVhbGx5IHB1bGwgaXQpIOKGklxuICAgIC8vIGJ1bmRsZSBmYWxsYmFjayAoaWYgLmdpdCBleGlzdHMpIOKGkiBlbXB0eSBzYW5kYm94LlxuICAgIC8vXG4gICAgLy8gVGhlIHByZWZsaWdodCBpcyB0aGUgc2FtZSBjb2RlIHBhdGggdGhlIGNvbnRhaW5lcidzIGdpdC1wcm94eSBjbG9uZVxuICAgIC8vIHdpbGwgaGl0IChnZXRfZ2l0aHViX2NsaWVudF93aXRoX3VzZXJfYXV0aCDihpIgbm9fc3luY191c2VyX3Rva2VuX2ZvdW5kKS5cbiAgICAvLyA1MCUgb2YgdXNlcnMgd2hvIHJlYWNoIHRoZSBcImluc3RhbGwgR2l0SHViIEFwcFwiIHN0ZXAgbmV2ZXIgZmluaXNoIGl0O1xuICAgIC8vIHdpdGhvdXQgdGhlIHByZWZsaWdodCwgZXZlcnkgb25lIG9mIHRoZW0gZ2V0cyBhIGNvbnRhaW5lciB0aGF0IDQwMXNcbiAgICAvLyBvbiBjbG9uZS4gV2l0aCBpdCwgdGhleSBzaWxlbnRseSBmYWxsIGJhY2sgdG8gYnVuZGxlLlxuICAgIC8vXG4gICAgLy8gQ0NSX0ZPUkNFX0JVTkRMRT0xIHNraXBzIHRoZSBwcmVmbGlnaHQgZW50aXJlbHkg4oCUIHVzZWZ1bCBmb3IgdGVzdGluZ1xuICAgIC8vIG9yIHdoZW4geW91IGtub3cgeW91ciBHaXRIdWIgYXV0aCBpcyBidXN0ZWQuIFJlYWQgaGVyZSAobm90IGluIHRoZVxuICAgIC8vIGNhbGxlcikgc28gaXQgd29ya3MgZm9yIHJlbW90ZS1hZ2VudCB0b28sIG5vdCBqdXN0IC0tcmVtb3RlLlxuXG4gICAgY29uc3QgcmVwb0luZm8gPSBhd2FpdCBkZXRlY3RDdXJyZW50UmVwb3NpdG9yeVdpdGhIb3N0KClcblxuICAgIC8vIEdlbmVyYXRlIHRpdGxlIGFuZCBicmFuY2ggbmFtZSBmb3IgdGhlIHNlc3Npb24uIFNraXAgdGhlIEhhaWt1IGNhbGxcbiAgICAvLyB3aGVuIGJvdGggdGl0bGUgYW5kIG91dGNvbWUgYnJhbmNoIGFyZSBleHBsaWNpdGx5IHByb3ZpZGVkLlxuICAgIGxldCBzZXNzaW9uVGl0bGU6IHN0cmluZ1xuICAgIGxldCBzZXNzaW9uQnJhbmNoOiBzdHJpbmdcbiAgICBpZiAob3B0aW9ucy50aXRsZSAmJiBvcHRpb25zLnJldXNlT3V0Y29tZUJyYW5jaCkge1xuICAgICAgc2Vzc2lvblRpdGxlID0gb3B0aW9ucy50aXRsZVxuICAgICAgc2Vzc2lvbkJyYW5jaCA9IG9wdGlvbnMucmV1c2VPdXRjb21lQnJhbmNoXG4gICAgfSBlbHNlIHtcbiAgICAgIGNvbnN0IGdlbmVyYXRlZCA9IGF3YWl0IGdlbmVyYXRlVGl0bGVBbmRCcmFuY2goXG4gICAgICAgIG9wdGlvbnMuZGVzY3JpcHRpb24gfHwgaW5pdGlhbE1lc3NhZ2UgfHwgJ0JhY2tncm91bmQgdGFzaycsXG4gICAgICAgIHNpZ25hbCxcbiAgICAgIClcbiAgICAgIHNlc3Npb25UaXRsZSA9IG9wdGlvbnMudGl0bGUgfHwgZ2VuZXJhdGVkLnRpdGxlXG4gICAgICBzZXNzaW9uQnJhbmNoID0gb3B0aW9ucy5yZXVzZU91dGNvbWVCcmFuY2ggfHwgZ2VuZXJhdGVkLmJyYW5jaE5hbWVcbiAgICB9XG5cbiAgICAvLyBQcmVmbGlnaHQ6IGRvZXMgQ0NSIGhhdmUgYSB0b2tlbiB0aGF0IGNhbiBjbG9uZSB0aGlzIHJlcG8/XG4gICAgLy8gT25seSBjaGVja2VkIGZvciBnaXRodWIuY29tIOKAlCBHSEVTIG5lZWRzIGdoZV9jb25maWd1cmF0aW9uX2lkIHdoaWNoXG4gICAgLy8gd2UgZG9uJ3QgaGF2ZSwgYW5kIEdIRVMgdXNlcnMgYXJlIHBvd2VyIHVzZXJzIHdobyBwcm9iYWJseSBmaW5pc2hlZFxuICAgIC8vIHNldHVwLiBGb3IgdGhlbSAoYW5kIGZvciBub24tR2l0SHViIGhvc3RzIHRoYXQgcGFyc2VHaXRSZW1vdGVcbiAgICAvLyBzb21laG93IGFjY2VwdGVkKSwgZmFsbCB0aHJvdWdoIG9wdGltaXN0aWNhbGx5OyBpZiB0aGUgYmFja2VuZFxuICAgIC8vIHJlamVjdHMgdGhlIGhvc3QsIGJ1bmRsZSBuZXh0IHRpbWUuXG4gICAgbGV0IGdoVmlhYmxlID0gZmFsc2VcbiAgICBsZXQgc291cmNlUmVhc29uOlxuICAgICAgfCAnZ2l0aHViX3ByZWZsaWdodF9vaydcbiAgICAgIHwgJ2doZXNfb3B0aW1pc3RpYydcbiAgICAgIHwgJ2dpdGh1Yl9wcmVmbGlnaHRfZmFpbGVkJ1xuICAgICAgfCAnbm9fZ2l0aHViX3JlbW90ZSdcbiAgICAgIHwgJ2ZvcmNlZF9idW5kbGUnXG4gICAgICB8ICdub19naXRfYXRfYWxsJyA9ICdub19naXRfYXRfYWxsJ1xuXG4gICAgLy8gZ2l0Um9vdCBnYXRlcyBib3RoIGJ1bmRsZSBjcmVhdGlvbiBhbmQgdGhlIGdhdGUgY2hlY2sgaXRzZWxmIOKAlCBub1xuICAgIC8vIHBvaW50IGF3YWl0aW5nIEdyb3d0aEJvb2sgd2hlbiB0aGVyZSdzIG5vdGhpbmcgdG8gYnVuZGxlLlxuICAgIGNvbnN0IGdpdFJvb3QgPSBmaW5kR2l0Um9vdChnZXRDd2QoKSlcbiAgICBjb25zdCBmb3JjZUJ1bmRsZSA9XG4gICAgICAhb3B0aW9ucy5za2lwQnVuZGxlICYmIGlzRW52VHJ1dGh5KHByb2Nlc3MuZW52LkNDUl9GT1JDRV9CVU5ETEUpXG4gICAgY29uc3QgYnVuZGxlU2VlZEdhdGVPbiA9XG4gICAgICAhb3B0aW9ucy5za2lwQnVuZGxlICYmXG4gICAgICBnaXRSb290ICE9PSBudWxsICYmXG4gICAgICAoaXNFbnZUcnV0aHkocHJvY2Vzcy5lbnYuQ0NSX0VOQUJMRV9CVU5ETEUpIHx8XG4gICAgICAgIChhd2FpdCBjaGVja0dhdGVfQ0FDSEVEX09SX0JMT0NLSU5HKCd0ZW5ndV9jY3JfYnVuZGxlX3NlZWRfZW5hYmxlZCcpKSlcblxuICAgIGlmIChyZXBvSW5mbyAmJiAhZm9yY2VCdW5kbGUpIHtcbiAgICAgIGlmIChyZXBvSW5mby5ob3N0ID09PSAnZ2l0aHViLmNvbScpIHtcbiAgICAgICAgZ2hWaWFibGUgPSBhd2FpdCBjaGVja0dpdGh1YkFwcEluc3RhbGxlZChcbiAgICAgICAgICByZXBvSW5mby5vd25lcixcbiAgICAgICAgICByZXBvSW5mby5uYW1lLFxuICAgICAgICAgIHNpZ25hbCxcbiAgICAgICAgKVxuICAgICAgICBzb3VyY2VSZWFzb24gPSBnaFZpYWJsZVxuICAgICAgICAgID8gJ2dpdGh1Yl9wcmVmbGlnaHRfb2snXG4gICAgICAgICAgOiAnZ2l0aHViX3ByZWZsaWdodF9mYWlsZWQnXG4gICAgICB9IGVsc2Uge1xuICAgICAgICBnaFZpYWJsZSA9IHRydWVcbiAgICAgICAgc291cmNlUmVhc29uID0gJ2doZXNfb3B0aW1pc3RpYydcbiAgICAgIH1cbiAgICB9IGVsc2UgaWYgKGZvcmNlQnVuZGxlKSB7XG4gICAgICBzb3VyY2VSZWFzb24gPSAnZm9yY2VkX2J1bmRsZSdcbiAgICB9IGVsc2UgaWYgKGdpdFJvb3QpIHtcbiAgICAgIHNvdXJjZVJlYXNvbiA9ICdub19naXRodWJfcmVtb3RlJ1xuICAgIH1cblxuICAgIC8vIFByZWZsaWdodCBmYWlsZWQgYnV0IGJ1bmRsZSBpcyBvZmYg4oCUIGZhbGwgdGhyb3VnaCBvcHRpbWlzdGljYWxseSBsaWtlXG4gICAgLy8gcHJlLXByZWZsaWdodCBiZWhhdmlvci4gQmFja2VuZCByZXBvcnRzIHRoZSByZWFsIGF1dGggZXJyb3IuXG4gICAgaWYgKCFnaFZpYWJsZSAmJiAhYnVuZGxlU2VlZEdhdGVPbiAmJiByZXBvSW5mbykge1xuICAgICAgZ2hWaWFibGUgPSB0cnVlXG4gICAgfVxuXG4gICAgaWYgKGdoVmlhYmxlICYmIHJlcG9JbmZvKSB7XG4gICAgICBjb25zdCB7IGhvc3QsIG93bmVyLCBuYW1lIH0gPSByZXBvSW5mb1xuICAgICAgLy8gUmVzb2x2ZSB0aGUgYmFzZSBicmFuY2g6IHByZWZlciBleHBsaWNpdCBicmFuY2hOYW1lLCBmYWxsIGJhY2sgdG8gZGVmYXVsdCBicmFuY2hcbiAgICAgIGNvbnN0IHJldmlzaW9uID1cbiAgICAgICAgb3B0aW9ucy5icmFuY2hOYW1lID8/IChhd2FpdCBnZXREZWZhdWx0QnJhbmNoKCkpID8/IHVuZGVmaW5lZFxuICAgICAgbG9nRm9yRGVidWdnaW5nKFxuICAgICAgICBgW3RlbGVwb3J0VG9SZW1vdGVdIEdpdCBzb3VyY2U6ICR7aG9zdH0vJHtvd25lcn0vJHtuYW1lfSwgcmV2aXNpb246ICR7cmV2aXNpb24gPz8gJ25vbmUnfWAsXG4gICAgICApXG4gICAgICBnaXRTb3VyY2UgPSB7XG4gICAgICAgIHR5cGU6ICdnaXRfcmVwb3NpdG9yeScsXG4gICAgICAgIHVybDogYGh0dHBzOi8vJHtob3N0fS8ke293bmVyfS8ke25hbWV9YCxcbiAgICAgICAgLy8gVGhlIHJldmlzaW9uIHNwZWNpZmllcyB3aGljaCByZWYgdG8gY2hlY2tvdXQgYXMgdGhlIGJhc2UgYnJhbmNoXG4gICAgICAgIHJldmlzaW9uLFxuICAgICAgICAuLi4ob3B0aW9ucy5yZXVzZU91dGNvbWVCcmFuY2ggJiYge1xuICAgICAgICAgIGFsbG93X3VucmVzdHJpY3RlZF9naXRfcHVzaDogdHJ1ZSxcbiAgICAgICAgfSksXG4gICAgICB9XG4gICAgICAvLyB0eXBlOiAnZ2l0aHViJyBpcyB1c2VkIGZvciBhbGwgR2l0SHViLWNvbXBhdGlibGUgaG9zdHMgKGdpdGh1Yi5jb20gYW5kIEdIRSkuXG4gICAgICAvLyBUaGUgQ0xJIGNhbid0IGRpc3Rpbmd1aXNoIEdIRSBmcm9tIG5vbi1HaXRIdWIgaG9zdHMgKEdpdExhYiwgQml0YnVja2V0KVxuICAgICAgLy8gY2xpZW50LXNpZGUg4oCUIHRoZSBiYWNrZW5kIHZhbGlkYXRlcyB0aGUgVVJMIGFnYWluc3QgY29uZmlndXJlZCBHSEUgaW5zdGFuY2VzXG4gICAgICAvLyBhbmQgaWdub3JlcyBnaXRfaW5mbyBmb3IgdW5yZWNvZ25pemVkIGhvc3RzLlxuICAgICAgZ2l0T3V0Y29tZSA9IHtcbiAgICAgICAgdHlwZTogJ2dpdF9yZXBvc2l0b3J5JyxcbiAgICAgICAgZ2l0X2luZm86IHtcbiAgICAgICAgICB0eXBlOiAnZ2l0aHViJyxcbiAgICAgICAgICByZXBvOiBgJHtvd25lcn0vJHtuYW1lfWAsXG4gICAgICAgICAgYnJhbmNoZXM6IFtzZXNzaW9uQnJhbmNoXSxcbiAgICAgICAgfSxcbiAgICAgIH1cbiAgICB9XG5cbiAgICAvLyBCdW5kbGUgZmFsbGJhY2suIE9ubHkgdHJ5IGJ1bmRsZSBpZiBHaXRIdWIgd2Fzbid0IHZpYWJsZSwgdGhlIGdhdGUgaXNcbiAgICAvLyBvbiwgYW5kIHRoZXJlJ3MgYSAuZ2l0LyB0byBidW5kbGUgZnJvbS4gUmVhY2hpbmcgaGVyZSB3aXRoXG4gICAgLy8gZ2hWaWFibGU9ZmFsc2UgYW5kIHJlcG9JbmZvIG5vbi1udWxsIG1lYW5zIHRoZSBwcmVmbGlnaHQgZmFpbGVkIOKAlFxuICAgIC8vIC5naXQgZGVmaW5pdGVseSBleGlzdHMgKGRldGVjdEN1cnJlbnRSZXBvc2l0b3J5V2l0aEhvc3QgcmVhZCB0aGVcbiAgICAvLyByZW1vdGUgZnJvbSBpdCkuXG4gICAgaWYgKCFnaXRTb3VyY2UgJiYgYnVuZGxlU2VlZEdhdGVPbikge1xuICAgICAgbG9nRm9yRGVidWdnaW5nKGBbdGVsZXBvcnRUb1JlbW90ZV0gQnVuZGxpbmcgKHJlYXNvbjogJHtzb3VyY2VSZWFzb259KWApXG4gICAgICBjb25zdCBidW5kbGUgPSBhd2FpdCBjcmVhdGVBbmRVcGxvYWRHaXRCdW5kbGUoXG4gICAgICAgIHtcbiAgICAgICAgICBvYXV0aFRva2VuOiBhY2Nlc3NUb2tlbixcbiAgICAgICAgICBzZXNzaW9uSWQ6IGdldFNlc3Npb25JZCgpLFxuICAgICAgICAgIGJhc2VVcmw6IGdldE9hdXRoQ29uZmlnKCkuQkFTRV9BUElfVVJMLFxuICAgICAgICB9LFxuICAgICAgICB7IHNpZ25hbCB9LFxuICAgICAgKVxuICAgICAgaWYgKCFidW5kbGUuc3VjY2Vzcykge1xuICAgICAgICBsb2dFcnJvcihuZXcgRXJyb3IoYEJ1bmRsZSB1cGxvYWQgZmFpbGVkOiAke2J1bmRsZS5lcnJvcn1gKSlcbiAgICAgICAgLy8gT25seSBzdGVlciB1c2VycyB0byBHaXRIdWIgc2V0dXAgd2hlbiB0aGVyZSdzIGEgcmVtb3RlIHRvIGNsb25lIGZyb20uXG4gICAgICAgIGNvbnN0IHNldHVwID0gcmVwb0luZm9cbiAgICAgICAgICA/ICcuIFBsZWFzZSBzZXR1cCBHaXRIdWIgb24gaHR0cHM6Ly9jbGF1ZGUuYWkvY29kZSdcbiAgICAgICAgICA6ICcnXG4gICAgICAgIGxldCBtc2c6IHN0cmluZ1xuICAgICAgICBzd2l0Y2ggKGJ1bmRsZS5mYWlsUmVhc29uKSB7XG4gICAgICAgICAgY2FzZSAnZW1wdHlfcmVwbyc6XG4gICAgICAgICAgICBtc2cgPVxuICAgICAgICAgICAgICAnUmVwb3NpdG9yeSBoYXMgbm8gY29tbWl0cyDigJQgcnVuIGBnaXQgYWRkIC4gJiYgZ2l0IGNvbW1pdCAtbSBcImluaXRpYWxcImAgdGhlbiByZXRyeSdcbiAgICAgICAgICAgIGJyZWFrXG4gICAgICAgICAgY2FzZSAndG9vX2xhcmdlJzpcbiAgICAgICAgICAgIG1zZyA9IGBSZXBvIGlzIHRvbyBsYXJnZSB0byB0ZWxlcG9ydCR7c2V0dXB9YFxuICAgICAgICAgICAgYnJlYWtcbiAgICAgICAgICBjYXNlICdnaXRfZXJyb3InOlxuICAgICAgICAgICAgbXNnID0gYEZhaWxlZCB0byBjcmVhdGUgZ2l0IGJ1bmRsZSAoJHtidW5kbGUuZXJyb3J9KSR7c2V0dXB9YFxuICAgICAgICAgICAgYnJlYWtcbiAgICAgICAgICBjYXNlIHVuZGVmaW5lZDpcbiAgICAgICAgICAgIG1zZyA9IGBCdW5kbGUgdXBsb2FkIGZhaWxlZDogJHtidW5kbGUuZXJyb3J9JHtzZXR1cH1gXG4gICAgICAgICAgICBicmVha1xuICAgICAgICAgIGRlZmF1bHQ6IHtcbiAgICAgICAgICAgIGNvbnN0IF9leGhhdXN0aXZlOiBuZXZlciA9IGJ1bmRsZS5mYWlsUmVhc29uXG4gICAgICAgICAgICB2b2lkIF9leGhhdXN0aXZlXG4gICAgICAgICAgICBtc2cgPSBgQnVuZGxlIHVwbG9hZCBmYWlsZWQ6ICR7YnVuZGxlLmVycm9yfWBcbiAgICAgICAgICB9XG4gICAgICAgIH1cbiAgICAgICAgb3B0aW9ucy5vbkJ1bmRsZUZhaWw/Lihtc2cpXG4gICAgICAgIHJldHVybiBudWxsXG4gICAgICB9XG4gICAgICBzZWVkQnVuZGxlRmlsZUlkID0gYnVuZGxlLmZpbGVJZFxuICAgICAgbG9nRXZlbnQoJ3Rlbmd1X3RlbGVwb3J0X2J1bmRsZV9tb2RlJywge1xuICAgICAgICBzaXplX2J5dGVzOiBidW5kbGUuYnVuZGxlU2l6ZUJ5dGVzLFxuICAgICAgICBzY29wZTpcbiAgICAgICAgICBidW5kbGUuc2NvcGUgYXMgQW5hbHl0aWNzTWV0YWRhdGFfSV9WRVJJRklFRF9USElTX0lTX05PVF9DT0RFX09SX0ZJTEVQQVRIUyxcbiAgICAgICAgaGFzX3dpcDogYnVuZGxlLmhhc1dpcCxcbiAgICAgICAgcmVhc29uOlxuICAgICAgICAgIHNvdXJjZVJlYXNvbiBhcyBBbmFseXRpY3NNZXRhZGF0YV9JX1ZFUklGSUVEX1RISVNfSVNfTk9UX0NPREVfT1JfRklMRVBBVEhTLFxuICAgICAgfSlcbiAgICB9XG5cbiAgICBsb2dFdmVudCgndGVuZ3VfdGVsZXBvcnRfc291cmNlX2RlY2lzaW9uJywge1xuICAgICAgcmVhc29uOlxuICAgICAgICBzb3VyY2VSZWFzb24gYXMgQW5hbHl0aWNzTWV0YWRhdGFfSV9WRVJJRklFRF9USElTX0lTX05PVF9DT0RFX09SX0ZJTEVQQVRIUyxcbiAgICAgIHBhdGg6IChnaXRTb3VyY2VcbiAgICAgICAgPyAnZ2l0aHViJ1xuICAgICAgICA6IHNlZWRCdW5kbGVGaWxlSWRcbiAgICAgICAgICA/ICdidW5kbGUnXG4gICAgICAgICAgOiAnZW1wdHknKSBhcyBBbmFseXRpY3NNZXRhZGF0YV9JX1ZFUklGSUVEX1RISVNfSVNfTk9UX0NPREVfT1JfRklMRVBBVEhTLFxuICAgIH0pXG5cbiAgICBpZiAoIWdpdFNvdXJjZSAmJiAhc2VlZEJ1bmRsZUZpbGVJZCkge1xuICAgICAgbG9nRm9yRGVidWdnaW5nKFxuICAgICAgICAnW3RlbGVwb3J0VG9SZW1vdGVdIE5vIHJlcG9zaXRvcnkgZGV0ZWN0ZWQg4oCUIHNlc3Npb24gd2lsbCBoYXZlIGFuIGVtcHR5IHNhbmRib3gnLFxuICAgICAgKVxuICAgIH1cblxuICAgIC8vIEZldGNoIGF2YWlsYWJsZSBlbnZpcm9ubWVudHNcbiAgICBsZXQgZW52aXJvbm1lbnRzID0gYXdhaXQgZmV0Y2hFbnZpcm9ubWVudHMoKVxuICAgIGlmICghZW52aXJvbm1lbnRzIHx8IGVudmlyb25tZW50cy5sZW5ndGggPT09IDApIHtcbiAgICAgIGxvZ0Vycm9yKG5ldyBFcnJvcignTm8gZW52aXJvbm1lbnRzIGF2YWlsYWJsZSBmb3Igc2Vzc2lvbiBjcmVhdGlvbicpKVxuICAgICAgcmV0dXJuIG51bGxcbiAgICB9XG5cbiAgICBsb2dGb3JEZWJ1Z2dpbmcoXG4gICAgICBgQXZhaWxhYmxlIGVudmlyb25tZW50czogJHtlbnZpcm9ubWVudHMubWFwKGUgPT4gYCR7ZS5lbnZpcm9ubWVudF9pZH0gKCR7ZS5uYW1lfSwgJHtlLmtpbmR9KWApLmpvaW4oJywgJyl9YCxcbiAgICApXG5cbiAgICAvLyBTZWxlY3QgZW52aXJvbm1lbnQgYmFzZWQgb24gc2V0dGluZ3MsIHRoZW4gYW50aHJvcGljX2Nsb3VkIHByZWZlcmVuY2UsIHRoZW4gZmlyc3QgYXZhaWxhYmxlLlxuICAgIC8vIFByZWZlciBhbnRocm9waWNfY2xvdWQgZW52aXJvbm1lbnRzIG92ZXIgYnlvYzogYW50aHJvcGljX2Nsb3VkIGVudmlyb25tZW50cyAoZS5nLiBcIkRlZmF1bHRcIilcbiAgICAvLyBhcmUgdGhlIHN0YW5kYXJkIGNvbXB1dGUgZW52aXJvbm1lbnRzIHdpdGggZnVsbCByZXBvIGFjY2Vzcywgd2hlcmVhcyBieW9jIGVudmlyb25tZW50c1xuICAgIC8vIChlLmcuIFwibW9ub3JlcG9cIikgYXJlIHVzZXItb3duZWQgY29tcHV0ZSB0aGF0IG1heSBub3Qgc3VwcG9ydCB0aGUgY3VycmVudCByZXBvc2l0b3J5LlxuICAgIGNvbnN0IHNldHRpbmdzID0gZ2V0U2V0dGluZ3NfREVQUkVDQVRFRCgpXG4gICAgY29uc3QgZGVmYXVsdEVudmlyb25tZW50SWQgPSBvcHRpb25zLnVzZURlZmF1bHRFbnZpcm9ubWVudFxuICAgICAgPyB1bmRlZmluZWRcbiAgICAgIDogc2V0dGluZ3M/LnJlbW90ZT8uZGVmYXVsdEVudmlyb25tZW50SWRcbiAgICBsZXQgY2xvdWRFbnYgPSBlbnZpcm9ubWVudHMuZmluZChlbnYgPT4gZW52LmtpbmQgPT09ICdhbnRocm9waWNfY2xvdWQnKVxuICAgIC8vIFdoZW4gdGhlIGNhbGxlciBvcHRzIG91dCBvZiB0aGVpciBjb25maWd1cmVkIGRlZmF1bHQsIGRvIG5vdCBmYWxsXG4gICAgLy8gdGhyb3VnaCB0byBhIEJZT0MgZW52IHRoYXQgbWF5IG5vdCBzdXBwb3J0IHRoZSBjdXJyZW50IHJlcG8gb3IgdGhlXG4gICAgLy8gcmVxdWVzdGVkIHBlcm1pc3Npb24gbW9kZS4gUmV0cnkgb25jZSBmb3IgZXZlbnR1YWwgY29uc2lzdGVuY3ksXG4gICAgLy8gdGhlbiBmYWlsIGxvdWRseS5cbiAgICBpZiAob3B0aW9ucy51c2VEZWZhdWx0RW52aXJvbm1lbnQgJiYgIWNsb3VkRW52KSB7XG4gICAgICBsb2dGb3JEZWJ1Z2dpbmcoXG4gICAgICAgIGBObyBhbnRocm9waWNfY2xvdWQgaW4gZW52IGxpc3QgKCR7ZW52aXJvbm1lbnRzLmxlbmd0aH0gZW52cyk7IHJldHJ5aW5nIGZldGNoRW52aXJvbm1lbnRzYCxcbiAgICAgIClcbiAgICAgIGNvbnN0IHJldHJpZWQgPSBhd2FpdCBmZXRjaEVudmlyb25tZW50cygpXG4gICAgICBjbG91ZEVudiA9IHJldHJpZWQ/LmZpbmQoZW52ID0+IGVudi5raW5kID09PSAnYW50aHJvcGljX2Nsb3VkJylcbiAgICAgIGlmICghY2xvdWRFbnYpIHtcbiAgICAgICAgbG9nRXJyb3IoXG4gICAgICAgICAgbmV3IEVycm9yKFxuICAgICAgICAgICAgYE5vIGFudGhyb3BpY19jbG91ZCBlbnZpcm9ubWVudCBhdmFpbGFibGUgYWZ0ZXIgcmV0cnkgKGdvdDogJHsocmV0cmllZCA/PyBlbnZpcm9ubWVudHMpLm1hcChlID0+IGAke2UubmFtZX0gKCR7ZS5raW5kfSlgKS5qb2luKCcsICcpfSkuIFNpbGVudCBieW9jIGZhbGx0aHJvdWdoIHdvdWxkIGxhdW5jaCBpbnRvIGEgZGVhZCBlbnYg4oCUIGZhaWwgZmFzdCBpbnN0ZWFkLmAsXG4gICAgICAgICAgKSxcbiAgICAgICAgKVxuICAgICAgICByZXR1cm4gbnVsbFxuICAgICAgfVxuICAgICAgaWYgKHJldHJpZWQpIGVudmlyb25tZW50cyA9IHJldHJpZWRcbiAgICB9XG4gICAgY29uc3Qgc2VsZWN0ZWRFbnZpcm9ubWVudCA9XG4gICAgICAoZGVmYXVsdEVudmlyb25tZW50SWQgJiZcbiAgICAgICAgZW52aXJvbm1lbnRzLmZpbmQoXG4gICAgICAgICAgZW52ID0+IGVudi5lbnZpcm9ubWVudF9pZCA9PT0gZGVmYXVsdEVudmlyb25tZW50SWQsXG4gICAgICAgICkpIHx8XG4gICAgICBjbG91ZEVudiB8fFxuICAgICAgZW52aXJvbm1lbnRzLmZpbmQoZW52ID0+IGVudi5raW5kICE9PSAnYnJpZGdlJykgfHxcbiAgICAgIGVudmlyb25tZW50c1swXVxuXG4gICAgaWYgKCFzZWxlY3RlZEVudmlyb25tZW50KSB7XG4gICAgICBsb2dFcnJvcihuZXcgRXJyb3IoJ05vIGVudmlyb25tZW50cyBhdmFpbGFibGUgZm9yIHNlc3Npb24gY3JlYXRpb24nKSlcbiAgICAgIHJldHVybiBudWxsXG4gICAgfVxuXG4gICAgaWYgKGRlZmF1bHRFbnZpcm9ubWVudElkKSB7XG4gICAgICBjb25zdCBtYXRjaGVkRGVmYXVsdCA9XG4gICAgICAgIHNlbGVjdGVkRW52aXJvbm1lbnQuZW52aXJvbm1lbnRfaWQgPT09IGRlZmF1bHRFbnZpcm9ubWVudElkXG4gICAgICBsb2dGb3JEZWJ1Z2dpbmcoXG4gICAgICAgIG1hdGNoZWREZWZhdWx0XG4gICAgICAgICAgPyBgVXNpbmcgY29uZmlndXJlZCBkZWZhdWx0IGVudmlyb25tZW50OiAke2RlZmF1bHRFbnZpcm9ubWVudElkfWBcbiAgICAgICAgICA6IGBDb25maWd1cmVkIGRlZmF1bHQgZW52aXJvbm1lbnQgJHtkZWZhdWx0RW52aXJvbm1lbnRJZH0gbm90IGZvdW5kLCB1c2luZyBmaXJzdCBhdmFpbGFibGVgLFxuICAgICAgKVxuICAgIH1cblxuICAgIGNvbnN0IGVudmlyb25tZW50SWQgPSBzZWxlY3RlZEVudmlyb25tZW50LmVudmlyb25tZW50X2lkXG4gICAgbG9nRm9yRGVidWdnaW5nKFxuICAgICAgYFNlbGVjdGVkIGVudmlyb25tZW50OiAke2Vudmlyb25tZW50SWR9ICgke3NlbGVjdGVkRW52aXJvbm1lbnQubmFtZX0sICR7c2VsZWN0ZWRFbnZpcm9ubWVudC5raW5kfSlgLFxuICAgIClcblxuICAgIC8vIFByZXBhcmUgQVBJIHJlcXVlc3QgZm9yIFNlc3Npb25zIEFQSVxuICAgIGNvbnN0IHVybCA9IGAke2dldE9hdXRoQ29uZmlnKCkuQkFTRV9BUElfVVJMfS92MS9zZXNzaW9uc2BcblxuICAgIGNvbnN0IGhlYWRlcnMgPSB7XG4gICAgICAuLi5nZXRPQXV0aEhlYWRlcnMoYWNjZXNzVG9rZW4pLFxuICAgICAgJ2FudGhyb3BpYy1iZXRhJzogJ2Njci1ieW9jLTIwMjUtMDctMjknLFxuICAgICAgJ3gtb3JnYW5pemF0aW9uLXV1aWQnOiBvcmdVVUlELFxuICAgIH1cblxuICAgIGNvbnN0IHNlc3Npb25Db250ZXh0ID0ge1xuICAgICAgc291cmNlczogZ2l0U291cmNlID8gW2dpdFNvdXJjZV0gOiBbXSxcbiAgICAgIC4uLihzZWVkQnVuZGxlRmlsZUlkICYmIHsgc2VlZF9idW5kbGVfZmlsZV9pZDogc2VlZEJ1bmRsZUZpbGVJZCB9KSxcbiAgICAgIG91dGNvbWVzOiBnaXRPdXRjb21lID8gW2dpdE91dGNvbWVdIDogW10sXG4gICAgICBtb2RlbDogb3B0aW9ucy5tb2RlbCA/PyBnZXRNYWluTG9vcE1vZGVsKCksXG4gICAgICAuLi4ob3B0aW9ucy5yZXVzZU91dGNvbWVCcmFuY2ggJiYgeyByZXVzZV9vdXRjb21lX2JyYW5jaGVzOiB0cnVlIH0pLFxuICAgICAgLi4uKG9wdGlvbnMuZ2l0aHViUHIgJiYgeyBnaXRodWJfcHI6IG9wdGlvbnMuZ2l0aHViUHIgfSksXG4gICAgfVxuXG4gICAgLy8gQ3JlYXRlQ0NSU2Vzc2lvblBheWxvYWQgaGFzIG5vIHBlcm1pc3Npb25fbW9kZSBmaWVsZCDigJQgYSB0b3AtbGV2ZWxcbiAgICAvLyBib2R5IGVudHJ5IGlzIHNpbGVudGx5IGRyb3BwZWQgYnkgdGhlIHByb3RvIHBhcnNlciBzZXJ2ZXItc2lkZS5cbiAgICAvLyBJbnN0ZWFkIHByZXBlbmQgYSBzZXRfcGVybWlzc2lvbl9tb2RlIGNvbnRyb2xfcmVxdWVzdCBldmVudC4gSW5pdGlhbFxuICAgIC8vIGV2ZW50cyBhcmUgd3JpdHRlbiB0byB0aHJlYWRzdG9yZSBiZWZvcmUgdGhlIGNvbnRhaW5lciBjb25uZWN0cywgc29cbiAgICAvLyB0aGUgQ0xJIGFwcGxpZXMgdGhlIG1vZGUgYmVmb3JlIHRoZSBmaXJzdCB1c2VyIHR1cm4g4oCUIG5vIHJlYWRpbmVzcyByYWNlLlxuICAgIGNvbnN0IGV2ZW50czogQXJyYXk8eyB0eXBlOiAnZXZlbnQnOyBkYXRhOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiB9PiA9IFtdXG4gICAgaWYgKG9wdGlvbnMucGVybWlzc2lvbk1vZGUpIHtcbiAgICAgIGV2ZW50cy5wdXNoKHtcbiAgICAgICAgdHlwZTogJ2V2ZW50JyxcbiAgICAgICAgZGF0YToge1xuICAgICAgICAgIHR5cGU6ICdjb250cm9sX3JlcXVlc3QnLFxuICAgICAgICAgIHJlcXVlc3RfaWQ6IGBzZXQtbW9kZS0ke3JhbmRvbVVVSUQoKX1gLFxuICAgICAgICAgIHJlcXVlc3Q6IHtcbiAgICAgICAgICAgIHN1YnR5cGU6ICdzZXRfcGVybWlzc2lvbl9tb2RlJyxcbiAgICAgICAgICAgIG1vZGU6IG9wdGlvbnMucGVybWlzc2lvbk1vZGUsXG4gICAgICAgICAgICB1bHRyYXBsYW46IG9wdGlvbnMudWx0cmFwbGFuLFxuICAgICAgICAgIH0sXG4gICAgICAgIH0sXG4gICAgICB9KVxuICAgIH1cbiAgICBpZiAoaW5pdGlhbE1lc3NhZ2UpIHtcbiAgICAgIGV2ZW50cy5wdXNoKHtcbiAgICAgICAgdHlwZTogJ2V2ZW50JyxcbiAgICAgICAgZGF0YToge1xuICAgICAgICAgIHV1aWQ6IHJhbmRvbVVVSUQoKSxcbiAgICAgICAgICBzZXNzaW9uX2lkOiAnJyxcbiAgICAgICAgICB0eXBlOiAndXNlcicsXG4gICAgICAgICAgcGFyZW50X3Rvb2xfdXNlX2lkOiBudWxsLFxuICAgICAgICAgIG1lc3NhZ2U6IHtcbiAgICAgICAgICAgIHJvbGU6ICd1c2VyJyxcbiAgICAgICAgICAgIGNvbnRlbnQ6IGluaXRpYWxNZXNzYWdlLFxuICAgICAgICAgIH0sXG4gICAgICAgIH0sXG4gICAgICB9KVxuICAgIH1cblxuICAgIGNvbnN0IHJlcXVlc3RCb2R5ID0ge1xuICAgICAgdGl0bGU6IG9wdGlvbnMudWx0cmFwbGFuID8gYHVsdHJhcGxhbjogJHtzZXNzaW9uVGl0bGV9YCA6IHNlc3Npb25UaXRsZSxcbiAgICAgIGV2ZW50cyxcbiAgICAgIHNlc3Npb25fY29udGV4dDogc2Vzc2lvbkNvbnRleHQsXG4gICAgICBlbnZpcm9ubWVudF9pZDogZW52aXJvbm1lbnRJZCxcbiAgICB9XG5cbiAgICBsb2dGb3JEZWJ1Z2dpbmcoXG4gICAgICBgQ3JlYXRpbmcgc2Vzc2lvbiB3aXRoIHBheWxvYWQ6ICR7anNvblN0cmluZ2lmeShyZXF1ZXN0Qm9keSwgbnVsbCwgMil9YCxcbiAgICApXG5cbiAgICAvLyBNYWtlIEFQSSBjYWxsXG4gICAgY29uc3QgcmVzcG9uc2UgPSBhd2FpdCBheGlvcy5wb3N0KHVybCwgcmVxdWVzdEJvZHksIHsgaGVhZGVycywgc2lnbmFsIH0pXG4gICAgY29uc3QgaXNTdWNjZXNzID0gcmVzcG9uc2Uuc3RhdHVzID09PSAyMDAgfHwgcmVzcG9uc2Uuc3RhdHVzID09PSAyMDFcblxuICAgIGlmICghaXNTdWNjZXNzKSB7XG4gICAgICBsb2dFcnJvcihcbiAgICAgICAgbmV3IEVycm9yKFxuICAgICAgICAgIGBBUEkgcmVxdWVzdCBmYWlsZWQgd2l0aCBzdGF0dXMgJHtyZXNwb25zZS5zdGF0dXN9OiAke3Jlc3BvbnNlLnN0YXR1c1RleHR9XFxuXFxuUmVzcG9uc2UgZGF0YTogJHtqc29uU3RyaW5naWZ5KHJlc3BvbnNlLmRhdGEsIG51bGwsIDIpfWAsXG4gICAgICAgICksXG4gICAgICApXG4gICAgICByZXR1cm4gbnVsbFxuICAgIH1cblxuICAgIC8vIFBhcnNlIHJlc3BvbnNlIGFzIFNlc3Npb25SZXNvdXJjZVxuICAgIGNvbnN0IHNlc3Npb25EYXRhID0gcmVzcG9uc2UuZGF0YSBhcyBTZXNzaW9uUmVzb3VyY2VcbiAgICBpZiAoIXNlc3Npb25EYXRhIHx8IHR5cGVvZiBzZXNzaW9uRGF0YS5pZCAhPT0gJ3N0cmluZycpIHtcbiAgICAgIGxvZ0Vycm9yKFxuICAgICAgICBuZXcgRXJyb3IoXG4gICAgICAgICAgYENhbm5vdCBkZXRlcm1pbmUgc2Vzc2lvbiBJRCBmcm9tIEFQSSByZXNwb25zZTogJHtqc29uU3RyaW5naWZ5KHJlc3BvbnNlLmRhdGEpfWAsXG4gICAgICAgICksXG4gICAgICApXG4gICAgICByZXR1cm4gbnVsbFxuICAgIH1cblxuICAgIGxvZ0ZvckRlYnVnZ2luZyhgU3VjY2Vzc2Z1bGx5IGNyZWF0ZWQgcmVtb3RlIHNlc3Npb246ICR7c2Vzc2lvbkRhdGEuaWR9YClcbiAgICByZXR1cm4ge1xuICAgICAgaWQ6IHNlc3Npb25EYXRhLmlkLFxuICAgICAgdGl0bGU6IHNlc3Npb25EYXRhLnRpdGxlIHx8IHJlcXVlc3RCb2R5LnRpdGxlLFxuICAgIH1cbiAgfSBjYXRjaCAoZXJyb3IpIHtcbiAgICBjb25zdCBlcnIgPSB0b0Vycm9yKGVycm9yKVxuICAgIGxvZ0Vycm9yKGVycilcbiAgICByZXR1cm4gbnVsbFxuICB9XG59XG5cbi8qKlxuICogQmVzdC1lZmZvcnQgc2Vzc2lvbiBhcmNoaXZlLiBQT1NUIC92MS9zZXNzaW9ucy97aWR9L2FyY2hpdmUgaGFzIG5vXG4gKiBydW5uaW5nLXN0YXR1cyBjaGVjayAodW5saWtlIERFTEVURSB3aGljaCA0MDlzIG9uIFJVTk5JTkcpLCBzbyBpdCB3b3Jrc1xuICogbWlkLWltcGxlbWVudGF0aW9uLiBBcmNoaXZlZCBzZXNzaW9ucyByZWplY3QgbmV3IGV2ZW50cyAoc2VuZF9ldmVudHMuZ28pLFxuICogc28gdGhlIHJlbW90ZSBzdG9wcyBvbiBpdHMgbmV4dCB3cml0ZS4gNDA5IChhbHJlYWR5IGFyY2hpdmVkKSB0cmVhdGVkIGFzXG4gKiBzdWNjZXNzLiBGaXJlLWFuZC1mb3JnZXQ7IGZhaWx1cmUgbGVha3MgYSB2aXNpYmxlIHNlc3Npb24gdW50aWwgdGhlXG4gKiByZWFwZXIgY29sbGVjdHMgaXQuXG4gKi9cbmV4cG9ydCBhc3luYyBmdW5jdGlvbiBhcmNoaXZlUmVtb3RlU2Vzc2lvbihzZXNzaW9uSWQ6IHN0cmluZyk6IFByb21pc2U8dm9pZD4ge1xuICBjb25zdCBhY2Nlc3NUb2tlbiA9IGdldENsYXVkZUFJT0F1dGhUb2tlbnMoKT8uYWNjZXNzVG9rZW5cbiAgaWYgKCFhY2Nlc3NUb2tlbikgcmV0dXJuXG4gIGNvbnN0IG9yZ1VVSUQgPSBhd2FpdCBnZXRPcmdhbml6YXRpb25VVUlEKClcbiAgaWYgKCFvcmdVVUlEKSByZXR1cm5cbiAgY29uc3QgaGVhZGVycyA9IHtcbiAgICAuLi5nZXRPQXV0aEhlYWRlcnMoYWNjZXNzVG9rZW4pLFxuICAgICdhbnRocm9waWMtYmV0YSc6ICdjY3ItYnlvYy0yMDI1LTA3LTI5JyxcbiAgICAneC1vcmdhbml6YXRpb24tdXVpZCc6IG9yZ1VVSUQsXG4gIH1cbiAgY29uc3QgdXJsID0gYCR7Z2V0T2F1dGhDb25maWcoKS5CQVNFX0FQSV9VUkx9L3YxL3Nlc3Npb25zLyR7c2Vzc2lvbklkfS9hcmNoaXZlYFxuICB0cnkge1xuICAgIGNvbnN0IHJlc3AgPSBhd2FpdCBheGlvcy5wb3N0KFxuICAgICAgdXJsLFxuICAgICAge30sXG4gICAgICB7IGhlYWRlcnMsIHRpbWVvdXQ6IDEwMDAwLCB2YWxpZGF0ZVN0YXR1czogcyA9PiBzIDwgNTAwIH0sXG4gICAgKVxuICAgIGlmIChyZXNwLnN0YXR1cyA9PT0gMjAwIHx8IHJlc3Auc3RhdHVzID09PSA0MDkpIHtcbiAgICAgIGxvZ0ZvckRlYnVnZ2luZyhgW2FyY2hpdmVSZW1vdGVTZXNzaW9uXSBhcmNoaXZlZCAke3Nlc3Npb25JZH1gKVxuICAgIH0gZWxzZSB7XG4gICAgICBsb2dGb3JEZWJ1Z2dpbmcoXG4gICAgICAgIGBbYXJjaGl2ZVJlbW90ZVNlc3Npb25dICR7c2Vzc2lvbklkfSBmYWlsZWQgJHtyZXNwLnN0YXR1c306ICR7anNvblN0cmluZ2lmeShyZXNwLmRhdGEpfWAsXG4gICAgICApXG4gICAgfVxuICB9IGNhdGNoIChlcnIpIHtcbiAgICBsb2dFcnJvcihlcnIpXG4gIH1cbn1cbiJdLCJtYXBwaW5ncyI6IkFBQUEsT0FBT0EsS0FBSyxNQUFNLE9BQU87QUFDekIsT0FBT0MsS0FBSyxNQUFNLE9BQU87QUFDekIsU0FBU0MsVUFBVSxRQUFRLFFBQVE7QUFDbkMsT0FBT0MsS0FBSyxNQUFNLE9BQU87QUFDekIsU0FBU0MsY0FBYyxFQUFFQyxZQUFZLFFBQVEsd0JBQXdCO0FBQ3JFLFNBQVNDLDRCQUE0QixRQUFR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
/**
 * Intended environment surface for this project.
 * Agents never receive process.env; only the server reads these keys.
 * Keep this list in sync with `.env.example` and load-env consumers.
 */
export const INTENDED_ENV_KEYS = [
  'AGENT_OFFICE_REPO_ROOT',
  'AGENT_OFFICE_HOME',
  'AGENT_OFFICE_HOST',
  'AGENT_OFFICE_PORT',
  'AGENT_OFFICE_ALLOW_REMOTE',
  'AGENT_OFFICE_MODEL',
  'AGENT_OFFICE_SLACK_WEBHOOK_URL',
  'DODAT_SLACK_WEBHOOK_URL',
] as const;

export type IntendedEnvKey = (typeof INTENDED_ENV_KEYS)[number];

/** Keys that may leave the machine (webhook destinations etc.). */
export const EGRESS_RELATED_ENV_KEYS = [
  'AGENT_OFFICE_SLACK_WEBHOOK_URL',
  'DODAT_SLACK_WEBHOOK_URL',
] as const;

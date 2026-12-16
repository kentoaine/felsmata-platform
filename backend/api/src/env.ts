import type { CallScheduler } from "./scheduler";

export interface Env {
  SLACK_CLIENT_ID?: string;
  SLACK_CLIENT_SECRET?: string;
  SLACK_TOKEN_KEY?: string;
  /**
   * Slack のトークンの読み出し・書き込み（導入）・無効化と、投稿先の設定（fm_group_slack_token・fm_group_slack_complete・
   * fm_group_slack_disable・fm_group_slack_set_channel）にだけ使う。ほかの経路では使わない。
   */
  SUPABASE_SERVICE_ROLE_KEY?: string;
  BUTCHINGU_WEB_ORIGINS?: string;
  TIME_ZONE: string;
  SUPABASE_URL: string;
  SUPABASE_PUBLISHABLE_KEY: string;
  APNS_VOIP_TOPIC: string;
  APNS_TOPIC: string;
  APNS_PRIVATE_KEY: string;
  APNS_KEY_ID: string;
  APNS_TEAM_ID: string;
  OPENAI_API_KEY: string;
  OPENAI_MODEL: string;
  ANTHROPIC_API_KEY?: string;
  ANTHROPIC_MODEL?: string;
  TYPESAFE_API_KEY?: string;
  JEV_MODEL?: string;
  SARASHINA_API_KEY?: string;
  ELEVENLABS_API_KEY: string;
  ELEVENLABS_AGENT_ID: string;
  OURA_CLIENT_ID: string;
  OURA_CLIENT_SECRET: string;
  NOTION_CLIENT_ID?: string;
  NOTION_CLIENT_SECRET?: string;
  CALL_SCHEDULER: DurableObjectNamespace<CallScheduler>;
  OAUTH_LIMITER: RateLimit;
  OAUTH_CODE_HMAC_KEY: string;
  GROUP_LIMITER: RateLimit;
}

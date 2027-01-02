import type { CallScheduler } from "./calls/scheduling/scheduler";
import type { CallBrain } from "./calls/brain/call-brain";

export interface Env {
  SLACK_CLIENT_ID?: string;
  SLACK_CLIENT_SECRET?: string;
  SLACK_SIGNING_SECRET?: string;
  SLACK_TOKEN_KEY?: string;
  DISCORD_CLIENT_ID?: string;
  DISCORD_CLIENT_SECRET?: string;
  DISCORD_BOT_TOKEN?: string;
  LINE_CHANNEL_SECRET?: string;
  LINE_CHANNEL_ACCESS_TOKEN?: string;
  LINE_BOT_BASIC_ID?: string;
  /** コネクタの管理・投稿、同意済みの定期通知と記憶検索の処理用 RPC 専用。 */
  SUPABASE_SERVICE_ROLE_KEY?: string;
  BUTCHINGU_WEB_ORIGINS?: string;
  TIME_ZONE: string;
  MORNING_DRAFT_ENABLED?: string;
  DAY_HARNESS_MODE?: "off" | "shadow" | "draft";
  /** shadow の仮案検算に限り、区分と件数で確率を観測する。 */
  DAY_TYPESAFE_ENABLED?: string;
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
  SARASHINA_MODEL?: string;
  MURIPO_SARASHINA_ENABLED?: string;
  ELEVENLABS_API_KEY: string;
  ELEVENLABS_AGENT_ID: string;
  ELEVENLABS_SUMMARY_AGENT_ID?: string;
  ELEVENLABS_CALL_BRAIN_AGENT_ID?: string;
  ELEVENLABS_SHORT_CALL_BRAIN_AGENT_ID?: string;
  CALL_BRAIN_SECRET?: string;
  CALL_BRAIN_PROVIDER?: string;
  CALL_BRAIN_MODEL?: string;
  CALL_BRAIN_FALLBACK_MODEL?: string;
  OURA_CLIENT_ID: string;
  OURA_CLIENT_SECRET: string;
  NOTION_CLIENT_ID?: string;
  NOTION_CLIENT_SECRET?: string;
  CALL_SCHEDULER: DurableObjectNamespace<CallScheduler>;
  CALL_BRAIN?: DurableObjectNamespace<CallBrain>;
  OAUTH_LIMITER: RateLimit;
  OAUTH_CODE_HMAC_KEY: string;
  GROUP_LIMITER: RateLimit;
  INTRODUCTION_SPEECH_LIMITER?: RateLimit;
}

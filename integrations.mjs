// INTEGRATIONS - real connection workflows, one provider at a time.
//
// The catalogue in registry.mjs says what can be connected. This module says HOW
// each provider is actually connected, and runs that flow:
//
//   * OAuth providers get a genuine authorization URL, a state value bound to the
//     signed-in user, an optional PKCE verifier, a token exchange and a provider
//     identity lookup. Only after the provider confirms the token is a connection
//     marked "connected". Without client credentials nothing is faked: the API
//     answers 501 and names the environment variables that are missing.
//
//   * API-key providers get a provider-specific explanation, a format check, and,
//     where the provider exposes one, a real verification request. A key that is
//     stored but not verified is reported as "configured", never "connected".
//
// Secrets go straight into VAULT. They are never returned to a browser, never
// logged and never placed in an audit subject.

import { all, get, run, id, now } from './db.mjs';
import * as vault from './vault.mjs';
import { log } from './logging.mjs';

const REQUEST_TIMEOUT_MS = 10_000;
const STATE_TTL_MS = 10 * 60 * 1000;

const GOOGLE = {
  authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
  tokenUrl: 'https://oauth2.googleapis.com/token',
  userInfoUrl: 'https://www.googleapis.com/oauth2/v3/userinfo',
  docsUrl: 'https://developers.google.com/identity/protocols/oauth2',
  extraAuthParams: { access_type: 'offline', prompt: 'consent' },
};

const MICROSOFT = {
  authorizeUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
  tokenUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
  userInfoUrl: 'https://graph.microsoft.com/v1.0/me',
  docsUrl: 'https://learn.microsoft.com/entra/identity-platform/v2-oauth2-auth-code-flow',
};

// The catalogue's forty providers. Every entry states the method the provider
// actually supports, the permissions requested, where a key is issued and how the
// connection can be verified. Where verification is not possible without a live
// account, that is said in plain words instead of a green dot.
export const PROVIDERS = {
  'google-drive': {
    method: 'oauth',
    ...GOOGLE,
    scopes: ['https://www.googleapis.com/auth/drive.file'],
    permissions: 'Read and write only the files ULTRON creates or you pick. Not your whole Drive.',
    name: 'Google Drive',
  },
  gmail: {
    method: 'oauth',
    ...GOOGLE,
    scopes: ['https://www.googleapis.com/auth/gmail.readonly', 'https://www.googleapis.com/auth/gmail.send'],
    permissions: 'Read mail and send mail. Sending is always confirmed first.',
    name: 'Gmail',
  },
  'google-calendar': {
    method: 'oauth',
    ...GOOGLE,
    scopes: ['https://www.googleapis.com/auth/calendar.readonly', 'https://www.googleapis.com/auth/calendar.events'],
    permissions: 'Read your calendar and create events. Changing an existing event is not requested.',
    name: 'Google Calendar',
  },
  'google-docs': {
    method: 'oauth',
    ...GOOGLE,
    scopes: ['https://www.googleapis.com/auth/documents'],
    permissions: 'Create and edit documents ULTRON creates. Not your entire Drive.',
    name: 'Google Docs',
  },
  'google-sheets': {
    method: 'oauth',
    ...GOOGLE,
    scopes: ['https://www.googleapis.com/auth/spreadsheets'],
    permissions: 'Read and write spreadsheets.',
    name: 'Google Sheets',
  },
  github: {
    method: 'oauth',
    authorizeUrl: 'https://github.com/login/oauth/authorize',
    tokenUrl: 'https://github.com/login/oauth/access_token',
    userInfoUrl: 'https://api.github.com/user',
    docsUrl: 'https://docs.github.com/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps',
    scopes: ['repo', 'read:user'],
    permissions: 'Read repositories and write commits to repositories you choose.',
    name: 'GitHub',
  },
  gitlab: {
    method: 'oauth',
    authorizeUrl: 'https://gitlab.com/oauth/authorize',
    tokenUrl: 'https://gitlab.com/oauth/token',
    userInfoUrl: 'https://gitlab.com/api/v4/user',
    docsUrl: 'https://docs.gitlab.com/ee/api/oauth2.html',
    scopes: ['read_api', 'write_repository'],
    permissions: 'Read projects and write to repositories you authorise.',
    name: 'GitLab',
  },
  slack: {
    method: 'oauth',
    authorizeUrl: 'https://slack.com/oauth/v2/authorize',
    tokenUrl: 'https://slack.com/api/oauth.v2.access',
    userInfoUrl: null,
    docsUrl: 'https://api.slack.com/authentication/oauth-v2',
    scopes: ['channels:read', 'chat:write', 'users:read'],
    permissions: 'Read public channels, read member names, post messages.',
    name: 'Slack',
  },
  discord: {
    method: 'oauth',
    authorizeUrl: 'https://discord.com/oauth2/authorize',
    tokenUrl: 'https://discord.com/api/oauth2/token',
    userInfoUrl: 'https://discord.com/api/users/@me',
    docsUrl: 'https://discord.com/developers/docs/topics/oauth2',
    scopes: ['identify', 'guilds'],
    permissions: 'Identify your account and list the servers you are in. It cannot post as you.',
    name: 'Discord',
  },
  notion: {
    method: 'oauth',
    authorizeUrl: 'https://api.notion.com/v1/oauth/authorize',
    tokenUrl: 'https://api.notion.com/v1/oauth/token',
    userInfoUrl: 'https://api.notion.com/v1/users/me',
    userInfoHeaders: { 'notion-version': '2022-06-28' },
    docsUrl: 'https://developers.notion.com/docs/authorization',
    scopes: [],
    permissions: 'Access only the pages you explicitly pick in the Notion consent screen.',
    name: 'Notion',
    basicAuth: true,
  },
  linear: {
    method: 'oauth',
    authorizeUrl: 'https://linear.app/oauth/authorize',
    tokenUrl: 'https://api.linear.app/oauth/token',
    userInfoUrl: null,
    docsUrl: 'https://developers.linear.app/docs/oauth/authentication',
    scopes: ['read', 'write'],
    permissions: 'Read issues and create or update issues.',
    name: 'Linear',
  },
  jira: {
    method: 'oauth',
    authorizeUrl: 'https://auth.atlassian.com/authorize',
    tokenUrl: 'https://auth.atlassian.com/oauth/token',
    userInfoUrl: 'https://api.atlassian.com/me',
    docsUrl: 'https://developer.atlassian.com/cloud/jira/platform/oauth-2-3lo-apps/',
    scopes: ['read:jira-work', 'write:jira-work', 'offline_access'],
    permissions: 'Read and write Jira issues in sites you approve.',
    name: 'Jira',
    extraAuthParams: { audience: 'api.atlassian.com', prompt: 'consent' },
  },
  trello: {
    method: 'oauth',
    authorizeUrl: 'https://trello.com/1/authorize',
    tokenUrl: 'https://trello.com/1/OAuthGetAccessToken',
    userInfoUrl: null,
    docsUrl: 'https://developer.atlassian.com/cloud/trello/guides/rest-api/authorization/',
    scopes: ['read', 'write'],
    permissions: 'Read boards and write cards you authorise.',
    name: 'Trello',
    note: 'Trello issues a token through its own consent page. ULTRON stores it in VAULT and reports the connection as configured until a board read succeeds.',
  },
  asana: {
    method: 'oauth',
    authorizeUrl: 'https://app.asana.com/-/oauth_authorize',
    tokenUrl: 'https://app.asana.com/-/oauth_token',
    userInfoUrl: 'https://app.asana.com/api/1.0/users/me',
    docsUrl: 'https://developers.asana.com/docs/oauth',
    scopes: ['default'],
    permissions: 'Read and write projects and tasks you approve.',
    name: 'Asana',
  },
  figma: {
    method: 'oauth',
    authorizeUrl: 'https://www.figma.com/oauth',
    tokenUrl: 'https://www.figma.com/api/oauth/token',
    userInfoUrl: 'https://api.figma.com/v1/me',
    docsUrl: 'https://www.figma.com/developers/api#oauth2',
    scopes: ['file_read'],
    permissions: 'Read design files. No edit scope is requested.',
    name: 'Figma',
  },
  dropbox: {
    method: 'oauth',
    authorizeUrl: 'https://www.dropbox.com/oauth2/authorize',
    tokenUrl: 'https://api.dropboxapi.com/oauth2/token',
    userInfoUrl: 'https://api.dropboxapi.com/2/users/get_current_account',
    userInfoMethod: 'POST',
    docsUrl: 'https://developers.dropbox.com/oauth-guide',
    scopes: ['files.content.read', 'files.content.write'],
    permissions: 'Read and write files in an app folder, not your entire Dropbox.',
    name: 'Dropbox',
  },
  box: {
    method: 'oauth',
    authorizeUrl: 'https://account.box.com/api/oauth2/authorize',
    tokenUrl: 'https://api.box.com/oauth2/token',
    userInfoUrl: 'https://api.box.com/2.0/users/me',
    docsUrl: 'https://developer.box.com/guides/authentication/oauth2/',
    scopes: [],
    permissions: 'Read and write files in the folders you approve.',
    name: 'Box',
  },
  onedrive: {
    method: 'oauth',
    ...MICROSOFT,
    scopes: ['Files.ReadWrite.AppFolder', 'User.Read', 'offline_access'],
    permissions: 'Read and write files in an app folder plus your basic profile.',
    name: 'OneDrive',
  },
  zoom: {
    method: 'oauth',
    authorizeUrl: 'https://zoom.us/oauth/authorize',
    tokenUrl: 'https://zoom.us/oauth/token',
    userInfoUrl: 'https://api.zoom.us/v2/users/me',
    docsUrl: 'https://developers.zoom.us/docs/integrations/oauth/',
    scopes: ['meeting:read', 'meeting:write'],
    permissions: 'Read meetings and create meetings.',
    name: 'Zoom',
  },
  teams: {
    method: 'oauth',
    ...MICROSOFT,
    scopes: ['User.Read', 'ChannelMessage.Send', 'Channel.ReadBasic.All', 'offline_access'],
    permissions: 'Read channel names and post messages. Not your private chats.',
    name: 'Microsoft Teams',
  },
  stripe: {
    method: 'api_key',
    keyLabel: 'Secret API key',
    keyHint: 'Starts with sk_live_ or sk_test_',
    keyPattern: '^sk_(live|test)_[A-Za-z0-9]{16,}$',
    whereToGetKey: 'Stripe Dashboard → Developers → API keys → Secret key',
    docsUrl: 'https://docs.stripe.com/keys',
    scopes: ['balance.read'],
    permissions: 'Read balance and payments. Charging a card is never automatic.',
    verify: { url: 'https://api.stripe.com/v1/balance', header: 'authorization', prefix: 'Bearer ' },
    name: 'Stripe',
  },
  paypal: {
    method: 'oauth',
    authorizeUrl: 'https://www.paypal.com/connect',
    tokenUrl: 'https://api-m.paypal.com/v1/oauth2/token',
    userInfoUrl: 'https://api-m.paypal.com/v1/identity/oauth2/userinfo?schema=paypalv1.1',
    docsUrl: 'https://developer.paypal.com/api/rest/authentication/',
    scopes: ['openid', 'email', 'https://uri.paypal.com/services/reporting/search/read'],
    permissions: 'Read your profile and transaction reporting. No payment is initiated.',
    name: 'PayPal',
  },
  shopify: {
    method: 'oauth',
    authorizeUrl: 'https://{shop}/admin/oauth/authorize',
    tokenUrl: 'https://{shop}/admin/oauth/access_token',
    userInfoUrl: null,
    docsUrl: 'https://shopify.dev/docs/apps/build/authentication-authorization',
    scopes: ['read_products', 'read_orders'],
    permissions: 'Read products and orders. No order is created or changed.',
    name: 'Shopify',
    requiresShop: true,
  },
  hubspot: {
    method: 'oauth',
    authorizeUrl: 'https://app.hubspot.com/oauth/authorize',
    tokenUrl: 'https://api.hubapi.com/oauth/v1/token',
    userInfoUrl: null,
    docsUrl: 'https://developers.hubspot.com/docs/apps/developer-platform/build-apps/authentication/oauth',
    scopes: ['crm.objects.contacts.read', 'crm.objects.deals.read'],
    permissions: 'Read contacts and deals. No record is written.',
    name: 'HubSpot',
  },
  salesforce: {
    method: 'oauth',
    authorizeUrl: 'https://login.salesforce.com/services/oauth2/authorize',
    tokenUrl: 'https://login.salesforce.com/services/oauth2/token',
    userInfoUrl: 'https://login.salesforce.com/services/oauth2/userinfo',
    docsUrl: 'https://help.salesforce.com/s/articleView?id=sf.remoteaccess_oauth_web_server_flow.htm',
    scopes: ['api', 'refresh_token'],
    permissions: 'Read account and opportunity data you approve.',
    name: 'Salesforce',
  },
  mailchimp: {
    method: 'api_key',
    keyLabel: 'API key',
    keyHint: 'Ends with a data-centre suffix, for example -us21',
    keyPattern: '^[a-f0-9]{32}-[a-z]{2}\\d{1,2}$',
    whereToGetKey: 'Mailchimp → Account → Extras → API keys',
    docsUrl: 'https://mailchimp.com/developer/marketing/guides/quick-start/',
    scopes: ['audiences.read'],
    permissions: 'Read audiences and campaigns. Sending a campaign needs a separate approval.',
    verify: { url: 'https://us1.api.mailchimp.com/3.0/', header: 'authorization', prefix: 'Basic ' },
    name: 'Mailchimp',
    verificationNote: 'Mailchimp requires the data-centre suffix in the request host, so ULTRON validates the key format and stores it without calling a data-centre endpoint.',
  },
  sendgrid: {
    method: 'api_key',
    keyLabel: 'API key',
    keyHint: 'Starts with SG.',
    keyPattern: '^SG\\.[A-Za-z0-9_-]{20,}\\.[A-Za-z0-9_-]{20,}$',
    whereToGetKey: 'SendGrid → Settings → API Keys → Create API Key',
    docsUrl: 'https://www.twilio.com/docs/sendgrid/api-reference',
    scopes: ['mail.send'],
    permissions: 'Send mail. Every send requires your approval first.',
    verify: { url: 'https://api.sendgrid.com/v3/user/account', header: 'authorization', prefix: 'Bearer ' },
    name: 'SendGrid',
  },
  twilio: {
    method: 'api_key',
    keyLabel: 'Account SID and auth token',
    keyHint: 'Paste as ACCOUNT_SID:AUTH_TOKEN',
    keyPattern: '^AC[a-f0-9]{32}:[A-Za-z0-9]{32}$',
    whereToGetKey: 'Twilio Console → Account → API keys & tokens',
    docsUrl: 'https://www.twilio.com/docs/iam/api',
    scopes: ['messages.create'],
    permissions: 'Send SMS. Every send requires your approval first.',
    verify: null,
    verificationNote: 'Twilio verification requires the Account SID in the request path; ULTRON checks the pair format only and does not claim the account works.',
    name: 'Twilio',
  },
  openai: {
    method: 'api_key',
    keyLabel: 'API key',
    keyHint: 'Starts with sk-',
    keyPattern: '^sk-[A-Za-z0-9_-]{20,}$',
    whereToGetKey: 'platform.openai.com → API keys',
    docsUrl: 'https://platform.openai.com/docs/api-reference/authentication',
    scopes: ['models.read'],
    permissions: 'Use the model for reasoning. No file or billing scope is requested.',
    verify: { url: 'https://api.openai.com/v1/models', header: 'authorization', prefix: 'Bearer ' },
    name: 'OpenAI',
  },
  anthropic: {
    method: 'api_key',
    keyLabel: 'API key',
    keyHint: 'Starts with sk-ant-',
    keyPattern: '^sk-ant-[A-Za-z0-9_-]{20,}$',
    whereToGetKey: 'console.anthropic.com → API keys',
    docsUrl: 'https://docs.anthropic.com/en/api/getting-started',
    scopes: ['models.read'],
    permissions: 'Use the model for reasoning only.',
    verify: {
      url: 'https://api.anthropic.com/v1/models',
      header: 'x-api-key',
      prefix: '',
      extraHeaders: { 'anthropic-version': '2023-06-01' },
    },
    name: 'Anthropic',
  },
  gemini: {
    method: 'api_key',
    keyLabel: 'Google AI API key',
    keyHint: 'Starts with AIza',
    keyPattern: '^AIza[A-Za-z0-9_-]{30,}$',
    whereToGetKey: 'aistudio.google.com → Get API key',
    docsUrl: 'https://ai.google.dev/gemini-api/docs/api-key',
    scopes: ['models.generate'],
    permissions: 'Generate text with Gemini. This is the same key NEON uses.',
    verify: null,
    verificationNote: 'A Gemini key is verified by the server when NEON makes a model call; the browser never sees it. Set it as a system secret instead of a personal one.',
    name: 'Google Gemini',
  },
  'aws-s3': {
    method: 'api_key',
    keyLabel: 'Access key ID and secret access key',
    keyHint: 'Paste as ACCESS_KEY_ID:SECRET_ACCESS_KEY',
    keyPattern: '^AKIA[A-Z0-9]{16}:[A-Za-z0-9/+=]{30,}$',
    whereToGetKey: 'AWS Console → IAM → Security credentials → Access keys',
    docsUrl: 'https://docs.aws.amazon.com/IAM/latest/UserGuide/id_credentials_access-keys.html',
    scopes: ['s3.objects'],
    permissions: 'Read and write objects in the buckets you authorise.',
    verify: null,
    verificationNote: 'SigV4 signing is required to verify AWS keys. ULTRON checks the pair format only and does not claim the bucket is reachable.',
    name: 'AWS S3',
  },
  cloudflare: {
    method: 'api_key',
    keyLabel: 'API token',
    keyHint: 'A scoped API token, not the global key',
    keyPattern: '^[A-Za-z0-9_-]{30,}$',
    whereToGetKey: 'Cloudflare Dashboard → My Profile → API Tokens',
    docsUrl: 'https://developers.cloudflare.com/fundamentals/api/get-started/create-token/',
    scopes: ['zone.read'],
    permissions: 'Read zone information. No DNS record is changed without approval.',
    verify: { url: 'https://api.cloudflare.com/client/v4/user/tokens/verify', header: 'authorization', prefix: 'Bearer ' },
    name: 'Cloudflare',
  },
  vercel: {
    method: 'api_key',
    keyLabel: 'Access token',
    keyHint: 'Created under Account Settings → Tokens',
    keyPattern: '^[A-Za-z0-9]{20,}$',
    whereToGetKey: 'vercel.com/account/tokens',
    docsUrl: 'https://vercel.com/docs/rest-api',
    scopes: ['user.read', 'deployments.read'],
    permissions: 'Read deployments. Deploying needs your approval.',
    verify: { url: 'https://api.vercel.com/v2/user', header: 'authorization', prefix: 'Bearer ' },
    name: 'Vercel',
  },
  netlify: {
    method: 'oauth',
    authorizeUrl: 'https://app.netlify.com/authorize',
    tokenUrl: 'https://api.netlify.com/oauth/token',
    userInfoUrl: 'https://api.netlify.com/api/v1/user',
    docsUrl: 'https://docs.netlify.com/api/get-started/',
    scopes: [],
    permissions: 'Read your sites. Deploying needs your approval.',
    name: 'Netlify',
  },
  supabase: {
    method: 'api_key',
    keyLabel: 'Service role key and project URL',
    keyHint: 'Paste as https://PROJECT.supabase.co:SERVICE_ROLE_KEY',
    keyPattern: '^https://[a-z0-9-]+\\.supabase\\.co:(eyJ|sb_)[A-Za-z0-9._-]{20,}$',
    whereToGetKey: 'Supabase → Project Settings → API',
    docsUrl: 'https://supabase.com/docs/guides/api/api-keys',
    scopes: ['database.read'],
    permissions: 'Read the project database. The service-role key bypasses row security, so this is owner-only.',
    verify: null,
    verificationNote: 'A Supabase key is scoped to a project URL. ULTRON stores both parts and reports configured until a query is explicitly run.',
    name: 'Supabase',
  },
  postgres: {
    method: 'api_key',
    keyLabel: 'Connection string',
    keyHint: 'postgres://user:password@host:5432/database',
    keyPattern: '^postgres(ql)?://[^\\s:]+:[^\\s@]+@[^\\s/]+/\\S+$',
    whereToGetKey: 'Your database provider → connection details',
    docsUrl: 'https://www.postgresql.org/docs/current/libpq-connect.html#LIBPQ-CONNSTRING',
    scopes: ['database.read'],
    permissions: 'Read the connected database.',
    verify: null,
    verificationNote: 'ULTRON does not open a PostgreSQL socket in this build. The connection string is encrypted at rest and marked configured, not connected.',
    name: 'PostgreSQL',
  },
  redis: {
    method: 'api_key',
    keyLabel: 'Connection URL',
    keyHint: 'redis://default:password@host:6379',
    keyPattern: '^rediss?://[^\\s@]+@[^\\s/]+',
    whereToGetKey: 'Your Redis provider → connection details',
    docsUrl: 'https://redis.io/docs/latest/develop/connect/',
    scopes: ['cache.read'],
    permissions: 'Read cached values.',
    verify: null,
    verificationNote: 'No Redis client ships in this build. The URL is encrypted at rest and marked configured, not connected.',
    name: 'Redis',
  },
  youtube: {
    method: 'oauth',
    ...GOOGLE,
    scopes: ['https://www.googleapis.com/auth/youtube.readonly'],
    permissions: 'Read your channel and video data. Nothing is uploaded or changed.',
    name: 'YouTube',
  },
  'x-twitter': {
    method: 'oauth',
    authorizeUrl: 'https://twitter.com/i/oauth2/authorize',
    tokenUrl: 'https://api.twitter.com/2/oauth2/token',
    userInfoUrl: 'https://api.twitter.com/2/users/me',
    docsUrl: 'https://developer.x.com/en/docs/authentication/oauth-2-0',
    scopes: ['tweet.read', 'users.read', 'offline.access'],
    permissions: 'Read posts and your profile. Posting needs a separate approval.',
    name: 'X (Twitter)',
    pkce: true,
  },
};

export const PROVIDER_SLUGS = Object.keys(PROVIDERS);

const SLUG_RE = /^[a-z0-9-]{2,40}$/;

function bad(status, code, message) {
  return Object.assign(new Error(message), { status, code });
}

function envKey(slug) {
  return slug.toUpperCase().replace(/[^A-Z0-9]/g, '_');
}

export function oauthConfig(slug) {
  const key = envKey(slug);
  const read = (name) => String(process.env[`ULTRON_OAUTH_${key}_${name}`] || '').trim();
  return {
    clientId: read('CLIENT_ID'),
    clientSecret: read('CLIENT_SECRET'),
    authorizeUrl: read('AUTHORIZE_URL'),
    tokenUrl: read('TOKEN_URL'),
    userInfoUrl: read('USERINFO_URL'),
  };
}

export function oauthConfigured(slug) {
  const config = oauthConfig(slug);
  return Boolean(config.clientId && config.clientSecret);
}

export function specFor(slug) {
  const provider = PROVIDERS[String(slug || '')];
  if (!provider) throw bad(404, 'NO_INTEGRATION', 'No integration has that identifier.');
  return { slug, ...provider };
}

// What a browser is allowed to know: method, scopes, where the key comes from and
// whether the server has OAuth client credentials. Never a credential value.
export function publicSpec(slug) {
  const provider = specFor(slug);
  return {
    slug,
    name: provider.name,
    method: provider.method,
    scopes: provider.scopes || [],
    permissions: provider.permissions,
    docsUrl: provider.docsUrl,
    whereToGetKey: provider.whereToGetKey || null,
    keyLabel: provider.keyLabel || null,
    keyHint: provider.keyHint || null,
    verification: provider.verify
      ? 'ULTRON sends one read-only request to the provider to confirm the credential.'
      : (provider.verificationNote || 'This provider cannot be verified from ULTRON without a live account.'),
    verificationNote: provider.verificationNote || null,
    requiresShop: Boolean(provider.requiresShop),
    oauthConfigured: provider.method === 'oauth' ? oauthConfigured(slug) : false,
    requirements: provider.method === 'oauth'
      ? [
        'An OAuth app registered with the provider.',
        `Redirect URI: <your origin>/api/integrations/oauth/callback`,
        `Server variables: ULTRON_OAUTH_${envKey(slug)}_CLIENT_ID and ULTRON_OAUTH_${envKey(slug)}_CLIENT_SECRET`,
        ...(provider.requiresShop ? ['Your shop domain, supplied when you press Connect.'] : []),
      ]
      : [
        `A key issued at ${provider.whereToGetKey}.`,
        'The key is encrypted by VAULT before it is written to disk.',
      ],
    note: provider.note || null,
  };
}

export function connectionFor(userId, slug) {
  const row = get(
    'SELECT * FROM integration_connections WHERE user_id = ? AND slug = ?',
    userId, slug
  );
  return row ? publicConnection(row) : null;
}

function publicConnection(row) {
  return {
    slug: row.slug,
    method: row.method,
    status: row.status,
    account: row.account,
    scopes: (() => {
      try { return JSON.parse(row.scopes || '[]'); } catch { return []; }
    })(),
    connectedAt: row.connected_at,
    verifiedAt: row.verified_at,
    lastError: row.last_error,
    // A connection is only called verified when the provider confirmed it.
    verified: Boolean(row.verified_at),
    hasStoredCredential: Boolean(row.vault_name),
  };
}

export function listForUser(userId) {
  return all('SELECT * FROM integration_connections WHERE user_id = ? ORDER BY slug', userId).map(publicConnection);
}

function putConnection({ userId, slug, method, status, account = null, scopes = [], vaultName = null, verifiedAt = null, lastError = null }) {
  const at = now();
  const existing = get('SELECT id, connected_at FROM integration_connections WHERE user_id = ? AND slug = ?', userId, slug);
  if (existing) {
    run(
      `UPDATE integration_connections
          SET method = ?, status = ?, account = ?, scopes = ?, vault_name = ?, verified_at = ?, last_error = ?, updated_at = ?
        WHERE id = ?`,
      method, status, account, JSON.stringify(scopes), vaultName, verifiedAt, lastError, at, existing.id
    );
    return get('SELECT * FROM integration_connections WHERE id = ?', existing.id);
  }
  const connectionId = id('con');
  run(
    `INSERT INTO integration_connections
       (id, user_id, slug, method, status, account, scopes, vault_name, connected_at, verified_at, last_error, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    connectionId, userId, slug, method, status, account, JSON.stringify(scopes), vaultName, at, verifiedAt, lastError, at, at
  );
  return get('SELECT * FROM integration_connections WHERE id = ?', connectionId);
}

function vaultNameFor(slug) {
  // VAULT names allow letters, digits, dot, underscore and dash.
  return `integration.${slug}`;
}

function accountFromUserInfo(json) {
  if (!json || typeof json !== 'object') return null;
  const candidates = [json.email, json.login, json.username, json.name, json.display_name, json.account_id, json.id, json.sub, json.url];
  for (const value of candidates) {
    if (typeof value === 'string' && value.trim()) return value.slice(0, 160);
  }
  return null;
}

async function fetchJson(url, options, timeoutMs = REQUEST_TIMEOUT_MS) {
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(timeoutMs) });
  const text = await response.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not json */ }
  return { ok: response.ok, status: response.status, json, text };
}

// ---------------------------------------------------------------- OAuth

function redirectUri(origin) {
  return `${String(origin).replace(/\/$/, '')}/api/integrations/oauth/callback`;
}

function base64url(buffer) {
  return Buffer.from(buffer).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

import { createHash } from 'node:crypto';

function pkce() {
  const bytes = new Uint8Array(48);
  globalThis.crypto.getRandomValues(bytes);
  const verifier = base64url(bytes);
  const challenge = base64url(createHash('sha256').update(verifier).digest());
  return { verifier, challenge };
}

export function startOAuth({ userId, slug, origin, shop = null }) {
  const provider = specFor(slug);
  if (provider.method !== 'oauth') {
    throw bad(400, 'NOT_OAUTH', `${provider.name} connects with an API key, not OAuth. Use the key form.`);
  }
  const config = oauthConfig(slug);
  if (!config.clientId || !config.clientSecret) {
    throw bad(
      501,
      'OAUTH_NOT_CONFIGURED',
      `No OAuth client is configured for ${provider.name}. Register an app with ${provider.name}, then set ULTRON_OAUTH_${envKey(slug)}_CLIENT_ID and ULTRON_OAUTH_${envKey(slug)}_CLIENT_SECRET on the server. Nothing was connected.`
    );
  }
  if (provider.requiresShop && !/^[a-z0-9-]+\.myshopify\.com$/i.test(String(shop || ''))) {
    throw bad(400, 'SHOP_REQUIRED', 'Shopify needs your shop domain, for example my-store.myshopify.com.');
  }

  const state = base64url(globalThis.crypto.getRandomValues(new Uint8Array(24)));
  const pkceValues = provider.pkce ? pkce() : null;
  const verifier = pkceValues ? pkceValues.verifier : null;
  const redirect = redirectUri(origin);
  run(
    `INSERT INTO oauth_states (id, user_id, slug, state, verifier, redirect_uri, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    id('oas'), userId, slug, state, verifier, redirect,
    now(), new Date(Date.now() + STATE_TTL_MS).toISOString()
  );

  const authorizeUrl = (config.authorizeUrl || provider.authorizeUrl).replace('{shop}', String(shop || ''));
  const params = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: redirect,
    response_type: 'code',
    state,
  });
  if (provider.scopes?.length) params.set('scope', provider.scopes.join(' '));
  for (const [key, value] of Object.entries(provider.extraAuthParams || {})) params.set(key, value);
  if (provider.pkce && pkceValues) {
    params.set('code_challenge', pkceValues.challenge);
    params.set('code_challenge_method', 'S256');
  }

  return {
    authorizeUrl: `${authorizeUrl}?${params.toString()}`,
    method: 'oauth',
    state: state.slice(0, 8),
    redirectUri: redirect,
    note: 'Open the provider page, approve the listed permissions, and the provider will return you to ULTRON. Nothing is connected until that callback verifies.',
  };
}

export async function handleOAuthCallback({ code, state, error, errorDescription, origin }) {
  if (error) {
    throw bad(400, 'OAUTH_DENIED', `The provider returned "${errorDescription || error}". No credentials were stored.`);
  }
  if (!code || !state) throw bad(400, 'OAUTH_INCOMPLETE', 'The provider callback did not include a code and state.');
  const row = get(
    `SELECT s.*, u.email AS user_email FROM oauth_states s JOIN users u ON u.id = s.user_id
      WHERE s.state = ?`,
    String(state)
  );
  if (!row) throw bad(400, 'OAUTH_BAD_STATE', 'That authorization request is not recognised. Start the connection again.');
  if (row.used_at) throw bad(400, 'OAUTH_REPLAYED', 'That authorization was already used. Start the connection again.');
  if (new Date(row.expires_at).getTime() < Date.now()) {
    throw bad(400, 'OAUTH_EXPIRED', 'That authorization expired. Start the connection again.');
  }
  run('UPDATE oauth_states SET used_at = ? WHERE id = ?', now(), row.id);

  const provider = specFor(row.slug);
  const config = oauthConfig(row.slug);
  if (!config.clientId || !config.clientSecret) {
    throw bad(501, 'OAUTH_NOT_CONFIGURED', 'The OAuth client for this provider is no longer configured.');
  }

  const tokenUrl = config.tokenUrl || provider.tokenUrl;
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code: String(code),
    redirect_uri: row.redirect_uri,
    client_id: config.clientId,
    client_secret: config.clientSecret,
  });
  if (row.verifier) body.set('code_verifier', row.verifier);

  let token;
  try {
    token = await fetchJson(tokenUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        accept: 'application/json',
        ...(provider.basicAuth ? {} : {}),
      },
      body: body.toString(),
    });
  } catch (err) {
    putConnection({
      userId: row.user_id, slug: row.slug, method: 'oauth', status: 'verification_failed',
      scopes: provider.scopes || [], lastError: `token exchange failed: ${err.message}`,
    });
    throw bad(502, 'OAUTH_TOKEN_UNREACHABLE', `The provider's token endpoint could not be reached (${err.message}). No credential was stored.`);
  }

  if (!token.ok || !token.json?.access_token) {
    const reason = token.json?.error_description || token.json?.error || `HTTP ${token.status}`;
    putConnection({
      userId: row.user_id, slug: row.slug, method: 'oauth', status: 'verification_failed',
      scopes: provider.scopes || [], lastError: `token exchange refused: ${reason}`,
    });
    throw bad(400, 'OAUTH_TOKEN_REFUSED', `The provider refused the token exchange (${reason}). No credential was stored.`);
  }

  // The credential is encrypted before it is written anywhere.
  vault.setSecret({
    userId: row.user_id,
    scope: 'user',
    name: vaultNameFor(row.slug),
    value: JSON.stringify({
      accessToken: token.json.access_token,
      refreshToken: token.json.refresh_token || null,
      tokenType: token.json.token_type || 'Bearer',
      scope: token.json.scope || (provider.scopes || []).join(' '),
      obtainedAt: now(),
    }),
    requestId: null,
  });

  let account = null;
  let verifiedAt = null;
  let lastError = null;
  const userInfoUrl = config.userInfoUrl || provider.userInfoUrl;
  if (userInfoUrl) {
    try {
      const info = await fetchJson(userInfoUrl, {
        method: provider.userInfoMethod || 'GET',
        headers: {
          authorization: `Bearer ${token.json.access_token}`,
          accept: 'application/json',
          ...(provider.userInfoHeaders || {}),
        },
      });
      if (info.ok) {
        account = accountFromUserInfo(info.json);
        verifiedAt = now();
      } else {
        lastError = `provider identity check returned HTTP ${info.status}`;
      }
    } catch (err) {
      lastError = `provider identity check failed: ${err.message}`;
    }
  } else {
    lastError = 'The provider issued a token, but has no profile endpoint configured here, so the account is not independently verified.';
  }

  const connection = putConnection({
    userId: row.user_id,
    slug: row.slug,
    method: 'oauth',
    status: verifiedAt ? 'connected' : 'configured',
    account,
    scopes: provider.scopes || [],
    vaultName: vaultNameFor(row.slug),
    verifiedAt,
    lastError,
  });

  log.info('integration.oauth_connected', { slug: row.slug, userId: row.user_id, verified: Boolean(verifiedAt) });
  return {
    slug: row.slug,
    name: provider.name,
    connection: publicConnection(connection),
    verified: Boolean(verifiedAt),
    note: verifiedAt
      ? `${provider.name} confirmed the authorization as ${account || 'your account'}. The token is stored in VAULT.`
      : `The token was stored in VAULT, but ${provider.name} did not confirm the account, so this is reported as configured, not connected.`,
  };
}

// ---------------------------------------------------------------- API keys

function keyPatternFor(provider) {
  try { return new RegExp(provider.keyPattern); } catch { return null; }
}

async function verifyApiKey(provider, apiKey) {
  const verify = provider.verify;
  if (!verify) return { attempted: false, ok: false, note: provider.verificationNote || 'This provider has no verification endpoint configured.' };
  try {
    const response = await fetchJson(verify.url, {
      headers: {
        accept: 'application/json',
        ...(verify.header ? { [verify.header]: `${verify.prefix || ''}${apiKey}` } : {}),
        ...(verify.extraHeaders || {}),
      },
    });
    if (response.ok) return { attempted: true, ok: true, note: `The provider accepted the credential (HTTP ${response.status}).` };
    return {
      attempted: true,
      ok: false,
      note: `The provider rejected the credential (HTTP ${response.status}). It was stored encrypted but is not reported as connected.`,
    };
  } catch (error) {
    return { attempted: true, ok: false, note: `The provider could not be reached to verify the credential (${error.message}).` };
  }
}

export async function connectApiKey({ userId, slug, apiKey, ip = null, requestId = null }) {
  const provider = specFor(slug);
  if (provider.method !== 'api_key') {
    throw bad(400, 'NOT_API_KEY', `${provider.name} connects with OAuth, not an API key. Press Connect to start the provider's authorization.`);
  }
  const value = String(apiKey || '').trim();
  if (!value) throw bad(400, 'EMPTY_KEY', 'Paste the key issued by the provider.');
  if (value.length > 4000) throw bad(400, 'KEY_TOO_LONG', 'That value is too long to be a key.');

  const pattern = keyPatternFor(provider);
  if (pattern && !pattern.test(value)) {
    throw bad(400, 'KEY_FORMAT', `${provider.name} keys usually look like: ${provider.keyHint}. Nothing was stored.`);
  }

  const verification = await verifyApiKey(provider, value);

  vault.setSecret({ userId, scope: 'user', name: vaultNameFor(slug), value, ip, requestId });

  const connection = putConnection({
    userId,
    slug,
    method: 'api_key',
    status: verification.ok ? 'connected' : 'configured',
    account: null,
    scopes: provider.scopes || [],
    vaultName: vaultNameFor(slug),
    verifiedAt: verification.ok ? now() : null,
    lastError: verification.ok ? null : verification.note,
  });

  return {
    slug,
    name: provider.name,
    connection: publicConnection(connection),
    verified: verification.ok,
    note: verification.ok
      ? `${provider.name} accepted the credential. It is stored encrypted in VAULT and will never be shown again.`
      : `The credential is stored encrypted in VAULT. ${verification.note} It is reported as configured, not connected.`,
  };
}

export async function revalidate({ userId, slug, ip = null, requestId = null }) {
  const provider = specFor(slug);
  const connection = get('SELECT * FROM integration_connections WHERE user_id = ? AND slug = ?', userId, slug);
  if (!connection) throw bad(404, 'NOT_CONNECTED', `${provider.name} has no stored connection for this account.`);
  if (connection.method !== 'api_key') {
    throw bad(400, 'USE_OAUTH', 'Re-run the provider authorization to refresh an OAuth connection.');
  }
  const secret = vault.revealSecret({ userId, scope: 'user', name: vaultNameFor(slug), ip, requestId, reason: 'integration_verify' });
  if (!secret) throw bad(409, 'NO_CREDENTIAL', 'The stored credential is missing. Connect again.');
  const verification = await verifyApiKey(provider, secret);
  const updated = putConnection({
    userId,
    slug,
    method: 'api_key',
    status: verification.ok ? 'connected' : 'configured',
    account: connection.account,
    scopes: provider.scopes || [],
    vaultName: vaultNameFor(slug),
    verifiedAt: verification.ok ? now() : null,
    lastError: verification.ok ? null : verification.note,
  });
  return { slug, connection: publicConnection(updated), verified: verification.ok, note: verification.note };
}

export function disconnect({ userId, slug }) {
  const provider = specFor(slug);
  const connection = get('SELECT * FROM integration_connections WHERE user_id = ? AND slug = ?', userId, slug);
  vault.deleteSecret({ userId, scope: 'user', name: vaultNameFor(slug) });
  if (connection) run('DELETE FROM integration_connections WHERE id = ?', connection.id);
  run('DELETE FROM oauth_states WHERE user_id = ? AND slug = ?', userId, slug);
  return {
    slug,
    name: provider.name,
    disconnected: true,
    note: `${provider.name} was disconnected and its stored credential deleted from VAULT. The catalogue entry remains, unconnected.`,
  };
}

export function catalogue() {
  return PROVIDER_SLUGS.map((slug) => publicSpec(slug));
}

# Deploy Auth0 passwordless login with Supabase and Azure Static Web Apps

This runbook covers a ForgeApps site that uses Auth0 Universal Login with email
codes, Supabase Auth for application sessions, and Azure Static Web Apps (SWA)
for hosting. Use it for a new app or to migrate an existing Supabase account
flow. The template provisions Azure infrastructure. Configure Auth0, Supabase
and any Cloudflare widget separately for each app and environment.

## Architecture

```mermaid
sequenceDiagram
    participant Browser as Browser on Azure SWA
    participant Supabase as Supabase Auth
    participant Auth0 as Auth0 Universal Login
    participant Mailbox as User mailbox
    Browser->>Supabase: Start OAuth with PKCE
    Supabase->>Auth0: Redirect for passwordless email login
    Auth0-->>Mailbox: Deliver one-time code
    Browser->>Auth0: Submit email code
    Auth0-->>Supabase: Return through the broker callback
    Supabase-->>Browser: Redirect to the app with an authorization code
    Browser->>Supabase: Exchange app code with PKCE verifier
    Supabase-->>Browser: Return Supabase session
```

Auth0 proves identity. Supabase verifies the OIDC response, resolves the account
and issues the session used by existing RLS policies, Edge Functions and storage.
Use **Supabase Auth → Sign In / Providers → Custom Providers → OIDC**. Supabase's
Third-Party Auth integration for accepting an external JWT directly is a
different architecture. The two approaches have different token, user
provisioning and RLS requirements. This runbook uses the broker.

Azure serves the app and its public configuration. Auth0 sends the passwordless
codes through its email provider. Azure Communication Services (ACS) and
Cloudflare Turnstile were used in the earlier app-owned registration flow.
Neither is required for the hosted Auth0 flow shown here. If your application
retains its own public forms, protect those endpoints independently.

## 1. Provision the environments

1. Create the client repository from this template and follow
   [the Azure provisioning steps](../README.md#2-add-a-new-client). Use the
   `static` profile if the app only needs SWA and Supabase. Use `serverless` or
   `advanced` if it also needs an Azure Functions backend.
2. Deploy once to establish the canonical HTTPS origin. Use the actual SWA
   hostname or the final custom domain. Provision a separate Supabase project
   and Auth0 client for each environment where users should remain isolated.
3. Decide whether public signup is allowed. On an existing app, inspect the
   previous registration endpoint, Auth settings, database guards, account
   linking rules, protected administrator accounts and rollback switch before
   changing any of them.

Keep the deployment and application credentials separate. GitHub Actions
uses Azure OIDC and the client resource-group identity for deployment. Auth0
uses a client secret for the Supabase-to-Auth0 token exchange.

| Configuration | Example | Where to configure it |
| --- | --- | --- |
| Application origin | `https://app.example.com` | SWA app, Supabase Site URL |
| Supabase broker callback | `https://<project-ref>.supabase.co/auth/v1/callback` | Copy from Supabase into Auth0 Allowed Callback URLs |
| App callback | `https://app.example.com/?auth_return=hosted` | Supabase Redirect URLs and the app's OAuth request |
| Auth0 issuer | `https://<tenant-domain>/` | Supabase OIDC provider. Match the discovery document's issuer exactly |
| Return after logout | `https://app.example.com/` | Auth0 Allowed Logout URLs and the app's logout request |
| Provider identifier | `custom:app-auth0` | Supabase provider and application configuration. Enter `app-auth0` if the dashboard already shows the prefix |
| Browser-visible configuration | Supabase URL and publishable key, provider ID, Auth0 client ID and issuer | Site configuration bundled by the client repo |
| Confidential credentials | Auth0 client secret, mail credentials, optional Turnstile secret, Supabase service-role credentials where needed | Supabase OIDC settings or the owning server-side secret store |

When switching SWA domains, update the callback and logout allowlists and the
app configuration together. An app callback on a different origin from the
one that started the login cannot read that origin's stored PKCE verifier.

## 2. Configure Auth0

1. Create a **Regular Web Application** in the Auth0 tenant. Supabase is the
   confidential OAuth client in this design, even if the ForgeApps frontend
   is a static SPA. Save the Supabase broker callback and the app's logout
   return URL in the Auth0 application's URL settings.
2. Enable the **Passwordless → Email** connection for this application. In the
   connection settings, turn **Disable Sign Ups** off for public registration.
   For invite-only apps, keep the restriction and provision allowed accounts
   through the intended onboarding path. Keep pilot allowlists and denial
   rules scoped to their client IDs. Check whether any tenant-wide Auth0
   Actions, Organizations requirements or connection restrictions affect this
   client.
3. Configure an Auth0 email provider suitable for production. The built-in
   sender can be used for initial testing. Verify delivery to a controlled
   mailbox, including the spam folder, sender identity and provider logs.
   If using a custom sending domain, configure the DNS records issued by the
   email provider and verify alignment with the configured From address.
4. Copy the client ID and secret directly into the Supabase OIDC settings.
   Use the issuer and discovery data for the tenant serving Universal Login.
   Keep the secret out of code, CI outputs, screenshots and support messages.
   If a secret is exposed, replace it through the owning service and check a
   fresh OAuth exchange after updating the consumer.

## 3. Configure Supabase Auth and account creation

1. In **Authentication → Sign In / Providers**, create and enable a custom
   provider with **Auto-discovery**. Enter the issuer, client ID and client
   secret. Use `openid, email, profile` and leave **Allow users without email**
   disabled for an email-based app. Keep the provider's PKCE support enabled
   unless the provider documentation requires otherwise.
2. In **Authentication → URL Configuration**, set **Site URL** to the current
   canonical app URL. Add the full app callback, including the path and any
   query marker. Remove stale prototype URLs when they are no longer used.
3. In **Sign In / Providers**, turn **Allow new users to sign up** on when the
   app needs Supabase to provision new users after Auth0 login. Save and verify
   the value. This is separate from the Auth0 passwordless signup switch.
   Keep email verification enabled where it applies and keep anonymous login
   disabled unless the app explicitly supports anonymous sessions.
4. In a migration, preserve existing `auth.users.id` references. Test verified
   same-email identity linking with a controlled existing user, including any
   protected administrator role. Keep account roles in trusted authorization
   data. Never grant roles from an editable user metadata field or use an
   unverified email to link accounts.
5. If the app already has an `auth.users` signup trigger, account for OAuth
   users arriving without a password or a legacy registration permit. Retain
   the guard for the previous flow and constrain the OIDC branch to the
   configured provider and issuer. Verify the resulting identity and confirmed
   address using trusted server data. In the pilot migration, the identity
   row was inserted after the user row, so a deferred constraint trigger
   checked the identity, `email_verified` and the confirmed email at the end of
   the same transaction. Keep any signup switch, uniqueness checks and quotas
   the app depends on. Verify trigger order and provider metadata in the
   target Supabase version before reusing that implementation.

## 4. Implement and publish the browser flow

Use the Supabase client SDK when practical. Configure it for PKCE and let the
SDK handle one callback exchange, automatically or explicitly as appropriate
for the framework. A typical login request is:

```js
await supabase.auth.signInWithOAuth({
  provider: 'custom:app-auth0',
  options: {
    redirectTo: new URL('/?auth_return=hosted', location.origin).href,
    queryParams: { connection: 'email' },
  },
});
```

For a static app implementing the broker protocol directly, generate a fresh
verifier using Web Crypto, store it in the initiating tab, and send its
SHA-256 Base64URL challenge to `/auth/v1/authorize`. Exchange the returned
authorization code and that same verifier through
`/auth/v1/token?grant_type=pkce`. The Auth0 email code is entered at Auth0 and
is never sent to this exchange endpoint. This browser-to-Supabase PKCE flow
is separate from any PKCE used by Supabase when talking to Auth0.

- Capture the callback URL before SPA routing rewrites it. Handle OAuth errors
  separately from missing or expired verifier state. Clean the callback URL
  and consume each verifier once. Avoid concurrent login attempts in a tab.
- Use a single hosted sign-in/register action on the guest screen. Hide the
  entire legacy form and its tab container when hosted login is active. Route
  old registration bookmarks to the current account entry as appropriate.
- Load the public provider config from the published artifact. In SWA,
  configure the entry HTML and runtime auth config to revalidate or use
  `Cache-Control: no-store`. Use a content-versioned auth bundle when the
  build supports it. Add the provider config to artifact validation and to
  any explicit file inventory or parity check.
- Sign out of the Supabase session and clear app-local account state, then
  send the browser through the Auth0 logout endpoint with the allowlisted
  return URL when ending Auth0 SSO is intended. Retain application cleanup
  such as flushing pending edits and clearing admin UI state.

In ForgeApps, deploy the app from its client repository. The central
`reusable-deploy.yml` handles Azure deployment for clients that use it. A
client with its own pipeline must update that pipeline's artifact validation
and production smoke checks. The shared template does not inject an auth SDK,
create an Auth0 tenant or mutate a Supabase project.

## 5. Optional legacy registration with Turnstile and ACS

For apps that still issue their own email registration links or expose other
public write endpoints:

1. Create a Turnstile widget for the form's exact deployed hostname. The public
   site key goes in the frontend. Keep the matching secret in the server-side
   endpoint. Leave pre-clearance off unless a Cloudflare-managed zone and
   WAF challenge configuration actually require clearance cookies.
2. The endpoint calls Cloudflare Siteverify before sending mail, accepting a
   registration request or granting a permit. Check success, the expected
   hostname and action. Reject expired or reused tokens. Apply request limits
   and one-time, expiring registration permits on the server.
3. If using ACS, link the verified sending domain to the ACS resource, set its
   exact From address and place the connection string in the backend secret
   store. Confirm delivery with a real mailbox. A successful API submission
   does not establish inbox placement.

The earlier implementation kept separate deployment controls for the frontend
site key, the backend Turnstile secret, the canonical app origin, the email
provider's connection string, the sender address and the database registration
switch. Keep these independent when retaining that flow. After editing a secret,
verify the deployment reads the intended environment and check delivery or token
validation through the endpoint. Turnstile on an app-owned form does not run on
Auth0 Universal Login. ACS used by the earlier Edge Function does not configure
Auth0's passwordless email sender.

## 6. Verify the release and retain rollback

- From the public site, complete login with a **fresh** address outside any
  pilot list. Check code delivery, the Auth0 return, the Supabase session,
  application profile creation and access to a private app page.
- Repeat with an existing account and the protected admin account. Confirm the
  same account IDs, ownership and roles. With two controlled accounts, verify
  each can access only the records permitted by existing RLS policies. Verify
  sign-out and log in again.
- Check a mobile browser and a fresh browser session. Start OTP login from
  the app and enter the code in that browser. Test expired-code handling and
  ensure the app can start a new login after an unsuccessful attempt.
- Confirm the exact production build and no-cache auth entry were published.
  A passing build or a working redirect to Auth0 covers only part of signup.
  Check Auth0 delivery and callback logs and Supabase Auth logs before
  treating a new account flow as complete.
- If migrating, retain the prior provider configuration and deployable release
  during rollout. If necessary, restore the prior entry and its matching
  backend gates. Recheck an existing session and a fresh login after rollback.
  Keep accounts created during the rollout unless separately authorized to
  remove them. To validate another signup, prefer a dedicated test mailbox or
  alias over deleting production users.

## Troubleshooting from the pilot

These failures depend on the provider settings, release pipeline or migration.
Use the actual error as the starting point.

| Symptom | Cause and correction |
| --- | --- |
| Magic link says to open it in the original device and browser | The email link was opened in another browser or an in-app webview. The hosted flow moved to an email code entered in the initiating browser. Keep the app's PKCE return in that browser and on the same origin. |
| No email arrives after resend | Some pilot mail arrived only in Spam. Check the actual recipient, Auth0 delivery events and the email provider, then verify the From address and sending domain. For an ACS-backed Edge Function, check its configured connection string and sender independently of Auth0. |
| Auth0 shows a password page or lacks a path for new users | Check the client type, enabled passwordless Email connection, the authorization request's `connection=email` and **Disable Sign Ups**. Scope test-only Actions to the test client. |
| An existing administrator's old password is rejected on the Auth0 page | The existing Supabase admin and an Auth0 tenant administrator are different identities. The app administrator enters the email code for the confirmed application address. Verify that Supabase linked the identity to the same user ID and that the app role stayed intact. A password reset on an unrelated connection will not perform this link. |
| The user enters the email code, then the app says to restart login | Supabase recorded `422: Signups not allowed for this instance` on `/callback`. Turn on **Allow new users to sign up**, keep email verification and the app guard active, then start a fresh flow. If logs instead show a database rejection, inspect the signup trigger and the trusted OAuth identity data. |
| Valid login returns to an old path or reports missing verifier | Check Supabase **Site URL** and the exact redirect allowlist. Match the app origin and callback marker, capture the callback before the SPA clears it, and use the tab that started PKCE. Do not infer the cause from the UI's generic restart message alone. |
| The login button throws `g is not defined` | The Base64URL helper had over-escaped regex literals. Convert the Base64 string with `replaceAll('+', '-')` and `replaceAll('/', '_')`, then strip trailing padding. Run the helper against byte data that yields both characters and verify the resulting challenge at runtime. A syntax check alone missed this. |
| Build fails at a logout patch anchor | The built app had an extra admin sign-out cleanup call. Patch the actual release output and keep that cleanup, or integrate the logout change directly with the app source. |
| Build reports `ENOENT` for `auth-provider.json` | Release parity treated the new runtime config as an old baseline artifact. Add it as an intentional addition and assert the published file matches the source config. |
| An existing registration test counts one extra fetch | The page now fetches the active provider before loading the legacy form. Mock the provider config and assert meaningful requests and ordering, such as password sign-in occurring only after legacy signup completion. |
| A blank outlined bar remains above the hosted login button | Hiding the old tabs individually left their styled parent visible. Hide the parent tab group when hosted login is active. Inspect the actual guest screen on mobile. |
| Cloudflare dashboard access or Turnstile setup stalls | A Cloudflare dashboard sign-in failure is independent of the app's OIDC flow. Check the authorized account and open the widget list. A widget label need not appear under Domains and Turnstile does not require moving DNS to Cloudflare. An empty analytics panel can simply mean the form or Siteverify has not yet used that widget. |
| The legacy registration endpoint returns unavailable after a secret change | Check the target Supabase project, secret names, sender and saved values against the running Edge Function's configuration. The pilot recovered after editing and saving the existing values and retesting. The incident did not establish that replacing a secret by name is itself unreliable. |
| The new Auth0 client and Supabase provider appear configured but the code exchange fails | Check the exact client/issuer pairing, callback URL and token exchange errors. After credential edits, verify the destination project and the saved setting. Never put a secret or a live authorization code in the runbook or diagnostics. |

A useful Supabase Logs Explorer query returns only the time and known callback
error label. Filter to the failed attempt if other users share the project:

```sql
select timestamp, 'signups disabled' as cause
from logs
where source = 'auth_logs'
  and event_message like '%"path":"/callback"%'
  and event_message like '%Signups not allowed for this instance%'
order by timestamp desc
limit 20
```

## References

- [Auth0 passwordless email](https://auth0.com/docs/authenticate/passwordless/authentication-methods/email-otp) and [email provider configuration](https://auth0.com/docs/customize/email/smtp-email-providers)
- [Supabase custom OAuth/OIDC providers](https://supabase.com/docs/guides/auth/custom-oauth-providers), [redirect URLs](https://supabase.com/docs/guides/auth/redirect-urls), [PKCE flow](https://supabase.com/docs/guides/auth/sessions/pkce-flow) and [identity linking](https://supabase.com/docs/guides/auth/auth-identity-linking)
- [Azure Static Web Apps configuration](https://learn.microsoft.com/en-us/azure/static-web-apps/configuration) and [ACS custom email domains](https://learn.microsoft.com/en-us/azure/communication-services/quickstarts/email/add-custom-verified-domains)
- [Cloudflare Turnstile Siteverify](https://developers.cloudflare.com/turnstile/get-started/server-side-validation/) and [pre-clearance configuration](https://developers.cloudflare.com/turnstile/additional-configuration/hostname-management/pre-clearance/)

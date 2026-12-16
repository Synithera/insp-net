# Local Page Request Generators

Generate a Facebook Page-creation cURL command from two local captures. Python
3.10 or newer is required; there are no third-party dependencies. The generator
does not contact Facebook or execute either input command.

`generate_invite.py` generates Page-admin invitation commands from the `invite`
template using the same local-only parsing and private output handling.
`generate_accept.py` generates acceptance commands from a captured invitation
acceptance operation, including Windows CMD-style captures.

`facebook_page_access.py` is a separate **read-only network client** for app-issued
user tokens. It checks identities, permissions, and Page-token availability
without captured Facebook sessions. It does not send or accept invitations.

## App-Token Page Access Checks

Use an admin **user access token issued by your Facebook app**, not an app access
token or browser cookie. Have the admin grant `pages_show_list` and
`pages_manage_metadata` and select the intended Page during login. The app's
configured permissions alone do not prove that a particular token has them.
An optional recipient user token resolves the recipient's app-scoped ID and name;
use the same app for both accounts. Matching app IDs are not verified by this tool.

1. Store the admin token in `./admin_access_token`, relative to the directory
   where you run the command. Store optional recipient tokens in private files.
   Each file contains only its token, with an optional trailing newline.
   Restrict files to `0600` (`chmod 600 ./admin_access_token`);
   symbolic links, files owned by another user, and group/world permissions are
   rejected. Do not put tokens in commands, chat, shared logs, or version control.
2. Choose a currently supported Graph API version using Meta's official version
   schedule. Set `FACEBOOK_GRAPH_VERSION` to that explicit value, including `v`.
   No API version is selected implicitly. Meta's version schedule lists
   September 24, 2026 as the end of Graph API `v20.0` availability; do not reuse
   that version from the supplied invitation example.
3. Run checks for MidNight JAD:

   ```bash
   python3 facebook_page_access.py \
     --page-id 1235137113023367 \
     --api-version "$FACEBOOK_GRAPH_VERSION" \
     --recipient-token-file "$HOME/.config/facebook/recipient.token"
   ```

Omit `--recipient-token-file` when recipient lookup is unnecessary. Use
`--admin-token-file /path/to/private/token` to override the default file. To read
the admin token from an environment variable instead, explicitly pass
`--admin-token-env FACEBOOK_ADMIN_TOKEN`; an existing `FACEBOOK_ADMIN_TOKEN`
does not override the default file automatically. The optional recipient token
still defaults to `FACEBOOK_RECIPIENT_TOKEN` when no recipient file is given.
Use `--recipient-token-env` to select another recipient variable. File and
environment-selector flags are mutually exclusive for each account. Supplying a
custom recipient variable requires it to exist; an unset default recipient
variable means recipient lookup is skipped. There is no raw token CLI argument.

The client reads `/me?fields=id,name` and `/me/permissions`, then paginates
`/me/accounts?fields=id,name,access_token,tasks` to find the requested Page. It
uses the selected Page token in memory to check `/me?fields=id,name` against the
Page ID. It verifies each successful response's `facebook-api-version` header
against the requested version, rejecting missing headers or silent version
upgrades. This runtime check is not a prediction of future version availability;
consult the official schedule when choosing or updating versions.

Output is JSON containing identities, granted/declined permissions, missing
permissions, returned Page tasks, and token-check status, never token values.
Page tokens are not saved. Exit code `0` means read-only preflight passed, **not**
that invitations are supported, that an invite was sent, or that Full control
was established. Exit code `2` means invalid input or incomplete/failed checks.
A Page absent from the list may be excluded by login selection or access scope;
absence does not establish that the Page does not exist.

Requests use HTTPS GET with bearer authorization, a 30-second timeout per request,
and bounded response size and pagination. Redirects are blocked. Pagination URLs
are validated against the exact Graph origin and expected versioned edge;
subsequent requests are rebuilt with the cursor, never copied from those URLs.
The client does not retry automatically. Error output excludes Facebook's raw
messages, response bodies, and request URLs, which could contain credentials.
Treat reports as private too: they contain names, IDs, and permission details.

### Invitation Limitation And Manual Fallback

The supplied `POST /{page-id}/page_access` contract has **not been established as
a supported public API for inviting personal users to a standalone Page**. This
tool neither probes that edge nor sends speculative writes. Business asset
assignment APIs are not assumed to accept app-scoped personal IDs or to apply to
a Page outside a business portfolio. Reported tasks are not translated into
Facebook Full control. No automated invitation endpoint is implemented.

Until the supported contract is established, use Facebook's Page access settings:

1. Switch into MidNight JAD and verify Page ID `1235137113023367`.
2. Open Settings, Page setup, Page access (labels may vary).
3. Under People with Facebook access, choose Add New and find the recipient.
4. Verify the profile and intended permissions. Enable Full control only if
   intended, then send the invitation.
5. Have the recipient review and accept in their own Facebook account. Verify
   the resulting access in Page access settings.

These manual steps still require Facebook account interaction. App-token checks
remove repeated session captures for supported reads, not the manual invitation
or recipient acceptance. Existing captured-session generators remain unchanged.

Official references: [Pages API getting started](https://developers.facebook.com/docs/pages-api/getting-started/),
[Graph API versions](https://developers.facebook.com/docs/graph-api/changelog/versions/),
and [Page reference](https://developers.facebook.com/docs/graph-api/reference/page/).

## Chrome Extension

For browser-session capture without exporting cURL, see
[`chrome_extension/README.md`](chrome_extension/README.md). Load that directory as
an unpacked Chrome extension. It provides Page creation from your personal
context and an explicitly confirmed full-control invitation after you manually
switch into the Page. Private Facebook mutations remain experimental; no live
success is implied by capture or HTTP 200.

## Usage

1. Save a fresh Facebook GraphQL cURL capture from the target account to a local
   UTF-8 file, such as `reference.curl`. Its inline cookies supply the account
   ID and session; separate user ID and cookie arguments are unnecessary.
2. Keep the existing `request` file as the Page-creation operation template.
3. Generate a new command:

   ```bash
   python3 generate_request.py \
     --reference reference.curl \
     --page-name "My New Page" \
     --output generated_request.curl
   ```

Success prints only the output path. The output file is created with permissions
`0600` (owner read/write), and existing files are never overwritten. The parent
directory must already exist. Neither input is changed.

Use `--template /path/to/creation.curl` to override the default `request` beside
the script. Use `python3 generate_request.py --help` for available arguments.

## Page Admin Invitations

1. Switch into the target Page in Facebook and save a fresh GraphQL cURL capture
   as `page_reference.curl`. Unlike creation, the captured invite uses the Page
   ID in the `i_user` cookie and both `av` and `__user` form fields. All three
   must match `--page-id`; `c_user` remains the personal account's session ID.
   By default, a personal-account capture such as `request`, or a capture for
   another Page, is rejected rather than silently switching identities. The
   explicit experimental mode below accepts a personal-account capture.
2. Supply the recipient's numeric user ID as `--admin-id`, not a name or URL.
3. Choose exactly one permission flag and generate the command:

   ```bash
   python3 generate_invite.py \
     --reference page_reference.curl \
     --page-id 61597762044094 \
     --admin-id 61597046670773 \
     --full-control \
     --output generated_invite.curl
   ```

**Executing the generated command attempts to grant Page access to the supplied
user. `--full-control` explicitly requests full control. Verify the recipient
and intended permissions before executing it.** Generation sends nothing.

Use `--no-full-control` instead to set `grant_full_control` to `false`. No other
permission fields are inferred or added; this is not a configurable task-role
generator. Permission behavior and request acceptance still require Facebook
validation. There is no implicit permission default, even though `invite`
currently contains `grant_full_control: true`.

The generator replaces `variables.input.additional_profile_id` and `actor_id`
with the Page ID, `admin_id` with the recipient ID, and `grant_full_control` with
the explicit permission choice. It preserves other template variables,
including `client_mutation_id` and `scale`. Session cookies, security fields,
and browser headers come only from the reference, never from the template.
The operation fields come from `invite`; use `--template` to supply a different
invitation capture. A fresh reference that is itself an invitation capture
can also serve as both `--reference` and `--template`.

Output uses the canonical GraphQL URL, drops captured URL query parameters and
stale navigation/transport headers, and applies JSON then UTF-8 form encoding.
Output is owner-only (`0600`) and existing files are never overwritten.

### Experimental Personal-Session Reuse

To try the existing personal-account `reference.curl` without first capturing
a Page-context request, add `--experimental-personal-session`. This uses browser
session cookies, not the OAuth token in `admin_access_token`.

Replace `RECIPIENT_WEB_USER_ID` with the intended recipient's numeric Facebook
web user ID. Do not assume an app-scoped ID from `/me` is interchangeable.

```bash
python3 generate_invite.py \
  --reference reference.curl \
  --experimental-personal-session \
  --page-id 1235137113023367 \
  --admin-id RECIPIENT_WEB_USER_ID \
  --no-full-control \
  --output experimental_invite.curl
```

The input must act as the personal account: `av` and `__user` must match
`c_user`, and `i_user` must be absent or match `c_user`. A reference already
acting as a Page, including one with conflicting cookie and form identities,
is rejected in this mode.

The generated request preserves personal login cookies, including `c_user`
and `xs`, and all other reference cookies except `i_user`. It sets `i_user`,
`av`, `__user`, and the invitation actor to the target Page. Security fields
remain those of the personal reference; they are not refreshed or verified.
The original reference and template are not changed, and no browser profile
switch or network request occurs during generation. An experimental warning
prints to stderr; stdout still contains only the output path.

**This is an unverified Page-context synthesis experiment, not proof that
Facebook accepts the request or that it runs as a personal actor. Executing
the output attempts a real access grant. Confirm recipient and permissions
before execution.** The example explicitly sets `grant_full_control` to
`false`; that is not a guarantee of particular task permissions. Only use
`--full-control` if that grant is intended. Do not share the generated file
or raw captures: they contain login credentials.

## Accept Page Admin Invitations

Acceptance uses the invited person's session, not the Page session used to send
invitations. The supplied acceptance capture contains
`ProfilePlusCometAcceptOrDeclineAdminInviteMutation`. In that capture,
`input.actor_id` is the recipient's personal account ID, `input.user_id` is the
Page ID, and `input.profile_admin_invite_id` identifies the pending invitation.
The invitation ID is distinct from both the Page ID and the recipient ID.

1. Capture a fresh acceptance cURL from the invited account, or use a fresh
   personal-account GraphQL reference with a separate acceptance template.
2. Find the pending invitation's `profile_admin_invite_id` and its Page ID.
   The generator does not discover invitations or verify their owner online.
3. Generate a command, replacing `PAGE_ID` and `INVITE_ID` with numeric IDs:

   ```bash
   python3 generate_accept.py \
     --reference /Users/mac/Downloads/accept.txt \
     --page-id PAGE_ID \
     --invite-id INVITE_ID \
     --output generated_accept.curl
   ```

By default the reference also supplies the acceptance operation template. For a
different personal-account reference, add
`--template /Users/mac/Downloads/accept.txt`. The template supplies the operation
fields and variables, not its session credentials. No template credentials are
copied into generated output, and the Downloads capture is never modified or
copied into this project.

The generator sets `is_accept` to JSON `true`, `actor_id` to the reference's
`c_user`, `user_id` to `--page-id`, and `profile_admin_invite_id` to `--invite-id`.
Other template variables, including `scale` and `client_mutation_id`, remain
unchanged. Reference `c_user`, `av`, and `__user` must agree, with valid inline
session cookies and consistent security fields. An `i_user` cookie for a
different identity is rejected. IDs cannot turn the reference account into a
different recipient; Facebook must authorize that account for the invitation.

**Executing generated output attempts to accept the specified Page-access
invitation. Verify the Page, recipient account, and invitation before executing
it.** Generation makes no network requests. Acceptance does not choose or alter
the permissions offered by the invitation, and the generator cannot determine
whether an invitation is still pending. Output is owner-only (`0600`) and
existing files are never overwritten.

## What Gets Combined

- Reference capture: cookies, matching `c_user`/`av`/`__user` identity, `fb_dtsg`,
  `jazoest`, `lsd`, browser headers, and other captured form fields. The generator
  preserves security values; it does not derive, refresh, or verify them online.
- Creation template: `doc_id`, `fb_api_req_friendly_name`,
  `fb_api_caller_class`, `__crn`, `server_timestamps`, and the creation `variables`.
- New input: `variables.input.name` becomes the provided Page name;
  `variables.input.actor_id` becomes the reference account ID. Category, bio,
  `client_mutation_id`, and other creation defaults stay as supplied by the
  template. The unrelated reference query's variables are discarded.
- Headers: creation operation name and reference LSD are set consistently.
  Unrelated `x-fb-navigation-chain` and stale `content-length`, `host`, and
  `transfer-encoding` headers are omitted. cURL constructs transport headers.

The template's cookies, security values, and browser headers are not copied to
the generated request. A different reference query cannot establish whether the
template's creation operation ID is still current.

## Supported Capture Format

One shell-style `curl` command targeting
`https://www.facebook.com/api/graphql/`, optionally with URL query parameters,
with:

- `--url URL` or a positional URL.
- `-H 'name: value'` or `--header 'name: value'`.
- One inline `-b 'name=value; ...'`, `--cookie 'name=value; ...'`, or Cookie header.
- One inline `--data-raw 'key=value&...'` or `--data 'key=value&...'` form body.
- Optional backslash-newline continuations, as in browser-exported cURL.

Chrome-style Windows CMD captures starting with `curl ^"URL^"` or
`curl --url ^"URL^"` are also accepted. Caret escapes and caret-newline
continuations are decoded locally before parsing; quoted browser headers are
preserved. Generated output always uses POSIX shell quoting for macOS/Linux,
not Windows CMD syntax. This is not a general-purpose CMD or PowerShell parser.

Options and values must be separate arguments. Unsupported options, multiple
commands, duplicate headers/form fields/cookies, malformed quoting or JSON,
and file-based cookie/body inputs are rejected. JSON variables must be objects
with no duplicate keys. Input commands are parsed as text, never evaluated.

The creation reference must contain `c_user` and `xs` cookies, matching `av` and `__user`
fields, and nonempty `fb_dtsg`, `jazoest`, and `lsd`. If `x-fb-lsd` is supplied, it
must match `lsd`; otherwise the matching header is added. Acting-as-Page captures
with mismatched identities are rejected rather than guessed. The template must
identify `AdditionalProfilePlusCreationMutation` and contain creation input
fields `actor_id` and `name`.

## Credentials And Limitations

**Both captures and generated output contain account credentials. Keep them
local, out of version control, chat messages, and shared logs.** Existing input
permissions are not changed; restrict them yourself if needed. If credentials
have already been exposed, invalidate the affected Facebook sessions.

Do not assume generation means the request will succeed. Session expiry,
additional server checks, route-specific context, and changes to Facebook's
internal operation can still cause rejection. No live validation or automatic
refresh is performed. Executing generated cURL attempts a real Page creation,
invitation, or invitation acceptance; generation alone performs none of these
actions.

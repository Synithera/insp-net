# Facebook Page Management Invitations: API And Session Research

Research date: December 15, 2026.

Implementation update: `generate_invite.py` now offers explicit
`--experimental-personal-session` mode to generate a request from a personal
capture. The original strict behavior remains the default. This is local
request generation, not live validation of Facebook acceptance. The original
generator observations below describe behavior before that addition.

Target: MidNight JAD, Page ID `1235137113023367`.

Goal: invite another account to manage the Page without repeatedly switching
into the Page in Facebook or capturing a new browser request for each Page.

This report concerns Page-management access, not invitations to like or follow
a Page. It records documentation findings and observations from local captures.
No authenticated Facebook requests, invitations, or ownership changes were
performed as part of this research. No credentials are included.

## Main Finding

Two routes are worth considering:

1. A documented Business Portfolio API route that can use an authorized admin's
   user access token without manually switching into the Page.
2. An unverified browser-session route using the existing internal invitation
   capture, potentially avoiding repeated manual switching and capture work.

No documented personal-token-only invitation operation was established for
this standalone Page. That is a documentation finding, not proof that every
undocumented method is impossible.

## 1. Standalone Page And Personal Access Token

The supplied preflight report confirms that:

- Graph API `v26.0` responded with the requested version.
- The admin user token has `pages_show_list` and `pages_manage_metadata`.
- The requested Page appears in the admin's Page list.
- The returned Page token resolves to the requested Page.
- Reported tasks include `MANAGE`.
- No recipient identity was checked and no invitation was sent.

Missing permissions are therefore no longer the identified blocker. The
remaining issue is the invitation operation and its supported account model.

### Public API Findings

- The Page `roles` reference does not provide a create or update operation for
  adding Page roles. It is not a documented invitation endpoint.
- `POST /{page-id}/assigned_users` exists, but its `user` parameter expects a
  business user ID or system user ID. It does not accept an ordinary user ID as
  an interchangeable substitute.
- The supplied `POST /{page-id}/page_access` invitation contract was not
  established from official documentation.
- A token exposing `MANAGE` does not by itself prove that a particular
  invitation endpoint exists or that an intended grant equals Facebook Full
  control.

Conclusion: successful token checks do not establish a supported invitation
path while the Page remains outside a business portfolio.

References: [Page roles][roles], [Page assigned users][assigned-users], and
[Page reference][page].

## 2. Business Portfolio And API: Documented Route

Meta's business-asset guide documents using an authorized admin's user access
token to claim a Page and assign business users to it. This avoids manually
switching into the Page for those API operations.

Prerequisites include `business_management` and appropriate administration and
Page access. The supplied token report does not include `business_management`.
The Page's eligibility and the admin's ability to claim it must be verified;
the current preflight does not establish those conditions.

### Workflow

1. Have a business portfolio administered by the account making the requests.
2. Add or claim MidNight JAD through `POST /{business-id}/owned_pages`, supplying
   `page_id=1235137113023367` with the authorized admin user token.
3. Invite the other account into the business through
   `POST /{business-id}/business_users`, using its email and intended business
   role. Recipient invitation acceptance remains a separate action.
4. Obtain the recipient's business user ID, rather than substituting the
   app-scoped ID returned by Facebook Login.
5. Assign Page access through `POST /{page-id}/assigned_users`, using the business
   user ID and the intended supported task set.
6. Verify business membership and assigned Page access separately.

Conceptual requests only; these are not commands ready to execute:

```text
POST /{BUSINESS_ID}/owned_pages
     page_id=1235137113023367

POST /{BUSINESS_ID}/business_users
     email={RECIPIENT_EMAIL}
     role=EMPLOYEE

POST /1235137113023367/assigned_users
     user={RECIPIENT_BUSINESS_USER_ID}
     tasks={INTENDED_SUPPORTED_TASKS}
```

Do not assume the five tasks in the original invitation document automatically
map to Facebook Full control. Select the intended supported task set and verify
the resulting access.

**This changes the Page's business setup. Do not claim or move the Page merely
to test an endpoint. A business-ownership change requires an explicit decision
and review of its effects on existing access and integrations.**

References: [Business asset Page management][business-pages],
[Business users][business-users], and [Page assigned users][assigned-users].

## 3. Existing Browser Session: Relevant Experiment

Switching the acting Page is not necessarily obtaining a new login session.

### Observations From Local Files

The local `invite` capture contains:

- Personal-account session cookies, including `c_user` and `xs`.
- Page context in `i_user`, `av`, and `__user`.
- Internal operation `ProfilePlusCoreAppAdminInviteMutation`.
- Page ID in `input.actor_id` and `input.additional_profile_id`.
- Browser security fields `fb_dtsg`, `jazoest`, and `lsd`.
- No OAuth bearer authorization header or `access_token` form field.

The separate `reference.curl` capture acts as the personal account rather than
the Page.

Before experimental mode was added, `generate_invite.py` rejected a
personal-context reference before sending anything. The generator sets the
Page actor and also sets `av` and `__user` to the Page ID.

What this proved: the original generator required a pre-captured Page context.

What this does not prove: Facebook requires a new authenticated session or a
manual browser switch for every Page. The local validator is not independent
evidence of that server requirement.

### Plausible Approach, Still Untested

Reuse one valid personal login session, establish an isolated request context
for the target Page, obtain any required fresh context/security values, and
then submit the captured invitation mutation as a separate action.

This could remove repeated manual switching and request capture. However:

- Merely replacing `i_user`, `av`, and `actor_id` is not verified to work.
- The captured operation still acts as the Page, even though authentication
  comes from a personal login session.
- An app-scoped recipient ID from `/me` must not be assumed interchangeable
  with the recipient ID expected by the internal web operation.
- Session expiry, security checks, reauthentication, and changes to internal
  operation identifiers may affect feasibility.
- Captured requests alone do not prove delivery. Server responses, pending
  invitation state, and recipient acceptance must be verified separately.
- This is an undocumented Facebook web operation, not a supported Graph API
  integration.

Correction to the earlier conclusion: saying that manual invitation is the
only option was too strong. Session reuse remains an experiment worth testing;
it has not been validated.

## Recommendation

For the existing standalone Page, investigate session reuse next, rather than
adding more OAuth permissions. First determine whether the same personal
session can establish valid Page context without changing the browser's active
profile. Keep invitation submission separate and explicit.

If a documented token-based integration is required, evaluate the Business
Portfolio route. It requires a deliberate business-setup change and is not a
drop-in replacement for standalone Page invitations.

No working no-switch invitation command was established by this research.
Neither the original `/page_access` example nor the proposed session-context
experiment should be presented as a verified solution.

## Official References

- [Graph API Page reference][page]
- [Graph API Page roles reference][roles]
- [Graph API Page assigned users reference][assigned-users]
- [Business asset management: Pages][business-pages]
- [Graph API Business users reference][business-users]

These are documentation references, not evidence of successful live execution
against this Page. Consult their current requirements before implementation.

[page]: https://developers.facebook.com/docs/graph-api/reference/page/
[roles]: https://developers.facebook.com/docs/graph-api/reference/page/roles/
[assigned-users]: https://developers.facebook.com/docs/graph-api/reference/page/assigned_users/
[business-pages]: https://developers.facebook.com/docs/business-management-apis/business-asset-management/guides/pages/
[business-users]: https://developers.facebook.com/docs/graph-api/reference/business/business_users/

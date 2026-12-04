# Settings and administration

Settings live in two places, because they belong to two different things.

**Your account** (`/account`) is about the person, and follows them into
every organization:

- **Profile.** The display name can be changed. It is trimmed, inner
  whitespace is collapsed, and it must be 1 to 100 characters on one line (no
  control characters), contain at least one letter or number, and contain no
  bidirectional formatting characters (U+061C, U+200E, U+200F, U+202A to
  U+202E, U+2066 to U+2069), which can make a name read as something other
  than what was typed. The zero-width joiner and non-joiner are allowed:
  several scripts and many emoji need them. A name made only of invisible
  characters is refused. One rule
  ([`src/lib/display-name.ts`](../src/lib/display-name.ts)) is applied by the
  sign-up and profile forms and by the auth layer, on both `/sign-up/email`
  and `/update-user`, so a request sent straight to the HTTP endpoint meets
  it too. The email address is shown with its verification state and cannot
  be changed.
- **Security.** A summary of what protects the account as it is (confirmed
  email, sign-in method, number of signed-in devices, and a plain statement
  that two-step verification is not available), and the password change,
  which needs the current password and signs out every other device.
- **Devices.** Every session, with sign-out for one or for all others.
- **Organizations.** Each organization the person belongs to, their role in
  it, and links to its settings and to their notification preferences there.
- **Preferences.** Theme is kept in the browser; notification preferences
  are per organization.

**An organization's administration** is three existing pages tied together by
one row of links (`SettingsNav`): *Organization* (`/{slug}/settings`: name,
brand colour, currency, time zone, its permanent address and member count,
leaving, transferring ownership, deleting), *Members and invitations*
(`/{slug}/members`) and *Departments*. The row also links to the viewer's own
notification preferences and account. It is navigation only: every page and
every service still decides for itself what a role may see and do, and a role
that may only read a page gets it read-only. The roles, the rules for
changing them and the ownership invariant are unchanged and are described
under [Roles](organizations-and-access-control.md#roles).

Destructive operations ask twice: leaving and transferring ownership show a
confirmation step before anything is sent, removing a member confirms, and
deleting an organization requires typing its address. The confirmation is a
courtesy of the interface; the rules themselves are enforced by the services
and the database whatever a request looks like.

## The profile endpoint

Changing a name goes through Better Auth's `/update-user`, which by itself
would also accept a picture address and any additional user field. A request
hook narrows it: the body must be an object with exactly one field, `name`,
holding a valid name, or the request is refused with 400 and nothing is
changed. (Extra fields are refused, not dropped: a hook's replacement body
is merged with the original, so dropping them there is not possible.) The
endpoint acts on the session's own user only (there is no user id in the
request to aim at anyone else), requires a same-origin request, and is rate
limited to 10 changes per 10 minutes per client address. `/change-email` and
`/delete-user` are disabled and answer 404.

Sign-up has the same kind of hook: `/sign-up/email` refuses a body whose name
does not pass the rule, or that carries a picture address, with 400.

## Organization names

An organization's name is 2 to 80 characters on one line, without control
characters or bidirectional formatting characters
([`src/lib/organization-name.ts`](../src/lib/organization-name.ts)). The form
and the services apply the same rule, so a replayed or hand-written request
cannot store what the form would refuse. The name appears in emails and in
other people's navigation, which is why it is held to one plain line.

## Known limitations

See [Known limitations: Settings and administration](known-limitations.md#settings-and-administration).

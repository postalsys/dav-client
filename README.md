# @postalsys/dav-client

A small WebDAV client for CalDAV (RFC 4791) and CardDAV (RFC 6352): the requests calendar and contacts
sync needs and nothing else. Used by [EmailEngine](https://emailengine.app) for the calendars and
contacts of IMAP accounts.

- PROPFIND, REPORT (calendar-query, addressbook-query, sync-collection, multiget), PUT with
  `If-Match` / `If-None-Match`, DELETE, MKCALENDAR, MKCOL, PROPPATCH
- principal and home set discovery, following the one move a server is allowed to make (a
  `.well-known` redirect, a home set on another host of the same provider)
- server discovery for an email address: a table of known providers, RFC 6764 SRV and TXT records,
  `/.well-known`
- VTIMEZONE definitions for IANA zones, built from the zone data in `Intl`

The client takes its `fetch` function from the caller, so the caller decides the network route, the
egress policy and how redirects are followed. Every request carries the login, so requests are held
to the server's origin: a path or URL naming another host is refused.

## Usage

```js
const { DavClient, discoverCandidates } = require('@postalsys/dav-client');

const candidates = await discoverCandidates({ email: 'ann@example.com', service: 'caldav' });
const client = new DavClient({ baseUrl: candidates[0], fetch, auth: { user: 'ann@example.com', pass: 'app-password' } });

const { homeSet } = await client.discoverHome('caldav');
const calendars = await client.propfind(homeSet, ['d:resourcetype', 'd:displayname'], 1);
```

## License

MIT

# @postalsys/dav-client

A WebDAV client for CalDAV and CardDAV, server discovery and VTIMEZONE generation. EmailEngine uses it
for the calendars and contacts of IMAP accounts (`lib/pim/backends/dav.js` there).

Shared tooling baseline of the postalsys packages: TypeScript sources in `src/`, built twice by
`scripts/build.js` (ES modules in `dist/esm`, CommonJS in `dist/cjs`); `node:test` tests in `test/`;
ESLint 10 and Prettier (printWidth 160); exact dependency pins; `npm run test:cjs` loads the CommonJS
build with require(esm) disabled, because EmailEngine's pkg binaries can only load CommonJS. Never add
an ES-module-only dependency.

Two rules are load-bearing:

- **Requests stay on one origin.** Every request carries the account's login. `resolve()` refuses a
  path or URL that names another host (a `//host` path, a backslash, an absolute URL elsewhere). The
  only place the client may move to another origin is `discoverHome()`.
- **The caller owns the network.** The client never creates a dispatcher or follows redirects on its
  own; the `fetch` it is given does both.

// @postalsys/dav-client: a small WebDAV client for CalDAV and CardDAV, server discovery for email
// accounts, and VTIMEZONE definitions built from Intl.

import {
    DavClient,
    DavError,
    isUnsafePath,
    parseMultistatus,
    hrefsOf,
    textOf,
    escapeXml,
    decodeHref,
    encodeHref,
    NS,
    NS_ATTRS,
    XML_DECL,
    MAX_RESPONSE
} from './client.js';
import { discoverCandidates, knownProviderUrl, domainsFor, KNOWN_PROVIDERS } from './discovery.js';
import { buildVTimezone, transitions, wallClockMs } from './vtimezone.js';

export type * from './client.js';
export type * from './discovery.js';
export type * from './vtimezone.js';

export {
    DavClient,
    DavError,
    isUnsafePath,
    parseMultistatus,
    hrefsOf,
    textOf,
    escapeXml,
    decodeHref,
    encodeHref,
    NS,
    NS_ATTRS,
    XML_DECL,
    MAX_RESPONSE,
    discoverCandidates,
    knownProviderUrl,
    domainsFor,
    KNOWN_PROVIDERS,
    buildVTimezone,
    transitions,
    wallClockMs
};

export default {
    DavClient,
    DavError,
    isUnsafePath,
    parseMultistatus,
    hrefsOf,
    textOf,
    escapeXml,
    decodeHref,
    encodeHref,
    NS,
    NS_ATTRS,
    XML_DECL,
    MAX_RESPONSE,
    discoverCandidates,
    knownProviderUrl,
    domainsFor,
    KNOWN_PROVIDERS,
    buildVTimezone,
    transitions,
    wallClockMs
};

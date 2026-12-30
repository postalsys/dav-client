// A small WebDAV client for CalDAV (RFC 4791) and CardDAV (RFC 6352): the requests calendar and
// contacts sync needs and nothing else. It takes its fetch function from the caller, so the caller
// decides the network route, the egress policy and how redirects are vetted.
//
// Every request carries the account's login, so requests are held to the origin the client was
// created for, or the one discovery settled on (discoverHome()). A path from a caller or from a
// server response that would leave it is refused.

import { XMLParser } from 'fast-xml-parser';

export const NS: Record<string, string> = {
    d: 'DAV:',
    c: 'urn:ietf:params:xml:ns:caldav',
    card: 'urn:ietf:params:xml:ns:carddav',
    cs: 'http://calendarserver.org/ns/',
    ical: 'http://apple.com/ns/ical/'
};

export const XML_DECL = '<?xml version="1.0" encoding="utf-8"?>';
export const NS_ATTRS = Object.entries(NS)
    .map(([prefix, uri]) => `xmlns:${prefix}="${uri}"`)
    .join(' ');

const ARRAY_ELEMENTS = new Set(['response', 'propstat', 'href', 'comp', 'privilege', 'supported-report', 'calendar-user-address-set']);

const parser = new XMLParser({
    removeNSPrefix: true,
    ignoreAttributes: false,
    attributeNamePrefix: '@',
    parseTagValue: false,
    trimValues: true,
    isArray: (name: string) => ARRAY_ELEMENTS.has(name)
});

/** The largest response body accepted from a DAV server */
export const MAX_RESPONSE = 32 * 1024 * 1024;

/** A fetch-compatible function: the caller's network route, egress policy and redirect handling */
export type FetchFunction = (url: string, init: { method: string; headers: Record<string, string>; body?: string | Buffer | undefined }) => Promise<Response>;

export interface DavAuth {
    user?: string;
    pass?: string;
    bearer?: string;
}

export interface DavClientOptions {
    /** The server or context URL */
    baseUrl: string;
    fetch: FetchFunction;
    auth?: DavAuth | null;
    userAgent?: string;
}

export interface MultistatusEntry {
    href: string;
    props: Record<string, unknown>;
    status: number | null;
}

export type Multistatus = MultistatusEntry[] & { syncToken?: string | null };

export interface DavResponse {
    status: number;
    headers: Headers;
    body: string | Buffer;
    url: string;
}

export interface RequestOptions {
    depth?: number | string;
    body?: string | Buffer;
    headers?: Record<string, string>;
    binary?: boolean;
    allowStatus?: number[];
}

export class DavError extends Error {
    statusCode: number;
    davStatus: number;
    code: string;

    constructor(message: string, status: number, code?: string) {
        super(message);
        this.davStatus = status;
        if (status >= 400 && status < 600) {
            this.statusCode = status === 401 || status === 403 ? 403 : status >= 500 ? 502 : status;
        } else {
            this.statusCode = 502;
        }
        this.code =
            code ||
            (status === 404 ? 'DavNotFound' : status === 412 ? 'DavPreconditionFailed' : status === 401 ? 'DavAuthenticationFailed' : 'DavRequestFailed');
    }
}

/**
 * Whether a path could make a request leave the server it names: //host, a backslash (which URL
 * parsing reads as a slash), or a control character
 */
export function isUnsafePath(value: string): boolean {
    const text = String(value);
    if (text.startsWith('//') || text.includes('\\')) {
        return true;
    }
    for (let i = 0; i < text.length; i++) {
        const code = text.charCodeAt(i);
        if (code < 0x20 || code === 0x7f) {
            return true;
        }
    }
    return false;
}

export const escapeXml = (value: unknown): string =>
    String(value).replace(/[<>&'"]/g, char => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' })[char] as string);

const propList = (props: string[]): string => props.map(prop => `<${prop}/>`).join('');

/** The text of a parsed element, null when there is none */
export function textOf(value: unknown): string | null {
    if (value === undefined || value === null) {
        return null;
    }
    if (typeof value === 'object') {
        const text = (value as Record<string, unknown>)['#text'];
        return text !== undefined ? String(text) : null;
    }
    return String(value);
}

/**
 * An href decoded segment by segment. decodeURI leaves reserved characters such as %40 (@, common
 * in a principal path) encoded, and encoding that again would name a resource that does not exist.
 * An encoded slash belongs to its segment and stays encoded
 */
export function decodeHref(href: string | null): string | null {
    if (!href) {
        return href;
    }
    const [path = '', query] = String(href).split('?');
    const decoded = path
        .split('/')
        .map(segment => {
            try {
                return decodeURIComponent(segment).replace(/\//g, '%2F');
            } catch {
                return segment;
            }
        })
        .join('/');
    return query === undefined ? decoded : `${decoded}?${query}`;
}

/** The path of a decoded href as a request path */
export function encodeHref(href: string): string {
    const [path = '', query] = String(href).split('?');
    const encoded = path
        .split('/')
        .map(segment => encodeURIComponent(segment).replace(/%40/g, '@').replace(/%252F/gi, '%2F'))
        .join('/');
    return query === undefined ? encoded : `${encoded}?${query}`;
}

/** The hrefs inside a property such as current-user-principal or calendar-home-set */
export function hrefsOf(value: unknown): string[] {
    if (!value || typeof value !== 'object') {
        return [];
    }
    return ([] as unknown[])
        .concat((value as Record<string, unknown>).href || [])
        .map(textOf)
        .filter((entry): entry is string => !!entry)
        .map(entry => decodeHref(entry) as string);
}

/**
 * Reads a multistatus body into one entry per response: its href, the properties that came back
 * with a 2xx status, and the response status itself (sync-collection reports a 404 for removals)
 */
export function parseMultistatus(body: string): Multistatus {
    const doc = parser.parse(body || '') as Record<string, any>;
    const multistatus = (doc.multistatus || {}) as Record<string, any>;
    const responses = (multistatus.response || []) as Record<string, any>[];
    const entries: Multistatus = responses.map(response => {
        const props: Record<string, unknown> = {};
        for (const propstat of (response.propstat || []) as Record<string, any>[]) {
            if (!/\s2\d\d\s/.test(` ${textOf(propstat.status) || 'HTTP/1.1 200 OK'} `)) {
                continue;
            }
            Object.assign(props, propstat.prop || {});
        }
        const statusMatch = /\s(\d{3})\s/.exec(` ${textOf(response.status) || ''} `);
        return { href: decodeHref(textOf((response.href || [])[0])) as string, props, status: statusMatch ? Number(statusMatch[1]) : null };
    });
    entries.syncToken = textOf(multistatus['sync-token']);
    return entries;
}

export interface DiscoveredHome {
    principal: string;
    homeSet: string;
    baseUrl: string;
    addresses: string[];
    scheduleOutbox: string | null;
}

export interface SyncResult {
    changed: MultistatusEntry[];
    removed: string[];
    syncToken: string | null;
    reset: boolean;
}

/** Reads a decoded response body. Leaving the loop cancels what is still on its way */
async function readCapped(res: Response, limit: number): Promise<Buffer> {
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of res.body ?? []) {
        size += chunk.byteLength;
        if (size > limit) {
            throw new DavError('The DAV server answered with more data than accepted', 502, 'DavResponseTooLarge');
        }
        chunks.push(chunk);
    }
    return Buffer.concat(chunks, size);
}

export class DavClient {
    baseUrl: string;
    private fetchImpl: FetchFunction;
    private auth: DavAuth | null;
    private userAgent: string;

    constructor(opts: DavClientOptions) {
        this.baseUrl = opts.baseUrl;
        this.fetchImpl = opts.fetch;
        this.auth = opts.auth || null;
        this.userAgent = opts.userAgent || '@postalsys/dav-client';
    }

    /**
     * The URL of an href, on the server's own origin only. A path from a caller or a server
     * response that would leave it (an absolute URL elsewhere, a protocol-relative //host path) is
     * refused: every request carries the account's login
     */
    resolve(href: string): string {
        const base = new URL(this.baseUrl);
        const value = String(href);
        if (isUnsafePath(value)) {
            throw new DavError('Refusing a DAV path that names another host', 400, 'DavInvalidPath');
        }
        const url = /^https?:\/\//i.test(value) ? new URL(value) : new URL(encodeHref(value), base);
        if (url.origin !== base.origin) {
            throw new DavError('Refusing a DAV URL outside the server the account uses', 400, 'DavInvalidPath');
        }
        return url.href;
    }

    private authHeader(): Record<string, string> {
        if (!this.auth) {
            return {};
        }
        if (this.auth.bearer) {
            return { Authorization: `Bearer ${this.auth.bearer}` };
        }
        return { Authorization: `Basic ${Buffer.from(`${this.auth.user || ''}:${this.auth.pass || ''}`).toString('base64')}` };
    }

    /** Sends one request */
    async request(method: string, href: string, opts: RequestOptions = {}): Promise<DavResponse> {
        const url = this.resolve(href);
        const headers: Record<string, string> = Object.assign({ 'User-Agent': this.userAgent }, this.authHeader(), opts.headers || {});
        if (opts.depth !== undefined) {
            headers.Depth = String(opts.depth);
        }
        if (opts.body && !headers['Content-Type']) {
            headers['Content-Type'] = 'application/xml; charset=utf-8';
        }
        const res = await this.fetchImpl(url, { method, headers, body: opts.body });
        const buffer = await readCapped(res, MAX_RESPONSE);
        const out: DavResponse = { status: res.status, headers: res.headers, body: opts.binary ? buffer : buffer.toString('utf-8'), url: res.url || url };
        if (!opts.allowStatus || !opts.allowStatus.includes(res.status)) {
            if (res.status >= 300) {
                throw new DavError(`${method} ${new URL(url).pathname} failed with status ${res.status}`, res.status);
            }
        }
        return out;
    }

    async propfind(href: string, props: string[], depth: number | string = 0): Promise<Multistatus> {
        const body = `${XML_DECL}<d:propfind ${NS_ATTRS}><d:prop>${propList(props)}</d:prop></d:propfind>`;
        const res = await this.request('PROPFIND', href, { depth, body });
        return parseMultistatus(res.body as string);
    }

    async report(href: string, body: string, depth: number | string = 1): Promise<Multistatus> {
        const res = await this.request('REPORT', href, { depth, body: `${XML_DECL}${body}` });
        return parseMultistatus(res.body as string);
    }

    /**
     * Which capabilities the server announces in its DAV header (calendar-access, addressbook,
     * calendar-auto-schedule, calendar-managed-attachments, ...)
     */
    async options(href: string): Promise<Set<string>> {
        const res = await this.request('OPTIONS', href, { allowStatus: [200, 204, 404, 405] });
        const header = (res.headers.get('dav') || '')
            .split(',')
            .map(entry => entry.trim().toLowerCase())
            .filter(Boolean);
        return new Set(header);
    }

    /**
     * Finds the principal and its home set for a service.
     *
     * Discovery is where the server may name another host: a .well-known URL commonly redirects to
     * the real server, and a home set may sit on another host of the same provider (iCloud
     * partitions). The client moves there here, and only here; every later request is held to that
     * origin. A redirect is expected to have dropped the login on the way, so the principal is asked
     * for again on the new origin
     */
    async discoverHome(service: 'caldav' | 'carddav'): Promise<DiscoveredHome> {
        const body = `${XML_DECL}<d:propfind ${NS_ATTRS}><d:prop>${propList(['d:current-user-principal'])}</d:prop></d:propfind>`;
        let res = await this.request('PROPFIND', this.baseUrl, { depth: 0, body, allowStatus: [401] });
        if (res.url && new URL(res.url).origin !== new URL(this.baseUrl).origin) {
            this.baseUrl = res.url;
            res = await this.request('PROPFIND', this.baseUrl, { depth: 0, body });
        } else if (res.status === 401) {
            throw new DavError('The DAV server refused the login', 401);
        }
        const [entry] = parseMultistatus(res.body as string);
        const principal = (entry && hrefsOf(entry.props['current-user-principal'])[0]) || new URL(this.baseUrl).pathname;
        const homeProp = service === 'caldav' ? 'c:calendar-home-set' : 'card:addressbook-home-set';
        const extra = service === 'caldav' ? ['c:calendar-user-address-set', 'c:schedule-outbox-URL'] : [];
        const [principalEntry] = await this.propfind(principal, [homeProp].concat(extra), 0);
        const props = (principalEntry && principalEntry.props) || {};
        const homeHref = hrefsOf(props[service === 'caldav' ? 'calendar-home-set' : 'addressbook-home-set'])[0] || principal;
        const homeSet = /^https?:\/\//i.test(homeHref) ? new URL(homeHref).href : this.resolve(homeHref);
        if (new URL(homeSet).protocol !== new URL(this.baseUrl).protocol && new URL(homeSet).protocol !== 'https:') {
            throw new DavError('The server named a home set that would downgrade the connection', 502, 'DavInvalidPath');
        }
        this.baseUrl = new URL('/', homeSet).href;
        const addresses = ([] as unknown[]).concat(props['calendar-user-address-set'] || []).flatMap(value => hrefsOf(value));
        return { principal, homeSet, baseUrl: this.baseUrl, addresses, scheduleOutbox: hrefsOf(props['schedule-outbox-URL'])[0] || null };
    }

    async get(href: string, opts: { binary?: boolean } = {}): Promise<{ body: string | Buffer; etag: string | null; contentType: string | null }> {
        const res = await this.request('GET', href, opts.binary ? { binary: true } : {});
        return { body: res.body, etag: res.headers.get('etag'), contentType: res.headers.get('content-type') };
    }

    /**
     * Writes a resource. `create` sends If-None-Match: * so an existing resource is not replaced,
     * `etag` sends If-Match so a resource changed elsewhere is not overwritten
     */
    async put(
        href: string,
        body: string | Buffer,
        contentType: string,
        opts: { create?: boolean; etag?: string | null } = {}
    ): Promise<{ etag: string | null; location: string }> {
        const headers: Record<string, string> = { 'Content-Type': contentType };
        if (opts.create) {
            headers['If-None-Match'] = '*';
        } else if (opts.etag) {
            headers['If-Match'] = opts.etag;
        }
        const res = await this.request('PUT', href, { headers, body });
        return { etag: res.headers.get('etag'), location: res.headers.get('location') || href };
    }

    async delete(href: string, opts: { etag?: string | null } = {}): Promise<void> {
        const headers: Record<string, string> = opts.etag ? { 'If-Match': opts.etag } : {};
        await this.request('DELETE', href, { headers, allowStatus: [200, 204, 404] });
    }

    async mkcalendar(href: string, name: string): Promise<void> {
        const body = `${XML_DECL}<c:mkcalendar ${NS_ATTRS}><d:set><d:prop><d:displayname>${escapeXml(name)}</d:displayname></d:prop></d:set></c:mkcalendar>`;
        await this.request('MKCALENDAR', href, { body });
    }

    async mkAddressBook(href: string, name: string): Promise<void> {
        const body = `${XML_DECL}<d:mkcol ${NS_ATTRS}><d:set><d:prop><d:resourcetype><d:collection/><card:addressbook/></d:resourcetype><d:displayname>${escapeXml(name)}</d:displayname></d:prop></d:set></d:mkcol>`;
        await this.request('MKCOL', href, { body });
    }

    async setDisplayName(href: string, name: string): Promise<void> {
        const body = `${XML_DECL}<d:propertyupdate ${NS_ATTRS}><d:set><d:prop><d:displayname>${escapeXml(name)}</d:displayname></d:prop></d:set></d:propertyupdate>`;
        await this.request('PROPPATCH', href, { body });
    }

    /**
     * What changed in a collection since a sync token (RFC 6578). A token the server no longer
     * accepts is reported as `reset`
     */
    async syncCollection(href: string, syncToken: string | null | undefined, props: string[]): Promise<SyncResult> {
        const body = `<d:sync-collection ${NS_ATTRS}><d:sync-token>${escapeXml(syncToken || '')}</d:sync-token><d:sync-level>1</d:sync-level><d:prop>${propList(props)}</d:prop></d:sync-collection>`;
        let entries: Multistatus;
        try {
            entries = await this.report(href, body, 0);
        } catch (err) {
            if (syncToken && err instanceof DavError && [403, 409, 410].includes(err.davStatus)) {
                return { changed: [], removed: [], syncToken: null, reset: true };
            }
            throw err;
        }
        const collection = new URL(this.resolve(href)).pathname;
        const changed: MultistatusEntry[] = [];
        const removed: string[] = [];
        for (const entry of entries) {
            if (!entry.href || new URL(this.resolve(entry.href)).pathname === collection) {
                continue;
            }
            if (entry.status === 404) {
                removed.push(entry.href);
            } else {
                changed.push(entry);
            }
        }
        return { changed, removed, syncToken: entries.syncToken ?? null, reset: false };
    }

    /**
     * Fetches the data of several resources of a collection at once (calendar-multiget or
     * addressbook-multiget), in batches of 50
     */
    async multiget(href: string, hrefs: string[], kind: 'calendar' | 'addressbook'): Promise<MultistatusEntry[]> {
        const out: MultistatusEntry[] = [];
        const root = kind === 'calendar' ? 'c:calendar-multiget' : 'card:addressbook-multiget';
        const dataProp = kind === 'calendar' ? '<c:calendar-data/>' : '<card:address-data/>';
        for (let i = 0; i < hrefs.length; i += 50) {
            const list = hrefs
                .slice(i, i + 50)
                .map(entry => `<d:href>${escapeXml(encodeHref(entry))}</d:href>`)
                .join('');
            // batches go one after the other, so a large collection does not open them all at once
            // eslint-disable-next-line no-await-in-loop
            out.push(...(await this.report(href, `<${root} ${NS_ATTRS}><d:prop><d:getetag/>${dataProp}</d:prop>${list}</${root}>`, 1)));
        }
        return out;
    }
}

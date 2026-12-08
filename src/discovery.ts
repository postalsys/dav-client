// Where the CalDAV and CardDAV servers of an email account are, when nothing says: RFC 6764 (an SRV
// record, its TXT path, then /.well-known) on the email domain and on the registered domain of the
// IMAP host, and a short table of providers whose servers are known. Every candidate is only a
// starting point: the client then asks it for the account's principal, and the first one that
// answers with the account's credentials wins.

import { promises as dnsPromises } from 'node:dns';
import { getDomain } from 'tldts';

export type DavService = 'caldav' | 'carddav';

export interface SrvRecord {
    name: string;
    port: number;
    priority: number;
    weight: number;
}

/** The DNS lookups discovery makes, replaceable in tests */
export interface Resolver {
    resolveSrv(name: string): Promise<SrvRecord[]>;
    resolveTxt(name: string): Promise<string[][]>;
}

const SERVICES: Record<DavService, { srv: string; insecureSrv: string; wellKnown: string }> = {
    caldav: { srv: '_caldavs._tcp', insecureSrv: '_caldav._tcp', wellKnown: '/.well-known/caldav' },
    carddav: { srv: '_carddavs._tcp', insecureSrv: '_carddav._tcp', wellKnown: '/.well-known/carddav' }
};

export interface KnownProvider {
    domains: string[];
    caldav: string | null;
    carddav: string | null;
}

/** Providers whose DAV servers are well known but not published in DNS */
export const KNOWN_PROVIDERS: KnownProvider[] = [
    { domains: ['icloud.com', 'me.com', 'mac.com'], caldav: 'https://caldav.icloud.com/', carddav: 'https://contacts.icloud.com/' },
    { domains: ['fastmail.com', 'fastmail.fm', 'messagingengine.com'], caldav: 'https://caldav.fastmail.com/', carddav: 'https://carddav.fastmail.com/' },
    { domains: ['yahoo.com', 'ymail.com', 'aol.com'], caldav: 'https://caldav.calendar.yahoo.com/', carddav: null },
    { domains: ['gmx.net', 'gmx.de', 'gmx.at', 'gmx.ch'], caldav: 'https://caldav.gmx.net/', carddav: 'https://carddav.gmx.net/' },
    { domains: ['gmx.com', 'gmx.co.uk', 'gmx.fr', 'gmx.es'], caldav: 'https://caldav.gmx.com/', carddav: 'https://carddav.gmx.com/' },
    { domains: ['web.de'], caldav: 'https://caldav.web.de/', carddav: 'https://carddav.web.de/' },
    { domains: ['mailbox.org'], caldav: 'https://dav.mailbox.org/caldav/', carddav: 'https://dav.mailbox.org/carddav/' },
    { domains: ['posteo.de', 'posteo.net'], caldav: 'https://posteo.de:8443/', carddav: 'https://posteo.de:8443/' },
    { domains: ['yandex.ru', 'yandex.com'], caldav: 'https://caldav.yandex.ru/', carddav: 'https://carddav.yandex.ru/' },
    { domains: ['zoho.com'], caldav: 'https://calendar.zoho.com/', carddav: 'https://contacts.zoho.com/' },
    { domains: ['zoho.eu'], caldav: 'https://calendar.zoho.eu/', carddav: 'https://contacts.zoho.eu/' }
];

/** The well-known server of a provider for a service, or null */
export function knownProviderUrl(domain: string, service: DavService): string | null {
    const entry = KNOWN_PROVIDERS.find(provider => provider.domains.includes(String(domain).toLowerCase()));
    return entry ? entry[service] : null;
}

async function txtPath(resolver: Resolver, name: string): Promise<string> {
    try {
        const txt = (await resolver.resolveTxt(name)).map(entry => entry.join(''));
        const pathEntry = txt.find(entry => /^path=/i.test(entry));
        return pathEntry ? pathEntry.slice(5) || '/' : '/';
    } catch {
        // no TXT record: the context path is found through /.well-known
        return '/';
    }
}

async function srvCandidates(domain: string, service: DavService, resolver: Resolver): Promise<string[]> {
    const def = SERVICES[service];
    const out: string[] = [];
    for (const [name, scheme] of [
        [`${def.srv}.${domain}`, 'https'],
        [`${def.insecureSrv}.${domain}`, 'http']
    ] as const) {
        let records: SrvRecord[];
        try {
            // two lookups at most, made in order of preference
            // eslint-disable-next-line no-await-in-loop
            records = await resolver.resolveSrv(name);
        } catch {
            continue;
        }
        records = records.filter(record => record.name && record.name !== '.').sort((a, b) => a.priority - b.priority || b.weight - a.weight);
        const record = records[0];
        if (!record) {
            continue;
        }
        // eslint-disable-next-line no-await-in-loop
        const path = await txtPath(resolver, name);
        const defaultPort = scheme === 'https' ? 443 : 80;
        const host = `${record.name}${record.port && record.port !== defaultPort ? `:${record.port}` : ''}`;
        out.push(`${scheme}://${host}${path.startsWith('/') ? path : `/${path}`}`);
        if (path === '/') {
            out.push(`${scheme}://${host}${def.wellKnown}`);
        }
    }
    return out;
}

/** The domains worth asking: the email domain, and the registered domain of the IMAP host */
export function domainsFor(email: string | null | undefined, imapHost?: string | null): string[] {
    const domains: string[] = [];
    const emailDomain = (
        String(email || '')
            .split('@')
            .pop() || ''
    ).toLowerCase();
    if (emailDomain && emailDomain.includes('.')) {
        domains.push(emailDomain);
    }
    // the registered domain, which knows that imap.example.co.uk belongs to example.co.uk
    const base = imapHost ? getDomain(String(imapHost).toLowerCase()) : null;
    if (base && !domains.includes(base)) {
        domains.push(base);
    }
    return domains;
}

export interface DiscoverOptions {
    email: string | null | undefined;
    imapHost?: string | null;
    service: DavService;
    resolver?: Resolver;
}

/** Candidate base URLs for a service, most likely first */
export async function discoverCandidates({ email, imapHost, service, resolver = dnsPromises }: DiscoverOptions): Promise<string[]> {
    const candidates: string[] = [];
    const add = (url: string | null): void => {
        if (url && !candidates.includes(url)) {
            candidates.push(url);
        }
    };
    const domains = domainsFor(email, imapHost);

    for (const domain of domains) {
        add(knownProviderUrl(domain, service));
    }
    const srv = await Promise.all(domains.map(domain => srvCandidates(domain, service, resolver)));
    srv.flat().forEach(add);
    for (const domain of domains) {
        add(`https://${domain}${SERVICES[service].wellKnown}`);
    }
    if (imapHost) {
        add(`https://${imapHost}${SERVICES[service].wellKnown}`);
    }
    return candidates;
}

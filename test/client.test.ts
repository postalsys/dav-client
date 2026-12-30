import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { DavClient, DavError, decodeHref, encodeHref, hrefsOf, isUnsafePath, parseMultistatus, escapeXml } from '../src/index.js';

interface Recorded {
    url: string;
    method: string;
    headers: Record<string, string>;
    body?: string | Buffer | undefined;
}

type Answer = { status?: number; body?: string; headers?: Record<string, string>; url?: string };

function fakeFetch(answer: (call: Recorded) => Answer) {
    const calls: Recorded[] = [];
    const fetch = async (url: string, init: { method: string; headers: Record<string, string>; body?: string | Buffer | undefined }): Promise<Response> => {
        const call = { url, method: init.method, headers: init.headers, body: init.body };
        calls.push(call);
        const out = answer(call);
        const res = new Response(out.body ?? '', { status: out.status ?? 207, headers: out.headers ?? {} });
        Object.defineProperty(res, 'url', { value: out.url ?? url });
        return res;
    };
    return { calls, fetch };
}

const multistatus = (responses: string, extra = '') =>
    `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">${extra}${responses}</d:multistatus>`;

describe('hrefs', () => {
    it('decodes every segment and encodes it again for a request', () => {
        assert.equal(decodeHref('/ann%40example.com/My%20Cal/'), '/ann@example.com/My Cal/');
        assert.equal(encodeHref('/ann@example.com/My Cal/'), '/ann@example.com/My%20Cal/');
        assert.equal(encodeHref(decodeHref('/a%2Fb/x.ics') as string), '/a%2Fb/x.ics', 'an encoded slash stays inside its segment');
        assert.equal(decodeHref('/x?y=%41'), '/x?y=%41');
        assert.equal(decodeHref(null), null);
        assert.deepEqual(hrefsOf({ href: ['/p%40x/'] }), ['/p@x/']);
        assert.deepEqual(hrefsOf(null), []);
    });

    it('recognises a path that could leave its server', () => {
        for (const path of ['//evil.example/x', '/a\\b', '/a\u0000b', '/a\u007fb']) {
            assert.equal(isUnsafePath(path), true, JSON.stringify(path));
        }
        assert.equal(isUnsafePath('/ann@example.com/cal/'), false);
    });

    it('escapes XML text', () => {
        assert.equal(escapeXml(`<a href="x">&'</a>`), '&lt;a href=&quot;x&quot;&gt;&amp;&apos;&lt;/a&gt;');
    });
});

describe('parseMultistatus', () => {
    it('reads the successful properties and the status of each response', () => {
        const entries = parseMultistatus(
            multistatus(
                '<d:response><d:href>/cal/</d:href><d:propstat><d:prop><d:displayname>Work</d:displayname></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat>' +
                    '<d:propstat><d:prop><d:owner/></d:prop><d:status>HTTP/1.1 404 Not Found</d:status></d:propstat></d:response>' +
                    '<d:response><d:href>/cal/gone.ics</d:href><d:status>HTTP/1.1 404 Not Found</d:status></d:response>',
                '<d:sync-token>tok-2</d:sync-token>'
            )
        );
        assert.equal(entries.syncToken, 'tok-2');
        assert.deepEqual(entries[0], { href: '/cal/', props: { displayname: 'Work' }, status: null });
        assert.equal(entries[1]?.status, 404);
        assert.equal(parseMultistatus('').length, 0);
    });
});

describe('DavClient', () => {
    it('holds every request to its origin', () => {
        const client = new DavClient({ baseUrl: 'https://dav.example.com/', fetch: fakeFetch(() => ({})).fetch });
        for (const href of ['//attacker.example/x/', 'https://attacker.example/x/', '/a\\b']) {
            assert.throws(
                () => client.resolve(href),
                (err: DavError) => err.code === 'DavInvalidPath',
                href
            );
        }
        assert.equal(client.resolve('/ann@example.com/cal/'), 'https://dav.example.com/ann@example.com/cal/');
        assert.equal(client.resolve('https://dav.example.com/x'), 'https://dav.example.com/x');
    });

    it('sends the login, the depth and the request body', async () => {
        const { calls, fetch } = fakeFetch(() => ({ body: multistatus('<d:response><d:href>/x/</d:href></d:response>') }));
        const client = new DavClient({ baseUrl: 'https://dav.example.com/', fetch, auth: { user: 'ann', pass: 'secret' }, userAgent: 'test' });
        await client.propfind('/x/', ['d:displayname'], 1);
        const call = calls[0] as Recorded;
        assert.equal(call.method, 'PROPFIND');
        assert.equal(call.headers.Authorization, `Basic ${Buffer.from('ann:secret').toString('base64')}`);
        assert.equal(call.headers.Depth, '1');
        assert.equal(call.headers['User-Agent'], 'test');
        assert.match(String(call.body), /<d:displayname\/>/);

        const bearer = fakeFetch(() => ({ body: multistatus('') }));
        await new DavClient({ baseUrl: 'https://dav.example.com/', fetch: bearer.fetch, auth: { bearer: 'tok' } }).report('/x/', '<d:x/>');
        assert.equal(bearer.calls[0]?.headers.Authorization, 'Bearer tok');
    });

    it('turns an error status into a DavError with the status mapped for an API', async () => {
        const answers: Record<number, [number, string]> = {
            401: [403, 'DavAuthenticationFailed'],
            404: [404, 'DavNotFound'],
            412: [412, 'DavPreconditionFailed'],
            500: [502, 'DavRequestFailed']
        };
        await Promise.all(
            Object.entries(answers).map(([status, [statusCode, code]]) => {
                const client = new DavClient({ baseUrl: 'https://dav.example.com/', fetch: fakeFetch(() => ({ status: Number(status) })).fetch });
                return assert.rejects(
                    client.get('/x'),
                    (err: DavError) => err.statusCode === statusCode && err.code === code && err.davStatus === Number(status)
                );
            })
        );
        assert.equal(new DavError('x', 302).statusCode, 502);
    });

    it('writes with the preconditions asked for', async () => {
        const { calls, fetch } = fakeFetch(() => ({ status: 201, headers: { etag: '"e2"' } }));
        const client = new DavClient({ baseUrl: 'https://dav.example.com/', fetch });
        assert.deepEqual(await client.put('/cal/a.ics', 'BEGIN:VCALENDAR', 'text/calendar', { create: true }), { etag: '"e2"', location: '/cal/a.ics' });
        await client.put('/cal/a.ics', 'x', 'text/calendar', { etag: '"e1"' });
        await client.delete('/cal/a.ics', { etag: '"e2"' });
        await client.mkcalendar('/cal/new/', 'Work & play');
        await client.mkAddressBook('/card/new/', 'People');
        await client.setDisplayName('/cal/new/', 'Renamed');
        assert.equal(calls[0]?.headers['If-None-Match'], '*');
        assert.equal(calls[1]?.headers['If-Match'], '"e1"');
        assert.equal(calls[2]?.headers['If-Match'], '"e2"');
        assert.deepEqual(
            calls.map(call => call.method),
            ['PUT', 'PUT', 'DELETE', 'MKCALENDAR', 'MKCOL', 'PROPPATCH']
        );
        assert.match(String(calls[3]?.body), /Work &amp; play/);
    });

    it('reads the capabilities a server announces', async () => {
        const client = new DavClient({
            baseUrl: 'https://dav.example.com/',
            fetch: fakeFetch(() => ({ status: 200, headers: { dav: '1, 3, calendar-access, calendar-auto-schedule' } })).fetch
        });
        const caps = await client.options('/');
        assert.ok(caps.has('calendar-auto-schedule'));
    });

    it('follows a discovery redirect and a home set on another host, and nothing after that', async () => {
        const { calls, fetch } = fakeFetch(call => {
            if (call.url === 'https://example.com/.well-known/caldav') {
                // a redirect followed by the caller's fetch: the answer comes from another origin
                return { status: 401, url: 'https://dav.provider.com/dav/' };
            }
            if (call.url === 'https://dav.provider.com/dav/') {
                return {
                    body: multistatus(
                        '<d:response><d:href>/dav/</d:href><d:propstat><d:prop><d:current-user-principal><d:href>/p/ann/</d:href></d:current-user-principal></d:prop></d:propstat></d:response>'
                    )
                };
            }
            return {
                body: multistatus(
                    '<d:response><d:href>/p/ann/</d:href><d:propstat><d:prop><c:calendar-home-set><d:href>https://p12.provider.com/ann/calendars/</d:href></c:calendar-home-set>' +
                        '<c:calendar-user-address-set><d:href>mailto:ann@example.com</d:href></c:calendar-user-address-set></d:prop></d:propstat></d:response>'
                )
            };
        });
        const client = new DavClient({ baseUrl: 'https://example.com/.well-known/caldav', fetch, auth: { user: 'ann', pass: 'x' } });
        const home = await client.discoverHome('caldav');
        assert.equal(home.homeSet, 'https://p12.provider.com/ann/calendars/');
        assert.equal(home.baseUrl, 'https://p12.provider.com/');
        assert.deepEqual(home.addresses, ['mailto:ann@example.com']);
        assert.equal(calls[2]?.url, 'https://dav.provider.com/p/ann/');
        assert.throws(
            () => client.resolve('https://dav.provider.com/x'),
            (err: DavError) => err.code === 'DavInvalidPath',
            'later requests stay on the home set origin'
        );
    });

    it('refuses a login the server rejects during discovery', async () => {
        const client = new DavClient({ baseUrl: 'https://dav.example.com/', fetch: fakeFetch(() => ({ status: 401 })).fetch });
        await assert.rejects(client.discoverHome('carddav'), (err: DavError) => err.davStatus === 401);
    });

    it('reports changed and removed resources, and a sync token the server no longer accepts', async () => {
        const { fetch } = fakeFetch(call => {
            if (/stale/.test(String(call.body))) {
                return { status: 410 };
            }
            return {
                body: multistatus(
                    '<d:response><d:href>/cal/</d:href></d:response>' +
                        '<d:response><d:href>/cal/a.ics</d:href><d:propstat><d:prop><d:getetag>"1"</d:getetag></d:prop></d:propstat></d:response>' +
                        '<d:response><d:href>/cal/b.ics</d:href><d:status>HTTP/1.1 404 Not Found</d:status></d:response>',
                    '<d:sync-token>tok-3</d:sync-token>'
                )
            };
        });
        const client = new DavClient({ baseUrl: 'https://dav.example.com/', fetch });
        const result = await client.syncCollection('/cal/', null, ['d:getetag']);
        assert.deepEqual(
            result.changed.map(entry => entry.href),
            ['/cal/a.ics']
        );
        assert.deepEqual(result.removed, ['/cal/b.ics']);
        assert.equal(result.syncToken, 'tok-3');
        assert.deepEqual(await client.syncCollection('/cal/', 'stale', []), { changed: [], removed: [], syncToken: null, reset: true });
        await assert.rejects(client.syncCollection('/cal/', null, ['stale']), (err: DavError) => err.davStatus === 410);
    });

    it('fetches resources in batches of 50', async () => {
        const { calls, fetch } = fakeFetch(() => ({ body: multistatus('<d:response><d:href>/c/x.vcf</d:href></d:response>') }));
        const client = new DavClient({ baseUrl: 'https://dav.example.com/', fetch });
        const hrefs = Array.from({ length: 120 }, (_, i) => `/c/${i}.vcf`);
        const entries = await client.multiget('/c/', hrefs, 'addressbook');
        assert.equal(calls.length, 3);
        assert.equal(entries.length, 3);
        assert.match(String(calls[0]?.body), /addressbook-multiget/);
    });

    it('refuses a response larger than the limit', async () => {
        const huge = new DavClient({
            baseUrl: 'https://dav.example.com/',
            fetch: async () => new Response(new Uint8Array(32 * 1024 * 1024 + 1), { status: 200 })
        });
        await assert.rejects(huge.get('/x'), (err: DavError) => err.code === 'DavResponseTooLarge');
        const binary = new DavClient({ baseUrl: 'https://dav.example.com/', fetch: fakeFetch(() => ({ status: 200, body: 'PNG' })).fetch });
        assert.ok(Buffer.isBuffer((await binary.get('/p', { binary: true })).body));
    });

    it('stops reading an answer once it passes the limit', async () => {
        const chunk = new Uint8Array(1024 * 1024);
        const serve = (chunks: number) => {
            const seen = { read: 0, cancelled: false };
            const body = new ReadableStream({
                pull(controller) {
                    if (seen.read === chunks) {
                        controller.close();
                        return;
                    }
                    seen.read++;
                    controller.enqueue(chunk);
                },
                cancel() {
                    seen.cancelled = true;
                }
            });
            const client = new DavClient({ baseUrl: 'https://dav.example.com/', fetch: async () => new Response(body, { status: 200 }) });
            return { seen, client };
        };
        const endless = serve(Infinity);
        await assert.rejects(endless.client.get('/x'), (err: DavError) => err.code === 'DavResponseTooLarge');
        assert.equal(endless.seen.cancelled, true);
        assert.ok(endless.seen.read <= 34, `${endless.seen.read} MB read`);

        const full = serve(32);
        const res = await full.client.get('/x', { binary: true });
        assert.equal((res.body as Buffer).length, 32 * 1024 * 1024, 'an answer of exactly the limit is accepted');
    });

    it('keeps text whole that is split between chunks, and reads an answer without a body', async () => {
        const bytes = Buffer.from('tere hommikust, \u00f5\u00e4\u00f6\u00fc \u{1f600}');
        const body = new ReadableStream({
            start(controller) {
                for (const byte of bytes) {
                    controller.enqueue(Uint8Array.of(byte));
                }
                controller.close();
            }
        });
        const answers = [new Response(body, { status: 200 }), new Response(null, { status: 204 })];
        const client = new DavClient({ baseUrl: 'https://dav.example.com/', fetch: async () => answers.shift() as Response });
        assert.equal((await client.get('/x')).body, bytes.toString());
        assert.equal((await client.request('DELETE', '/x')).body, '');
    });
});

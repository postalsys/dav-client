import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { discoverCandidates, domainsFor, knownProviderUrl, type Resolver } from '../src/index.js';

const resolver: Resolver = {
    async resolveSrv(name) {
        if (name === '_caldavs._tcp.example.com') {
            return [
                { name: 'backup.example.com', port: 443, priority: 20, weight: 0 },
                { name: 'dav.example.com', port: 8443, priority: 10, weight: 0 }
            ];
        }
        if (name === '_carddav._tcp.example.com') {
            return [{ name: 'cards.example.com', port: 80, priority: 0, weight: 0 }];
        }
        throw new Error('ENOTFOUND');
    },
    async resolveTxt(name) {
        if (name === '_caldavs._tcp.example.com') {
            return [['path=/dav/']];
        }
        throw new Error('ENODATA');
    }
};

describe('discovery', () => {
    it('asks the email domain and the registered domain of the IMAP host', () => {
        assert.deepEqual(domainsFor('ann@example.com', 'imap.mailhost.co.uk'), ['example.com', 'mailhost.co.uk']);
        assert.deepEqual(domainsFor('ann@example.com', '10.0.0.1'), ['example.com']);
        assert.deepEqual(domainsFor('no-domain', null), []);
    });

    it('knows the providers that publish nothing', () => {
        assert.equal(knownProviderUrl('ICLOUD.com', 'carddav'), 'https://contacts.icloud.com/');
        assert.equal(knownProviderUrl('yahoo.com', 'carddav'), null);
        assert.equal(knownProviderUrl('example.com', 'caldav'), null);
    });

    it('lists a known provider, then SRV with its TXT path, then .well-known', async () => {
        assert.deepEqual(await discoverCandidates({ email: 'ann@example.com', service: 'caldav', resolver }), [
            'https://dav.example.com:8443/dav/',
            'https://example.com/.well-known/caldav'
        ]);
        assert.deepEqual(await discoverCandidates({ email: 'ann@example.com', imapHost: 'imap.example.com', service: 'carddav', resolver }), [
            'http://cards.example.com/',
            'http://cards.example.com/.well-known/carddav',
            'https://example.com/.well-known/carddav',
            'https://imap.example.com/.well-known/carddav'
        ]);
        const icloud = await discoverCandidates({ email: 'ann@icloud.com', service: 'caldav', resolver });
        assert.equal(icloud[0], 'https://caldav.icloud.com/');
    });
});

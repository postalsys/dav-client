'use strict';

// CommonJS smoke test of the built package, run by `npm run test:cjs` as plain Node with
// NODE_OPTIONS=--no-experimental-require-module. EmailEngine bundles this package into @yao-pkg/pkg
// binaries, which can only load a CommonJS module graph, and Node 22+ hides an ES-module-only
// dependency by loading it through require(esm). Kept as plain JavaScript on purpose.

const assert = require('node:assert/strict');
const path = require('node:path');

const root = path.resolve(__dirname, '..', '..');
const pkg = require(path.join(root, 'package.json'));
const davClient = require(path.join(root, pkg.exports['.'].require));

assert.strictEqual(typeof davClient.DavClient, 'function');
assert.strictEqual(typeof davClient.discoverCandidates, 'function');
assert.match(davClient.buildVTimezone('Europe/Tallinn', 2027, 2027), /TZID:Europe\/Tallinn/);
assert.deepStrictEqual(davClient.domainsFor('a@example.com', 'imap.example.co.uk'), ['example.com', 'example.co.uk']);
assert.strictEqual(davClient.default.DavClient, davClient.DavClient);
console.log('CommonJS build loads');

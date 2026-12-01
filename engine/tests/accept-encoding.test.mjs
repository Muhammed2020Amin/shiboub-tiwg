import test from 'node:test';
import assert from 'node:assert/strict';
import { negotiateEncoding } from '../server/accept-encoding.mjs';

const cases = [
  [undefined, 'identity'], ['', 'identity'], [' , , ', 'identity'],
  ['gzip', 'gzip'], ['br', 'br'], ['gzip, br', 'br'], ['BR, GZip', 'br'],
  ['br;q=0, gzip;q=1', 'gzip'], ['br;q=0.2, gzip;q=0.8', 'gzip'],
  ['gzip;q=0.2, br;q=0.8', 'br'], ['gzip;q=0.5, br;q=0.5', 'br'],
  ['gzip;q=0.001, br;q=0', 'gzip'], [' br ; Q = 0.400 , gzip ; q=0.600 ', 'gzip'],
  ['br;q=0, gzip;q=0', 'identity'], ['deflate, x-br, x-gzip', 'identity'],
  ['identity', 'identity'], ['identity;q=1, br;q=0.5', 'identity'],
  ['identity;q=0.2, br;q=0.5', 'br'], ['identity;q=0, gzip', 'gzip'],
  ['*', 'br'], ['*;q=0.5, br;q=0', 'gzip'], ['*;q=0.5, gzip;q=0', 'br'],
  ['*;q=1, br;q=0, gzip;q=0', 'identity'], ['*;q=0, gzip;q=0.4', 'gzip'],
  ['*;q=0, identity;q=0.1', 'identity'], ['*;q=0', null],
  ['identity;q=0', null], ['identity;q=0, gzip;q=0, br;q=0', null],
  ['identity;q=0, deflate', null], ['identity;q=0, *;q=1', 'br'],
  // Invalid q values are rejected, not parsed as a positive numeric prefix.
  ['br;q=garbage, gzip', 'gzip'], ['br;q=0oops, gzip', 'gzip'],
  ['br;q=2, gzip', 'gzip'], ['br;q=-1, gzip', 'gzip'],
  ['br;q=0.1234, gzip', 'gzip'], ['br;q=1.001, gzip', 'gzip'],
  ['br;q=0;q=1, gzip', 'gzip'], ['br;level=1, gzip', 'gzip'],
  ['br;q="1", gzip', 'gzip'], ['br;q=.5, gzip', 'gzip'],
  ['gzip;q=1., br;q=0.', 'gzip'],
  // Explicit rejection wins over duplicate entries or a wildcard.
  ['br;q=0, br;q=1, gzip', 'gzip'], ['br;q=1, BR;q=0, gzip', 'gzip'],
  ['*;q=0,*;q=1', null], ['identity;q=0,identity;q=1', null],
];

for (const [header, expected] of cases) {
  test(`Accept-Encoding ${JSON.stringify(header)} → ${expected ?? 'not acceptable'}`, () => {
    assert.equal(negotiateEncoding(header), expected);
  });
}

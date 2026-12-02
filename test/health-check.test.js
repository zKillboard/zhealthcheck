const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const https = require('node:https');
const { probe } = require('../lib/health-check');

test('HTTP 200 accepts a missing systemActive but requires true when supplied', async t => {
 const bodies = [
  ['{"systemActive":true,"isMongoPrimary":true}', true],
  ...[false, null, 0, 1, 'true'].map(systemActive => [JSON.stringify({ systemActive }), false]),
  ['{}', true], ['null', true], ['plain page', true],
 ];
 for (const [body, ok] of bodies) {
  const mock = t.mock.method(https, 'request', (options, callback) => {
   const req = new EventEmitter();
   req.destroy = () => {};
   req.end = () => {
    const res = new EventEmitter();
    Object.assign(res, {
     socket: { remoteAddress: '192.0.2.1' }, statusCode: 200,
     setEncoding() {}, destroy() {},
    });
    callback(res);
    res.emit('data', body);
    res.emit('end');
   };
   return req;
  });
  const result = await probe({ ip: '192.0.2.1' }, {
   host: 'example.test', healthUrl: new URL('https://example.test/health'),
  });
  assert.equal(result.ok, ok, body);
  if (!ok) assert.equal(result.inactive, true, body);
  else assert.equal(result.primary, body.includes('isMongoPrimary'));
  mock.mock.restore();
 }
});

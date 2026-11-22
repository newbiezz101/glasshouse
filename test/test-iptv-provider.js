'use strict';

require('./fake-clock').install();
var assert = require('assert');
var providers = require('../server/lib/iptv-provider');
var pending = [], closing = [], replies = {}, lifecycle = [];
var controller = providers.create({
  authorize: function (signal, cb) { cb(null, 'authorized'); },
  open: function (key, authorization, signal, cb) {
    assert.equal(authorization, 'authorized');
    var work = { key: key, signal: signal, done: cb };
    signal.onCancel(function () { work.aborted = true; });
    pending.push(work);
  },
  renew: function (key, signal, cb) { cb('renewal'); },
  close: function (key, cb) { closing.push({ key: key, done: cb }); }
}, { timeout: 50, renewAfter: 100, trace: function (event, reason) { lifecycle.push(event + ' ' + reason); } });

function tune(id, reply) {
  controller.open(id, id, reply || function (result) { replies[id] = result; });
}
function grant(work) {
  work.done(null, { handle: work.key, stream: { url: '/fixture' } });
}
function released(key) {
  var release = closing.shift();
  assert.equal(release.key, key);
  release.done(null);
}

tune('first');
var first = pending.shift();
tune('skipped');
tune('winner');
assert(first.aborted && first.signal.cancelled);
assert.deepEqual(replies.first, { ok: false, code: 'cancelled' });
assert.deepEqual(replies.skipped, { ok: false, code: 'cancelled' });
assert.equal(pending.length, 0);
grant(first);
assert.equal(pending.length, 0, 'the next tune waits for upstream close');
released('first');
var winner = pending.shift();
assert.equal(winner.key, 'winner');
grant(winner);
assert.deepEqual(replies.winner, { ok: true, stream: { url: '/fixture' }, renewAfter: 100 });
controller.close('first');
assert.equal(closing.length, 0, 'a stale close cannot evict the active tune');
controller.renew('winner', function (result) { assert.deepEqual(result, { ok: false, code: 'renewal' }); });
released('winner');

tune('busy');
pending.shift().done('concurrency');
assert.deepEqual(replies.busy, { ok: false, code: 'concurrency' });
assert.equal(closing.length, 0);

tune('timeout', function (result) {
  assert.deepEqual(result, { ok: false, code: 'timeout' });
  setImmediate(function () {
    var expired = pending.shift();
    assert(expired.aborted);
    grant(expired);
    released('timeout');
    tune('shutdown');
    grant(pending.shift());
    controller.close();
    controller.close();
    assert.equal(closing.length, 1);
    released('shutdown');
    tune('physical-back-fixture');
    grant(pending.shift());
    controller.close('physical-back-fixture', 'back');
    released('physical-back-fixture');
    assert.deepEqual(lifecycle.slice(-3), ['cancel back', 'close-invoked back', 'released back']);
    tune('abandoned');
    grant(pending.shift());
    setTimeout(function () {
      released('abandoned');
      assert.deepEqual(lifecycle.slice(-3), ['cancel lease-expired', 'close-invoked lease-expired', 'released lease-expired']);
      console.log('Provider sessions passed rapid switching, late release, timeout, refusal, renewal, shutdown and lease expiry.');
    }, 251);
  });
});

var iptvPath = require.resolve('../server/lib/iptv');
delete process.env.GLASSHOUSE_DEV_MOCK_SOOKA;
assert.equal(require(iptvPath).lineup(true).channels.length, 0);
delete require.cache[iptvPath];
process.env.GLASSHOUSE_DEV_MOCK_SOOKA = '1';
var iptv = require(iptvPath);
delete process.env.GLASSHOUSE_DEV_MOCK_SOOKA;
assert.equal(iptv.lineup().channels.length, 0, 'mock channels never enter the lineup editor');
assert.deepEqual(iptv.rowItems().map(function (it) { return it.number; }), ['1', '2', '3', '4', '5']);

var routes = require('../server/lib/routes');
var EventEmitter = require('events');
routes.init({ iptv: iptv, config: { allowControl: true } });
function request(method, url, remoteAddress, body, cb) {
  var req = new EventEmitter(), res = new EventEmitter();
  req.method = method;
  req.url = url;
  req.connection = { remoteAddress: remoteAddress };
  req.headers = { 'content-type': 'application/json' };
  req.setEncoding = function () {};
  var status;
  res.writeHead = function (code) { status = code; };
  res.end = function (data) { cb(status, data && JSON.parse(data)); };
  routes.handleRequest(req, res);
  if (body) {
    req.emit('data', JSON.stringify(body));
    req.emit('end');
  }
}

var local = '127.0.0.1', remote = '192.0.2.5';
request('GET', '/api/iptv/lineup?home=1', local, null, function (status, result) {
  assert.equal(status, 200);
  assert(result.channels[0].provider);
  var open = { action: 'open', id: 'mock', pl: result.channels[0].pl, key: result.channels[0].key };
  request('POST', '/api/iptv/provider', remote, open, function (blocked) {
    assert(blocked >= 400);
  });
  request('POST', '/api/iptv/provider', local, open, function (code, body) {
    assert.equal(code, 200);
    assert.equal(body.stream.url, '/api/iptv/provider-media');
    request('HEAD', body.stream.url, local, null, function (mediaStatus) {
      assert.equal(mediaStatus, 200);
      iptv.stop();
      request('POST', '/api/iptv/provider', local, { action: 'renew', id: 'mock' }, function (refused, response) {
        assert.equal(refused, 400);
        assert.equal(response.code, 'cancelled');
        console.log('Mock provider flag, Home lineup, loopback routes, local clip and server stop passed.');
      });
    });
  });
});

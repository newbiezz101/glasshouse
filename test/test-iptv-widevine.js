'use strict';

var assert = require('assert');
var fs = require('fs');
var os = require('os');
var vm = require('vm');
var path = require('path');
var EventEmitter = require('events');
var https = require('https');
var drm = require('../server/lib/iptv-drm');
var lineup = require('../server/lib/iptv-lineup');

var endpoint = 'https://grant.example/live';
var brokerToken = 'private-broker-credential';
var grant = {
  manifestUrl: 'https://media.example/live.mpd?signature=private-manifest',
  licenseUrl: 'https://license.example/widevine?signature=private-license',
  licenseHeaders: { 'AxDRM-Message': 'test-entitlement' },
  expiresAt: Date.now() + 60000
};
var stream = drm.validate(grant);
assert.equal(stream.format, 'dash');
assert.equal(drm.validate(changedGrant('expiresAt', Date.now())), null);
assert.equal(drm.validate(changedGrant('licenseUrl', 'http://license.example/')), null);
assert.equal(drm.validate(changedGrant('licenseUrl', 'http://192.168.0.2/license')), null);
assert.equal(drm.validate(changedGrant('manifestUrl', 'http://192.168.0.2:8190/live.mpd')).url, 'http://192.168.0.2:8190/live.mpd');
assert.ok(drm.validate(changedGrant('manifestUrl', 'http://10.1.2.3/live.mpd')));
assert.ok(drm.validate(changedGrant('manifestUrl', 'http://172.16.0.1/live.mpd')));
['http://media.example/live.mpd', 'http://8.8.8.8/live.mpd', 'http://172.32.0.1/live.mpd',
  'http://user:pass@192.168.0.2/live.mpd', 'http://192.168.0.2/live.mpd#x'].forEach(function (u) {
  assert.equal(drm.validate(changedGrant('manifestUrl', u)), null, u);
});
assert.equal(drm.validate(changedGrant('licenseHeaders', { 'AxDRM-Message': 'bad\r\nheader' })), null);

var selection = lineup.normalise({ channels: [{ pl: 'p000abc', key: 'ch1' }] });
var context = {
  added: function () { return { channels: { ch1: { name: 'Test', drm: true } } }; },
  hasPlaylist: function () { return true; }
};
assert.equal(lineup.compute(selection, context).byId['p000abc:ch1'].unplayable, 'drm');
context.drmPlayable = function () { return true; };
var channel = lineup.compute(selection, context).byId['p000abc:ch1'];
assert.equal(channel.drm, true);
assert.equal(channel.unplayable, undefined);

function changedGrant(key, value) {
  var copy = JSON.parse(JSON.stringify(grant));
  copy[key] = value;
  return copy;
}

function brokerConfig() {
  var dir = path.join(os.tmpdir(), 'iptv-broker-auth-' + process.pid + '-' + Date.now());
  var file = path.join(dir, 'drm-broker-auth.json');
  var entries = {};
  fs.mkdirSync(dir, 448);
  try {
    assert.deepEqual(drm.readBrokerAuth(file), {});
    entries[endpoint] = brokerToken;
    fs.writeFileSync(file, JSON.stringify(entries), { mode: 384 });
    assert.deepEqual(drm.readBrokerAuth(file), entries);
    fs.chmodSync(file, 420);
    assert.equal(drm.readBrokerAuth(file), null);
    fs.chmodSync(file, 384);
    ['', brokerToken + '\n', null, 1].forEach(function (badToken) {
      entries[endpoint] = badToken;
      fs.writeFileSync(file, JSON.stringify(entries));
      assert.equal(drm.readBrokerAuth(file), null);
    });
    fs.writeFileSync(file, '{');
    assert.equal(drm.readBrokerAuth(file), null);
  } finally {
    if (fs.existsSync(file)) fs.unlinkSync(file);
    fs.rmdirSync(dir);
  }
}

function grants(done) {
  var original = https.get;
  var fresh = changedGrant('licenseHeaders', { 'AxDRM-Message': 'updated-entitlement' });
  var cases = [
    [200, JSON.stringify(grant), stream, 'ready', brokerToken],
    [200, JSON.stringify(fresh), drm.validate(fresh), 'ready'],
    [401, JSON.stringify(grant), null, 'http', brokerToken],
    [401, JSON.stringify(grant), null, 'http'],
    [302, JSON.stringify(grant), null, 'http', brokerToken],
    [200, JSON.stringify(changedGrant('licenseHeaders', { Authorization: 'Bearer ' + brokerToken })),
      null, 'invalid-grant', brokerToken],
    [200, 'invalid', null, 'json'],
    [200, '{}', null, 'invalid-grant'],
    [200, new Array(16385).join(' ') + JSON.stringify(grant), null, 'size']
  ];
  https.get = function () { assert.fail('invalid auth must fail before sending a request'); };
  drm.resolve(endpoint, function (result, detail) {
    assert.equal(result, null);
    assert.deepEqual(detail, { why: 'broker-auth-config' });
  }, null);
  function next() {
    var fixture = cases.shift();
    if (!fixture) { https.get = original; return done(); }
    var status = fixture[0];
    https.get = function (options, onResponse) {
      assert.equal(options.hostname, 'grant.example');
      assert.equal(options.path, '/live');
      assert.equal(options.headers['Cache-Control'], 'no-cache, no-store');
      assert.equal(options.headers.Authorization, fixture[4] ? 'Bearer ' + brokerToken : undefined);
      if (fixture[4]) assert.equal(options.rejectUnauthorized, true);
      var req = new EventEmitter();
      req.abort = function () {};
      process.nextTick(function () {
        var response = new EventEmitter();
        response.statusCode = status;
        response.setEncoding = function () {};
        onResponse(response);
        response.emit('data', fixture[1]);
        response.emit('end');
      });
      return req;
    };
    drm.resolve(endpoint, function (result, detail) {
      assert.deepEqual(result, fixture[2]);
      assert.deepEqual(detail, { why: fixture[3], http: status });
      assert(!/private-broker-credential|test-entitlement|https:/.test(JSON.stringify(detail)));
      assert(JSON.stringify(result).indexOf(brokerToken) === -1);
      process.nextTick(next);
    }, fixture[4]);
  }
  next();
}

function deferred() {
  var resolve;
  var promise = new Promise(function (done) { resolve = done; });
  return { promise: promise, resolve: resolve };
}

function playback() {
  var script = deferred(), loaded = deferred(), destroyed = deferred(), operations = [];
  var players = [], reports = [];
  function report(event, detail) {
    detail.event = event;
    reports.push(detail);
  }
  function Player() { this.events = {}; players.push(this); operations.push('create'); }
  Player.prototype.configure = function (config) {
    assert.equal(config.drm.servers['com.widevine.alpha'], grant.licenseUrl);
    return true;
  };
  Player.prototype.getNetworkingEngine = function () {
    var player = this;
    return {
      registerRequestFilter: function (filter) { player.filter = filter; },
      registerResponseFilter: function (filter) { player.response = filter; }
    };
  };
  Player.prototype.addEventListener = function (name, listener) { this.events[name] = listener; };
  Player.prototype.attach = function () { return Promise.resolve(); };
  Player.prototype.load = function (url, position, format) {
    assert.equal(url, grant.manifestUrl);
    assert.equal(format, 'application/dash+xml');
    return loaded.promise;
  };
  Player.prototype.destroy = function () { operations.push('destroy'); return destroyed.promise; };
  Player.isBrowserSupported = function () { return true; };
  var navigator = {};
  var window = {
    Promise: Promise, MediaSource: function () {},
    shaka: {
      Player: Player, polyfill: { installAll: function () { navigator.requestMediaKeySystemAccess = function () {}; } },
      net: { NetworkingEngine: { RequestType: { MANIFEST: 0, LICENSE: 2 } } },
      util: { Error: { Severity: { CRITICAL: 2 }, Category: { DRM: 6 },
        Code: { BAD_HTTP_STATUS: 1001, LICENSE_REQUEST_FAILED: 6007, LICENSE_RESPONSE_REJECTED: 6008 } } }
    }
  };
  var document = {
    createElement: function () { return {}; },
    head: { appendChild: function (element) { script.resolve(element); } }
  };
  var code = fs.readFileSync(path.join(__dirname, '../server/assets/home-drm.js'), 'utf8');
  vm.runInNewContext(code, { window: window, document: document, Promise: Promise, navigator: navigator });
  var adapter = window.homeDrm;
  var video = { play: function () { operations.push('play'); } };
  var failures = 0;
  function failed() { failures++; }
  function flush() { return new Promise(function (resolve) { setImmediate(resolve); }); }
  adapter.start(video, stream, failed, report);
  adapter.stop();
  return script.promise.then(function (element) {
    element.onload();
    return flush();
  }).then(function () {
    assert.equal(players.length, 0, 'a canceled library load must not acquire the decoder');
    adapter.start(video, stream, failed, report);
    return flush();
  }).then(function () {
    assert.equal(players.length, 1);
    var request = { uris: [grant.licenseUrl], headers: {} };
    players[0].filter(1, request);
    assert.deepEqual(request.headers, {});
    players[0].filter(2, request);
    assert.deepEqual(request.headers, grant.licenseHeaders);
    assert.throws(function () { players[0].filter(2, { uris: ['https://other.example/'], headers: {} }); });
    adapter.stop();
    adapter.afterRelease(function () { operations.push('native may attach'); });
    adapter.start(video, stream, failed, report);
    return flush();
  }).then(function () {
    assert.equal(adapter.holdingVideo(), true);
    assert.deepEqual(operations, ['create', 'destroy']);
    destroyed.resolve();
    return flush();
  }).then(function () {
    assert.deepEqual(operations, ['create', 'destroy', 'native may attach', 'create']);
    var current = players[1];
    current.response(0, { status: 200, uri: grant.manifestUrl });
    current.events.manifestparsed();
    current.filter(2, { uris: [grant.licenseUrl], headers: {} });
    current.response(2, { status: 200, data: 'private-payload' });
    current.events.drmsessionupdate();
    loaded.resolve();
    return flush();
  }).then(function () {
    assert.deepEqual(operations, ['create', 'destroy', 'native may attach', 'create', 'play']);
    var error = { severity: 2, category: 6, code: 6007, data: [
      { code: 1001, data: [grant.licenseUrl, 403, 'private-payload', grant.licenseHeaders, 2] }
    ] };
    players[1].events.error({ detail: error });
    players[1].events.error({ detail: error });
    var errors = reports.filter(function (entry) { return entry.event === 'drm-error'; });
    assert.equal(errors.length, 1);
    assert.equal(typeof errors[0].after, 'number');
    delete errors[0].after;
    assert.deepEqual(errors[0], {
      event: 'drm-error', stage: 'license', code: 6007, category: 6, severity: 2, netCode: 1001, http: 403, request: 2
    });
    ['drm-shaka-ready', 'drm-manifest-http', 'drm-manifest-parsed', 'drm-license-http', 'drm-license-ready', 'drm-loaded']
      .forEach(function (event) {
        assert(reports.some(function (entry) { return entry.event === event; }), event);
      });
    assert(!/private-payload|https:|test-entitlement/.test(JSON.stringify(reports)));
    adapter.stop();
    return flush();
  }).then(function () {
    assert.equal(adapter.holdingVideo(), false);
    assert.equal(failures, 1);
  });
}

brokerConfig();
grants(function () {
  if (typeof Promise !== 'function') {
    console.log('Widevine entitlement tests passed. The browser adapter test requires Promise.');
    return;
  }
  playback().then(function () {
    console.log('Widevine entitlement and playback tests passed.');
  }, function (error) {
    console.error(error);
    process.exit(1);
  });
});

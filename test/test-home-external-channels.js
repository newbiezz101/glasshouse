'use strict';

var assert = require('assert');
var fs = require('fs');
var path = require('path');
var home = fs.readFileSync(path.join(__dirname, '../server/assets/home.html'), 'utf8');

function source(start, end) {
  var left = home.indexOf('  function ' + start + '(');
  var right = home.indexOf(end, left);
  assert(left >= 0 && right > left);
  return home.slice(left, right);
}

var native = { id: 'p1:m123', name: 'TVS', drm: true };
var shortcut = { id: 'external:sooka', name: 'Sooka', external: true };
var calls = [];
var release;
var data = { order: { iptv: [native.id] }, sources: { iptv: true }, externalChannels: [shortcut] };
var state = {};
var run = new Function('data', 'state', 'native', 'calls', 'afterRelease',
  'var window = { homeDrm: { afterRelease: afterRelease } }, tilePreview = {};' +
  'var ADD_TILE = "add", GUIDE_TILE = "guide", col = 0;' +
  'function rowKey() { return "iptv"; } function colOf() { return col; }' +
  'function rowOff() {} function byId() { return native; } function hidden() {} function inFolder() {} function leftOut() {}' +
  'function t(k, text) { return text; } function tvUnplayable() {}' +
  'function openPlayer(it) { calls.push(it.id); } function stopPreview() { calls.push("stop"); }' +
  'function fadeThenOpen(overlay, open) { open(function () {}); }' +
  'function postJson(url, body, done) { calls.push([url, body]); done({ ok: true }); }' +
  source('items', '  // The folder\'s apps') +
  source('activate', '  /*\n   * Up and down') +
  source('tileTarget', '  /*\n   * With Keep the preview') +
  'return { items: items, activate: function (index) { col = index; activate(); }, tileTarget: tileTarget };'
)(data, state, native, calls, function (done) { release = done; });

assert.deepEqual(run.items('iptv').map(function (it) { return it.id; }), [native.id, 'guide', shortcut.id]);
state.arranging = true;
assert.deepEqual(run.items('iptv').map(function (it) { return it.id; }), [native.id, 'add']);
state.arranging = false;
assert.equal(run.tileTarget('iptv', shortcut, 2), null);
assert.equal(run.tileTarget('iptv', native, 0).tv, true);
run.activate(0);
run.activate(2);
assert.deepEqual(calls, [native.id, 'stop']);
release();
assert.deepEqual(calls[2], ['/api/home/open', { kind: 'external', id: shortcut.id }]);
data.order.iptv = [];
data.sources.iptv = false;
assert.deepEqual(run.items('iptv'), [shortcut]);
console.log('External channels appear beside IPTV, release playback, and open by ID.');

'use strict';

var assert = require('assert');
var fs = require('fs');
var path = require('path');
var page = fs.readFileSync(path.join(__dirname, '../server/assets/home.html'), 'utf8');
// The Internet TV player, provider tunes included, is home-iptv.js.
var player = fs.readFileSync(path.join(__dirname, '../server/assets/home-iptv.js'), 'utf8');
var begin = player.indexOf('    var providerTune = ');
var end = player.indexOf('    function attachTvStream', begin);
assert(begin > 0 && end > begin);
var calls = [], states = [], attached = [], renewTimer = null;
var session = new Function('deps', 'PROVIDER_URL', 'afterDrmRelease', 'document', 'navigator', 'window', 'attachTvStream', 'setTimeout', 'clearTimeout',
  player.slice(begin, end) + 'return { open: openProviderTune, close: closeProviderTune };'
)({ postJson: function (url, body, cb) {
  assert.equal(url, '/api/iptv/provider');
  var call = { body: body, cb: cb, aborted: false };
  calls.push(call);
  return { abort: function () { call.aborted = true; } };
} }, '/api/iptv/provider', function (done) { done(); }, { hidden: false }, {}, {},
function (gen, say, stream) { attached.push(stream); },
function (fn) { renewTimer = fn; return 1; },
function () { renewTimer = null; });

function say(state, code) {
  states.push([state, code]);
  session.close();
}

var item = { pl: 'provider', key: 'first' };
session.open(item, 1, say);
session.close();
assert(calls[0].aborted);
assert.deepEqual(calls[1].body, { action: 'close', id: calls[0].body.id });
session.open({ pl: 'provider', key: 'second' }, 2, say);
calls[0].cb({ ok: true, stream: 'stale', renewAfter: 100 });
assert.equal(attached.length, 0);
calls[2].cb({ ok: true, stream: 'fresh', renewAfter: 100 });
assert.deepEqual(attached, ['fresh']);
renewTimer();
assert.deepEqual(calls[3].body, { action: 'renew', id: calls[2].body.id });
calls[3].cb(null, 400, { code: 'renewal' });
assert.deepEqual(states, [['stopped', 'renewal']]);
assert.deepEqual(calls[4].body, { action: 'close', id: calls[2].body.id });
assert.equal(renewTimer, null);
console.log('Home provider tunes abort, discard stale grants, renew and release on failure.');

function between(start, end) {
  var from = page.indexOf('  function ' + start + '(');
  var to = page.indexOf(end, from);
  assert(from > 0 && to > from);
  return page.slice(from, to);
}
var lineup = { items: [{ number: '1', name: 'TVS' }, { number: '2', name: 'RTM' },
  { number: '3', name: 'AlHijrah' }, { number: '4', name: 'Mock Sooka', provider: true }], open: true, idx: 2, digits: '' };
var navigation = new Function('player', 'calls',
  'var tvLineup = {}, zapTimer, ZAP_DWELL_MS = 600, DIGIT_MS = 2000, pending, node = {};' +
  'var layout = { rows: [], livePreview: true }, tvStream = { playing: true }, document = { hidden: false };' +
  'function $(id) { return node; } function esc(s) { return s; } function clearTimeout() { pending = null; }' +
  'function setTimeout(fn) { pending = fn; } function tsBehindLive() { return false; }' +
  'function stopTvStream(reason) { calls.push(reason || "release"); } function endAskLive() {} function renderPmsg() {} function showBand() {}' +
  'function stageClass() {} function render() {} function renderNow() {}' +
  'function playerChannel() { return player.items[player.idx]; } function postJson() {}' +
  'function startPlayerStream() { calls.push(playerChannel().name); }' +
  between('closePlayer', '  function showBand') +
  between('zapTo', "  // The list's pages") +
  between('clearDigits', '  function playerKey') +
  between('playerKey', '  function otherFormat') +
  'var KEY = { chUp: 1, chDown: 2, back: 3 }; return { key: playerKey, fire: function () { pending(); } };'
)(lineup, calls = []);
navigation.key(1);
navigation.fire();
navigation.key(2);
navigation.fire();
navigation.key(52);
navigation.fire();
navigation.fire();
navigation.key(3);
assert.equal(lineup.open, false);
assert.deepEqual(calls, ['release', 'Mock Sooka', 'release', 'AlHijrah', 'release', 'Mock Sooka', 'back']);
console.log('Provider channels use the IPTV channel and number keys and release on Back.');

var endedStart = player.indexOf('      v.onended = function () {', player.indexOf('    function attachTvStream'));
var endedEnd = player.indexOf('      // An error rather than a stall', endedStart);
assert(endedStart > 0 && endedEnd > endedStart);
var installEnded = new Function('v', 'r', 'tvStream', 'lost', 'var gen = 1;\n' + player.slice(endedStart, endedEnd));
var loops = [], video = {
  load: function () { loops.push('load'); },
  play: function () { loops.push('play'); }
};
var streamState = { gen: 1 };
function lost(gen, reason) { loops.push(reason); }
installEnded(video, { loop: true }, streamState, lost);
video.onended();
assert.deepEqual(loops, ['load', 'play']);
streamState.gen++;
video.onended();
assert.equal(loops.length, 2);
streamState.gen = 1;
installEnded(video, {}, streamState, lost);
video.onended();
assert.deepEqual(loops, ['load', 'play', 'ended']);
console.log('Mock EOF restarts the clip, stale EOF is ignored, and IPTV EOF still signals loss.');

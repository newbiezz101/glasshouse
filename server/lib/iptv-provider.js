'use strict';

// Callbacks are error-first. authorize, open and renew must honor cancellation
// and still settle. If open allocated a session, return its handle even after
// cancellation so the caller can release it. close is idempotent and completes
// only once the provider permits the next open.
var ERRORS = ['authorization', 'entitlement', 'device', 'concurrency', 'timeout', 'renewal', 'unavailable', 'cancelled'];

function failure(code) {
  return { ok: false, code: ERRORS.indexOf(code) === -1 ? 'unavailable' : code };
}

function create(provider, opts) {
  opts = opts || {};
  var timeout = opts.timeout || 5000;
  var renewAfter = opts.renewAfter || 10000;
  var trace = opts.trace || function () {};
  var current = null, waiting = null;

  function answer(tune, result) {
    if (!tune.reply) return;
    var reply = tune.reply;
    tune.reply = null;
    clearTimeout(tune.deadline);
    reply(result);
  }

  function cancel(tune, code, reason) {
    var notify = tune.signal.cancelled ? null : tune.onCancel;
    if (!tune.signal.cancelled) {
      tune.reason = reason || failure(code).code;
      trace('cancel', tune.reason);
    }
    tune.signal.cancelled = true;
    answer(tune, failure(code));
    if (tune.renewReply) tune.renewReply(failure(code));
    clearTimeout(tune.lease);
    if (notify) notify();
    release(tune);
  }

  function release(tune) {
    if (tune !== current || tune.busy || !tune.signal.cancelled) return;
    if (tune.handle === undefined) {
      current = null;
      return pump();
    }
    tune.busy = true;
    trace('close-invoked', tune.reason);
    provider.close(tune.handle, function (error) {
      tune.busy = false;
      // A refused close cannot make another slot available. A subsequent
      // open or explicit close can try releasing it again.
      if (error) return trace('close-failed', tune.reason);
      trace('released', tune.reason);
      tune.handle = undefined;
      release(tune);
    });
  }

  function keep(tune) {
    clearTimeout(tune.lease);
    tune.lease = setTimeout(function () { cancel(tune, 'timeout', 'lease-expired'); }, renewAfter * 2 + timeout);
    if (tune.lease.unref) tune.lease.unref();
  }

  function pump() {
    if (current || !waiting) return;
    var tune = current = waiting;
    waiting = null;
    tune.busy = true;
    trace('opening', 'requested');
    provider.authorize(tune.signal, function (error, authorization) {
      tune.onCancel = null;
      if (error || tune.signal.cancelled) return opened(error);
      provider.open(tune.key, authorization, tune.signal, opened);
    });
    function opened(error, session) {
      tune.onCancel = null;
      tune.busy = false;
      if (session) tune.handle = session.handle;
      if (tune.signal.cancelled) return release(tune);
      if (error || tune.handle === undefined || !session.stream) return cancel(tune, error || 'unavailable');
      keep(tune);
      trace('opened', 'ready');
      answer(tune, { ok: true, stream: session.stream, renewAfter: renewAfter });
    }
  }

  function open(id, key, reply) {
    if ((current && current.id === id) || (waiting && waiting.id === id)) return reply(failure('unavailable'));
    if (waiting) close(waiting.id);
    var tune = waiting = { id: id, key: key, signal: { cancelled: false, onCancel: null },
      onCancel: null, reply: reply, deadline: null };
    tune.signal.onCancel = function (fn) {
      if (tune.signal.cancelled) fn();
      else tune.onCancel = fn;
    };
    tune.deadline = setTimeout(function () {
      if (waiting === tune) waiting = null;
      cancel(tune, 'timeout');
    }, timeout);
    if (current) cancel(current, 'cancelled', 'superseded');
    pump();
  }

  function renew(id, reply) {
    var tune = current;
    if (!tune || tune.id !== id || tune.signal.cancelled || tune.busy) return reply(failure('cancelled'));
    tune.busy = true;
    var deadline = setTimeout(function () { cancel(tune, 'timeout'); }, timeout);
    tune.renewReply = function (result) {
      clearTimeout(deadline);
      tune.renewReply = null;
      reply(result);
    };
    provider.renew(tune.handle, tune.signal, function (error) {
      tune.onCancel = null;
      tune.busy = false;
      if (tune.signal.cancelled) return release(tune);
      if (error) return cancel(tune, error);
      keep(tune);
      tune.renewReply({ ok: true, renewAfter: renewAfter });
    });
  }

  function close(id, reason) {
    reason = id === undefined ? 'shutdown' : reason === 'back' ? 'back' : 'client-close';
    if (waiting && (id === undefined || waiting.id === id)) {
      var old = waiting;
      waiting = null;
      cancel(old, 'cancelled', reason);
    }
    if (current && (id === undefined || current.id === id)) cancel(current, 'cancelled', reason);
  }

  return { open: open, renew: renew, close: close };
}

// Synthetic local video and predictable refusals. No provider network access.
function mock() {
  return {
    id: 'provider-sooka-mock',
    name: 'Mock Sooka',
    channels: [
      { key: 'sports1', name: 'Mock Sooka Sports 1' },
      { key: 'sports2', name: 'Mock Sooka Sports 2' },
      { key: 'busy', name: 'Mock Sooka Concurrency Refusal' },
      { key: 'renewfail', name: 'Mock Sooka Renewal Failure' },
      { key: 'slow', name: 'Mock Sooka Slow Tune' }
    ],
    authorize: function (signal, cb) { cb(null, null); },
    open: function (key, authorization, signal, cb) {
      if (key === 'busy') return cb('concurrency');
      function ready() {
        cb(null, { handle: key, stream: { url: '/api/iptv/provider-media', format: 'mp4', loop: true } });
      }
      if (key !== 'slow') return ready();
      var timer = setTimeout(ready, 3500);
      signal.onCancel(function () { clearTimeout(timer); cb('cancelled'); });
    },
    renew: function (key, signal, cb) { cb(key === 'renewfail' ? 'renewal' : null); },
    close: function (key, cb) { cb(null); }
  };
}

module.exports = { create: create, mock: mock };

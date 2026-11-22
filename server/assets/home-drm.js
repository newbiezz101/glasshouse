/* Widevine adapter for the single video element owned by Glasshouse Home. */
(function () {
  'use strict';

  var library, player, generation = 0, releasing, opening;

  function loadLibrary() {
    if (library) return library;
    library = new Promise(function (resolve, reject) {
      var script = document.createElement('script');
      script.src = '/assets/vendor/shaka-player.dash.js';
      script.onload = function () {
        var shaka = window['shaka'];
        if (!shaka) return reject('namespace');
        try {
          shaka.polyfill.installAll();
          if (!shaka.Player.isBrowserSupported()) return reject('unsupported');
          resolve(shaka);
        } catch (e) { reject('polyfill'); }
      };
      script.onerror = function () { reject('bundle'); };
      document.head.appendChild(script);
    }).then(null, function (reason) { library = null; throw reason; });
    return library;
  }

  function afterRelease(callback) {
    if (releasing) releasing.then(callback);
    else callback();
  }

  function stop() {
    generation++;
    opening = false;
    if (!player) return;
    var old = player;
    player = null;
    // destroy interrupts an in-flight attach/load and detaches MSE and EME.
    releasing = Promise.resolve().then(function () { return old.destroy(); }).then(function () {
      releasing = null;
    }, function () {
      releasing = null;
    });
  }

  function start(video, stream, failed, report) {
    var ticket = ++generation, stage = 'shaka-init', finished = false, codes;
    var startedAt = Date.now(), drmCategory;
    opening = true;

    function note(event, detail) {
      if (ticket !== generation || !report) return;
      detail.after = Date.now() - startedAt;
      report(event, detail);
    }

    function fail(error, reason) {
      if (ticket !== generation || finished) return;
      finished = true;
      opening = false;
      var detail = { stage: stage, code: 0 };
      if (reason) detail.why = reason;
      else if (stage === 'video-play' && error && error.name === 'NotAllowedError') detail.why = 'autoplay';
      if (error && typeof error.code === 'number') detail.code = error.code;
      if (error && typeof error.category === 'number') detail.category = error.category;
      if (error && typeof error.severity === 'number') detail.severity = error.severity;
      // Shaka's error data also contains URLs, headers and CDM data. Read only
      // the documented numeric slots for this version of the bundled player.
      var network = error;
      if (codes && detail.code === codes.LICENSE_REQUEST_FAILED) {
        detail.stage = 'license';
        network = error.data && error.data[0];
        if (network && typeof network.code === 'number') detail.netCode = network.code;
      } else if (codes && detail.code === codes.LICENSE_RESPONSE_REJECTED) {
        detail.stage = 'license-update';
      } else if (drmCategory !== undefined && detail.category === drmCategory) {
        detail.stage = 'eme';
      }
      if (codes && network && network.data) {
        var type;
        if (network.code === codes.BAD_HTTP_STATUS) {
          if (typeof network.data[1] === 'number') detail.http = network.data[1];
          type = network.data[4];
        } else if (network.code === codes.HTTP_ERROR) {
          type = network.data[2];
        } else if (network.code === codes.TIMEOUT) {
          type = network.data[1];
        }
        if (typeof type === 'number') detail.request = type;
      }
      note('drm-error', detail);
      failed(detail.code);
    }

    function capabilities() {
      return { secure: Number(!!window['isSecureContext']), mse: Number(!!window.MediaSource),
        eme: Number(!!navigator.requestMediaKeySystemAccess) };
    }

    note('drm-init', capabilities());
    if (!window.Promise) return fail(null, 'promise');

    afterRelease(function () {
      if (ticket !== generation) return;
      loadLibrary().then(function (shaka) {
        if (ticket !== generation) return;
        codes = shaka.util.Error.Code;
        drmCategory = shaka.util.Error.Category.DRM;
        var current = player = new shaka.Player();
        opening = false;
        var licenseUrl = stream.drm.licenseUrl;
        var headers = stream.drm.headers;
        var keySystem = 'com.widevine.alpha';
        var servers = {};
        servers[keySystem] = licenseUrl;
        if (!current.configure({ drm: { preferredKeySystems: [keySystem], servers: servers } })) return fail(null, 'config');
        var types = shaka.net.NetworkingEngine.RequestType;
        var networking = current.getNetworkingEngine();
        var licenseStarted = false, licenseResponded = false, licenseUpdated = false, manifestResponded = false;
        networking.registerRequestFilter(function (type, request) {
          if (type !== types.LICENSE) return;
          if (request.uris.length !== 1 || request.uris[0] !== licenseUrl) {
            note('drm-license-blocked', { why: 'license-url' });
            throw new Error('Unexpected license URL');
          }
          if (!licenseStarted) {
            licenseStarted = true;
            stage = 'license';
            note('drm-license', { eme: Number(!!video.mediaKeys) });
          }
          Object.keys(headers).forEach(function (name) { request.headers[name] = headers[name]; });
        });
        networking.registerResponseFilter(function (type, response) {
          var detail = {};
          if (typeof response.status === 'number') detail.http = response.status;
          if (type === types.MANIFEST && !manifestResponded) {
            manifestResponded = true;
            note('drm-manifest-http', detail);
          } else if (type === types.LICENSE && !licenseResponded) {
            licenseResponded = true;
            stage = 'license-update';
            note('drm-license-http', detail);
          }
        });
        current.addEventListener('manifestparsed', function () {
          stage = 'eme';
          note('drm-manifest-parsed', {});
        });
        current.addEventListener('drmsessionupdate', function () {
          if (licenseUpdated) return;
          licenseUpdated = true;
          stage = 'stream-load';
          note('drm-license-ready', {});
        });
        current.addEventListener('error', function (event) {
          if (event.detail && event.detail.severity === shaka.util.Error.Severity.CRITICAL) fail(event.detail);
        });
        stage = 'shaka-attach';
        note('drm-shaka-ready', capabilities());
        return current.attach(video).then(function () {
          if (ticket !== generation) return;
          stage = 'manifest';
          note('drm-manifest', {});
          return current.load(stream.url, undefined, 'application/dash+xml');
        }).then(function () {
          if (ticket !== generation) return;
          stage = 'video-play';
          note('drm-loaded', { eme: Number(!!video.mediaKeys) });
          return video.play();
        });
      }, function (reason) {
        fail(null, typeof reason === 'string' && /^(namespace|unsupported|polyfill|bundle)$/.test(reason) ? reason : 'bundle');
      }).then(null, function (error) { fail(error); });
    });
  }

  window['homeDrm'] = { start: start, stop: stop, afterRelease: afterRelease,
    holdingVideo: function () { return !!(opening || player || releasing); } };
}());

'use strict';

var https = require('https');
var fs = require('fs');
var url = require('url');

var MAX_BYTES = 16384;
var TIMEOUT_MS = 5000;

function httpsUrl(value) {
  if (typeof value !== 'string' || value.length > 4096 || !/^https:\/\/[^\s\\]+$/i.test(value)) return false;
  try {
    var parsed = url.parse(value);
    return !!parsed.hostname && !parsed.auth && !parsed.hash;
  } catch (e) { return false; }
}

// A manifest may also come over http from a private LAN address: a relay
// there can send what a CDN refuses to Home's loopback Origin (RTM's
// CloudFront answers 403), and the TV's web engine trusts no LAN certificate.
// Media stays encrypted; the licence keeps to https.
function manifestUrl(value) {
  if (httpsUrl(value)) return true;
  if (typeof value !== 'string' || value.length > 4096 || !/^http:\/\/[^\s\\]+$/i.test(value)) return false;
  try {
    var parsed = url.parse(value), octets = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(parsed.hostname || '');
    if (!octets || parsed.auth || parsed.hash) return false;
    var a = +octets[1], b = +octets[2];
    return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
  } catch (e) { return false; }
}

function validToken(token) {
  return typeof token === 'string' && token.length <= 4096 && /^[A-Za-z0-9._~+\/-]+=*(?![\s\S])/.test(token);
}

// A missing file allows legacy endpoints. A broken private file must fail closed.
function readBrokerAuth(file) {
  try {
    var stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.size > 64 * 1024 || (stat.mode & 63)) return null;
  } catch (e) {
    return e.code === 'ENOENT' ? {} : null;
  }
  try {
    var tokens = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!tokens || typeof tokens !== 'object' || Array.isArray(tokens) ||
        Object.keys(tokens).some(function (endpoint) {
          return !httpsUrl(endpoint) || !validToken(tokens[endpoint]);
        })) return null;
    return tokens;
  } catch (e) { return null; }
}

function validate(value) {
  if (!value || !manifestUrl(value.manifestUrl) || !httpsUrl(value.licenseUrl)) return null;
  // Leave enough time for manifest startup and the CDM's first challenge.
  if (typeof value.expiresAt !== 'number' || !isFinite(value.expiresAt) || value.expiresAt < Date.now() + 30000) return null;
  var headers = value.licenseHeaders;
  if (!headers || typeof headers !== 'object' || Array.isArray(headers)) return null;
  var names = Object.keys(headers);
  if (!names.length || names.length > 8 || names.some(function (name) {
    return !/^[a-z0-9-]+$/i.test(name) || !/^(x-axdrm-message|axdrm-message|authorization)$/i.test(name) ||
      typeof headers[name] !== 'string' || !/^[\x20-\x7e]{1,8192}$/.test(headers[name]);
  })) return null;
  return { url: value.manifestUrl, format: 'dash', drm: { licenseUrl: value.licenseUrl, headers: headers } };
}

/** @param {string} endpoint
 * @param {function(ReturnType<typeof validate>, {why: string, http?: number}): void} cb
 * @param {string|null} [token] */
function resolve(endpoint, cb, token) {
  if (!httpsUrl(endpoint)) return cb(null, { why: 'endpoint' });
  if (token !== undefined && !validToken(token)) return cb(null, { why: 'broker-auth-config' });
  var done = false;
  var req, status;
  var timer = setTimeout(function () { abort('timeout'); }, TIMEOUT_MS);
  function finish(result, why) {
    if (done) return;
    done = true;
    clearTimeout(timer);
    cb(result, { why: why, http: status });
  }
  function abort(why) {
    finish(null, why);
    if (req) req.abort();
  }
  try {
    var target = url.parse(endpoint);
    /** @type {import('https').RequestOptions} */
    var options = { hostname: target.hostname, port: target.port, path: target.path,
      headers: { Accept: 'application/json', 'Cache-Control': 'no-cache, no-store' } };
    if (token !== undefined) {
      options.headers['Authorization'] = 'Bearer ' + token;
      options.rejectUnauthorized = true;
    }
    req = https.get(options, function (res) {
      status = res.statusCode;
      if (status !== 200) return abort('http');
      var body = '', bytes = 0;
      res.setEncoding('utf8');
      res.on('data', function (chunk) {
        if (done) return;
        bytes += Buffer.byteLength(chunk);
        if (bytes > MAX_BYTES) return abort('size');
        body += chunk;
      });
      res.on('error', function () { finish(null, 'response'); });
      res.on('aborted', function () { finish(null, 'response'); });
      res.on('end', function () {
        if (done) return;
        var value;
        try { value = JSON.parse(body); } catch (e) { return finish(null, 'json'); }
        var result = validate(value);
        // A broker that echoes its own credential must not pass it on as grant data.
        if (result && token && (result.url.indexOf(token) !== -1 || result.drm.licenseUrl.indexOf(token) !== -1 ||
            Object.keys(result.drm.headers).some(function (name) {
              return result.drm.headers[name].indexOf(token) !== -1;
            }))) result = null;
        finish(result, result ? 'ready' : 'invalid-grant');
      });
    });
    req.on('error', function (/** @type {NodeJS.ErrnoException} */ error) {
      var code = error && error.code;
      finish(null, typeof code === 'string' && /TLS|SSL|CERT|SELF_SIGNED|ISSUER/.test(code) ? 'tls' : 'transport');
    });
  } catch (e) { finish(null, 'request'); }
}

module.exports = { httpsUrl: httpsUrl, readBrokerAuth: readBrokerAuth, resolve: resolve, validate: validate };

'use strict';

var assert = require('assert');
var child = require('child_process');
var fs = require('fs');
var https = require('https');
var os = require('os');
var path = require('path');
var drm = require('../server/lib/iptv-drm');

var token = 'test-broker-credential';
if (process.argv[2] === 'resolve') {
  drm.resolve(process.argv[3], function (stream, detail) {
    console.log(JSON.stringify({ stream: stream, detail: detail }));
  }, process.argv[4]);
} else {
  testBroker();
}

function testBroker() {
  var version = process.versions.node.split('.').map(Number);
  if (version[0] < 7 || (version[0] === 7 && version[1] < 3) ||
      child.spawnSync('openssl', ['version']).error) {
    console.log('Skipped private HTTPS broker test. Requires NODE_EXTRA_CA_CERTS and openssl.');
    return;
  }

  var dir = fs.mkdtempSync(path.join(os.tmpdir(), 'iptv-broker-tls-'));
  var key = path.join(dir, 'key.pem');
  var cert = path.join(dir, 'cert.pem');
  var config = path.join(dir, 'openssl.cnf');
  process.on('exit', function () {
    fs.readdirSync(dir).forEach(function (file) { fs.unlinkSync(path.join(dir, file)); });
    fs.rmdirSync(dir);
  });
  fs.writeFileSync(config, '[req]\ndistinguished_name=dn\nx509_extensions=extensions\n[dn]\n' +
    '[extensions]\nbasicConstraints=critical,CA:TRUE\nsubjectAltName=IP:127.0.0.1\n');
  child.execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-subj', '/CN=Glasshouse TLS fixture', '-config', config, '-keyout', key, '-out', cert], { stdio: 'ignore' });

  var grant = {
    manifestUrl: 'https://media.example/fixture.mpd?signature=fixture',
    licenseUrl: 'https://license.example/widevine',
    licenseHeaders: { Authorization: 'Bearer test-license-credential' },
    expiresAt: Date.now() + 60000
  };
  var seen = [];
  var server = https.createServer({ key: fs.readFileSync(key), cert: fs.readFileSync(cert) }, function (req, res) {
    assert.equal(req.url, '/tvs');
    seen.push(req.headers.authorization);
    res.statusCode = req.headers.authorization === 'Bearer ' + token ? 200 : 401;
    res.end(JSON.stringify(grant));
  });
  server.listen(0, '127.0.0.1', function () {
    var endpoint = 'https://127.0.0.1:' + server.address().port + '/tvs';
    var cases = [
      { ca: cert, token: token, stream: drm.validate(grant), detail: { why: 'ready', http: 200 } },
      { ca: cert, token: 'wrong', stream: null, detail: { why: 'http', http: 401 } },
      { ca: cert, stream: null, detail: { why: 'http', http: 401 } },
      { token: token, stream: null, detail: { why: 'tls' } }
    ];
    var pending = cases.length;
    cases.forEach(function (fixture) {
      var env = Object.assign({}, process.env);
      delete env.NODE_EXTRA_CA_CERTS;
      delete env.NODE_DEBUG;
      env.NODE_TLS_REJECT_UNAUTHORIZED = fixture.ca ? '1' : '0';
      if (fixture.ca) env.NODE_EXTRA_CA_CERTS = fixture.ca;
      var args = [__filename, 'resolve', endpoint];
      if (fixture.token) args.push(fixture.token);
      child.execFile(process.execPath, args, { env: env, timeout: 7000 }, function (error, output) {
        assert.ifError(error);
        assert.deepEqual(JSON.parse(output), { stream: fixture.stream, detail: fixture.detail });
        assert.equal(output.indexOf(token), -1);
        if (--pending) return;
        assert.equal(seen.filter(function (header) { return header === 'Bearer ' + token; }).length, 1);
        assert.equal(seen.length, 3, 'the untrusted connection cannot send an HTTP request');
        server.close(function () { console.log('Private HTTPS broker TLS and Bearer tests passed.'); });
      });
    });
  });
}

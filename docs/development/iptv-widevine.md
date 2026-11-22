# Widevine in Glasshouse Home

Glasshouse plays enrolled Widevine DASH channels with the same video element,
guide and remote controls it uses for Internet TV. The Shaka Player 5.3.2 DASH
bundle is loaded on demand. It is the artifact used by the test IPTV player.
Native HLS and MPEG-TS use the existing playback path. PlayReady and DRM
timeshift are outside this implementation.

## Authorized playback

Add the playlist in the dashboard. Find its `id` in `/api/iptv/playlists` and
the channel `key` in `/api/iptv/search?pl=<playlist-id>&q=<channel-name>`.
Use `<playlist-id>:<channel-key>` to map it to an authorized HTTPS
entitlement endpoint in a private JSON file. The server reads
`iptv/drm-endpoints.json` relative to its state directory at startup.
Restart the server after editing the mapping, then add the enrolled channel to
the lineup. A channel ID can change on a playlist rematch, so check the lineup
ID after changing the feed. Example mapping

```json
{"p000abc:ch1": "https://entitlement.example/live/channel"}
```

The endpoint must issue a fresh playback grant via the provider's authorized
flow and return HTTP 200 with JSON and `Cache-Control: no-store`. The grant has
`manifestUrl` and `licenseUrl` HTTPS strings, `expiresAt` in Unix milliseconds,
and a `licenseHeaders` object with `AxDRM-Message` or `Authorization`. The
manifest may instead be `http://` on a private IPv4 address (10/8,
172.16/12, 192.168/16), for a LAN relay to a CDN that refuses Home's loopback
Origin, since the TV's web engine trusts no LAN certificate. The licence URL
is always HTTPS. Glasshouse
requires at least 30 seconds of remaining validity. Use a trusted TLS
certificate and a private endpoint restricted to authorized callers.
The manifest, media segments and license must support browser access from
Glasshouse's loopback origin. The license URL should serve the license
directly, without redirects. The browser sends the Widevine challenge as
issued by the CDM and forwards the grant headers only on license requests.
Each tune or reconnect obtains a new grant. In-session license renewal uses
the active grant and may trigger a reconnect if the grant has expired.

## Playback session adapter

The development adapter uses callbacks. `authorize(signal, cb)` supplies
the authorization context for `open(channelKey, authorization, signal, cb)`.
Open returns an opaque handle and a browser-safe playback grant. The handle
stays on the server. `renew(handle, signal, cb)` extends the current session.
`close(handle, cb)` is idempotent and acknowledges release of the slot.
Callbacks report a recognized error code or success.

An adapter may register one cancellation hook per operation with
`signal.onCancel(fn)`. A cancelled operation must still settle. If an
open allocated a session, it must return the handle so it can be closed.
A new tune waits for the old open or renewal to settle and for close to
succeed. A timeout reports a typed refusal while the old operation is
cleaned up. Home renews the session while playing and closes it on exit.
The server expires sessions that stop renewing. Server shutdown attempts
close, so a real provider also needs a server-side expiration policy for
crashes or interrupted shutdown.

Connecting a real provider requires approval for the player, content and
target devices, a supported account-linking and device registration flow,
an approved catalog and playback grant format, and documented DRM, CDN and
origin requirements. The provider must specify slot release, expiry,
renewal and reconnect behavior, including whether renewal can rotate the
grant. The mock exercises lease renewal only and uses synthetic media.

## Node.js 12 and 16

The UQ7050 configuration uses Node.js 12.21.0 on webOS 7 (LG's webOS 22).
The working C4 uses Node.js 16.20.2. Both Node versions support
`NODE_EXTRA_CA_CERTS` and the HTTPS APIs used by the entitlement client.
Glasshouse normally starts `/usr/bin/node`, and IPTV workers use the Node
binary that started Glasshouse. Confirm the version of `/usr/bin/node` on
the target when checking a deployment.

Install the private broker trust certificate or chain as a PEM bundle at
`/var/lib/tvweb/broker-lan.crt`, or set `NODE_EXTRA_CA_CERTS` in the
service's startup environment to use another bundle. Restart Glasshouse
after replacing the bundle. A broker URL with an IP address needs a matching
IP address in the certificate's subject alternative name. The deployment
bundle carries the client and player code. Provision the CA, mapping and
credentials on the TV separately. Node ignores the extra CA setting if
its binary is setuid root or has Linux file capabilities.

Local Node tests exercise the backend and the TLS handshake with a fixture
broker. Shaka runs in LG's web app engine. Verify Widevine EME, codec and
decoder behavior, manifest and license CORS, and TVS/HLS switching on the
UQ7050 before treating it as a working playback target.

## Replace the generated TVS entry with a static M3U

Save this as the playlist if it contains TVS alone. If it contains other
channels, replace only the TVS entry. Copy any existing TVS guide, group,
logo and channel-number attributes from the old `#EXTINF` line.

```m3u
#EXTM3U
#EXTINF:-1,TVS
glasshouse-widevine://me7f5b9f98d81
```

The reference marks the entry as DRM and contains only the channel key.
Glasshouse never fetches the reference. The private mapping on the C4
authorizes the entry to keep `me7f5b9f98d81` when playlist `p0b2fd65c`
refreshes. An unenrolled reference is shown as DRM and cannot play.
Keep this entry in `/var/lib/tvweb/iptv/drm-endpoints.json` alongside any
other mappings.

```json
{"p0b2fd65c:me7f5b9f98d81": "https://192.168.0.225:18444/tvs"}
```

### Cut over

1. On Debian, identify the existing refresh timer, the service it triggers
   and the served M3U path. Record the timer's active and enabled states and
   save the generator configuration and current M3U in a private backup.
   Keep the entitlement broker running. If the timer serves other playlists,
   plan to exclude this M3U from the generator while keeping those jobs active.
2. On the C4, save the working Glasshouse build. With Glasshouse stopped,
   back up `/var/lib/tvweb/iptv/` to a root-only location so the selection,
   published snapshots and private mappings are captured together. Deploy
   the build with static reference support and confirm the existing mapping,
   Bearer credential file and broker CA are in place. Check that the original
   TVS entry still tunes before changing the feed.
3. Stage the static M3U on Debian. For a dedicated systemd refresh timer,
   use `systemctl stop <refresh.timer>` and wait for any running generator
   service to finish before publishing. For a shared timer, put the output
   exclusion into effect and verify that the generator leaves this path
   alone. Rename the staged M3U into place at the same served path. Retain
   the existing playlist URL on the C4 and refresh playlist `p0b2fd65c`.
4. Verify that the existing lineup entry still has key `me7f5b9f98d81`
   and retains its position and favourites. Tune TVS, retune it, then
   switch between TVS and HLS. After that succeeds, disable the dedicated
   timer with `systemctl disable <refresh.timer>` if it was enabled. Leave
   the shared timer running with the output exclusion in effect.

### Roll back the static feed

1. On Debian, restore the generator configuration and trigger the refresh
   service once to publish a **fresh** legacy M3U. The backup M3U's grant
   may have expired. Restore the timer to its recorded active and enabled
   states. Keep the entitlement broker running.
2. If the C4 already refreshed the static feed, stop Glasshouse, save its
   current IPTV directory privately, and restore the pre-cutover IPTV
   directory as a unit. This restores the legacy URL matching snapshot and
   selection together. It also reverts any lineup edits made since the
   backup. Start Glasshouse and refresh the same playlist. If reverting the
   application build too, do so after the legacy M3U and state are restored.
   Verify the original channel key and tune TVS and an HLS channel.

## Migrate the C4 and Debian broker to Bearer authentication

1. On Debian, save the current broker configuration and service definition in
   a private backup. Generate a dedicated high-entropy token and store it in
   the broker's private configuration, readable only by its service account
   and administrators. Use the existing HTTPS listener and certificate for
   `192.168.0.225:18444`. Keep the current access policy until the C4 is
   ready. The broker is managed separately from this repository.
2. On the C4, save the current working Glasshouse build for rollback. Deploy
   the new build with `server/deploy.sh <C4-IP>` when ready to proceed. The
   deploy bundle contains application files. It leaves the existing
   `/var/lib/tvweb/iptv/` state and `/var/lib/tvweb/broker-lan.crt` in place.
   Keep Node.js 16.20.2 and the existing `NODE_EXTRA_CA_CERTS` trust setup.
3. As root on the C4, use a private editor and `umask 077` to stage
   `/var/lib/tvweb/iptv/drm-broker-auth.json` with mode `0600`. If a file
   exists, back it up privately and merge the new entry. Rename the staged
   file into place and run `/var/lib/tvweb/tvwebctl restart`. Keep the
   channel mapping in `drm-endpoints.json` as it is. Use the exact URL from
   that mapping, including the port and path.

   ```json
   {"https://192.168.0.225:18444/tvs": "REPLACE_WITH_PRIVATE_TOKEN"}
   ```

   Values are raw Bearer tokens, up to 4096 characters, with no whitespace or
   `Bearer ` prefix. Use a regular file up to 64 KiB. An absent file or an
   endpoint without an entry uses the existing unauthenticated flow. An
   invalid file blocks entitlement requests until it is corrected and
   Glasshouse is restarted.
4. On Debian, enable enforcement for `GET /tvs` and reload or restart the
   broker using its service manager. Require `Authorization: Bearer <token>`
   and return HTTP 401 for missing or incorrect credentials before generating
   a playback grant. Keep the existing grant fields and `Cache-Control:
   no-store`. Exclude Authorization, response bodies and signed URLs from
   application and proxy logs. Use separate credentials for broker access and
   the license grant.
5. Verify a request without a credential from an allowed host returns 401
   (`curl --cacert /path/to/broker-lan.crt -sS -o /dev/null -w '%{http_code}\n' https://192.168.0.225:18444/tvs`).
   Tune the TVS channel on the C4 and check the `drm-broker` line for
   `why=ready` and `http=200`. Retune and switch between TVS and an HLS channel.
   Glasshouse sends the broker credential only on the HTTPS entitlement
   request, with TLS verification and no redirect following.

### Roll back

1. On Debian, restore the saved broker configuration and access policy,
   reload or restart the service, and verify that the C4 can again obtain a
   grant under the original policy. Keep the existing private network
   restrictions in place.
2. On the C4, restore the previous private auth file or move the newly added
   file out of the IPTV directory into a root-only backup. Restart with
   `/var/lib/tvweb/tvwebctl restart`. If the application also needs to be
   rolled back, deploy the saved working build using its `server/deploy.sh`.
   Keep the IPTV directory, endpoint mapping and CA certificate in place.
   Retune TVS and an HLS channel, then revoke the unused broker token.

## Isolated C4 test

Run these steps after deployment approval. A host running the Glasshouse
emulator serves the real Home page and mocks TV controls. The separate webOS
development package runs that same page and uses the C4's actual media stack.
The installed Glasshouse and IPTV player can stay in place.

1. On the development host, create a private, dedicated IPTV state directory
   with `iptv_dev_state=$(mktemp -d)`. Run
   `node scripts/emulate-tv.js --port 18088 --model c3 --webos 9 --home on --iptv-state-dir "$iptv_dev_state"`.
   Confirm it reports port 18088 and open `http://127.0.0.1:18088/` on that host.
   Add the test M3U in the dashboard's Home tab and find its channel ID as
   described above.
2. Stop the emulator. Write the endpoint mapping to
   `$iptv_dev_state/drm-endpoints.json` with file permissions `0600`.
   Restart the emulator with the same command and state directory. Add the DRM
   channel and one HLS channel to the lineup and star both for previews.
3. Start `ssh -N -o ExitOnForwardFailure=yes -R 127.0.0.1:18088:127.0.0.1:18088 root@<C4-IP>` in another terminal.
   Leave it running while testing.
4. Build with `scripts/build-home-drm-dev.sh`, then run
   `ares-install -d lg-c4 dist/com.glasshouse.home.drm.dev_1.0.0_all.ipk` and
   `ares-launch -d lg-c4 com.glasshouse.home.drm.dev`.
5. With live preview off, open the DRM channel fullscreen first. Check
   picture, audio, Back and a second tune with a new grant. Then turn live
   preview on and test preview to fullscreen, Back to preview, Guide to
   fullscreen and Back to Guide, and repeated rapid Widevine/HLS switching.
   Playback should stay in Glasshouse Home. Preview promotion should keep its
   existing playback session. After leaving the preview or player, check that
   the previous stream releases and the next tune can acquire the decoder.
6. Remove the development app with
   `ares-install -d lg-c4 --remove com.glasshouse.home.drm.dev` and stop the
   SSH tunnel and emulator.

## Diagnosing a C4 tune

The development package is a shell. The Fedora emulator serves the playback
code and receives diagnostics from the TV. Restart the emulator with its
existing state directory to pick up server changes. Capture its stdout using
`tee /tmp/glasshouse-drm.log` and filter it in another terminal.

```sh
tail -f /tmp/glasshouse-drm.log | grep --line-buffered 'iptv: stream drm-'
```

On the rooted C4, check the tunnel with
`ssh root@<C4-IP> 'curl -fsS -o /dev/null -w "%{http_code}\n" http://127.0.0.1:18088/api/caps'`.
For the TV app's own messages, run
`ares-inspect -d lg-c4 com.glasshouse.home.drm.dev` and filter the Inspector
Console for `[Glasshouse DRM]`. For a server running directly on a rooted TV,
use `scripts/tv.sh <C4-IP> log 'iptv: stream drm-' 100`.

- `drm-broker` reports the HTTPS broker status and a reason such as
  `tls`, `timeout`, `http` or `invalid-grant`. HTTP 401 indicates the broker
  rejected the request. `broker-auth-config` indicates a local credential
  configuration error. `drm-grant-ready` and
  `drm-grant-failed` report the TV browser's separate request to Glasshouse.
- `drm-init` and `drm-shaka-ready` show secure context, MediaSource and
  EME API availability before and after Shaka's polyfills. `drm-error`
  gives the failing stage, numeric Shaka code, category and severity.
- `drm-manifest-http` marks a manifest response and `drm-manifest-parsed`
  marks the transition to EME. `drm-license` means the CDM reached the
  license request. `drm-license-blocked` identifies a URL mismatch in the
  request filter. `drm-license-http` and `drm-license-ready` distinguish
  an HTTP response from CDM acceptance. `drm-loaded` precedes video play.
- Shaka 6007 wraps a license network failure. An inner code of 1001
  includes the HTTP status if the browser exposes it. Code 1002 can
  indicate CORS, TLS or connectivity failure. The emulator's broker
  connection is separate from the TV browser's HTTPS connection to
  the manifest and license servers.

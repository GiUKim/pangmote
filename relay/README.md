# The relay: relay.pangmote.com

Pangmote's PCs find each other through a pub/sub relay that speaks [ntfy](https://ntfy.sh)'s protocol: every
handshake message is sealed by the apps (`host/signal.js`), so the relay passes blobs it cannot read on topics it
cannot link to anybody. Until version 0.16.x that relay was the public ntfy.sh. On 2026-12-16 ntfy.sh began to
refuse every message sent from a web page of another site (HTTP 403, code 40399: phishing pages had used it to
send away what people typed), and Pangmote sends every message from a page: the loader, the client page, the host's
own page. Since then the default relay (`DEFAULT_SERVER` in `host/build-client.js`) is this project's own ntfy server.

## What runs there

- A small virtual server (1 vCPU, 512 MB, Ubuntu 24.04, DigitalOcean Singapore), the provider's firewall letting in
  TCP 22, 80 and 443 only, and ufw doing the same on the machine.
- **ntfy** from its own apt repository, on 127.0.0.1:2586 only: [server.yml](server.yml). No web app, no accounts,
  messages and attachments kept 3 hours, attachments up to 512 KB (the client page is about 100 KB; 20 MB stored and
  500 MB fetched a day per internet address: no file host), limits per internet address raised for offices with many
  PCs behind one address (300 subscriptions, 20 000 messages a day), no client addresses in its log.
- **Caddy** in front ([Caddyfile](Caddyfile)): the Let's Encrypt certificate, renewed by itself; HTTP/1.1 and
  HTTP/2 only (the firewall lets no UDP in). A request that carries the `Origin` of a website gets 403 and nothing
  else: only Pangmote's own pages are served (a local file: `null` or `file://`; the Android app:
  `https://appassets.androidplatform.net`; `https://giukim.github.io`). Requests without an `Origin` (programs,
  scripts) pass. That alone does not stop a website (a sandboxed iframe or a `data:` page sends `null` too), so
  since 2026-12-21 only what Pangmote itself asks for passes, whatever the `Origin`: its topics (`mr` and 32 hex
  digits) to publish to, several of them and `/sse` to subscribe, `/file/<id>.<ext>` and `/v1/account`. Anything
  else gets 404: ntfy's other paths, and topics of any other name, which a phishing kit made for ntfy would use.
  This keeps the relay from being used by the kind of page that made ntfy.sh close its doors. A new kind of request
  in Pangmote (`host/signal.js`) must be added to the Caddyfile first.
- The system log kept a week ([journald.conf](journald.conf)), Ubuntu's security updates installed by themselves
  and the server restarted for them at 04:30 KST when one needs it, ssh with keys only.

[setup.sh](setup.sh) does all of it on a fresh server; run again, it puts this folder's files in place. ntfy and
Caddy are not updated by themselves: `apt-get install --only-upgrade ntfy caddy` now and then, then the checks.

## Checks

```sh
R=https://relay.pangmote.com
T=mr$(od -An -tx1 -N16 /dev/urandom | tr -d ' \n')                                      # a topic of Pangmote's form
curl -s -o /dev/null -w '%{http_code}\n' -X POST -H 'Origin: null' -d x $R/$T   # 200
curl -s -o /dev/null -w '%{http_code}\n' -X POST -H 'Origin: https://example.com' -d x $R/$T   # 403
curl -s -o /dev/null -w '%{http_code}\n' -X POST -H 'Origin: null' -d x $R/test-$RANDOM   # 404: not a Pangmote topic
curl -s -o /dev/null -w '%{http_code}\n' $R/v1/health                                    # 404: not a path Pangmote uses
```

What Pangmote needs of it, checked on 2026-12-17 against the server as set up here: several topics on one SSE
subscription with each message's `topic`, a long body as an attachment at `https://relay.pangmote.com/file/<id>`
(fetched back byte for byte), CORS for pages (`Access-Control-Allow-Origin: *`), `/v1/account`, and a page loaded
from a file in Electron 33 and 45 publishing and receiving through it.

## Moving it

Another server with the same name: run `setup.sh` there, point the `relay` A record at it (its TTL is 10 minutes),
then turn the old one off. Another name: `DEFAULT_SERVER` in `host/build-client.js` and `DEFAULTS.server` in
`host/main.js`, `npm run build-client`, a release, and a new Android bundle (it carries the loader). Loaders handed
out keep the name they were built with, so a name, once given out, should keep answering.

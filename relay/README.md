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

- Both programs start again 2 seconds after they end, whatever ended them, as often as it takes
  ([restart.conf](restart.conf)). Until 2026-12-23 Caddy did not: a crash, or the system ending it for want of memory,
  would have left the relay down until somebody looked. Tried on the server that day: each ended with SIGKILL once,
  Caddy was back after 2.4 seconds.
- ntfy's store of messages uses SQLite's write-ahead log ([server.yml](server.yml)), so publishing does not wait for the
  disk.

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

## The watch

[relay-watch.yml](../.github/workflows/relay-watch.yml) runs [watch.js](watch.js) twice an hour on GitHub: a random word
published on a random topic must come back to a subscriber, a website must be turned away, and the certificate must have
14 days left. Wrong three times in a row, 40 seconds apart, it opens the issue "The relay does not answer as it should",
assigned to the owner, and closes it once all is right again. GitHub sends the mail about it, if the owner's
notification settings say so. Scheduled runs can start late, and GitHub stops them in a repository without a commit
for 60 days (it can be turned on again under Actions).

To see whether the alert reaches you: Actions, "Relay watch", "Run workflow", with "Try the alert out" ticked. It opens an
issue marked as a drill and closes it half a minute later.

`node relay/watch.js` does the same check from any PC and opens nothing.

## When it is down

While it is down nobody can start a connection over the internet; sessions already connected go on, and so do
connections on the same network. In this order:

1. `node relay/watch.js` from a PC: it says what is wrong.
2. **No answer at all:** is the server there? Look in DigitalOcean's control panel (running, and paid for), and whether
   `relay.pangmote.com` still points at its address (`nslookup relay.pangmote.com`; the domain is at Gabia and has to be
   renewed there every year).
3. **It answers wrongly, or only ssh works:** `systemctl status ntfy caddy`, then `journalctl -u ntfy -u caddy -n 100`,
   `free -m` and `df -h`. `systemctl restart ntfy caddy` does no harm: hosts subscribe again by themselves.
4. **The certificate:** `journalctl -u caddy | grep -i certificate`. Caddy renews it 30 days before its end and needs
   ports 80 and 443 open for that.
5. **The server is lost:** a new one with `setup.sh` (see "Moving it"). Nothing on the old one is needed.

## How much it carries

Measured 2026-12-23 with [loadtest.js](loadtest.js): a copy of ntfy and Caddy with this folder's settings on another
machine, held to about this server's processor and to 300 MB of memory plus swap. Never run it against the real relay.

| Hosts waiting | Connections made | Time the relay adds to one (median / 95%) | Memory of both programs |
|---|---|---|---|
| 1000 | 10 a second | 15 / 90 ms | about 290 MB |
| 1500 | 10 a second | 17 / 136 ms | about 350 MB |
| 2000 | 5 a second | 203 ms / 1.2 s | at the limit, the rest in swap |

Every connection was made in all three. With 3000 hosts and no swap the system ended Caddy at about 1600 of them. So
this server is comfortable up to about 1500 hosts switched on at the same time; memory is what runs out first, and a server
with 1 GB should hold about twice as many. Before the write-ahead log, 10 connections a second took a median of 0.8 s
with 1000 hosts and 3.8 s with 1500, on that machine's slow disk (the real server's is much faster).

    node relay/loadtest.js --bin=<folder with ntfy and caddy> --hosts=1000 --rate=10 --swap=800M     # Linux with systemd

## Moving it

Another server with the same name: run `setup.sh` there, point the `relay` A record at it (its TTL is 10 minutes),
then turn the old one off. Another name: `DEFAULT_SERVER` in `host/build-client.js` and `DEFAULTS.server` in
`host/main.js`, `npm run build-client`, a release, and a new Android bundle (it carries the loader). Loaders handed
out keep the name they were built with, so a name, once given out, should keep answering.

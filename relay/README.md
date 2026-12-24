# The relay: relay.pangmote.com

Pangmote's PCs find each other through a pub/sub relay that speaks [ntfy](https://ntfy.sh)'s protocol: every
handshake message is sealed by the apps (`host/signal.js`), so the relay passes blobs it cannot read on topics it
cannot link to anybody. Until version 0.16.x that relay was the public ntfy.sh. On 2026-12-16 ntfy.sh began to
refuse every message sent from a web page of another site (HTTP 403, code 40399: phishing pages had used it to
send away what people typed), and Pangmote sends every message from a page: the loader, the client page, the host's
own page. Since then the default relay (`DEFAULT_SERVER` in `host/build-client.js`) is this project's own ntfy server.

## What runs there

- A small virtual server (1 vCPU, 512 MB, Ubuntu 24.04, DigitalOcean Singapore), the provider's firewall letting in
  TCP 22, 80 and 443 only, and ufw on the machine those and UDP 3478.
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

## The way around: TURN

The picture and the input go directly from one PC to the other. Where two networks let no such connection in, both PCs
meet here instead (since 2026-12-24; Pangmote 0.22.0): **coturn** from Ubuntu's own packages, [turnserver.conf](turnserver.conf),
on UDP 3478 and on TCP port 80, which networks that block UDP often let out. Everything that passes is sealed from PC to PC
(DTLS), and nothing about who came is logged.

- It is asked for only after a direct connection failed (`host/host.js`, "the way around"). The host fetches a name and
  password from `https://relay.pangmote.com/turn`: [turn.py](turn.py), 30 an hour and 150 a day for one internet address,
  600 an hour and 4000 a day in all. They end after half an hour; a session already up goes on.
- **No open relay:** the only peer it lets a client talk to is this server's own address, i.e. another client's place on it. So
  a name and password reach nothing on the internet and nothing on this machine. 8 Mbps for one session at most
  (Pangmote itself sends the picture with 6), 300 places in all, 60% of the processor and 96 MB of memory at most, after ntfy and
  Caddy.
- **What it may cost:** the server's plan holds 500 GiB sent a month, more is $0.01 per GiB (DigitalOcean, December 2026). A
  relayed session counts once: about 0.9 GiB an hour at 2 Mbps. [turn-guard.sh](turn-guard.sh) adds up what the server sends every two
  minutes and closes the TURN server at 60 GiB a day or 400 GiB a month until the next day or month; direct connections and the relay
  go on. `cat /var/lib/pangmote-turn-guard/usage` on the server: month, day, the counter, bytes this month, bytes today.
- **Port 80** is the TURN server's, so Caddy gets its certificates by way of port 443 alone and redirects nothing.
- **UDP** is faster than TCP and needs UDP 3478 open in the provider's cloud firewall as well as on the machine. Until it is,
  `TURN_URLS` in [turn.service](turn.service) names only the TCP address; afterwards put
  `turn:relay.pangmote.com:3478?transport=udp,` in front of it and run `setup.sh` again.

`node relay/turncheck.js` asks for a name and password as a host does and tries them: two places, a word from one to the
other, and no way to an address outside.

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

It also asks `/inquiry` whether the inquiries arrive (next section), and opens an issue of its own, "Inquiries do not
arrive as they should", when they do not; and it tries the TURN server as two PCs would, with an issue of its own too (also
when its share of the traffic is used up).

## Inquiries

What people send with "Send to the developer" (the host window's problem report, the client's diagnostics) and with the form
on the home page. [inquiry.py](inquiry.py), a small service of the project's own (Python's standard library only), takes
it behind Caddy at `https://relay.pangmote.com/inquiry`, writes it to its own folder first, answers with a number
(`PM-XXXXXX`), and then makes it an issue in the **private** repository `GiUKim/pangmote-inquiries`: what was written in a
code block, the e-mail address and the problem report each as a comment marked for deletion. While GitHub is away an
inquiry waits on the server and goes on by itself, also after a restart. Limits: 5 an hour and 15 a day from one address
(in memory only), 60 an hour and 300 a day in all. [inquiry.service](inquiry.service) gives it an account of its own,
no right to anything else on the server, and at most 96 MB of memory.

Setting it up, by the owner (the server itself: `setup.sh`, which leaves the service closed until it has a token):

1. A private repository `pangmote-inquiries` with the files of [inquiries-repo/](inquiries-repo/): its workflow sends the mail
   about a new inquiry and deletes addresses and reports when they are due.
2. A fine-grained token on GitHub (Settings, Developer settings, Personal access tokens, Fine-grained tokens): only that
   repository, "Issues: Read and write", nothing else, a year at most.
3. In a terminal of one's own, `ssh -t -l root relay.pangmote.com bash /usr/local/lib/pangmote/inquiry-token.sh`, and paste the
   token there. It is not shown, is tried first, and is refused when the repository is public. From PowerShell the clipboard
   can also be handed over as it is: `Get-Clipboard | ssh -l root relay.pangmote.com bash /usr/local/lib/pangmote/inquiry-token.sh`
   (copy something else afterwards).

`GET /inquiry` says how it is: `ok` (takes inquiries), `waiting` and `oldest` (seconds), `failed` (refused by GitHub within
the last day), `tokenDays` (until the token ends; the watch says so 14 days before). When the watch reports it:
`journalctl -u pangmote-inquiry -n 50` on the server; a token that has ended: steps 2 and 3 again. Nothing is lost
meanwhile: people are told that inquiries cannot be taken, and what was taken waits.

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
   port 443 open for that.
5. **The server is lost:** a new one with `setup.sh` (see "Moving it"). Nothing on the old one is needed.
6. **Only the TURN server:** `systemctl status coturn pangmote-turn pangmote-turn-guard.timer`, `cat /run/pangmote-turn-guard/state`
   (`open`, `day`, `month` or `down`). Direct connections do not need it.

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

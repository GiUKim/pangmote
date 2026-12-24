#!/usr/bin/python3
"""Pangmote's way out when two PCs cannot reach each other directly: hands a host the address and a short-lived name and
password of the TURN server (coturn, turnserver.conf) on this same machine. Runs behind Caddy (/turn in the Caddyfile)
as a small program of its own (turn.service). Python's own library only, and little of it: memory is what this server has
least of.

  GET /turn  {"ok": true, "ice": [{"urls": [...], "username": "...", "credential": "..."}], "ttl": seconds}
             {"ok": false, "why": "limit" (too many from this address, or from everybody)
                                | "month" | "day" (the traffic set aside for it is used up: turn-guard.sh)
                                | "down" (the TURN server does not run)}

The name is its own end in Unix seconds and a random word, the password an HMAC of it with the secret both programs know
(coturn's use-auth-secret): nothing is stored here, and nothing says whose it is. An address of the internet is only
counted in memory, for the limits, for a day.

What passes through the TURN server is sealed by the two PCs (DTLS): the server sees their addresses and how much, never
what. And it relays between two of its own clients only (allowed-peer-ip), so a name and password are of no use to
reach anything else on the internet.

Environment (turn.service): TURN_URLS (comma-separated), TURN_TTL, TURN_PORT, TURN_STATE (turn-guard.sh's word), and the
secret in TURN_SECRET_FILE or systemd's CREDENTIALS_DIRECTORY/secret.
"""
import base64
import hashlib
import hmac
import json
import os
import secrets
import socket
import threading
import time

ENV = os.environ
PORT = int(ENV.get('TURN_PORT', '2591'))
URLS = [u.strip() for u in ENV.get('TURN_URLS', 'turn:relay.pangmote.com:80?transport=tcp').split(',') if u.strip()]
TTL = int(ENV.get('TURN_TTL', '1800'))
STATE = ENV.get('TURN_STATE', '/run/pangmote-turn-guard/state')
SECRET_FILE = ENV.get('TURN_SECRET_FILE') or os.path.join(ENV.get('CREDENTIALS_DIRECTORY', '/etc/pangmote-turn'), 'secret')
HOUR = float(ENV.get('TURN_HOUR', '3600'))       # the tests' hour is shorter
PER_HOUR, PER_DAY = 30, 150                      # of one address (IPv6: of one /64); an office has many PCs behind one
ALL_HOUR, ALL_DAY = 600, 4000                    # of everybody
STALE = float(ENV.get('TURN_STALE', '900'))      # the guard's word older than this: it does not run, so nothing is counted
SLOTS = threading.BoundedSemaphore(8)


class Limits:
    """How many came from an address and from everybody, within the last hour and day. In memory only."""

    def __init__(self):
        self.lock, self.by, self.all = threading.Lock(), {}, []

    @staticmethod
    def key(ip):
        if ':' not in ip:
            return ip
        try:
            return socket.inet_pton(socket.AF_INET6, ip)[:8]  # one household or office has a /64 of its own
        except (OSError, ValueError):
            return ip

    def take(self, ip):
        now, k = time.monotonic(), self.key(ip)
        with self.lock:
            self.all = [x for x in self.all if now - x[0] < 24 * HOUR]
            self.by = {}
            for t, who in self.all:
                self.by.setdefault(who, []).append(t)
            mine = self.by.get(k, [])
            if len(mine) >= PER_DAY or sum(now - t < HOUR for t in mine) >= PER_HOUR:
                return False
            if len(self.all) >= ALL_DAY or sum(now - t < HOUR for t, _ in self.all) >= ALL_HOUR:
                return False
            self.all.append((now, k))
            return True


def closed():
    """Why nothing may be handed out now, or ''. The guard writes one word every few minutes."""
    try:
        if time.time() - os.stat(STATE).st_mtime > STALE:
            return 'down'
        with open(STATE, encoding='ascii') as f:
            word = f.read(16).strip()
    except (OSError, ValueError):
        return 'down'
    return '' if word == 'open' else word if word in ('month', 'day') else 'down'


def credential(secret, now=None):
    name = f'{int(now if now is not None else time.time()) + TTL}:{secrets.token_hex(6)}'
    return name, base64.b64encode(hmac.new(secret, name.encode(), hashlib.sha1).digest()).decode()


def answer(limits, secret, ip):
    why = closed()
    if not why and not limits.take(ip):
        why = 'limit'
    if why:
        return {'ok': False, 'why': why}
    name, word = credential(secret)
    return {'ok': True, 'ice': [{'urls': URLS, 'username': name, 'credential': word}], 'ttl': TTL}


def serve_one(conn, limits, secret):
    try:
        conn.settimeout(5)
        data = b''
        while b'\r\n\r\n' not in data:
            more = conn.recv(4096)
            if not more or len(data) > 16384:
                return
            data += more
        lines = data.split(b'\r\n\r\n', 1)[0].decode('latin-1').split('\r\n')
        method, path = (lines[0].split(' ') + ['', ''])[:2]
        heads = {}
        for line in lines[1:]:
            k, _, v = line.partition(':')
            heads[k.strip().lower()] = v.strip()
        code, body = '200 OK', b''
        if path.partition('?')[0] != '/turn':
            code = '404 Not Found'
        elif method == 'GET':
            body = json.dumps(answer(limits, secret, heads.get('x-forwarded-for', ''))).encode()
        elif method != 'OPTIONS':
            code = '405 Method Not Allowed'
        conn.sendall((f'HTTP/1.1 {code}\r\nContent-Type: application/json\r\nContent-Length: {len(body)}\r\n'
                      'Access-Control-Allow-Origin: *\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n').encode() + body)
    except (OSError, ValueError):
        pass
    finally:
        conn.close()
        SLOTS.release()


def main():
    with open(SECRET_FILE, 'rb') as f:
        secret = f.read().strip()
    if len(secret) < 32:
        raise SystemExit('no secret')
    limits = Limits()
    with socket.create_server(('127.0.0.1', PORT), backlog=64) as s:
        print(f'listening on 127.0.0.1:{PORT}', flush=True)
        while True:
            conn, _ = s.accept()
            SLOTS.acquire()
            threading.Thread(target=serve_one, args=(conn, limits, secret), daemon=True).start()


if __name__ == '__main__':
    main()

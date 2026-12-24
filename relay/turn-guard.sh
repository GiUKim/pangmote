#!/bin/sh
# What the TURN server may cost: this server's plan holds 500 GiB of traffic a month (more is $0.01 per GiB). Every two
# minutes (turn-guard.timer) this adds up what the server has sent, the relay's own little included, and closes the TURN
# server for the rest of the day or month once its share is used up. Direct connections and the relay itself go on.
# One word goes to turn.py: open, day, month or down.
set -eu
DEV=${DEV:-$(ip -o route get 1.1.1.1 | sed -n 's/.* dev \([^ ]*\).*/\1/p')}
COUNTER=${COUNTER:-/sys/class/net/$DEV/statistics/tx_bytes}
DIR=${DIR:-/var/lib/pangmote-turn-guard} RUN=${RUN:-/run/pangmote-turn-guard}
MONTH_MB=${MONTH_MB:-409600} DAY_MB=${DAY_MB:-61440}
SYSTEMCTL=${SYSTEMCTL:-systemctl}
mkdir -p "$DIR" "$RUN"; chmod 755 "$RUN"
month=${MONTH:-$(date -u +%Y-%m)} day=${DAY:-$(date -u +%Y-%m-%d)}
now=$(cat "$COUNTER")
m0='' d0='' last=$now mb=0 db=0
[ -f "$DIR/usage" ] && read -r m0 d0 last mb db < "$DIR/usage" || :
# The counter starts at 0 when the server does.
if [ "$now" -ge "$last" ]; then add=$((now - last)); else add=$now; fi
[ "$m0" = "$month" ] && mb=$((mb + add)) || mb=$add
[ "$d0" = "$day" ] && db=$((db + add)) || db=$add
echo "$month $day $now $mb $db" > "$DIR/usage.new"; mv "$DIR/usage.new" "$DIR/usage"
word=open
[ $((db / 1048576)) -ge "$DAY_MB" ] && word=day
[ $((mb / 1048576)) -ge "$MONTH_MB" ] && word=month
if [ "$word" = open ]; then
  # Started again only when it was this script that stopped it.
  if [ -f "$DIR/stopped" ]; then $SYSTEMCTL start coturn && rm -f "$DIR/stopped"; fi
  $SYSTEMCTL -q is-active coturn || word=down
elif [ ! -f "$DIR/stopped" ]; then
  $SYSTEMCTL stop coturn && : > "$DIR/stopped"
  echo "closed ($word): $((mb / 1048576)) MiB this month, $((db / 1048576)) MiB today"
fi
echo "$word" > "$RUN/state.new"; chmod 644 "$RUN/state.new"; mv "$RUN/state.new" "$RUN/state"

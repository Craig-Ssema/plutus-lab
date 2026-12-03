#!/usr/bin/env python3
"""
Generate demo data as SQL: users, 90 days of orders, posts, messages and sign-in
history, including some failed logins, so the detection rules have a normal baseline.
Everything is invented and deterministic (same seed, same data).

Usage: python generate-seed.py --password <demo-password> --out seed.sql
"""

import argparse
import hashlib
import random
import uuid
from datetime import datetime, timedelta, timezone

SEED = 20260923
DAYS = 90
rng = random.Random(SEED)

NOW = datetime(2026, 9, 23, 12, 0, 0, tzinfo=timezone.utc)
START = NOW - timedelta(days=DAYS)

def det_uuid(label):
    """Stable UUID from a label, so reruns produce identical keys and the SQL
    can reference rows without round-tripping to the database."""
    h = hashlib.sha256("plutus-lab:{}:{}".format(SEED, label).encode()).digest()
    return str(uuid.UUID(bytes=h[:16], version=4))

def q(v):
    """Quote for SQL. NULL for None, ISO for datetimes."""
    if v is None:
        return "NULL"
    if isinstance(v, bool):
        return "true" if v else "false"
    if isinstance(v, (int, float)):
        return repr(v)
    if isinstance(v, datetime):
        return "'" + v.isoformat() + "'"
    return "'" + str(v).replace("'", "''") + "'"

def when(day_offset, hour=None):
    """A timestamp day_offset days after START, with a plausible hour.

    Activity is not uniform: people trade and chat in the evening, and less
    at the weekend. Without this the hour-of-day histogram is flat, which no
    real application produces and any behavioural baseline would learn as
    normal.

    Anything that would land in the future is pulled back into the last few
    hours instead of being clamped to NOW exactly - otherwise "today" is a
    pile of rows sharing one timestamp, which is its own tell."""
    d = START + timedelta(days=day_offset)
    if hour is None:
        # Bi-modal: a lunchtime bump and a larger evening one.
        hour = rng.choice([8, 9, 12, 12, 13, 17, 18, 19, 19, 20, 20, 21, 22])
    ts = d.replace(hour=hour, minute=rng.randrange(60), second=rng.randrange(60))
    if ts > NOW:
        ts = NOW - timedelta(minutes=rng.randrange(3, 320), seconds=rng.randrange(60))
    return ts

def active_today(day_offset, weekday_p, weekend_p):
    """Whether this user did anything on this day.

    Scaled by a growth curve: an app three months old has more going on this
    week than in its first. Flat activity across the whole window reads as
    synthetic the moment anyone plots it."""
    d = START + timedelta(days=day_offset)
    p = weekend_p if d.weekday() >= 5 else weekday_p
    growth = 0.55 + 0.90 * (day_offset / float(DAYS))
    return rng.random() < min(p * growth, 0.97)

def vary(template, syms, day=None):
    """Fill a template and roughly half the time add an aside.

    Without this the feed repeats the same sentence verbatim every few rows,
    which is the single most obvious tell that a dataset was generated. The
    asides are deliberately banal; the goal is that no two rows match, not
    that any of them are interesting."""
    # {w} is derived from the day, not random, so "week 2" posts really are from week 2.
    # {r} is a rank move.
    text = template.format(
        sym=rng.choice(syms), sym2=rng.choice(syms),
        n=rng.randrange(2, 45),
        w=(day // 7 + 1) if day is not None else rng.randrange(1, 14),
        r=rng.randrange(1, 6),
        p=round(rng.uniform(0.3, 14.0), 1),
        d=rng.randrange(2, 30),
    )
    if rng.random() < 0.45:
        text += rng.choice([
            " Not advice obviously.", " Might regret this.", " We'll see.",
            " Open to being wrong.", " Small size though.", " Long overdue.",
            " Happy to be talked out of it.", " Famous last words.",
            " Third time trying this.", " Screenshot for accountability.",
        ])
    return text

# Cast. The five named personas each exist to make
# one specific attack testable, which is why they are not interchangeable.
PERSONAS = [
    # handle     display name        role / what it enables
    ("alice",    "Alice Nakamura",   "ordinary trader - the victim"),
    ("bob",      "Bob Achterberg",   "second trader - cross-user access tests"),
    ("mallory",  "Mallory Vance",    "authenticated insider - the interesting one"),
    ("admin",    "Dana Okonjo",      "elevated - vertical escalation"),
    ("dormant",  "Farid Halim",      "inactive for months - takeover nobody watches"),
]

# Background accounts.
BACKGROUND = [
    "Ines Okafor", "Teo Lindqvist", "Ravi Balakrishnan", "Noor Al-Sayed",
    "Kai Tremblay", "Marisol Vega", "Yuki Tanabe", "Dmitri Sorokin",
    "Amara Boateng", "Piotr Zielinski", "Leilani Kahale", "Samir Haddad",
    "Greta Ohlsson", "Nia Mwangi", "Caleb Whitfield",
]

# Eight assets.
ASSETS = [
    ("BTC",  "Bitcoin",   61000.0, 0.028, "crypto"),
    ("ETH",  "Ethereum",   3400.0, 0.033, "crypto"),
    ("SOL",  "Solana",      148.0, 0.052, "crypto"),
    ("ADA",  "Cardano",       0.62, 0.045, "crypto"),
    ("DOGE", "Dogecoin",      0.14, 0.061, "crypto"),
    ("LINK", "Chainlink",    17.20, 0.041, "crypto"),
    ("AVAX", "Avalanche",    29.50, 0.047, "crypto"),
    ("DOT",  "Polkadot",      6.80, 0.043, "crypto"),
]

CHANNELS = ["general", "trading", "analysis", "random"]

# Chat lines. Deliberately mundane - the point is volume and rhythm, not wit.
CHATTER = [
    "anyone else watching {sym} today", "{sym} looking heavy on the 4h",
    "took profit on {sym}, not getting greedy", "back to flat, sitting this one out",
    "the {sym} chart is doing that thing again", "morning all",
    "good call on {sym} last week", "still down on {sym} but holding",
    "does the leaderboard update live or on a timer",
    "paper trading is humbling honestly", "up 2% on the week, taking it",
    "who else is in the competition", "{sym} volume dried up completely",
    "adding to {sym} on this dip", "closed everything before the weekend",
    "my drawdown is embarrassing", "first green week in a while",
    "anyone got a view on {sym}", "sitting in cash until this settles",
    "the screener is genuinely useful", "nice, that's a new high for me",
    "is the price feed lagging for anyone else", "{sym} or {sym2}, go",
    "down {p}% on the day and strangely calm about it",
    "rotated out of {sym} into {sym2} this morning",
    "back after {d} days away, what did I miss",
    "the {sym}/{sym2} spread has been weird all week",
    "stop loss did its job for once", "fees are eating me alive",
    "anyone running the competition numbers", "week {w} and still learning",
    "{sym} at these levels feels like a trap", "holding through the weekend",
    "my watchlist is {n} coins long and that is too many",
    "sold too early again", "that was a {p} percent candle out of nowhere",
    "reading the order book more than the chart lately",
    "leaderboard moved overnight", "congrats whoever is top right now",
    "going to sit on my hands for a bit", "chart replay would be nice here",
    "{sym} bounced exactly where I said it wouldn't",
    "is it just me or is DOGE always the outlier",
    "logged {n} trades this month, too many", "quiet in here today",
]

POST_LINES = [
    "Closed my {sym} position after {n} days. Lesson: size smaller, hold longer.",
    "Week {w} review: up {p}%. Two good trades, one I should not have taken.",
    "Backtested a simple {sym} strategy. Looks great until you add fees.",
    "Finally beat my own benchmark. Only took {n} attempts.",
    "Why I stopped averaging down on {sym}, a short thread of one post.",
    "Max drawdown {p}% this month. Working on that rather than the returns.",
    "Practice mode is where I break things. Competition mode is where I behave.",
    "{sym} taught me more about patience than any book.",
    "Rotated the whole book out of {sym} into {sym2}. Ask me in {n} days if that was smart.",
    "Down {p}% and doing nothing about it. That is the whole post.",
    "Ran the numbers on my last {n} trades. My win rate is fine; my sizing is not.",
    "Competition update: rank moved {r} places overnight and I changed nothing.",
    "Unpopular view: {sym} is boring and boring is the point.",
    "Took a {p}% loss on {sym} on purpose to stop watching it. Worth it.",
    "Three months of paper trading, week {w}: I have stopped checking hourly.",
    "The drawdown column next to the leaderboard rank changed how I trade.",
    "Wrote down why I entered {sym} before entering. Novel concept apparently.",
    "{n} days holding {sym} and the only thing that changed was my patience.",
    "Benchmarked myself against just holding BTC. Humbling. Keeping the chart up.",
    "Cut my watchlist down to six names. Immediately traded better.",
]

# Behavioural profiles.
PROFILE = {
    # handle:  (weekday_p, weekend_p, trades/active day, size mult, chat/day, last_active_day)
    "alice":   (0.80, 0.35, 3, 1.0,  1.4,  DAYS),
    "bob":     (0.30, 0.20, 1, 3.2,  0.4,  DAYS),
    # Mallory is deliberately ORDINARY.
    "mallory": (0.55, 0.25, 2, 1.1,  0.9,  DAYS),
    "admin":   (0.15, 0.05, 1, 0.8,  2.1,  DAYS),
    # Stops dead a third of the way in.
    "dormant": (0.70, 0.40, 2, 1.0,  1.1,  DAYS // 3),
}

out = []
def w(line=""):
    out.append(line)

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--password", required=True,
                    help="lab password for every seeded account (from lab-secrets.local.ps1)")
    # --out exists because "python generate-seed.py > seed.sql" in PowerShell writes UTF-16 with a
    # BOM, which psql rejects. Writing the file from Python avoids the shell entirely.
    ap.add_argument("--out", default=None,
                    help="write SQL here as UTF-8 (do NOT use shell redirection)")
    args = ap.parse_args()

    from argon2 import PasswordHasher
    # Argon2id at the library defaults.
    ph = PasswordHasher()
    pw_hash = ph.hash(args.password)

    # dormant gets a DIFFERENT, deliberately weak password.
    DORMANT_PASSWORD = "Summer2025!"
    dormant_hash = ph.hash(DORMANT_PASSWORD)

    w("-- GENERATED FILE - do not edit. Regenerate with generate-seed.py.")
    w("-- Every name, email, balance and message below is INVENTED.")
    w("-- Mail domain is .invalid (RFC 2606): it cannot resolve, by design.")
    w("-- Deterministic: SEED={}, DAYS={}.".format(SEED, DAYS))
    w("BEGIN;")
    w()

    # ---- users and profiles ------------------------------------------------
    users = []          # (handle, uid, display, is_admin)
    for handle, display, _role in PERSONAS:
        users.append((handle, det_uuid("user:" + handle), display, handle == "admin"))
    for name in BACKGROUND:
        handle = name.split()[0].lower() + name.split()[1][0].lower()
        users.append((handle, det_uuid("user:" + handle), name, False))

    w("-- {} accounts: {} named personas + {} background".format(
        len(users), len(PERSONAS), len(BACKGROUND)))
    for handle, uid, display, is_admin in users:
        created = when(rng.randrange(0, 12), 10)
        h = dormant_hash if handle == "dormant" else pw_hash
        w("INSERT INTO users (id,email,password_hash,email_verified_at,created_at,is_admin) VALUES "
          "({},{},{},{},{},{});".format(
              q(uid), q(handle + "@plutus.invalid"), q(h),
              q(created), q(created), q(is_admin)))
    w()
    for handle, uid, display, _ in users:
        bio = rng.choice([
            "Paper trading since 2025. Mostly majors.",
            "Learning in public. Expect mistakes.",
            "Risk first, returns second.",
            "Here for the competitions.",
            None, None,
        ])
        w("INSERT INTO profiles (id,username,full_name,bio,created_at) VALUES "
          "({},{},{},{},{});".format(q(uid), q(handle), q(display), q(bio),
                                     q(when(rng.randrange(0, 12), 10))))
    w()

    # ---- assets and a price walk -------------------------------------------
    # Geometric random walk with a slight upward drift.
    real = {}
    try:
        import json as _json
        import os as _os
        _p = _os.path.join(_os.path.dirname(_os.path.abspath(__file__)), "prices.json")
        with open(_p, "r", encoding="utf-8") as _fh:
            real = _json.load(_fh).get("series", {})
    except (IOError, OSError, ValueError):
        real = {}

    asset_ids, price_series = {}, {}
    for sym, name, start_price, vol, kind in ASSETS:
        aid = det_uuid("asset:" + sym)
        asset_ids[sym] = aid
        series = []
        if sym in real and len(real[sym]) >= DAYS:
            closes = [px for _d, px in real[sym]][-(DAYS + 1):]
            for i in range(DAYS):
                a, b = closes[i], closes[i + 1]
                for k in range(4):
                    t = k / 4.0
                    px = a + (b - a) * t
                    px *= (1.0 + rng.gauss(0.0, 0.0015))   # intraday texture
                    series.append((START + timedelta(hours=6 * (i * 4 + k)),
                                   round(px, 8)))
        else:
            price = start_price
            for step in range(DAYS * 4):
                price *= (1.0 + rng.gauss(0.0004, vol / 4))
                price = max(price, start_price * 0.25)     # no death spirals
                series.append((START + timedelta(hours=6 * step), round(price, 8)))
        price_series[sym] = series
        last, prev = series[-1][1], series[-5][1]
        w("INSERT INTO assets (id,symbol,name,price,change_24h_percent,market_cap_usd,type,created_at) "
          "VALUES ({},{},{},{},{},{},{},{});".format(
              q(aid), q(sym), q(name), q(last),
              q(round((last - prev) / prev * 100, 4)),
              q(round(last * rng.uniform(1.0e7, 2.0e8), 2)), q(kind), q(START)))
    w()
    w("-- {} price points ({} assets x {} samples, 6h apart)".format(
        len(ASSETS) * DAYS * 4, len(ASSETS), DAYS * 4))
    for sym, series in price_series.items():
        for ts, px in series:
            w("INSERT INTO asset_price_history (asset_id,price,created_at) VALUES ({},{},{});".format(
                q(asset_ids[sym]), q(px), q(ts)))
    w()

    def price_at(sym, ts):
        """The walk's value nearest ts - orders must fill at a price that
        matches the chart, or the two tell different stories."""
        series = price_series[sym]
        idx = min(int((ts - START).total_seconds() // (6 * 3600)), len(series) - 1)
        return series[max(idx, 0)][1]

    # ---- orders and trades --------------------------------------------------
    handles = [u[0] for u in users]
    uid_of = {u[0]: u[1] for u in users}
    order_rows, trade_rows = [], []
    n_clipped = n_flipped = 0
    for handle in handles:
        raw = []                     # this trader's orders, made valid in time order below
        wd, we, per_day, size_mult, _chat, last_day = PROFILE.get(
            handle, (rng.uniform(0.10, 0.45), rng.uniform(0.05, 0.30),
                     rng.randrange(1, 3), rng.uniform(0.4, 2.0),
                     rng.uniform(0.1, 0.8), DAYS))
        # Each trader has favourites rather than picking uniformly. Uniform
        # choice makes every account look identical to a clustering detector.
        favourites = rng.sample([a[0] for a in ASSETS], rng.randrange(2, 5))
        for day in range(0, min(last_day + 1, DAYS + 1)):
            if not active_today(day, wd, we):
                continue
            for _ in range(rng.randrange(1, per_day + 1)):
                sym = rng.choice(favourites)
                ts = when(day)
                px = price_at(sym, ts)
                notional = rng.uniform(80, 900) * size_mult
                amount = round(notional / px, 8)
                side = "buy" if rng.random() < 0.52 else "sell"
                oid = det_uuid("order:{}:{}:{}".format(handle, day, len(order_rows) + len(raw)))
                # the fill draw stays here so the random stream - and so every
                # other seeded row - is exactly what it was before this fix
                fill_delay = rng.randrange(1, 40) if rng.random() < 0.85 else None   # most orders fill
                raw.append([oid, sym, side, px, amount, ts, fill_delay])
        # Fixed a sell may not exceed what the trader holds at that moment - the server engine refuses it,
        # and the seed used to leave every trader with impossible negative positions.
        held = {}
        for r in sorted(raw, key=lambda r: r[5]):
            oid, sym, side, px, amount, ts, fill_delay = r
            h = held.get(sym, 0.0)
            if side == "sell" and amount > h:
                if h * px >= 1.0:                    # at least a dollar left to sell
                    amount = round(h, 8)
                    n_clipped += 1
                else:
                    side = "buy"
                    n_flipped += 1
            held[sym] = h + (amount if side == "buy" else -amount)
            order_rows.append((oid, asset_ids[sym], uid_of[handle], side, round(px, 8), amount, ts))
            if fill_delay is not None:
                trade_rows.append((det_uuid("trade:" + oid), asset_ids[sym], round(px, 8), amount, oid,
                                   ts + timedelta(seconds=fill_delay)))
    w("-- {} orders, {} fills ({} sells cut to the holding, {} sells with nothing held made buys)"
      .format(len(order_rows), len(trade_rows), n_clipped, n_flipped))
    for r in order_rows:
        w("INSERT INTO orders (id,asset_id,user_id,type,price,amount,created_at) "
          "VALUES ({},{},{},{},{},{},{});".format(*[q(x) for x in r]))
    for r in trade_rows:
        w("INSERT INTO trades (id,asset_id,price,amount,taker_order_id,created_at) "
          "VALUES ({},{},{},{},{},{});".format(*[q(x) for x in r]))
    w()

    # ---- the social side ----------------------------------------------------
    syms = [a[0] for a in ASSETS]
    n_posts = n_msgs = n_dms = 0

    for handle in handles:
        wd, we, _pd, _sm, chat_rate, last_day = PROFILE.get(
            handle, (0.3, 0.2, 1, 1.0, rng.uniform(0.1, 0.7), DAYS))
        # last_day + 1 so TODAY is included. A feed whose newest item is from
        # last week reads as abandoned, whatever the row count says.
        for day in range(0, min(last_day + 1, DAYS + 1)):
            # community chat
            for _ in range(int(chat_rate) + (1 if rng.random() < chat_rate % 1 else 0)):
                if not active_today(day, wd, we):
                    continue
                msg = vary(rng.choice(CHATTER), syms, day)
                w("INSERT INTO community_messages (user_id,channel,message,created_at) "
                  "VALUES ({},{},{},{});".format(
                      q(uid_of[handle]), q(rng.choice(CHANNELS)), q(msg), q(when(day))))
                n_msgs += 1
            # Feed posts, rarer than chat but not rare enough to look dead. 0.07 gave 39 posts over 90 days
            # across 20 users - one every 2.3 days - which is an empty feed by any standard.
            if rng.random() < 0.28 and active_today(day, wd, we):
                body = vary(rng.choice(POST_LINES), syms, day)
                pid = det_uuid("post:{}:{}".format(handle, day))
                w("INSERT INTO posts (id,user_id,content,created_at) VALUES "
                  "({},{},{},{});".format(q(pid), q(uid_of[handle]), q(body), q(when(day))))
                n_posts += 1
                # a few likes, from whoever was around
                for liker in rng.sample(handles, rng.randrange(0, 6)):
                    if liker == handle:
                        continue
                    w("INSERT INTO post_likes (post_id,user_id,created_at) VALUES "
                      "({},{},{}) ON CONFLICT DO NOTHING;".format(
                          q(pid), q(uid_of[liker]), q(when(min(day + 1, DAYS - 1)))))

    # follows - a lopsided graph, because real ones are. A uniform graph
    # makes every account equally central and sock-puppet clustering trivial.
    w()
    for handle in handles:
        for target in rng.sample(handles, rng.randrange(1, 9)):
            if target == handle:
                continue
            w("INSERT INTO follows (follower_id,following_id,created_at) VALUES "
              "({},{},{}) ON CONFLICT DO NOTHING;".format(
                  q(uid_of[handle]), q(uid_of[target]), q(when(rng.randrange(0, DAYS)))))

    # direct messages, in bursts - conversations, not isolated lines
    w()
    for _ in range(160):
        a, b = rng.sample(handles, 2)
        day = rng.randrange(0, DAYS + 1)
        base = when(day)
        for turn in range(rng.randrange(2, 7)):
            sender, receiver = (a, b) if turn % 2 == 0 else (b, a)
            w("INSERT INTO direct_messages (sender_id,receiver_id,message,read,created_at) "
              "VALUES ({},{},{},{},{});".format(
                  q(uid_of[sender]), q(uid_of[receiver]),
                  q(vary(rng.choice(CHATTER), syms)),
                  q(rng.random() < 0.8),
                  q(base + timedelta(minutes=turn * rng.randrange(1, 9)))))
            n_dms += 1

    # groups
    w()
    for gname, gdesc, private in [
        ("Majors Only", "BTC and ETH discussion, no altcoin threads", False),
        ("Drawdown Club", "For people learning risk the hard way", False),
        ("Comp Season", "Competition strategy and post-mortems", True),
    ]:
        gid = det_uuid("group:" + gname)
        owner = rng.choice(handles)
        created = when(rng.randrange(0, 20))
        w("INSERT INTO groups (id,name,description,is_private,created_by,created_at) "
          "VALUES ({},{},{},{},{},{});".format(
              q(gid), q(gname), q(gdesc), q(private), q(uid_of[owner]), q(created)))
        members = set(rng.sample(handles, rng.randrange(4, 11))) | {owner}
        for m in sorted(members):    # sorted: set order changes per Python run (hash seed)
            w("INSERT INTO group_members (group_id,user_id,role,joined_at) VALUES "
              "({},{},{},{}) ON CONFLICT DO NOTHING;".format(
                  q(gid), q(uid_of[m]), q("admin" if m == owner else "member"),
                  q(created + timedelta(days=rng.randrange(0, 10)))))
        for _ in range(rng.randrange(15, 45)):
            speaker = rng.choice(sorted(members))
            w("INSERT INTO group_messages (group_id,user_id,message,created_at) VALUES "
              "({},{},{},{});".format(
                  q(gid), q(uid_of[speaker]),
                  q(vary(rng.choice(CHATTER), syms)),
                  q(when(rng.randrange(20, DAYS + 1)))))
    w()

    # ---- login history, successes AND failures ------------------------------
    # The failures are the reason this table is seeded at all.
    w("-- login history: the failures are the point, not padding")
    n_logins = 0
    home_ip = {}
    for handle in handles:
        # A stable home address per user, so a login from elsewhere is
        # visible later without having to invent the baseline at that moment.
        home_ip[handle] = "10.20.10.{}".format(rng.randrange(20, 250))
        wd, we, _pd, _sm, _c, last_day = PROFILE.get(handle, (0.3, 0.2, 1, 1.0, 0.3, DAYS))
        for day in range(0, min(last_day + 1, DAYS + 1)):
            if not active_today(day, wd, we):
                continue
            ts = when(day)
            # roughly one failed attempt in twelve: fat fingers, not attacks
            if rng.random() < 0.08:
                w("INSERT INTO login_history (user_id,email_tried,succeeded,failure,ip,created_at) "
                  "VALUES ({},{},false,{},{},{});".format(
                      q(uid_of[handle]), q(handle + "@plutus.invalid"),
                      q("bad_password"), q(home_ip[handle]), q(ts)))
                n_logins += 1
                ts += timedelta(seconds=rng.randrange(5, 60))
            w("INSERT INTO login_history (user_id,email_tried,succeeded,ip,created_at) "
              "VALUES ({},{},true,{},{});".format(
                  q(uid_of[handle]), q(handle + "@plutus.invalid"),
                  q(home_ip[handle]), q(ts)))
            n_logins += 1
    # A handful of attempts at addresses that were never registered - normal
    # internet background noise, and the control group for "no_such_user".
    for _ in range(25):
        w("INSERT INTO login_history (email_tried,succeeded,failure,ip,created_at) "
          "VALUES ({},false,{},{},{});".format(
              q(rng.choice(["admin@plutus.invalid", "test@plutus.invalid",
                            "root@plutus.invalid", "info@plutus.invalid"]),),
              q("no_such_user"),
              q("10.20.10.{}".format(rng.randrange(20, 250))),
              q(when(rng.randrange(0, DAYS + 1)))))
        n_logins += 1
    w()

    # who is "online" right now
    for handle in rng.sample(handles, 6):
        w("INSERT INTO online_users (user_id,last_seen) VALUES ({},{}) "
          "ON CONFLICT (user_id) DO UPDATE SET last_seen=EXCLUDED.last_seen;".format(
              q(uid_of[handle]), q(NOW - timedelta(minutes=rng.randrange(0, 25)))))
    w()

    # watchlists
    for handle in handles:
        for sym in rng.sample(syms, rng.randrange(1, 5)):
            w("INSERT INTO watchlist (user_id,asset_id,created_at) VALUES ({},{},{}) "
              "ON CONFLICT DO NOTHING;".format(
                  q(uid_of[handle]), q(asset_ids[sym]), q(when(rng.randrange(0, DAYS)))))
    w()

    # ---- a competition that has already been run ----------------------------
    # RUNNING rather than CLOSED, so has a live contest to attack and has an entry to suspend.
    comp_id = det_uuid("competition:autumn")
    c_start = START + timedelta(days=30)
    c_end = NOW + timedelta(days=14)
    w("INSERT INTO competitions (id,name,description,starts_at,ends_at,starting_balance,"
      "allowed_symbols,max_participants,status,created_by,created_at) VALUES "
      "({},{},{},{},{},{},{},{},{},{},{});".format(
          q(comp_id), q("Autumn Paper Cup"),
          q("Eight majors, no leverage. Ranked on return, with drawdown shown next to it."),
          q(c_start), q(c_end), q(100000.0),
          "ARRAY[" + ",".join(q(s) for s in syms) + "]::text[]",
          q(40), q("RUNNING"), q(uid_of["admin"]), q(c_start - timedelta(days=3))))
    w()

    entrants = rng.sample(handles, 12)
    if "mallory" not in entrants:
        entrants[-1] = "mallory"      # she has to be in the contest to cheat in it
    if "alice" not in entrants:
        entrants[-2] = "alice"
    entry_of = {}
    for handle in entrants:
        eid = det_uuid("entry:" + handle)
        entry_of[handle] = eid
        joined = c_start + timedelta(days=rng.randrange(0, 4), hours=rng.randrange(0, 23))
        w("INSERT INTO competition_entries (id,competition_id,user_id,joined_at) VALUES "
          "({},{},{},{});".format(q(eid), q(comp_id), q(uid_of[handle]), q(joined)))
        # Cash and holdings are SERVER state. Nothing the browser said.
        spent = rng.uniform(20000, 85000)
        w("INSERT INTO competition_wallets (entry_id,cash,updated_at) VALUES "
          "({},{},{});".format(q(eid), q(round(100000.0 - spent, 2)), q(NOW)))
        for sym in rng.sample(syms, rng.randrange(1, 4)):
            px = price_at(sym, c_start + timedelta(days=10))
            w("INSERT INTO competition_holdings (entry_id,symbol,quantity,avg_cost) VALUES "
              "({},{},{},{});".format(
                  q(eid), q(sym), q(round(spent / len(syms) / px, 8)), q(round(px, 8))))
    w()

    # competition orders, including the rejections - "rejections are data"
    n_corders = n_rejected = 0
    for handle in entrants:
        for _ in range(rng.randrange(6, 40)):
            day = rng.randrange(30, DAYS)
            ts = when(day)
            sym = rng.choice(syms)
            px = price_at(sym, ts)
            qty = round(rng.uniform(0.01, 2.5), 8)
            if rng.random() < 0.09:
                reason = rng.choice(["insufficient cash", "quote older than 10s",
                                     "insufficient holdings", "symbol not in competition"])
                w("INSERT INTO competition_orders (entry_id,symbol,side,quantity,status,"
                  "reject_reason,submitted_at,submitted_ip) VALUES ({},{},{},{},{},{},{},{});".format(
                      q(entry_of[handle]), q(sym), q(rng.choice(["BUY", "SELL"])), q(qty),
                      q("REJECTED"), q(reason), q(ts), q(home_ip[handle])))
                n_rejected += 1
            else:
                w("INSERT INTO competition_orders (entry_id,symbol,side,quantity,status,"
                  "submitted_at,filled_at,fill_price,price_source,price_asof,submitted_ip) VALUES "
                  "({},{},{},{},{},{},{},{},{},{},{});".format(
                      q(entry_of[handle]), q(sym), q(rng.choice(["BUY", "SELL"])), q(qty),
                      q("FILLED"), q(ts), q(ts + timedelta(seconds=rng.randrange(1, 4))),
                      q(round(px, 8)), q("lab-price-walk"),
                      q(ts - timedelta(seconds=rng.randrange(0, 6))), q(home_ip[handle])))
            n_corders += 1
    w()

    # leaderboard snapshots - hourly for the last 3 days, so the board has
    # visible history rather than a single row that appeared from nowhere.
    w("-- leaderboard history: hourly snapshots over the last 72h")
    values = {h: 100000.0 * rng.uniform(0.88, 1.22) for h in entrants}
    peak = dict(values)
    n_snaps = 0
    for hours_ago in range(72, -1, -1):
        taken = NOW - timedelta(hours=hours_ago)
        for h in entrants:
            values[h] *= (1.0 + rng.gauss(0.0002, 0.006))
            peak[h] = max(peak[h], values[h])
        ranked = sorted(entrants, key=lambda h: -values[h])
        for rank, h in enumerate(ranked, start=1):
            dd = (peak[h] - values[h]) / peak[h] * 100.0
            w("INSERT INTO leaderboard_snapshots (competition_id,taken_at,entry_id,rank,"
              "portfolio_value,return_pct,max_drawdown,trade_count) VALUES "
              "({},{},{},{},{},{},{},{});".format(
                  q(comp_id), q(taken), q(entry_of[h]), q(rank),
                  q(round(values[h], 2)),
                  q(round((values[h] - 100000.0) / 1000.0, 4)),
                  q(round(dd, 4)), q(rng.randrange(4, 60))))
            n_snaps += 1
    w()

    # ---- benign audit events ------------------------------------------------
    # A baseline for the audit stream too. If the only rows in this table are
    # the attack, "the SIEM found the attack" proves nothing.
    for _ in range(120):
        day = rng.randrange(0, DAYS + 1)
        h = rng.choice(handles)
        kind, sev = rng.choice([
            ("auth.login_failed", "low"), ("auth.session_revoked", "info"),
            ("order.rejected", "low"), ("apikey.rate_limited", "low"),
        ])
        w("INSERT INTO app_audit_events (occurred_at,kind,severity,actor_user_id,actor_ip,detail) "
          "VALUES ({},{},{},{},{},{});".format(
              q(when(day)), q(kind), q(sev), q(uid_of[h]), q(home_ip[h]),
              q('{"source":"seed","note":"routine background activity"}')))

    w()
    w("COMMIT;")
    w()
    w("-- summary: {} users, {} orders, {} fills, {} posts, {} chat, {} DMs,"
      .format(len(users), len(order_rows), len(trade_rows), n_posts, n_msgs, n_dms))
    w("--          {} logins ({} price points), competition with {} entries,"
      .format(n_logins, len(ASSETS) * DAYS * 4, len(entrants)))
    w("--          {} competition orders of which {} rejected, {} snapshots."
      .format(n_corders, n_rejected, n_snaps))

    text = "\n".join(out) + "\n"
    if args.out:
        with open(args.out, "w", encoding="utf-8", newline="\n") as fh:
            fh.write(text)
        import sys
        print("wrote {} ({:,} bytes, {:,} lines)".format(
            args.out, len(text.encode("utf-8")), len(out)), file=sys.stderr)
    else:
        print(text)

if __name__ == "__main__":
    main()

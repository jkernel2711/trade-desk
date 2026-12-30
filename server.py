"""Trade local server.

Serves the app from ./public and proxies public NSE data from Yahoo Finance.
Routes (identical to functions/api/[[path]].js used on Cloudflare Pages):
  /api/health
  /api/quotes?symbols=RELIANCE,TCS,^NSEI
  /api/chart?symbol=RELIANCE&tf=5m        (tf: 1m 5m 15m 1h D W, or replay)
  /api/search?q=tata
"""
import json
import os
import re
import sys
import time
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler

PORT = int(os.environ.get("PORT", "5213"))
HERE = os.path.dirname(os.path.abspath(__file__))
PUBLIC = HERE

SYMBOL_RE = re.compile(r"^[A-Z0-9^&.\-]{1,24}$")
# timeframe -> (yahoo interval, yahoo range, cache seconds)
TF = {
    "1m": ("1m", "1d", 10),
    "5m": ("5m", "5d", 20),
    "15m": ("15m", "1mo", 60),
    "1h": ("60m", "3mo", 120),
    "D": ("1d", "2y", 300),
    "W": ("1wk", "10y", 900),
    "replay": ("1m", "5d", 300),
}
CACHE = {}
POOL = ThreadPoolExecutor(max_workers=10)
HOSTS = ("https://query1.finance.yahoo.com", "https://query2.finance.yahoo.com")


def yahoo_symbol(raw):
    symbol = (raw or "").strip().upper()
    if not SYMBOL_RE.match(symbol):
        raise ValueError("bad symbol")
    if symbol.startswith("^") or symbol.endswith(".NS") or symbol.endswith(".BO"):
        return symbol
    return symbol + ".NS"


def get_json(path, ttl):
    now = time.time()
    hit = CACHE.get(path)
    if hit and now - hit[0] < ttl:
        return hit[1]
    last_err = None
    for host in HOSTS:
        try:
            req = urllib.request.Request(host + path, headers={"User-Agent": "Mozilla/5.0", "Accept": "application/json"})
            with urllib.request.urlopen(req, timeout=6) as res:
                payload = json.loads(res.read().decode("utf-8"))
            CACHE[path] = (now, payload)
            if len(CACHE) > 600:
                for key in sorted(CACHE, key=lambda k: CACHE[k][0])[:200]:
                    CACHE.pop(key, None)
            return payload
        except Exception as exc:  # try the next host
            last_err = exc
    if hit:  # Yahoo hiccup: serve the last good copy instead of failing
        return hit[1]
    raise ValueError("price feed unavailable: %s" % last_err)


def fetch_chart(symbol, interval, span, ttl):
    path = "/v8/finance/chart/%s?interval=%s&range=%s" % (urllib.parse.quote(yahoo_symbol(symbol)), interval, span)
    payload = get_json(path, ttl)
    chart = payload.get("chart") or {}
    result = chart.get("result") or []
    if not result:
        raise ValueError(((chart.get("error") or {}).get("description")) or "no data")
    return result[0]


def bars_of(result):
    stamps = result.get("timestamp") or []
    q = ((result.get("indicators") or {}).get("quote") or [{}])[0] or {}

    def at(key, i):
        arr = q.get(key) or []
        return arr[i] if i < len(arr) else None

    out = []
    for i, t in enumerate(stamps):
        o, h, l, c = at("open", i), at("high", i), at("low", i), at("close", i)
        if None in (o, h, l, c):
            continue
        out.append({"t": t, "o": round(o, 2), "h": round(h, 2), "l": round(l, 2), "c": round(c, 2), "v": at("volume", i) or 0})
    return out


def pack_quote(raw, result):
    meta = result.get("meta") or {}
    bars = bars_of(result)
    day = bars[-1] if bars else {}
    price = meta.get("regularMarketPrice")
    if meta.get("fulldayChange") is not None and price is not None:
        prev = price - meta["fulldayChange"]
    else:
        prev = meta.get("previousClose") or meta.get("chartPreviousClose") or price
    period = ((meta.get("currentTradingPeriod") or {}).get("regular")) or {}
    return {
        "symbol": raw,
        "name": meta.get("longName") or meta.get("shortName") or raw,
        "price": price,
        "prev": round(prev, 2) if prev else prev,
        "open": day.get("o"),
        "high": meta.get("regularMarketDayHigh") or day.get("h"),
        "low": meta.get("regularMarketDayLow") or day.get("l"),
        "volume": meta.get("regularMarketVolume") or day.get("v") or 0,
        "time": meta.get("regularMarketTime"),
        "high52": meta.get("fiftyTwoWeekHigh"),
        "low52": meta.get("fiftyTwoWeekLow"),
        "sessionStart": period.get("start"),
        "sessionEnd": period.get("end"),
        "exchange": meta.get("fullExchangeName") or "NSE",
    }


def one_quote(raw):
    try:
        return pack_quote(raw, fetch_chart(raw, "1d", "1d", 4))
    except Exception as exc:
        return {"symbol": raw, "error": str(exc)}


def search(q):
    path = "/v1/finance/search?q=%s&quotesCount=12&newsCount=0&listsCount=0" % urllib.parse.quote(q)
    payload = get_json(path, 3600)
    out = []
    for item in payload.get("quotes") or []:
        sym = item.get("symbol") or ""
        if item.get("quoteType") not in ("EQUITY", "INDEX", "ETF"):
            continue
        if sym.endswith(".NS"):
            sym = sym[:-3]
        elif not sym.startswith("^"):
            continue
        out.append({
            "symbol": sym,
            "name": item.get("longname") or item.get("shortname") or sym,
            "sector": item.get("sectorDisp") or item.get("sector") or "",
            "type": item.get("quoteType"),
        })
    return out


class Server(ThreadingHTTPServer):
    # Windows lets a second process grab the same port with SO_REUSEADDR;
    # ask for exclusive use so a duplicate launch fails cleanly instead.
    allow_reuse_address = False

    def server_bind(self):
        import socket
        if hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
            self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        super().server_bind()


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=PUBLIC, **kwargs)

    def log_message(self, fmt, *args):
        if "/api/" not in str(args[0] if args else ""):
            return
        sys.stderr.write("%s\n" % (fmt % args))

    def end_headers(self):
        self.send_header("Cache-Control", "no-cache")
        # Let pages served elsewhere (VS Code Live Server on :5500) use the API.
        self.send_header("Access-Control-Allow-Origin", "*")
        super().end_headers()

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        qs = urllib.parse.parse_qs(parsed.query)
        arg = lambda k, d="": (qs.get(k) or [d])[0]
        route = parsed.path.rstrip("/")
        try:
            if route == "/api/health":
                return self.send_json(200, {"ok": True, "server": "python"})
            if route == "/api/quotes":
                symbols = [s.strip().upper() for s in arg("symbols").split(",") if s.strip()][:60]
                if not symbols:
                    return self.send_json(400, {"error": "symbols required"})
                return self.send_json(200, {"quotes": list(POOL.map(one_quote, symbols)), "now": int(time.time())})
            if route == "/api/chart":
                tf = arg("tf", "D")
                if tf not in TF:
                    return self.send_json(400, {"error": "bad tf"})
                interval, span, ttl = TF[tf]
                result = fetch_chart(arg("symbol"), interval, span, ttl)
                return self.send_json(200, {"symbol": arg("symbol").upper(), "tf": tf, "bars": bars_of(result), "quote": pack_quote(arg("symbol").upper(), result)})
            if route == "/api/search":
                q = arg("q").strip()[:40]
                return self.send_json(200, {"results": search(q) if q else []})
            if route.startswith("/api/"):
                return self.send_json(404, {"error": "not found"})
        except Exception as exc:
            return self.send_json(502, {"error": str(exc)})
        super().do_GET()

    def send_json(self, code, payload):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


if __name__ == "__main__":
    try:
        server = Server(("127.0.0.1", PORT), Handler)
    except OSError:
        print("Trade is already running at http://127.0.0.1:%s/" % PORT)
        sys.exit(0)
    print("Trade running at http://127.0.0.1:%s/" % PORT)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass

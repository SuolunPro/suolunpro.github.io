#!/usr/bin/env python3
"""Collect research-only Okooo history for an engine4 sales snapshot."""
import argparse
from collections import Counter
from datetime import datetime, timezone
import hashlib
from html import unescape
import json
import os
from pathlib import Path
import re
import sys
import tempfile
import time
from urllib.error import HTTPError, URLError
from urllib.request import build_opener, HTTPRedirectHandler, Request
from urllib.robotparser import RobotFileParser

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from engine4.market_bridge import attach, norm
from engine4.okooo_betfair import Reader

BASE = "https://www.okooo.com"
AGENT = "90ScaleResearch/1.0"
MAX_BYTES = 3_000_000


def now():
    return datetime.now(timezone.utc).isoformat()


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def write_json(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent,
                                     delete=False) as stream:
        temporary = Path(stream.name)
        try:
            json.dump(data, stream, ensure_ascii=False, indent=2, allow_nan=False)
            stream.write("\n")
        except BaseException:
            temporary.unlink(missing_ok=True)
            raise
    try:
        os.replace(temporary, path)
    finally:
        temporary.unlink(missing_ok=True)


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class HistorySource:
    def __init__(self, ttl):
        self.ttl = ttl
        self.opener = build_opener(NoRedirect())
        self.last_request = -float("inf")
        self.robots = None
        self.stop_reason = None

    def request(self, url, interval=2):
        time.sleep(max(0, interval - (time.monotonic() - self.last_request)))
        self.last_request = time.monotonic()
        try:
            request = Request(url, headers={"User-Agent": AGENT})
            with self.opener.open(request, timeout=12) as response:
                raw = response.read(MAX_BYTES + 1)
                if len(raw) > MAX_BYTES:
                    return {"status": "response_too_large"}
                charset = response.headers.get_content_charset()
                for encoding in dict.fromkeys((charset, "utf-8-sig", "gb18030")):
                    if encoding:
                        try:
                            return {"status": "fetched", "html": raw.decode(encoding)}
                        except (LookupError, UnicodeError):
                            continue
                return {"status": "decode_failed"}
        except HTTPError as exc:
            if exc.code in (401, 402, 403, 407, 429) or 300 <= exc.code < 400:
                self.stop_reason = f"http_{exc.code}"
            return {"status": f"http_{exc.code}", "retry_after": exc.headers.get("Retry-After")}
        except (URLError, OSError, TimeoutError) as exc:
            return {"status": "network_error", "error": str(exc)}

    def get(self, url, path):
        if self.stop_reason:
            return {"status": "stopped", "reason": self.stop_reason}
        if path.exists() and time.time() - path.stat().st_mtime <= self.ttl:
            cached = read_json(path)
            if cached.get("source_url") == url:
                return {**cached, "cached": True}
        if self.robots is None:
            response = self.request(BASE + "/robots.txt")
            if response["status"] != "fetched":
                self.stop_reason = "robots_unavailable:" + response["status"]
                return {"status": "stopped", "reason": self.stop_reason}
            self.robots = RobotFileParser()
            self.robots.parse(response["html"].splitlines())
        if not self.robots.can_fetch(AGENT, url):
            return {"status": "robots_disallowed"}
        rate = self.robots.request_rate(AGENT)
        interval = max(2, self.robots.crawl_delay(AGENT) or 0,
                       rate.seconds / rate.requests if rate and rate.requests else 0)
        page = {**self.request(url, interval), "source_url": url, "observed_at": now()}
        if page["status"] != "fetched":
            return page
        title = re.search(r"<title[^>]*>(.*?)</title>", page["html"], re.I | re.S)
        page["title"] = unescape(title.group(1)).strip() if title else ""
        if re.search(r"验证码|访问受限|请先登录|captcha|access denied|paywall",
                     page["title"], re.I):
            self.stop_reason = "access_challenge"
            return {"status": "stopped", "reason": self.stop_reason}
        if page["title"]:
            write_json(path, page)
        return page


def history(page, fixture, url):
    if "html" not in page:
        return page
    metadata = {k: v for k, v in page.items() if k != "html"}
    if page.get("source_url") != url:
        return {"status": "source_url_mismatch"}
    try:
        observed = datetime.fromisoformat(page.get("observed_at", ""))
        if observed.tzinfo is None:
            raise ValueError
    except (ValueError, TypeError):
        return {"status": "missing_observation_time"}
    title = page.get("title") or ""
    sides = re.match(r"(.+?)\s*vs\s*(.+?)比赛历史", title, re.I)
    if not sides or (norm(sides[1]), norm(sides[2])) != (norm(fixture["home"]), norm(fixture["away"])):
        return {**metadata, "status": "page_identity_mismatch"}
    visible = unescape(re.sub(r"<[^>]+>", " ", page["html"][:50000]))
    fixture_header = re.search(
        rf"{re.escape(sides[1])}\s+(\d{{2}}-\d{{2}}-\d{{2}})\s+(\d{{2}}:\d{{2}})\s+{re.escape(sides[2])}",
        visible,
    )
    kickoff = str(fixture["kickoff"]).replace("T", " ")
    if not fixture_header or not kickoff.startswith(f"20{fixture_header[1]} {fixture_header[2]}"):
        return {**metadata, "status": "page_kickoff_unverified"}
    prices = re.match(r"\s*(?:\[\d+\]\s*)?(\d+(?:\.\d+)?[万亿]€)\s+(\d+(?:\.\d+)?[万亿]€)",
                      visible[fixture_header.end():])
    parser = Reader()
    parser.feed(page["html"])
    groups = {}
    for table in parser.tables:
        if len(table) < 2:
            continue
        header = table[0]
        label = header[0].splitlines()[0].strip()
        if header[:3] == ["排名", "球队", "赛"]:
            category = "standings"
        elif header[:2] == ["球队", "世界排名"]:
            category = "world_ranking"
        elif label == "两队交锋":
            category = "head_to_head"
        elif "未来" in label and "比赛" in label:
            category = "upcoming"
        elif label and norm(label) in {norm(fixture["home"]), norm(fixture["away"])}:
            category = "recent_form"
        else:
            continue
        groups.setdefault(category, []).append(table)
    return {**metadata, "status": "parsed" if groups else "schema_missing",
            "body_sha256": hashlib.sha256(page["html"].encode()).hexdigest(),
            "tables": groups, "team_values_raw": dict(zip(("home", "away"), prices.groups())) if prices else None,
            "purpose": "research_observation"}


def collect(sales, archive, evidence, output, cache, live, ttl):
    if sales["sale_day"] != archive["sale_day"]:
        raise ValueError("sales and archive have different sale days")
    fixtures = sorted(sales["matches"], key=lambda fixture: fixture["match_no"])
    if len({f["match_no"] for f in fixtures}) != len(fixtures):
        raise ValueError("duplicate match numbers in sales snapshot")
    source = HistorySource(ttl)
    records = []
    for fixture in fixtures:
        market = attach(fixture, archive["records"])
        record = {key: fixture[key] for key in ("match_no", "source_id", "home", "away", "kickoff")}
        record["match_key"] = f'{sales["sale_day"]}:{fixture["match_no"]}'
        record["okooo_id"] = market and str(market["okooo_id"])
        record["market"] = market
        records.append(record)
    id_counts = Counter(record["okooo_id"] for record in records)
    coverage = Counter()
    for record in records:
        source_id = record["okooo_id"]
        if not source_id or not re.fullmatch(r"[0-9]+", source_id) or id_counts[source_id] != 1:
            record.update(status="unresolved_identity", okooo_id=None, market=None)
            continue
        record["status"] = "matched"
        coverage["matched"] += 1
        coverage["archived_market"] += 1
        url = f"{BASE}/soccer/match/{source_id}/history/"
        imported = evidence / f"{source_id}.json" if evidence else None
        if imported and imported.is_file():
            page = read_json(imported)
        elif live:
            page = source.get(url, cache / f"{source_id}.json")
        else:
            page = {"status": "not_requested"}
        record["history"] = history(page, record, url)
        coverage["history_" + record["history"]["status"]] += 1
        coverage.update(record["history"].get("tables", {}).keys())
        if record["history"].get("team_values_raw"):
            coverage["team_values"] += 1
    write_json(output, {"schema_version": 1, "source": "okooo",
                        "sale_day": sales["sale_day"], "generated_at": now(),
                        "purpose": "research_only", "sales_count": len(fixtures),
                        "coverage": dict(coverage), "matches": records})
    return dict(coverage)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--sales", type=Path, required=True)
    parser.add_argument("--market-archive", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--evidence-dir", type=Path)
    parser.add_argument("--cache-dir", type=Path, default=Path(".cache/okooo-independent"))
    parser.add_argument("--cache-ttl", type=int, default=900)
    parser.add_argument("--live", action="store_true", help="Fetch permitted public history pages")
    args = parser.parse_args()
    if args.cache_ttl < 0:
        parser.error("--cache-ttl must be nonnegative")
    paths = {args.sales.resolve(), args.market_archive.resolve(), args.output.resolve()}
    if len(paths) != 3:
        parser.error("output and input files must be distinct")
    print(json.dumps(collect(read_json(args.sales), read_json(args.market_archive),
                             args.evidence_dir, args.output, args.cache_dir,
                             args.live, args.cache_ttl), ensure_ascii=False))


if __name__ == "__main__":
    main()

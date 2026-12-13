"""Lock 7+ goal alerts from accepted, on-sale forecasts (never replay live alerts)."""
from datetime import timedelta

from anti_favorite_double import BJT, fixture, obj, real_number, stamp

KEY = "seven_goal_radar"
VERSION = 1
LIVE_FROM = "2026-12-14"
MIN_PROBABILITY = .09


def select(match, now):
    match_id, number, home, away, kick = fixture(match)
    predicted, kickoff = stamp(match.get("predicted_at")), stamp(kick)
    prediction = obj(match.get("prediction"))
    goal = obj(obj(prediction.get("modules")).get("总进球"))
    probability = obj(goal.get("probabilities")).get("7+")
    source = goal.get("source")
    if not (match_id and number.isascii() and number.isdigit() and len(number) == 3
            and home and away and predicted and kickoff and predicted <= now < kickoff
            and prediction.get("status") == "PREDICTED"
            and isinstance(source, str) and source.strip() and "完赛" not in source
            and "完赛" not in str(goal.get("method") or "")
            and real_number(probability) and MIN_PROBABILITY <= probability <= 1
            and not match.get("early_sale_preview")
            and "总进球" not in obj(match.get("module_retention"))
            and match.get("collection_status") != "PENDING_DATA"):
        return None
    alert = {"version": VERSION, "probability": probability,
             "predicted_at": match["predicted_at"], "locked_at": now.isoformat()}
    # Optional dedicated 7+ quote; ordinary/handicap or Asian totals prices
    # are not substitutes. Missing evidence does not create a synthetic SP.
    quote = obj(match.get("total_goals_7plus_quote"))
    sp = quote.get("sp")
    captured = stamp(quote.get("captured_at"))
    if (quote.get("verified") is True and quote.get("selection") == "7+"
            and str(quote.get("source_id") or "") == match_id and quote.get("on_sale") is True
            and real_number(sp) and sp > 1 and captured and now-timedelta(hours=2) <= captured <= now):
        alert["reference_sp"] = sp
        alert["reference_sp_at"] = quote["captured_at"]
    return alert


def lock_picks(docs, previous, expected, now, is_closed):
    latest = docs["latest.json"]
    day = latest["sale_day"]
    path = f"sales/{day}.json"
    forecast = docs[path]
    prior = {}
    for old in (previous.get("latest.json"), previous.get(path)):
        if old and old.get("sale_day") == day:
            for match in old["matches"]:
                pick = obj(match.get(KEY))
                if pick.get("version") == VERSION and (locked_at := stamp(pick.get("locked_at"))):
                    identity = fixture(match)
                    if identity not in prior or locked_at < stamp(prior[identity]["locked_at"]):
                        prior[identity] = pick
    frozen = {}
    for match in forecast["matches"]:
        identity = fixture(match)
        if identity in prior:
            frozen[identity] = prior[identity]
        elif (day >= LIVE_FROM and day == now.astimezone(BJT).date().isoformat()
              and str(match["match_no"]) in expected and not is_closed(match, day, now)):
            alert = select(match, now)
            if alert:
                frozen[identity] = alert
    for doc in (forecast, latest):
        for match in doc["matches"]:
            alert = frozen.get(fixture(match))
            if alert:
                match[KEY] = alert
            else:
                match.pop(KEY, None)

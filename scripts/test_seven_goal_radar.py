"""Admission, scope and first-publish lock tests for the 7+ radar."""
from copy import deepcopy
from datetime import datetime
import unittest

import seven_goal_radar as radar

DAY = "2026-12-14"
NOW = datetime.fromisoformat("2026-12-14T12:00:00+08:00")


def row(probability=.09, source="O/U"):
    return {
        "source_id": "0041", "match_no": "001", "home": "A", "away": "B",
        "kickoff": "2026-12-14 19:30", "predicted_at": "2026-12-14T11:58:00+08:00",
        "prediction": {"status": "PREDICTED", "modules": {
            "总进球": {"source": source, "probabilities": {"7+": probability}}
        }},
    }


def publish(r, prior=None, *, closed=False, expected=("001",)):
    day = f"sales/{DAY}.json"
    docs = {k: {"sale_day": DAY, "matches": [deepcopy(r)]} for k in [day, "latest.json"]}
    previous = {day: {"sale_day": DAY, "matches": [prior]}} if prior else {}
    radar.lock_picks(docs, previous, set(expected), NOW, lambda *_: closed)
    assert docs[day]["matches"][0] == docs["latest.json"]["matches"][0]
    return docs[day]["matches"][0]


class SevenGoalRadarTest(unittest.TestCase):
    def test_threshold_and_prematch_sources(self):
        self.assertEqual(publish(row())[radar.KEY]["probability"], .09)
        for rejected in (row(.089999), row(.13, "FotMob历史完赛xG"),
                         row(float("nan")), {**row(), "early_sale_preview": True},
                         {**row(), "predicted_at": "2026-12-14T12:10:00+08:00"}):
            self.assertNotIn(radar.KEY, publish(rejected))

    def test_non_sale_previews_and_forged_raw_alerts_are_not_published(self):
        candidate = row()
        candidate[radar.KEY] = {"version": 1, "locked_at": NOW.isoformat()}
        self.assertNotIn(radar.KEY, publish(candidate, closed=True))
        self.assertNotIn(radar.KEY, publish(candidate, expected=()))

    def test_first_published_alert_persists_but_not_across_fixture_swap(self):
        old = publish(row(.101))
        self.assertEqual(publish(row(.03), old, closed=True)[radar.KEY], old[radar.KEY])
        self.assertNotIn(radar.KEY, publish({**row(.03), "source_id": "0042"}, old))

    def test_only_timed_identity_checked_7plus_reference_price(self):
        r = row()
        r["spf"] = [2, 3, 4]
        self.assertNotIn("reference_sp", publish(r)[radar.KEY])
        r["total_goals_7plus_quote"] = {"selection": "7+", "verified": True, "on_sale": True,
            "source_id": "0041", "sp": 9.0, "captured_at": "2026-12-14T11:50:00+08:00"}
        self.assertEqual(publish(r)[radar.KEY]["reference_sp"], 9.0)
        r["total_goals_7plus_quote"]["source_id"] = "other"
        self.assertNotIn("reference_sp", publish(r)[radar.KEY])


if __name__ == "__main__":
    unittest.main()

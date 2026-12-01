import unittest
from datetime import datetime, timedelta
from unittest.mock import patch

from audit_engine4_refresh import BJT, choose_action, failing_code_test_run, preview_document, sale_status


class PublicRefreshAuditTests(unittest.TestCase):
    def setUp(self):
        slot = datetime(2026, 11, 30, 12, 12, tzinfo=BJT)
        self.inputs = dict(slot=slot, now=slot + timedelta(minutes=10),
                           live=True, busy=False, prediction_covered=False,
                           candidates=[], pages_pending=False, actions=[])

    def test_dispatches_once_even_when_the_previous_delivery_is_uncertain(self):
        self.assertEqual(choose_action(**self.inputs), "forecast")
        for accepted in (None, False, True):
            with self.subTest(accepted=accepted):
                inputs = self.inputs | {"actions": [{"kind": "forecast", "accepted": accepted}]}
                self.assertIsNone(choose_action(**inputs))

    def test_betfair_can_follow_a_completed_forecast_but_cannot_duplicate(self):
        for kind in ("forecast", "sp", "betfair"):
            with self.subTest(kind=kind):
                actions = [{"kind": kind, "accepted": None}]
                options = self.inputs | {"prediction_covered": True, "sp_candidates": ["005"],
                                         "candidates": ["004"], "actions": actions}
                self.assertEqual(choose_action(**options), None if kind == "betfair" else "betfair")
                self.assertIsNone(choose_action(**(options | {"busy": True})))

    def test_betfair_accepts_matching_live_fixture_from_another_provider(self):
        from audit_engine4_refresh import market
        now = self.inputs["now"]
        day = now.date().isoformat()
        row = dict(match_no="007", source_id="old-provider", home="考文垂", away="伊普斯维奇",
                   kickoff="2026-12-01 04:00", predicted_at=now.isoformat())
        snapshot = dict(sale_day=day, matches=[row])
        proof = ["007", "考文垂", "伊普斯", row["kickoff"], "2026-11-30T22:00:00+08:00"]
        self.assertEqual(market(snapshot, day, {"board": proof}, now)["eligible_missing"], ["007"])
        self.assertEqual(market(snapshot, day, {"board": proof, "duplicate": proof}, now)["eligible_missing"], [])
        row["frozen"] = True
        self.assertEqual(market(snapshot, day, {"board": proof}, now)["eligible_missing"], [])

    def test_no_dispatch_when_writer_busy_or_sales_closed(self):
        self.assertIsNone(choose_action(**(self.inputs | {"busy": True})))
        self.assertIsNone(choose_action(**(self.inputs | {"live": False})))

    def test_open_new_sale_triggers_without_a_scheduled_slot(self):
        now = datetime(2026, 12, 1, 8, 0, tzinfo=BJT)
        options = self.inputs | {"slot": None, "now": now, "new_sale_missing": True}
        self.assertEqual(choose_action(**options), "forecast")
        reservation = {"kind": "forecast", "checked_at": now.isoformat(), "accepted": None}
        self.assertIsNone(choose_action(**(options | {"day_actions": [reservation], "slot": now})))
        self.assertEqual(choose_action(**(options | {"day_actions": [reservation],
                                                     "now": now + timedelta(minutes=20)})), "forecast")
        self.assertIsNone(choose_action(**(options | {"busy": True})))
        self.assertIsNone(choose_action(**(options | {"new_sale_missing": False})))

    def test_sale_evidence_distinguishes_preopen_outage_and_conflict(self):
        early = datetime(2026, 12, 1, 7, 49, tzinfo=BJT)
        opening = early.replace(hour=11, minute=0)
        listed = {"mirror_available": True, "mirror_listed": ["001", "007"]}
        self.assertEqual(sale_status(early, {}, listed), "waiting_for_sale")
        self.assertEqual(sale_status(early, {}, {}), "sale_sources_unavailable")
        self.assertEqual(sale_status(opening, {}, listed), "sale_unconfirmed")
        self.assertEqual(sale_status(opening, {}, {"board_open": ["001"]}), "sale_evidence_conflict")
        self.assertEqual(sale_status(opening, {"sale-board:2026-12-01:001": []}, {}), "sale_open")
        self.assertEqual(sale_status(opening.replace(hour=22), {}, {}), "sale_closed")

    def test_public_fixture_preview_uses_only_schedule_fields_and_scopes_open_evidence(self):
        day = "2026-12-01"
        fixture = dict(match_no="001", home="A", away="B", kickoff="2026-12-02 04:00",
                       league="League", source_id="primary", spf=[2, 3, 4])
        opened = preview_document(day, [fixture], {"001"}, {})
        self.assertEqual(opened["matches"], [
            {key: fixture[key] for key in ("match_no", "home", "away", "kickoff", "league")} | {"sale_open": True}])
        self.assertEqual(preview_document(day, [fixture], set(), opened), opened)
        moved = fixture | {"kickoff": "2026-12-02 04:30"}
        self.assertFalse(preview_document(day, [moved], set(), opened)["matches"][0]["sale_open"])
        self.assertFalse(preview_document("2026-12-02", [fixture], set(), opened)["matches"][0]["sale_open"])

    def test_one_pages_recovery_when_forecast_is_current(self):
        options = self.inputs | {"prediction_covered": True, "pages_pending": True}
        self.assertEqual(choose_action(**options), "pages")
        self.assertIsNone(choose_action(**(options | {"actions": [{"kind": "pages"}]})))

    def test_failing_tests_block_recovery_until_a_later_run_passes(self):
        runs = '{"workflow_runs": [{"id": 14, "conclusion": "cancelled"}, {"id": 13, "conclusion": "failure"}]}'
        for conclusion, result in (("failure", 13), ("success", None)):
            with self.subTest(conclusion=conclusion):
                jobs = '{"jobs": [{"steps": [{"name": "Check code and tests", "conclusion": "%s"}]}]}' % conclusion
                with patch("audit_engine4_refresh.gh", side_effect=[runs, jobs]):
                    self.assertEqual(failing_code_test_run(), result)

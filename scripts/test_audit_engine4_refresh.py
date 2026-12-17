import json
import os
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from datetime import datetime, timedelta
from unittest.mock import patch

from audit_engine4_refresh import BJT, choose_action, deferred_checkpoint, failing_code_test_run, preview_document, sale_status
from engine4_refresh_plan import fresh_numbers, probe_checkpoint, run_gate, slot_for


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

    def test_missing_fixture_cannot_dispatch_twice_for_one_slot(self):
        inputs = self.inputs | {"now": self.inputs["slot"] + timedelta(minutes=45),
                                "missing_qualified": {"004"},
                                "actions": [{"kind": "forecast", "accepted": None}]}
        self.assertIsNone(choose_action(**inputs))

    def test_completed_failed_forecast_keeps_dispatch_and_execution_outcomes(self):
        from audit_engine4_refresh import REPO, record_forecast_failure
        action = {"kind": "forecast", "accepted": True,
                  "receipt": f"https://github.com/{REPO}/actions/runs/123"}
        jobs = {"jobs": [{"steps": [{"name": "Verify and publish public snapshot",
                                     "conclusion": "failure"}]}]}
        with patch("audit_engine4_refresh.gh", return_value=json.dumps(jobs)):
            record_forecast_failure([action], {"workflow_run": {"id": 123, "conclusion": "failure"}})
        self.assertTrue(action["accepted"])
        self.assertEqual(action["result"], {"run_id": 123, "conclusion": "failure",
                                            "failed_steps": ["Verify and publish public snapshot"]})

    def test_recovery_with_a_missing_fixture_keeps_every_verified_fixture_in_scope(self):
        now = self.inputs["now"]
        slot = self.inputs["slot"]
        day = now.date().isoformat()
        kickoff = f"{day} 20:00"
        proof = {n: [n, "主队", "客队", kickoff, f"{day}T20:00:00+08:00"]
                 for n in ("001", "004")}
        prior = dict(sale_day=day, generated_at=(slot - timedelta(hours=1)).isoformat(),
                     matches=[dict(match_no="001", kickoff=kickoff,
                                   predicted_at=(slot - timedelta(hours=1)).isoformat(),
                                   prediction={"status": "PREDICTED"})])
        with TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "sales").mkdir()
            for path in (root / "latest.json", root / "sales" / f"{day}.json"):
                path.write_text(json.dumps(prior))
            output = root / "output"
            with (patch("engine4_refresh_plan.datetime") as clock,
                  patch("ops.engine4_live_sale.eligible", return_value=proof),
                  patch("engine4_refresh_plan.Path") as temp_path,
                  patch.dict(os.environ, GITHUB_OUTPUT=str(output))):
                clock.now.return_value = now
                clock.fromisoformat.side_effect = datetime.fromisoformat
                temp_path.side_effect = lambda path: root / Path(path).name
                run_gate(root, slot.isoformat(), "public_audit")
            self.assertIn("predict=true", output.read_text())
            self.assertEqual(json.loads((root / "engine4-repair.json").read_text()), [])
            self.assertEqual(json.loads((root / "live-sale.json").read_text()), proof)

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

    def test_missing_preview_after_expired_slot_allows_one_fresh_recovery(self):
        slot = datetime(2026, 12, 17, 9, 12, tzinfo=BJT)
        now = slot + timedelta(minutes=93)
        first = dict(kind="forecast", accepted=True, reason="early_forecast_pending",
                     checked_at=slot.replace(hour=10, minute=0).isoformat())
        opts = self.inputs | dict(slot=slot, now=now, new_sale_missing=True,
                                  missing_qualified={"001"}, actions=[first], day_actions=[first])
        self.assertEqual(choose_action(**opts), "forecast")
        for change in (dict(busy=True), dict(now=now - timedelta(minutes=3)),
                       dict(actions=[first, first]), dict(actions=[dict(first, accepted=None)]),
                       dict(day_actions=[dict(first, checked_at=now.isoformat())]),
                       dict(missing_qualified=set()), dict(new_sale_missing=False),
                       dict(actions=[dict(first, checked_at=now.isoformat())])):
            with self.subTest(change=change):
                self.assertIsNone(choose_action(**(opts | change)))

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

    def test_1622_probe_is_the_1612_forecast_checkpoint(self):
        now = datetime(2026, 12, 1, 16, 41, tzinfo=BJT)
        requested, planned = probe_checkpoint({"slot_utc": "2026-12-01T08:22:00Z"}, now)
        self.assertEqual(requested.minute, 22)
        self.assertEqual(planned, slot_for(now))
        self.assertEqual(planned.minute, 12)
        self.assertIsNone(probe_checkpoint({"slot_utc": "2026-11-30T08:22:00Z"}, now))

    def test_external_heartbeat_can_start_the_due_slot_before_grace_expires(self):
        options = self.inputs | {"now": self.inputs["slot"] + timedelta(minutes=3)}
        self.assertIsNone(choose_action(**options))
        self.assertEqual(choose_action(**(options | {"external_start": True})), "forecast")
        self.assertIsNone(choose_action(**(options | {"external_start": True, "busy": True})))

    def test_external_heartbeat_defers_an_unresolved_slot_to_the_grace_deadline(self):
        slot = self.inputs["slot"]
        early = slot + timedelta(minutes=3)
        deadline = slot + timedelta(minutes=10)
        self.assertEqual(deferred_checkpoint(slot, early, "external_tick", False, "sale_open", []),
                         int(deadline.timestamp()))
        self.assertIsNone(deferred_checkpoint(slot, deadline, "external_tick", False, "sale_open", []))
        self.assertIsNone(deferred_checkpoint(slot, early, "schedule", False, "sale_open", []))
        self.assertIsNone(deferred_checkpoint(slot, early, "external_tick", False, "sale_open",
                                              [{"kind": "forecast"}]))

    def test_old_or_early_fixture_cannot_pass_with_only_a_new_snapshot_timestamp(self):
        slot, now = self.inputs["slot"], self.inputs["now"]
        row = dict(match_no="006", predicted_at=(slot - timedelta(hours=2)).isoformat(),
                   kickoff=(now + timedelta(hours=2)).isoformat(), prediction={"status": "PREDICTED"})
        doc = dict(sale_day=slot.date().isoformat(), generated_at=now.isoformat(), matches=[row])
        self.assertEqual(fresh_numbers(doc, slot, now, {"006"}), set())
        row.update(early_sale_preview=True, predicted_at=slot.isoformat())
        self.assertEqual(fresh_numbers(doc, slot, now, {"006"}), set())
        row.update(early_sale_preview=False, predicted_at=(slot - timedelta(hours=2)).isoformat(),
                   collection_status="REUSED_UNCHANGED", collection_checked_at=slot.isoformat())
        self.assertEqual(fresh_numbers(doc, slot, now, {"006"}), {"006"})

    def test_market_repair_cannot_consume_the_next_forecast_window(self):
        now = self.inputs["slot"].replace(minute=3, hour=13)
        options = self.inputs | {"now": now, "prediction_covered": True, "candidates": ["006"]}
        self.assertIsNone(choose_action(**options))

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

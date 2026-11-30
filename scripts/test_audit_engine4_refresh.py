import unittest
from datetime import datetime, timedelta
from unittest.mock import patch

from audit_engine4_refresh import BJT, choose_action, failing_code_test_run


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

    def test_prior_main_runner_recovery_blocks_other_main_runner_repairs(self):
        for kind in ("forecast", "sp", "betfair"):
            with self.subTest(kind=kind):
                actions = [{"kind": kind, "accepted": None}]
                options = self.inputs | {"prediction_covered": True, "sp_candidates": ["005"],
                                         "candidates": ["004"], "actions": actions}
                self.assertIsNone(choose_action(**options))

    def test_no_dispatch_when_writer_busy_or_sales_closed(self):
        self.assertIsNone(choose_action(**(self.inputs | {"busy": True})))
        self.assertIsNone(choose_action(**(self.inputs | {"live": False})))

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

from copy import deepcopy
from datetime import timedelta
from unittest import TestCase

from cold_warning_dynamic import CHANNELS, VERSION, qualified_channels, transition
from publish_engine4_forecast import local, prepare_forecast


class DynamicWarningTests(TestCase):
    def setUp(self):
        self.day = "2026-12-07"
        self.start = local(self.day + "T12:30:00+08:00")

    def row(self, at, gap=.30, *, leave=False, incomplete=False):
        stamp = at.isoformat()
        inputs = dict(ordinary_top1="胜", ordinary_gap=gap, handicap_fair_gap=.10,
                      handicap_top_sp=2., asian_no_retreat=not leave, macau_total=3.5,
                      william_move=.02, market_captured_at=stamp,
                      sp_captured_at=stamp, handicap_sp_captured_at=stamp)
        return dict(source_id="1", match_no="001", home="主", away="客",
                    kickoff=self.day+"T22:30:00+08:00", predicted_at=stamp,
                    sp_evidence={"spf":{"captured_at":stamp}, "rqspf":{"captured_at":stamp}},
                    market={} if incomplete else {"captured_at":stamp},
                    bifa={"captured_at":stamp, "prematch_verified":True,
                          "index_rows":[{"bfShare":i} for i in (60,20,20)],
                          "transaction_rows":[{"bfVolume":20}]*3},
                    prediction={"status":"PREDICTED","modules":{
                        "胜平负":{"top1":"胜"},
                        "冷门预警":{"model":VERSION,"evaluated_at":stamp,"rule_inputs":inputs}}})

    def publish(self, row, old=None, now=None):
        wrap = lambda r: dict(sale_day=self.day,matches=[r])
        result = prepare_forecast(wrap(row),wrap(old) if old else None,
                                  now or local(row["predicted_at"]), {"001"}, set(), dynamic_mode=True)
        return result["matches"][0]

    def warning(self, row):
        return row["prediction"]["modules"]["冷门预警"]

    def test_trigger_fail_hold_clear_retrigger_and_freeze(self):
        first = self.publish(self.row(self.start, .12))
        self.assertEqual(self.warning(first)["channels"], ["4822", "5938"])
        later = self.start+timedelta(hours=1)
        failure = self.publish(self.row(later, incomplete=True),first)
        self.assertTrue(self.warning(failure)["retained_from_prior"])
        clear = self.publish(self.row(later+timedelta(hours=1), leave=True),failure)
        self.assertEqual(self.warning(clear)["status"],"NOT_TRIGGERED")
        self.assertTrue(clear["prediction"]["cold_cycle_featured_excluded"])
        again = self.publish(self.row(later+timedelta(hours=2), .12),clear)
        self.assertEqual([e["event"] for e in self.warning(again)["dynamic_audit"]["events"]],
                         ["FIRST_TRIGGER","WITHDRAWN","RETRIGGERED"])
        self.assertEqual(self.publish(deepcopy(again),again),again)
        self.assertEqual(self.publish(self.row(later+timedelta(hours=10), leave=True),again),again)

    def test_partial_or_cannot_be_marked_negative(self):
        states = qualified_channels("胜", {"ordinary_gap":.4, "asian_no_retreat":True}, False)
        self.assertEqual(states, dict(A=False, **{"4822":None, "5938":None}))

    def test_older_or_conflicting_market_preserves_prior(self):
        first = self.publish(self.row(self.start,.12))
        later = self.start+timedelta(hours=1)
        stale = self.row(later,leave=True)
        stale["market"]["captured_at"] = self.start.isoformat()
        self.assertTrue(self.warning(self.publish(stale,first))["triggered"])
        bad = self.row(later,leave=True)
        bad["identity_status"] = "IDENTITY_CONFLICT"
        self.assertTrue(self.warning(self.publish(bad,first))["triggered"])

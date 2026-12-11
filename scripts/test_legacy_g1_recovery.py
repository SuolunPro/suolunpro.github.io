"""Regression tests for the formally restored oldest legacy + G1 warnings."""
import copy
import unittest
from datetime import datetime
from unittest.mock import patch

from publish_engine4_forecast import (
    BJT, LEGACY_COLD_MODEL, LEGACY_G1_VERSION, apply_legacy_g1_warning, prepare_forecast,
)


class LegacyG1RestorationTests(unittest.TestCase):
    DAY = "2026-12-12"
    TIME = "2026-12-12T17:00:00+08:00"

    def fixture(self, channels=(), direction=None, prior=None, precision=None):
        cold = dict(model=LEGACY_COLD_MODEL, status="TRIGGERED" if channels else "NOT_TRIGGERED",
                    triggered=bool(channels), channels=list(channels), direction=direction,
                    evidence=["original frozen legacy evidence"] if channels else [],
                    checked=["E2", "K", "K2"], market_captured_at=self.TIME)
        if precision is not None:
            cold["precision_shadow"] = precision
        return dict(match_no="007", source_id="fixture-007", home="A", away="B",
                    kickoff="2026-12-12 20:00",
                    predicted_at=self.TIME,
                    prediction={"status": "PREDICTED", "modules": {
                        "胜平负": {"top1": "胜"},
                        "冷门预警": cold,
                        "今日优选": {"status": "SELECTED", "selection": "胜"},
                    }}), prior or {}

    @staticmethod
    def intelligence(g1=False, h1=False, h5=False, market_at="q1"):
        return dict(g1=g1, h1=h1, h5=h5, market_at=market_at,
                    ordinary_top1="胜", macau_quote={"current": "verified"})

    def run_warning(self, row, old, evidence, g1_formal=True):
        with patch("publish_engine4_forecast.group_e.evaluate", return_value=evidence):
            apply_legacy_g1_warning(row, old, self.DAY,
                                    datetime(2026, 12, 12, 18, tzinfo=BJT), g1_formal)
        return row["prediction"]["modules"]["冷门预警"]

    def test_old_k2_remains_formal_and_h1_h5_are_shadow_only(self):
        row, old = self.fixture(["K2"], direction="主队不胜")
        warning = self.run_warning(row, old, self.intelligence(h1=True, h5=True))
        self.assertEqual(warning["channels"], ["K2"])
        self.assertTrue(warning["triggered"])
        self.assertEqual(warning["e_group"]["evidence"]["h1"], True)
        self.assertEqual(warning["e_group"]["evidence"]["h5"], True)
        self.assertFalse(warning["e_group"]["veto"])
        self.assertTrue(row["prediction"]["cold_cycle_featured_excluded"])
        self.assertEqual(row["prediction"]["modules"]["今日优选"]["status"], "BLOCKED")

    def test_g1_requires_second_distinct_market_capture_and_ignores_h1_veto(self):
        row, _ = self.fixture()
        old = copy.deepcopy(row)
        old["prediction"]["modules"]["冷门预警"] = {
            "model": LEGACY_G1_VERSION, "status": "NOT_TRIGGERED",
            "triggered": False, "channels": [],
            "e_group": {"streak": 1, "collection": "q1", "g1_quote": None}
        }
        warning = self.run_warning(row, old, self.intelligence(g1=True, h1=True,
                                                               h5=True, market_at="q2"))
        self.assertEqual(warning["channels"], ["G1"])
        self.assertEqual(warning["direction"], "主队不胜")
        self.assertFalse(warning["e_group"]["veto"])
        self.assertTrue(warning["e_group"]["evidence"]["h1"])
        self.assertEqual(warning["e_group"]["streak"], 2)

    def test_pause_g1_preserves_old_channels_and_shadow_confirmation(self):
        for channels, direction in (([], None), (["A"], "主队不胜")):
            with self.subTest(channels=channels):
                row, _ = self.fixture(channels, direction=direction)
                old = copy.deepcopy(row)
                old["prediction"]["cold_cycle_featured_excluded"] = True
                old["prediction"]["modules"]["冷门预警"] = {
                    "model": LEGACY_G1_VERSION, "status": "TRIGGERED",
                    "triggered": True, "channels": ["G1"],
                    "e_group": {"streak": 1, "collection": "q1", "g1_quote": None}
                }
                warning = self.run_warning(row, old, self.intelligence(g1=True, market_at="q2"),
                                           g1_formal=False)
                self.assertEqual(warning["channels"], channels)
                self.assertEqual(warning["triggered"], bool(channels))
                self.assertEqual(warning["direction"], direction)
                self.assertEqual(warning["e_group"]["streak"], 2)
                self.assertTrue(warning["e_group"]["g1_quote"])
                self.assertFalse(warning["e_group"]["g1_formal_enabled"])
                self.assertTrue(row["prediction"]["cold_cycle_featured_excluded"])

    def test_repeated_market_quote_does_not_count_as_new_confirmation(self):
        row, _ = self.fixture()
        old = copy.deepcopy(row)
        old["prediction"]["modules"]["冷门预警"] = {
            "model": LEGACY_G1_VERSION, "status": "NOT_TRIGGERED",
            "triggered": False, "channels": [],
            "e_group": {"streak": 1, "collection": "q1", "g1_quote": None}
        }
        warning = self.run_warning(row, old, self.intelligence(g1=True, market_at="q1"))
        self.assertFalse(warning["triggered"])
        self.assertEqual(warning["channels"], [])
        self.assertEqual(warning["e_group"]["streak"], 1)

    def test_legacy_and_g1_union_deduplicated(self):
        row, _ = self.fixture(["E2"], direction="主队不胜")
        old = copy.deepcopy(row)
        old["prediction"]["modules"]["冷门预警"] = {
            "model": LEGACY_G1_VERSION, "status": "TRIGGERED", "triggered": True,
            "channels": ["E2"], "direction": "主队不胜", "first_trigger_at": self.TIME,
            "e_group": {"streak": 1, "collection": "q1", "g1_quote": None}
        }
        warning = self.run_warning(row, old, self.intelligence(g1=True, market_at="q2"))
        self.assertEqual(warning["channels"], ["E2", "G1"])
        self.assertEqual(warning["first_trigger_at"], self.TIME)

    def test_new_precision_a_cannot_become_legacy_a(self):
        row, old = self.fixture(precision={
            "model": "HIGH_PRECISION_UPSET_V1_1",
            "status": "TRIGGERED", "triggered": True, "channels": ["A", "4822", "5938"]
        })
        warning = self.run_warning(row, old, self.intelligence(g1=False))
        self.assertFalse(warning["triggered"])
        self.assertEqual(warning["channels"], [])
        self.assertEqual(warning["precision_shadow"]["channels"], ["A", "4822", "5938"])

    def test_conflicting_directions_do_not_publish_two_opposite_warnings(self):
        row, _ = self.fixture(["K"], direction="主队不败")
        old = copy.deepcopy(row)
        old["prediction"]["modules"]["冷门预警"] = {
            "model": LEGACY_G1_VERSION, "status": "NOT_TRIGGERED",
            "triggered": False, "channels": [],
            "e_group": {"streak": 1, "collection": "q1", "g1_quote": None}
        }
        warning = self.run_warning(row, old, self.intelligence(g1=True, market_at="q2"))
        self.assertEqual(warning["channels"], ["K"])
        self.assertTrue(warning["e_group"]["direction_conflict"])

    def test_previous_formal_exclusion_survives_reconfiguration(self):
        row, _ = self.fixture()
        old = copy.deepcopy(row)
        old["prediction"]["cold_cycle_featured_excluded"] = True
        warning = self.run_warning(row, old, self.intelligence(g1=False))
        self.assertFalse(warning["triggered"])
        self.assertTrue(row["prediction"]["cold_cycle_featured_excluded"])
        self.assertEqual(row["prediction"]["modules"]["今日优选"]["status"], "BLOCKED")

    def test_mixed_mode_is_isolated_during_publication(self):
        bad, _ = self.fixture()
        bad["prediction"]["modules"]["冷门预警"] = {
            "model": "HIGH_PRECISION_UPSET_V1_1", "status": "TRIGGERED",
            "triggered": True, "channels": ["A", "4822", "5938"],
        }
        good, _ = self.fixture(["E2"], direction="主队不胜")
        good.update(match_no="008", source_id="fixture-008")
        conflicts = set()
        now = datetime(2026, 12, 12, 18, tzinfo=BJT)
        with self.assertRaisesRegex(ValueError, "refuse mixed cold-warning modes"):
            apply_legacy_g1_warning(bad, {}, self.DAY, now)
        result = prepare_forecast(dict(sale_day=self.DAY, matches=[bad, good]), None,
                                  now, {"007", "008"}, conflicts, dynamic_mode=True,
                                  g1_formal=False, legacy_g1_mode=True)
        affected, healthy = result["matches"]
        modules = affected["prediction"]["modules"]
        self.assertEqual(modules["胜平负"]["top1"], "胜")
        self.assertEqual(modules["冷门预警"]["status"], "NOT_EVALUATED")
        self.assertEqual(modules["冷门预警"]["channels"], [])
        self.assertNotIn("model", modules["冷门预警"])
        self.assertEqual(modules["今日优选"]["status"], "BLOCKED")
        self.assertNotIn("cold_cycle_featured_excluded", affected["prediction"])
        self.assertEqual(healthy["prediction"]["modules"]["冷门预警"]["channels"], ["E2"])
        self.assertEqual(conflicts, {(self.DAY, "007", "cold_warning_unverified_engine_output")})

    def test_retained_legacy_warning_survives_without_reissuing_g1(self):
        for channels in (["E2"], ["G1"]):
            with self.subTest(channels=channels):
                old, _ = self.fixture()
                prior = old["prediction"]["modules"]["冷门预警"]
                prior.update(model=LEGACY_G1_VERSION, status="TRIGGERED", triggered=True,
                             channels=channels, direction="主队不胜",
                             legacy_shadow={"model": LEGACY_COLD_MODEL})
                old["prediction"]["cold_cycle_featured_excluded"] = True
                incoming = copy.deepcopy(old)
                incoming["collection_status"] = "REUSED_AFTER_COLLECTION_FAILURE"
                now = datetime(2026, 12, 12, 18, tzinfo=BJT)
                prepared = prepare_forecast(dict(sale_day=self.DAY, matches=[incoming]),
                                            dict(sale_day=self.DAY, matches=[old]),
                                            now, {"007"}, set(), dynamic_mode=True,
                                            g1_formal=False, legacy_g1_mode=True)
                row = prepared["matches"][0]
                prediction = row["prediction"]
                self.assertTrue(prediction["cold_cycle_featured_excluded"])
                self.assertEqual(prediction["modules"]["今日优选"]["status"], "BLOCKED")
                warning = prediction["modules"]["冷门预警"]
                self.assertEqual(warning["channels"], ["E2"] if channels == ["E2"] else [])
                if channels == ["E2"]:
                    self.assertEqual(row["module_retention"]["冷门预警"]["predicted_at"], self.TIME)


if __name__ == "__main__":
    unittest.main()

import copy
import unittest
from datetime import datetime

from publish_engine4_forecast import BJT, prepare_forecast, verify


class ForecastPublicationTests(unittest.TestCase):
    def test_unified_score_only_changes_new_score_module(self):
        from publish_engine4_forecast import apply_unified_score_top4, SCORE_TOP4_VERSION
        day = "2026-12-22"
        now = datetime(2026, 12, 22, 12, tzinfo=BJT)
        score = dict(source="SP", legacy_method="HJ38_SCORE_TOP4_COMPAT_V1",
                     xg_status="UNAVAILABLE", home_expected_goals=1.330,
                     away_expected_goals=.795, top3=["1:0", "1:1", "0:0"],
                     top4=["1:0", "1:1", "0:0", "2:0"])
        goals = dict(source="O/U", market_calibration_version="OU-v2-two-sided-no-vig",
                     estimated_total_goals=3.111, top3=[3,2,4])
        row = dict(match_no="001", source_id="123", home="A", away="B", sale_day=day,
                   kickoff=f"{day} 19:00", predicted_at=f"{day}T11:50:00+08:00",
                   data_quality={"spf": True}, spf=[1.8,3.4,4.0],
                   prediction={"status":"PREDICTED", "modules":{"比分":score, "总进球":goals,
                       "胜平负":{"top2":["胜","平"]},"让球":{"top2":["让负","让平"]},
                       "半全场":{"top3":["胜-胜","平-胜","平-平"]}}})
        original = copy.deepcopy(row)
        apply_unified_score_top4(row, {}, day, now)
        result = row["prediction"]["modules"]["比分"]
        self.assertEqual(result["selection_rule"], SCORE_TOP4_VERSION)
        self.assertEqual(result["top3"], ["1:1","2:1","2:0"])
        self.assertEqual(result["top4"][:3], result["top3"])
        self.assertEqual(len(set(result["top4"])), 4)
        self.assertEqual(list(result["probabilities"].values()), sorted(result["probabilities"].values(), reverse=True))
        self.assertAlmostEqual(result["home_expected_goals"]+result["away_expected_goals"], 3.111)
        self.assertEqual(result["legacy_score_reference"]["top4"], original["prediction"]["modules"]["比分"]["top4"])
        self.assertEqual(result["legacy_score_reference"]["home_expected_goals"], 1.330)
        all_other = copy.deepcopy(row)
        all_other["prediction"]["modules"]["比分"] = original["prediction"]["modules"]["比分"]
        self.assertEqual(all_other, original)
        again = copy.deepcopy(row)
        apply_unified_score_top4(row, {}, day, now)
        self.assertEqual(row, again)
        for key,val in [("settlement", {"ft":"2:1"}), ("early_sale_preview", True),
                        ("identity_status", "PENDING_VERIFICATION"), ("module_retention", {"比分":{}}),
                        ("predicted_at", f"{day}T11:20:00+08:00"), ("spf", None)]:
            bad = copy.deepcopy(original)
            bad[key] = val
            expected = copy.deepcopy(bad)
            apply_unified_score_top4(bad, {}, day, now)
            self.assertEqual(bad, expected, key)
        backup = copy.deepcopy(original)
        backup["prediction"]["modules"]["比分"]["selection_rule"] = "WILLIAM_OU_SCORE_B_V1"
        expected = copy.deepcopy(backup)
        apply_unified_score_top4(backup, {}, day, now)
        self.assertEqual(backup, expected)
        frozen = copy.deepcopy(original)
        frozen["settlement"] = {"ft": "0:0"}
        incoming = {"sale_day": day, "matches":[copy.deepcopy(original)]}
        prepared = prepare_forecast(incoming, {"sale_day": day, "matches":[frozen]}, now, {"001"}, set())
        self.assertEqual(prepared["matches"][0], frozen)

    def test_concurrent_verified_results_survive_forecast_publication(self):
        day = "2026-11-29"
        now = datetime(2026, 11, 29, 17, tzinfo=BJT)
        rows = [
            {"match_no": f"{i:03}", "source_id": str(i),
             "kickoff": f"{day} {'13' if i < 3 else '19'}:00",
             "home": f"Home {i}", "away": f"Away {i}",
             "predicted_at": f"{day}T11:00:00+08:00",
             "prediction": {"status": "PREDICTED"}}
            for i in range(1, 5)
        ]
        forecast = {"sale_day": day, "matches": copy.deepcopy(rows)}
        rows[0].update(settlement={"ft": "0:1", "ht": "0:0", "hits": {"score": True}},
                       result_verification={"status": "VERIFIED", "source": "supabase_independent"})
        rows[1].update(settlement={"ft": "1:2", "ht": "0:0"},
                       result_verification={"status": "VERIFIED", "source": "supabase_independent"})
        forecast["matches"][0]["settlement"] = {"ft": "0:1", "ht": "0:0"}
        forecast["matches"][1]["settlement"] = {"ft": "2:2", "ht": "0:0"}
        forecast["matches"][2].update(predicted_at=f"{day}T16:55:00+08:00",
                                      settlement={"ft": "3:3"},
                                      result_verification={"status": "VERIFIED"})
        forecast["matches"][3]["away"] = "Different team"
        baseline = {"sale_day": day, "matches": rows}
        conflicts = set()
        prepared = prepare_forecast(forecast, baseline, now, {"003", "004"}, conflicts)
        published = verify(prepared, baseline, now)
        self.assertEqual(published["001"], rows[0])
        self.assertEqual(published["002"], rows[1])
        self.assertEqual(published["003"]["predicted_at"], f"{day}T16:55:00+08:00")
        self.assertNotIn("settlement", published["003"])
        self.assertNotIn("result_verification", published["003"])
        self.assertEqual(published["004"], rows[3])
        self.assertEqual(conflicts, {(day, "002", "settlement"), (day, "004", "fixture_identity")})


    def test_open_alias_does_not_duplicate_advanced_fixture(self):
        day = '2026-12-01'
        now = datetime(2026, 12, 1, 14, tzinfo=BJT)
        old = dict(match_no='007', source_id='old', home='北京国安', away='拉查布里府',
                   kickoff='2026-12-01 20:15', early_sale_preview=True, predicted_at=f'{day}T10:00:00+08:00')
        row = dict(old, source_id='board', away='叻武里', predicted_at=f'{day}T13:00:00+08:00')
        row.pop('early_sale_preview')
        conflicts = set()
        prepared = prepare_forecast(dict(sale_day=day, matches=[row]), dict(sale_day=day, matches=[old]),
                                    now, {'007'}, conflicts)
        self.assertEqual(conflicts, set())
        self.assertEqual(row['source_id'], 'old')
        self.assertNotIn('early_sale_preview', prepared['matches'][0])
        self.assertEqual(prepared['matches'][0]['predicted_at'], f'{day}T13:00:00+08:00')


    def test_cross_day_preview_promotion_keeps_new_calculation_timestamp(self):
        from publish_engine4_forecast import reuse_unchanged
        old = dict(early_sale_preview=True, predicted_at="2026-12-09T10:35:00+08:00",
                   spf=[4.7, 3.98, 1.48], prediction={"status": "PREDICTED"})
        row = dict(old, predicted_at="2026-12-10T19:40:00+08:00",
                   collection_checked_at="2026-12-10T19:39:00+08:00",
                   sp_evidence={"spf": {"source": "qiulaile"}})
        row.pop("early_sale_preview")
        reuse_unchanged(row, old)
        self.assertEqual(row["predicted_at"], "2026-12-10T19:40:00+08:00")
        self.assertNotIn("collection_status", row)

    def test_unchanged_quotes_keep_prediction_time_and_advance_collection_time(self):
        from publish_engine4_forecast import reuse_unchanged

        old = dict(predicted_at="2026-12-01T10:00:00+08:00", spf=[2.2, 3.1, 3.5],
                   prediction={"status": "PREDICTED", "quote_captured_at": "10:00"})
        current = dict(old, predicted_at="2026-12-01T11:00:00+08:00",
                       prediction={"status": "PREDICTED", "quote_captured_at": "11:00"},
                       collection_checked_at="2026-12-01T11:00:00+08:00",
                       sp_evidence={"spf": {"source": "qiulaile", "captured_at": "11:00"}})
        reuse_unchanged(current, old)
        self.assertEqual(current["predicted_at"], old["predicted_at"])
        self.assertEqual(current["collection_status"], "REUSED_UNCHANGED")
        self.assertEqual(current["sp_evidence"]["spf"]["captured_at"], "11:00")


    def test_outage_retains_verified_market_and_warning_and_veto(self):
        from publish_engine4_forecast import preserve_market_and_warning

        day = "2026-12-05"
        now = datetime(2026, 12, 5, 18, tzinfo=BJT)
        market = {"william": {"initial": "2/3/4"}, "asia": {"澳门": {"current": "0.9 0 0.9"}},
                  "captured_at": f"{day}T16:00:00+08:00"}
        warning = {"status": "TRIGGERED", "triggered": True, "channels": ["K"],
                   "checked": ["A", "D"], "missing": []}
        old = {"match_no": "020", "source_id": "123", "home": "A", "away": "B",
               "kickoff": f"{day} 20:00", "predicted_at": f"{day}T16:01:00+08:00",
               "market": market, "prediction": {"modules": {"冷门预警": warning}}}
        outage = {"status": "NOT_TRIGGERED", "triggered": False, "checked": ["A"]}
        current = dict(old, identity_status="PENDING_VERIFICATION", market={"requests_succeeded": 0},
                       prediction={"modules": {"冷门预警": outage}}, single_pick={"status": "SELECTED"})
        preserve_market_and_warning(current, [old], day, now)
        self.assertEqual(current["market"], market)
        self.assertEqual(current["market_retention"]["captured_at"], market["captured_at"])
        self.assertEqual(current["prediction"]["modules"]["冷门预警"], warning)
        self.assertNotIn("single_pick", current)
        self.assertNotIn("identity_status", current)

        complete = dict(outage, checked=["A", "D"], missing=[])
        current = dict(old, prediction={"modules": {"冷门预警": complete}})
        preserve_market_and_warning(current, [old], day, now)
        self.assertEqual(current["prediction"]["modules"]["冷门预警"], complete)
        self.assertTrue(current["prediction"]["cold_cycle_featured_excluded"])

        wrong = dict(old, away="Wrong", market={"requests_succeeded": 0},
                     prediction={"modules": {"冷门预警": outage}})
        preserve_market_and_warning(wrong, [old], day, now)
        self.assertFalse(wrong.get("market_retention"))
        self.assertEqual(wrong["prediction"]["modules"]["冷门预警"]["status"], "NOT_EVALUATED")

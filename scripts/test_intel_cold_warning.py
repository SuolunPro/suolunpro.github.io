"""Regression tests for the prospective intelligence complement."""
import copy
import unittest
from datetime import datetime
from unittest.mock import patch

import intel_cold_warning as intel
from publish_engine4_forecast import (BJT, LEGACY_COLD_MODEL, LEGACY_G1_VERSION,
                                      apply_legacy_g1_warning, prepare_forecast,
                                      suppress_retained_paused_i1, I1_FORMAL_PAUSE_AT)

DAY = "2026-12-27"
NOW = datetime(2026, 12, 27, 15, tzinfo=BJT)
AT = "2026-12-27T14:00:00+08:00"
CAP = "2026-12-27T13:55:00+08:00"


def item(side="home", title="主力前锋确定缺阵，多名球员伤停", category="伤停", t=CAP):
    return dict(side=side, title=title, category=category, captured_at=t,
                body="现有赛前文字情报")


def fixture(status="NOT_TRIGGERED", channels=(), favorite="胜"):
    direction = "主队不胜" if favorite == "胜" else "主队不败"
    warning = dict(model=LEGACY_COLD_MODEL, status=status, triggered=status=="TRIGGERED",
                   direction=direction if channels else None, channels=list(channels),
                   watch_direction=direction if status=="WATCH" else None,
                   checked=["A", "D", "E2"], evidence=[], watch=[], market_captured_at=CAP)
    return dict(sale_day=DAY, match_no="001", source_id="503999001", home="A", away="B",
                league="英超", kickoff="2026-12-27 20:00", predicted_at=AT,
                spf=[1.7,3.8,4.1] if favorite=="胜" else [4.1,3.8,1.7],
                data_quality={"spf":True},
                sp_evidence={"spf":{"reason":"PRIMARY","captured_at":CAP}},
                prediction={"status":"PREDICTED", "modules":{
                    "胜平负":{"top1":favorite,"probabilities":{"胜":.55,"平":.25,"负":.2}},
                    "冷门预警":warning}})


def feed(items):
    return {"503999001":dict(match_id="503999001", match_no="001", sale_day=DAY,
                      home_team="A", away_team="B", league="英超",
                      kickoff_at="2026-12-27T20:00:00+08:00",
                      used_in_model=False,items=items,count=len(items),captured_at=CAP)}


def warning(row, data, old=None, history=(), now=NOW):
    evidence=dict(g1=False,h1=False,h5=False,market_at=CAP,
                  ordinary_top1=row["prediction"]["modules"]["胜平负"]["top1"],
                  macau_quote={})
    with patch("publish_engine4_forecast.group_e.evaluate",return_value=evidence):
        apply_legacy_g1_warning(row,old or {},DAY,now,False,history,data)
    return row["prediction"]["modules"]["冷门预警"]


class IntelColdTests(unittest.TestCase):
    def test_i1_i2_exclusive_and_direction(self):
        for base,channel in (("NOT_TRIGGERED","I1"),("WATCH","I2")):
            for top,side,direction in (("胜","home","主队不胜"),("负","away","主队不败")):
                with self.subTest(base=base,top=top):
                    r=fixture(base,favorite=top)
                    before=copy.deepcopy(r["prediction"]["modules"]["胜平负"])
                    w=warning(r,feed([item(side),item("away" if side=="home" else "home","阵容保持完整")]))
                    self.assertTrue(w["triggered"])
                    self.assertEqual(w["status"],"TRIGGERED")
                    self.assertEqual(w["channels"],[channel])
                    self.assertEqual(w["direction"],direction)
                    self.assertEqual(w["trigger_top1"],top)
                    self.assertEqual(w["first_trigger_at"],AT)
                    self.assertTrue(r["prediction"]["cold_cycle_featured_excluded"])
                    self.assertEqual(before,r["prediction"]["modules"]["胜平负"])
                    self.assertNotIn("title",w["intel_audit"])

    def test_publisher_path_marks_one_formal_pending_and_no_history(self):
        r=fixture("WATCH")
        with patch("publish_engine4_forecast.group_e.evaluate",return_value=dict(
                g1=False,h1=False,h5=False,market_at=CAP,ordinary_top1="胜",macau_quote={})):
            doc=prepare_forecast({"sale_day":DAY,"matches":[r],
                                  "metrics":{"module_stats":{"冷门预警":{}}}},None,
                                 NOW,{"001"},set(),dynamic_mode=True,g1_formal=False,
                                 legacy_g1_mode=True,intel_feed=feed([item()]))
        w=doc["matches"][0]["prediction"]["modules"]["冷门预警"]
        self.assertEqual(w["channels"],["I2"])
        self.assertEqual(doc["metrics"]["module_stats"]["冷门预警"]["predicted"],1)
        self.assertEqual(doc["metrics"]["module_stats"]["冷门预警"]["pending"],1)
        self.assertEqual(doc["metrics"]["module_stats"]["冷门预警"]["verified"],0)

    def test_strength_and_category_comparison_match_replay(self):
        self.assertTrue(intel.signal([item(title="主力前锋确定缺阵，多名球员伤停")],"home"))
        # Repeating a single mild category does not outweigh another team's category.
        mild=item(title="一名球员缺席")
        self.assertFalse(intel.signal([mild,mild,item("away","一名球员缺席")],"home"))
        self.assertTrue(intel.signal([mild,item(title="近期遭遇连败",category="状态"),
                                      item("away","一名球员缺席")],"home"))
        self.assertFalse(intel.signal([item(title="主力球员出战存疑"),item("away","阵容完整")],"home"))

    def test_no_overlap_or_revival_of_paused_channels(self):
        for ch in ("A","E3","F","K","D","K2"):
            r=fixture("TRIGGERED",[ch])
            w=warning(r,feed([item()]))
            self.assertEqual(w["channels"],[] if ch in ("D","K2") else [ch])
            self.assertEqual(w["status"],"WATCH" if ch in ("D","K2") else "TRIGGERED")
            self.assertFalse(w["intel_audit"]["qualified"])

    def test_no_revive_with_history_even_if_final_watch(self):
        r=fixture("WATCH")
        old=copy.deepcopy(r)
        old["prediction"]["modules"]["冷门预警"].update(
            model=LEGACY_G1_VERSION,e_group={"events":[{"active":True,"candidates":["E3"],"at":CAP}]})
        self.assertEqual(warning(r,feed([item()]),old)["intel_audit"]["reason"],"PREVIOUS_FORMAL")
        self.assertFalse(r["prediction"]["modules"]["冷门预警"]["triggered"])

    def test_wrong_identity_or_late_intelligence_fails_closed(self):
        for field,value in (("match_no","002"),("sale_day","2026-12-26"),("home_team","C"),
                            ("away_team","C"),("league","德甲"),("kickoff_at","2026-12-27T21:00:00+08:00")):
            data=feed([item()]);data["503999001"][field]=value
            r=fixture()
            self.assertFalse(warning(r,data)["triggered"],field)
        for data in (None,{},feed([]),feed([item(t="2026-12-27T14:00:01+08:00")]),
                     feed([item(t="2026-12-27T21:00:00+08:00")])):
            r=fixture()
            self.assertFalse(warning(r,data)["triggered"])

    def test_requires_real_favorite_and_fresh_verified_sp(self):
        for mode in ("pending","preview","missing_sp","expired_sp","wrong_sp","unverified_assessment"):
            r=fixture()
            if mode=="pending":r["identity_status"]="PENDING_VERIFICATION"
            elif mode=="preview":r["early_sale_preview"]=True
            elif mode=="missing_sp":r["sp_evidence"]={}
            elif mode=="expired_sp":r["sp_evidence"]["spf"]["captured_at"]="2026-12-27T13:00:00+08:00"
            elif mode=="wrong_sp":r["spf"]=[4.1,3.8,1.7]
            elif mode=="unverified_assessment":r["prediction"]["modules"]["冷门预警"]["status"]="NOT_EVALUATED"
            self.assertFalse(warning(r,feed([item()]))["triggered"],mode)

    def test_verified_historical_fallback_and_no_new_market_requirement(self):
        r=fixture()
        r["sp_evidence"]["spf"].update(reason="FALLBACK",source="500",price_difference=False)
        r["identity_status"]="VERIFIED_ODDS_FIXTURE"
        r["market_retention"]={"status":"LAST_VERIFIED"}
        self.assertEqual(warning(r,feed([item()]))["channels"],["I1"])

    def test_fresh_nonqualifying_report_cancels_then_no_reissue(self):
        r=fixture();warning(r,feed([item()]))
        next_row=fixture();next_row["predicted_at"]="2026-12-27T14:10:00+08:00"
        w=warning(next_row,feed([item(title="全队阵容保持完整")]),r)
        self.assertFalse(w["triggered"])
        last=fixture();last["predicted_at"]="2026-12-27T14:15:00+08:00"
        self.assertFalse(warning(last,feed([item()]),next_row)["triggered"])

    def test_transport_failure_retains_existing_only(self):
        r=fixture();warning(r,feed([item()]))
        next_row=fixture();next_row["predicted_at"]="2026-12-27T14:10:00+08:00"
        w=warning(next_row,None,r)
        self.assertEqual(w["channels"],["I1"])
        self.assertEqual(w["first_trigger_at"],AT)
        self.assertEqual(w["intel_audit"]["reason"],"RETAINED_INTEL_TRANSPORT_FAILURE")
        self.assertFalse(warning(fixture(),None)["triggered"])

    def test_prelaunch_and_frozen_records_are_unchanged(self):
        r=fixture();r["predicted_at"]="2026-12-27T02:50:00+08:00"
        self.assertNotIn("intel_audit",warning(r,feed([item()])))
        r=fixture();warning(r,feed([item()]))
        r["frozen"]=True;r["settlement"]={"ft":"0:0"}
        updated=prepare_forecast({"sale_day":DAY,"matches":[fixture()]},{"sale_day":DAY,"matches":[r]},
                                 NOW,{"001"},set(),dynamic_mode=True,g1_formal=False,
                                 legacy_g1_mode=True,intel_feed=feed([item()]))
        self.assertEqual(updated["matches"][0],r)

    def test_i1_pause_keeps_audit_and_leaves_i2_market_channels(self):
        with patch("publish_engine4_forecast.I1_FORMAL_PAUSE_AT", NOW):
            r=fixture()
            w=warning(r,feed([item()]))
            self.assertFalse(w["triggered"])
            self.assertEqual(w["channels"],[])
            self.assertEqual(w["status"],"NOT_TRIGGERED")
            self.assertTrue(w["intel_audit"]["qualified"])
            self.assertTrue(w["intel_audit"]["observation_only"])
            self.assertNotIn("I1",w["channel_evidence"])
            self.assertFalse(r["prediction"].get("cold_cycle_featured_excluded",False))
            self.assertEqual(warning(fixture("WATCH"),feed([item()]))["channels"],["I2"])
            self.assertEqual(warning(fixture("TRIGGERED",["E3"]),feed([item()]))["channels"],["E3"])

    def test_i1_pause_cannot_be_bypassed_by_retention(self):
        r=fixture()
        w=warning(r,feed([item()]))
        original=copy.deepcopy(r)
        with patch("publish_engine4_forecast.I1_FORMAL_PAUSE_AT", NOW):
            updated=suppress_retained_paused_i1(r,DAY,NOW)
            self.assertEqual(r,original)
            after=updated["prediction"]["modules"]["冷门预警"]
            self.assertFalse(after["triggered"])
            self.assertEqual(after["channels"],[])
            self.assertEqual(after["intel_audit"]["prior_first_trigger_at"],AT)
            self.assertTrue(updated["prediction"]["cold_cycle_featured_excluded"])
            self.assertEqual(updated["predicted_at"],AT)
            self.assertEqual(suppress_retained_paused_i1(updated,DAY,NOW),updated)
            frozen=copy.deepcopy(r)
            frozen["settlement"]={"ft":"0:0"}
            self.assertEqual(suppress_retained_paused_i1(frozen,DAY,NOW),frozen)
            self.assertEqual(suppress_retained_paused_i1(r,DAY,datetime(2026,12,27,21,tzinfo=BJT)),r)
            # The publisher must also suppress an open carried-forward row.
            doc=prepare_forecast({"sale_day":DAY,"matches":[]},
                                 {"sale_day":DAY,"matches":[r]},NOW,{"001"},set(),
                                 dynamic_mode=True,g1_formal=False,legacy_g1_mode=True)
            self.assertFalse(doc["matches"][0]["prediction"]["modules"]["冷门预警"]["triggered"])

    def test_i1_pause_transport_failure_does_not_retry_formal(self):
        r=fixture();warning(r,feed([item()]))
        next_row=fixture();next_row["predicted_at"]="2026-12-27T14:10:00+08:00"
        with patch("publish_engine4_forecast.I1_FORMAL_PAUSE_AT", NOW):
            w=warning(next_row,None,r)
            self.assertFalse(w["triggered"])
            self.assertTrue(w["intel_audit"]["observation_only"])
            self.assertEqual(w["intel_audit"]["reason"],"RETAINED_INTEL_TRANSPORT_FAILURE")

    def test_projection_integrity_and_duplicate_fixture(self):
        f=feed([item()])["503999001"]
        payload=dict(ok=True,sale_day=DAY,used_in_model=False,match_count=1,count=1,matches=[f])
        self.assertEqual(intel.valid_payload(payload,DAY),feed([item()]))
        self.assertIsNone(intel.valid_payload(dict(payload,matches=[f,f],match_count=2,count=2),DAY))
        self.assertIsNone(intel.valid_payload(dict(payload,count=0),DAY))
        self.assertIsNone(intel.valid_payload(dict(payload,used_in_model=True),DAY))


if __name__=="__main__":
    unittest.main()

"""G2 prospective formal admission, cancellation and frozen-row regression."""
import copy
import unittest
from datetime import datetime
from publish_engine4_forecast import (BJT, LEGACY_G1_VERSION, LEGACY_COLD_MODEL,
                                      apply_legacy_g1_warning, prepare_forecast)

DAY="2026-12-23"
NOW=datetime(2026,12,23,15,0,tzinfo=BJT)

def fixture():
    old_time=DAY+"T11:15:00+08:00"
    cap=DAY+"T14:54:00+08:00"
    pred=DAY+"T14:55:00+08:00"
    row=dict(sale_day=DAY, match_no="002", source_id="503099692",
             home="国际米兰",away="拉齐奥",kickoff="2026-12-24 04:00",
             handicap=-1,spf=[1.68,3.4,4],rqspf=[3.1,3.44,1.9],
             predicted_at=pred,data_quality={"spf":True,"rqspf":True},
             sp_evidence={k:{"reason":"PRIMARY","captured_at":cap} for k in ("spf","rqspf")},
             market={"captured_at":cap,"requests_succeeded":2,
                     "william":{"initial":"1.62 / 3.90 / 4.80","current":"1.70 / 3.90 / 4.20","time":"3小时前"},
                     "william_audit":{"status":"VERIFIED","match_id":"503099692","captured_at":cap},
                     "asia":{"澳门":{"initial":"0.88 0.5/1 0.90","current":"0.90 0.5/1 0.88","time":"46分钟前"},
                             "皇冠":{"initial":"1.04 1 0.84","current":"1.02 0.5/1 0.87","time":"17分钟前"}}},
             pair_probability_change={
               "胜平负":{"previous_at":old_time,"picks":["胜","平"],"delta":{"胜":-4.39,"平":3.59}},
               "让球":{"previous_at":old_time,"picks":["让负","让平"],"market_previous_at":old_time,
                       "market_delta":{"让负":3.36,"让平":1.46,"让胜":-4.82}}},
             prediction={"status":"PREDICTED","modules":{
                 "胜平负":{"top1":"胜","top2":["胜","平"],"probabilities":{"胜":.5224,"平":.2581,"负":.2194}},
                 "让球":{"handicap":-1,"top2":["让负","让平"],"probabilities":{"让胜":.283,"让平":.255,"让负":.462}},
                 "冷门预警":{"model":LEGACY_COLD_MODEL,"status":"NOT_TRIGGERED","triggered":False,"channels":[]}}})
    old=copy.deepcopy(row)
    old.update(predicted_at=old_time,spf=[1.55,3.95,4.15],rqspf=[2.65,3.65,2.05],
               sp_evidence={k:{"reason":"PRIMARY","captured_at":DAY+"T11:14:00+08:00"} for k in ("spf","rqspf")})
    old["prediction"]["modules"]["冷门预警"]={"model":LEGACY_G1_VERSION,
        "legacy_shadow":{"model":LEGACY_COLD_MODEL},"status":"NOT_TRIGGERED","triggered":False,"channels":[],
        "e_group":{"streak":1,"collection":DAY+"T11:14:00+08:00","g1_quote":None}}
    # Deliberately opposite displayed probabilities on the previous fused row.
    # G2 must read the actual JC SP, not the public fused ranking.
    old["prediction"]["modules"]["胜平负"]["probabilities"]={"胜":.30,"平":.30,"负":.40}
    return row,old

class G2Tests(unittest.TestCase):
    def warning(self,row,old,candidates=None):
        apply_legacy_g1_warning(row,old,DAY,NOW,False,[old] if candidates is None else candidates)
        return row["prediction"]["modules"]["冷门预警"]

    def test_002_replay_g2_but_not_g1(self):
        r,o=fixture()
        w=self.warning(r,o)
        self.assertEqual(w["channels"],["G2"])
        self.assertTrue(w["triggered"])
        self.assertEqual(w["direction"],"主队不胜")
        self.assertFalse(w["e_group"]["g1_formal_enabled"])
        self.assertEqual(w["channel_evidence"]["G2"]["ordinary_home_delta"],-4.39)
        self.assertEqual(w["channel_evidence"]["G2"]["handicap_loss_delta"],3.36)
        self.assertEqual(w["channel_evidence"]["G2"]["retreat_companies"],["皇冠"])

    def test_union_and_conflict(self):
        for direction,channels in [("主队不胜",["A","G2"]),("主队不败",["A"])]:
            r,o=fixture()
            r["prediction"]["modules"]["冷门预警"].update(triggered=True,status="TRIGGERED",channels=["A"],direction=direction)
            w=self.warning(r,o)
            self.assertEqual(w["channels"],channels)
            self.assertEqual(w["direction"],direction)

    def test_fails_closed_without_signal_evidence_or_raw_baseline(self):
        for mode in ("no_retreat","no_g1","one_quote","bad_william","wrong_identity","missing_sp","missing_baseline","pending_baseline","conflict","preview","not_minus1","reversed_wdl"):
            r,o=fixture()
            candidates=[o]
            if mode=="no_retreat": r["market"]["asia"]["皇冠"]["current"]="1.02 1 0.87"
            if mode=="no_g1": r["market"]["asia"]["澳门"]["current"]="0.88 0.5/1 0.90"
            if mode=="one_quote": o["prediction"]["modules"]["冷门预警"]["e_group"]["streak"]=0
            if mode=="bad_william": r["market"]["william"]["time"]="2天前"
            if mode=="wrong_identity": r["market"]["william_audit"]["match_id"]="99999"
            if mode=="missing_sp": r["spf"]=None
            if mode=="missing_baseline": candidates=[]
            if mode=="pending_baseline": o["identity_status"]="PENDING_VERIFICATION"
            if mode=="conflict": r["handicap_conflict"]=True
            if mode=="preview": r["early_sale_preview"]=True
            if mode=="not_minus1": r["handicap"]=-2
            if mode=="reversed_wdl": r["spf"]=[1.35,4,6]
            w=self.warning(r,o,candidates)
            self.assertNotIn("G2",w["channels"],mode)

    def test_prelaunch_and_freeze_through_publisher(self):
        r,o=fixture()
        w=prepare_forecast({"sale_day":DAY,"matches":[copy.deepcopy(r)]},
            {"sale_day":DAY,"matches":[copy.deepcopy(o)]},NOW,{"002"},set(),
            dynamic_mode=True,g1_formal=False,legacy_g1_mode=True)["matches"][0]
        self.assertEqual(w["prediction"]["modules"]["冷门预警"]["channels"],["G2"])
        frozen=copy.deepcopy(w);frozen["frozen"]=True
        repaired=prepare_forecast({"sale_day":DAY,"matches":[copy.deepcopy(r)]},
            {"sale_day":DAY,"matches":[frozen]},NOW,{"002"},set(),
            dynamic_mode=True,g1_formal=False,legacy_g1_mode=True)["matches"][0]
        self.assertEqual(frozen,repaired)
        pre=copy.deepcopy(r);pre["predicted_at"]=DAY+"T10:40:00+08:00"
        self.assertNotIn("G2", self.warning(pre,o)["channels"])

    def test_withdraw_g2_on_new_valid_nonmatching_signals(self):
        r,o=fixture();w=self.warning(r,o);self.assertIn("G2",w["channels"])
        fresh,_=fixture()
        fresh["predicted_at"]=DAY+"T14:58:00+08:00"
        fresh["market"]["captured_at"]=DAY+"T14:57:00+08:00"
        fresh["market"]["asia"]["皇冠"]["current"]="1.02 1 0.87"
        after=self.warning(fresh,r,[r,o])
        self.assertNotIn("G2",after["channels"])
        self.assertFalse(after["triggered"])

if __name__=="__main__":
    unittest.main()

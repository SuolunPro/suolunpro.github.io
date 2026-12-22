import copy
import unittest
from datetime import datetime
from publish_engine4_forecast import apply_formal_market_ranking, BJT, FUSION_VERSION, NATURAL_VERSION, prepare_forecast

class FormalMarketRankingTests(unittest.TestCase):
    day="2026-12-22"
    now=datetime(2026,12,22,21,45,tzinfo=BJT)

    def row(self):
        cap="2026-12-22T21:40:00+08:00"
        return dict(match_no="001",source_id="123",sale_day=self.day,home="A",away="B",
            kickoff="2026-12-23T04:45:00+08:00",predicted_at="2026-12-22T21:41:00+08:00",
            handicap=-1,spf=[1.28,4.45,7.5],rqspf=[2.3,3.54,3.29],
            data_quality={"spf":True,"rqspf":True},
            sp_evidence={k:{"reason":"PRIMARY","captured_at":cap,"source":"qiulaile"} for k in ("spf","rqspf")},
            market={"captured_at":cap,"asia":{"澳门":{"current":"0.92 1/1.5 0.86","time":"14分钟前"}}},
            prediction={"status":"PREDICTED","modules":{
                "胜平负":{"top1":"胜","top2":["胜","平"],"probabilities":{"胜":.69,"平":.20,"负":.11}},
                "让球":{"handicap":-1,"top1":"让胜","top2":["让胜","让平"],"probabilities":{"让胜":.426,"让平":.277,"让负":.297}},
                "总进球":{"source":"O/U","market_calibration_version":"OU-v2-two-sided-no-vig","estimated_total_goals":3.02},
                "冷门预警":{"status":"WATCH"}, "比分":{"top4":["1:0","2:0","1:1","2:1"]}}})

    def test_fusion_keeps_other_modules_and_ranks_naturally(self):
        r=self.row(); before=copy.deepcopy(r)
        apply_formal_market_ranking(r,self.day,self.now)
        mods=r["prediction"]["modules"]
        self.assertEqual(mods["让球"]["ranking_rule"],FUSION_VERSION)
        self.assertEqual(mods["让球"]["top2"],["让胜","让负"])
        self.assertEqual(mods["胜平负"]["ranking_rule"],FUSION_VERSION)
        for name in ("胜平负","让球"):
            m=mods[name]
            self.assertAlmostEqual(sum(m["probabilities"].values()),1,places=5)
            self.assertEqual(m["top2"],sorted(m["probabilities"],key=lambda k:-m["probabilities"][k])[:2])
            self.assertEqual(m["ranking_reference"]["top2"],before["prediction"]["modules"][name]["top2"])
            mods[name]=before["prediction"]["modules"][name]
        self.assertEqual(r,before)

    def test_no_wdl_and_stale_macau_are_safe_natural_fallbacks(self):
        for mode in ("closed","stale"):
            r=self.row()
            if mode=="closed":
                r["spf"]=None; r["data_quality"]["spf"]=False
                r["prediction"]["modules"]["胜平负"]={"status":"NOT_ON_SALE"}
            else:
                r["market"]["asia"]["澳门"]["time"]="2天前"
            prior=copy.deepcopy(r)
            apply_formal_market_ranking(r,self.day,self.now)
            m=r["prediction"]["modules"]
            self.assertEqual(m["让球"]["ranking_rule"],NATURAL_VERSION)
            self.assertEqual(m["让球"]["top2"],["让胜","让负"])
            if mode=="closed": self.assertEqual(m["胜平负"],prior["prediction"]["modules"]["胜平负"])

    def test_freeze_prelaunch_and_conflicts(self):
        for key,val in [("frozen",True),("settlement",{"ft":"1:0"}),("early_sale_preview",True),
                        ("identity_status","CONFLICT"),("handicap_conflict",True),
                        ("predicted_at","2026-12-22T12:00:00+08:00")]:
            r=self.row(); r[key]=val; before=copy.deepcopy(r)
            apply_formal_market_ranking(r,self.day,self.now)
            self.assertEqual(r,before,key)
        r=self.row();before=copy.deepcopy(r)
        apply_formal_market_ranking(r,self.day,datetime(2026,12,22,22,1,tzinfo=BJT))
        self.assertEqual(r,before)
        # Through the actual publisher, not only the math helper.
        d=prepare_forecast({"sale_day":self.day,"matches":[self.row()]},None,self.now,{"001"},set())
        self.assertEqual(d["matches"][0]["prediction"]["modules"]["让球"]["top2"],["让胜","让负"])

if __name__=="__main__": unittest.main()

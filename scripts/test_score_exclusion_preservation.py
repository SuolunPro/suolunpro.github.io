import unittest
from sync_engine4 import retain_score_exclusion_locks

class TestBTTS(unittest.TestCase):
    def test_preserves_only_same_fixture_valid_lock(self):
        m=dict(source_id="503023570",match_no="003",home="A",away="B",kickoff="2026-12-30 02:45")
        pick=dict(version=1,direction="排除2:2",predicted_at="2026-12-29T21:00:00+08:00",locked_at="2026-12-29T21:01:00+08:00")
        old=dict(sale_day="2026-12-29",matches=[dict(m,score_exclusion_selection=pick)])
        new=dict(sale_day="2026-12-29",matches=[dict(m),dict(m,match_no="004"),dict(m,home="C")])
        retain_score_exclusion_locks(new,old)
        self.assertEqual(new["matches"][0]["score_exclusion_selection"],pick)
        for r in new["matches"][1:]:self.assertNotIn("score_exclusion_selection",r)
        late=dict(sale_day="2026-12-29",matches=[dict(m,score_exclusion_selection=dict(pick,locked_at="2026-12-29T22:01:00+08:00"))])
        new=dict(sale_day="2026-12-29",matches=[dict(m)])
        retain_score_exclusion_locks(new,late)
        self.assertNotIn("score_exclusion_selection",new["matches"][0])

from selection_model_reference import apply, preserve, estimate, FIELD
from copy import deepcopy
import math

class TestScoreExclusionReference(unittest.TestCase):
    def test_formula_and_exact_lock(self):
        m=dict(source_id="503023570",match_no="003",home="A",away="B",kickoff="2026-12-30 02:45",
            predicted_at="2026-12-29T21:00:00+08:00",prediction={"status":"PREDICTED","modules":{"比分":{"home_expected_goals":1.2,"away_expected_goals":1.1,"dc_rho":-.08},"总进球":{"home_expected_goals":3,"away_expected_goals":2}}},
            score_exclusion_selection=dict(version=1,direction="排除3:3",predicted_at="2026-12-29T21:00:00+08:00",locked_at="2026-12-29T21:01:00+08:00"))
        expected=1-math.exp(-2.3)*(1.2*1.1)**3/36
        self.assertAlmostEqual(estimate("score_exclusion_selection","排除3:3",m),expected)
        self.assertAlmostEqual(estimate("score_exclusion_selection","排除1:1",m),1-math.exp(-2.3)*1.2*1.1*1.08)
        def doc(row):return dict(sale_day="2026-12-29",matches=[deepcopy(row)])
        docs={"latest.json":doc(m),"sales/2026-12-29.json":doc(m)}
        apply(docs,{},[])
        old=docs["latest.json"];ref=old["matches"][0][FIELD]["score_exclusion_selection"]
        self.assertAlmostEqual(ref["probability"],round(expected,6))
        m["predicted_at"]="2026-12-29T21:10:00+08:00"
        m["prediction"]["modules"]["比分"]["home_expected_goals"]=5
        new={"latest.json":doc(m),"sales/2026-12-29.json":doc(m)}
        apply(new,{"latest.json":old},[])
        self.assertEqual(new["latest.json"]["matches"][0][FIELD]["score_exclusion_selection"],ref)
        new={"latest.json":doc(m),"sales/2026-12-29.json":doc(m)}
        apply(new,{},[])
        self.assertNotIn(FIELD,new["latest.json"]["matches"][0])

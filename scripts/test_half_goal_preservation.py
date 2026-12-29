import unittest
from sync_engine4 import retain_half_goal_locks

class TestBTTS(unittest.TestCase):
    def test_preserves_only_same_fixture_valid_lock(self):
        m=dict(source_id="503023570",match_no="003",home="A",away="B",kickoff="2026-12-30 02:45")
        pick=dict(version=1,direction="上半场大0.5球",predicted_at="2026-12-29T21:00:00+08:00",locked_at="2026-12-29T21:01:00+08:00")
        old=dict(sale_day="2026-12-29",matches=[dict(m,half_goal_selection=pick)])
        new=dict(sale_day="2026-12-29",matches=[dict(m),dict(m,match_no="004"),dict(m,home="C")])
        retain_half_goal_locks(new,old)
        self.assertEqual(new["matches"][0]["half_goal_selection"],pick)
        for r in new["matches"][1:]:self.assertNotIn("half_goal_selection",r)
        late=dict(sale_day="2026-12-29",matches=[dict(m,half_goal_selection=dict(pick,locked_at="2026-12-29T22:01:00+08:00"))])
        new=dict(sale_day="2026-12-29",matches=[dict(m)])
        retain_half_goal_locks(new,late)
        self.assertNotIn("half_goal_selection",new["matches"][0])

import unittest
from sync_engine4 import retain_full_goal_locks

class TestFullGoal(unittest.TestCase):
    def test_preserves_only_same_fixture_valid_lock(self):
        m=dict(source_id="503023570",match_no="003",home="A",away="B",kickoff="2026-12-30 02:45")
        pick=dict(version=2,direction="全场大0.5球",predicted_at="2026-12-29T21:00:00+08:00",locked_at="2026-12-29T21:01:00+08:00")
        old=dict(sale_day="2026-12-29",matches=[dict(m,full_goal_selection=pick)])
        new=dict(sale_day="2026-12-29",matches=[dict(m),dict(m,match_no="004"),dict(m,home="C")])
        retain_full_goal_locks(new,old)
        self.assertEqual(new["matches"][0]["full_goal_selection"],pick)
        for r in new["matches"][1:]:self.assertNotIn("full_goal_selection",r)
        late=dict(sale_day="2026-12-29",matches=[dict(m,full_goal_selection=dict(pick,locked_at="2026-12-29T22:01:00+08:00"))])
        new=dict(sale_day="2026-12-29",matches=[dict(m)])
        retain_full_goal_locks(new,late)
        self.assertNotIn("full_goal_selection",new["matches"][0])

from selection_model_reference import apply as apply_references, preserve as preserve_references, FIELD
from copy import deepcopy

class TestSelectionModelReference(unittest.TestCase):
    def test_exact_snapshot_freeze_and_no_wrong_fixture_or_conflicting_probability(self):
        m=dict(source_id="503023570",match_no="003",home="A",away="B",kickoff="2026-12-30 02:45",
            predicted_at="2026-12-29T21:00:00+08:00",prediction={"status":"PREDICTED","modules":{"总进球":{"probabilities":{"0":.035}}}},
            full_goal_selection=dict(version=2,direction="全场大0.5球",predicted_at="2026-12-29T21:00:00+08:00",locked_at="2026-12-29T21:01:00+08:00"))
        def doc(row):return dict(sale_day="2026-12-29",matches=[deepcopy(row)])
        docs={"latest.json":doc(m),"sales/2026-12-29.json":doc(m)}
        apply_references(docs,{},[])
        old=docs["latest.json"];ref=old["matches"][0][FIELD]["full_goal_selection"]
        self.assertAlmostEqual(ref["probability"],.965)
        updated=deepcopy(m);updated["predicted_at"]="2026-12-29T21:10:00+08:00";updated["prediction"]["modules"]["总进球"]["probabilities"]["0"]=.2
        new={"latest.json":doc(updated),"sales/2026-12-29.json":doc(updated)}
        apply_references(new,{"latest.json":old},[])
        self.assertEqual(new["latest.json"]["matches"][0][FIELD]["full_goal_selection"],ref)
        preserve_references(new["latest.json"],old)
        self.assertEqual(new["latest.json"]["matches"][0][FIELD]["full_goal_selection"],ref)
        new={"latest.json":doc(updated),"sales/2026-12-29.json":doc(updated)}
        apply_references(new,{},[dict(m,home="WRONG")])
        self.assertNotIn(FIELD,new["latest.json"]["matches"][0])
        new={"latest.json":doc(updated),"sales/2026-12-29.json":doc(updated)}
        apply_references(new,{},[m])
        self.assertAlmostEqual(new["latest.json"]["matches"][0][FIELD]["full_goal_selection"]["probability"],.965)
        conflict=deepcopy(m);conflict["prediction"]["modules"]["总进球"]["probabilities"]["0"]=.05
        new={"latest.json":doc(updated),"sales/2026-12-29.json":doc(updated)}
        apply_references(new,{},[m,conflict])
        self.assertNotIn(FIELD,new["latest.json"]["matches"][0])

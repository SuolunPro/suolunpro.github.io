import unittest
from sync_engine4 import retain_goal_line_locks

class TestGoalLinePreservation(unittest.TestCase):
    def test_preserve_exact_fixture_only(self):
        m=dict(source_id="503023570",match_no="003",home="A",away="B",kickoff="2026-12-29 02:45")
        pick=dict(version=1,direction="小2.5球",predicted_at="2026-12-28T18:00:00+08:00",locked_at="2026-12-28T18:01:00+08:00")
        old=dict(sale_day="2026-12-28",matches=[dict(m,goal_line_selection=pick)])
        new=dict(sale_day="2026-12-28",matches=[dict(m),dict(m,match_no="006"),dict(m,away="C")])
        retain_goal_line_locks(new,old)
        self.assertEqual(new["matches"][0]["goal_line_selection"],pick)
        self.assertNotIn("goal_line_selection",new["matches"][1])
        self.assertNotIn("goal_line_selection",new["matches"][2])
        other=dict(sale_day="2026-12-29",matches=[dict(m)])
        retain_goal_line_locks(other,old);self.assertNotIn("goal_line_selection",other["matches"][0])

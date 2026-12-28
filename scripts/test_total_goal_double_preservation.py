import unittest
from sync_engine4 import retain_total_goal_double_locks

class TestBTTS(unittest.TestCase):
    def test_preserves_only_same_fixture_valid_lock(self):
        m=dict(source_id="503023570",match_no="003",home="A",away="B",kickoff="2026-12-30 02:45")
        pick=dict(version=1,direction="2、3球",predicted_at="2026-12-29T21:00:00+08:00",locked_at="2026-12-29T21:01:00+08:00")
        old=dict(sale_day="2026-12-29",matches=[dict(m,total_goal_double=pick)])
        new=dict(sale_day="2026-12-29",matches=[dict(m),dict(m,match_no="004"),dict(m,home="C")])
        retain_total_goal_double_locks(new,old)
        self.assertEqual(new["matches"][0]["total_goal_double"],pick)
        for r in new["matches"][1:]:self.assertNotIn("total_goal_double",r)
        late=dict(sale_day="2026-12-29",matches=[dict(m,total_goal_double=dict(pick,locked_at="2026-12-29T22:01:00+08:00"))])
        new=dict(sale_day="2026-12-29",matches=[dict(m)])
        retain_total_goal_double_locks(new,late)
        self.assertNotIn("total_goal_double",new["matches"][0])

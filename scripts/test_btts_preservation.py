import unittest
from sync_engine4 import retain_btts_locks

class TestBTTS(unittest.TestCase):
    def test_preserves_only_same_fixture_valid_lock(self):
        m=dict(source_id="503023570",match_no="003",home="A",away="B",kickoff="2026-12-29 02:45")
        pick=dict(version=1,direction="双方均有进球",predicted_at="2026-12-28T20:00:00+08:00",locked_at="2026-12-28T20:01:00+08:00")
        old=dict(sale_day="2026-12-28",matches=[dict(m,btts_selection=pick)])
        new=dict(sale_day="2026-12-28",matches=[dict(m),dict(m,match_no="004"),dict(m,home="C")])
        retain_btts_locks(new,old)
        self.assertEqual(new["matches"][0]["btts_selection"],pick)
        for r in new["matches"][1:]:self.assertNotIn("btts_selection",r)
        late=dict(sale_day="2026-12-28",matches=[dict(m,btts_selection=dict(pick,locked_at="2026-12-28T22:01:00+08:00"))])
        new=dict(sale_day="2026-12-28",matches=[dict(m)])
        retain_btts_locks(new,late)
        self.assertNotIn("btts_selection",new["matches"][0])

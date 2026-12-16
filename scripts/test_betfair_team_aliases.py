import unittest

from engine4.market_bridge import attach


class BetfairAliases(unittest.TestCase):
    def test_reviewed_away_aliases_and_rejections(self):
        for site, source in (("町田泽维", "町田泽维亚"), ("维特斯", "维迪斯")):
            match = dict(match_no="007", home="Home", away=site,
                         kickoff="2026-12-17 04:00")
            rows = [{"team": team} for team in ("Home", "平局", source)]
            record = dict(match_no="007", status="parsed_unverified",
                          source_timestamp_verified=True, okooo_id="a",
                          source_captured_at="2026-12-16T19:59:00Z",
                          transaction_rows=rows, index_rows=rows)
            self.assertTrue(attach(match, [record])["prematch_verified"])
            self.assertTrue(attach(dict(match, away=source), [record]))
            self.assertIsNone(attach(dict(match, away=site + "青年队"), [record]))
            self.assertIsNone(attach(match, [record, dict(record, okooo_id="b")]))
            for change in (dict(source_timestamp_verified=False),
                           dict(source_captured_at="2026-12-16T20:00:00Z"),
                           dict(index_rows=rows[:2]), dict(match_no="008")):
                self.assertIsNone(attach(match, [dict(record, **change)]))

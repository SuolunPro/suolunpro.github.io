import unittest
from reviewed_sale_aliases import install


class SaleAliases(unittest.TestCase):
    def test_conflicting_id(self):
        aliases = {}
        install(aliases, {'古比斯': 1, '库奥皮奥': 2})
        self.assertNotIn('古比斯', aliases)

    def test_live_gate(self):
        from ops.engine4_live_sale import identity_differences, TEAM_ALIASES, TEAM_IDS
        aliases = TEAM_ALIASES.copy()
        install(aliases, TEAM_IDS)
        time = '2026-12-18 04:00'
        for home, mirror, board in [('中日德兰','斯普利特海杜克','斯海杜克'),
                                    ('北西兰','古比斯','库奥皮奥'),
                                    ('摩纳哥','林肯红魔','红色小鬼')]:
            row = dict(home=home, away=mirror, kickoff=time)
            fixture = (home, board, time)
            self.assertFalse(identity_differences(row, fixture, aliases))
            for key, value in [('home','其他主队'), ('away',mirror+'青年队'), ('kickoff','2026-12-18 04:01')]:
                self.assertIn(key, identity_differences(dict(row, **{key:value}), fixture, aliases))

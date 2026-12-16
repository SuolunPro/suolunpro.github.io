import copy
import unittest
from datetime import datetime

from anti_favorite_double import BJT, KEY, choose, lock_picks, verified_ft

DAY = "2026-12-14"
NOW = datetime(2026, 12, 14, 12, 15, tzinfo=BJT)

def fixture(**changes):
    return dict(dict(match_no="001", source_id="1001", home="Home", away="Away",
        kickoff=f"{DAY} 18:00", predicted_at=f"{DAY}T12:00:00+08:00",
        spf=[2.45, 3.20, 3.02], sp_evidence={"spf": {"captured_at": f"{DAY}T11:59:00+08:00", "source": "qiulaile"}},
        prediction={"status": "PREDICTED", "modules": {"胜平负": {"top1": "胜", "top2": ["胜", "平"],
            "probabilities": {"胜": .43, "平": .29, "负": .28}}}}), **changes)

def docs(row):
    return {key: {"sale_day": DAY, "matches": [copy.deepcopy(row)]} for key in ("latest.json", f"sales/{DAY}.json")}

class AntiFavoriteDoubleTest(unittest.TestCase):
    def test_low_first_and_draw_second(self):
        row=fixture()
        p=choose(row, require_quote_time=True)
        self.assertEqual(p["picks"], ["平", "负"])
        self.assertEqual(p["odds"], [3.2, 3.02])
        ft=row["prediction"]["modules"]["胜平负"]
        ft["probabilities"].update({"胜": .45, "平": .29, "负": .26})
        self.assertIsNone(choose(row, require_quote_time=True))

    def test_only_direction_aligned_formal_a_is_the_alternative(self):
        row=fixture()
        mods=row["prediction"]["modules"]
        mods["胜平负"].update(top1="负",top2=["负","胜"],probabilities={"胜":.3,"平":.2,"负":.5})
        alert={"status":"TRIGGERED","triggered":True,"direction":"主队不败","channels":["A","K"]}
        mods["冷门预警"]=alert
        self.assertEqual(choose(row,require_quote_time=True)["picks"],["平","胜"])
        for k,v in (("direction","主队不胜"),("status","WATCH"),("channels",["D"])):
            mods["冷门预警"]=dict(alert,**{k:v})
            self.assertIsNone(choose(row, require_quote_time=True))

    def test_missing_quote_time_or_sold_fixtures_fail_closed(self):
        self.assertIsNone(choose(fixture(sp_evidence={}), require_quote_time=True))
        self.assertIsNotNone(choose(fixture(sp_evidence={}), require_quote_time=False))
        self.assertIsNone(choose(fixture(early_sale_preview=True), require_quote_time=True))
        self.assertIsNone(choose(fixture(predicted_at=f"{DAY}T18:01:00+08:00"), require_quote_time=True))
        days=docs(fixture())
        lock_picks(days,{},{"001"},NOW,lambda *args:True)
        self.assertNotIn(KEY,days["latest.json"]["matches"][0])
        lock_picks(days,{},set(),NOW,lambda *args:False)
        self.assertNotIn(KEY,days["latest.json"]["matches"][0])

    def test_first_published_direction_and_sp_survive_updates(self):
        snapshot=docs(fixture())
        lock_picks(snapshot,{},{"001"},NOW,lambda *args:False)
        saved=snapshot["latest.json"]["matches"][0][KEY]
        self.assertEqual(saved,snapshot[f"sales/{DAY}.json"]["matches"][0][KEY])
        updated=docs(fixture(spf=[1.40,4.20,6.80]))
        lock_picks(updated,snapshot,{"001"},NOW,lambda *args:True)
        self.assertEqual(updated["latest.json"]["matches"][0][KEY],saved)
        self.assertEqual(updated[f"sales/{DAY}.json"]["matches"][0][KEY],saved)
        reuse_no=docs(fixture(source_id="different"))
        lock_picks(reuse_no,snapshot,{"001"},NOW,lambda *args:True)
        self.assertNotIn(KEY,reuse_no["latest.json"]["matches"][0])

    def test_new_valid_signal_withdraws_without_rewriting_published_record(self):
        before = docs(fixture())
        open_sale = lambda *args: False
        lock_picks(before, {}, {"001"}, NOW, open_sale)
        original = before["latest.json"]["matches"][0][KEY]
        row = fixture(predicted_at=f"{DAY}T12:30:00+08:00")
        row["sp_evidence"]["spf"]["captured_at"] = f"{DAY}T12:29:00+08:00"
        probabilities = row["prediction"]["modules"]["胜平负"]["probabilities"]
        probabilities.update({"胜": .45, "平": .29, "负": .26})
        newer = NOW.replace(hour=13)
        current = docs(row)
        lock_picks(current, before, {"001"}, newer, open_sale)
        withdrawn = current["latest.json"]["matches"][0][KEY]
        self.assertEqual(withdrawn["status"], "WITHDRAWN")
        self.assertEqual(withdrawn["withdrawn_prediction_at"], row["predicted_at"])
        self.assertEqual({k: withdrawn[k] for k in original}, original)
        self.assertEqual(withdrawn, current[f"sales/{DAY}.json"]["matches"][0][KEY])
        probabilities.update({"胜": .43, "平": .29, "负": .28})
        returned = docs(row)
        lock_picks(returned, current, {"001"}, newer, open_sale)
        self.assertEqual(returned["latest.json"]["matches"][0][KEY], withdrawn)

    def test_no_withdrawal_for_closed_sale_stale_quote_or_missing_inputs(self):
        before = docs(fixture())
        lock_picks(before, {}, {"001"}, NOW, lambda *args: False)
        original = before["latest.json"]["matches"][0][KEY]
        row = fixture(predicted_at=f"{DAY}T12:30:00+08:00")
        ordinary = row["prediction"]["modules"]["胜平负"]
        ordinary["probabilities"].update({"胜": .45, "平": .29, "负": .26})
        newer = NOW.replace(hour=13)
        for quote, closed in [(f"{DAY}T12:29:00+08:00", True),
                              (f"{DAY}T11:58:00+08:00", False),
                              (None, False)]:
            row["sp_evidence"]["spf"]["captured_at"] = quote
            current = docs(row)
            lock_picks(current, before, {"001"}, newer, lambda *args: closed)
            self.assertEqual(current["latest.json"]["matches"][0][KEY], original)

    def test_favorite_reversal_cancels_instead_of_replacing_direction(self):
        before = docs(fixture())
        lock_picks(before, {}, {"001"}, NOW, lambda *args: False)
        row = fixture(predicted_at=f"{DAY}T12:30:00+08:00")
        row["sp_evidence"]["spf"]["captured_at"] = f"{DAY}T12:29:00+08:00"
        ordinary = row["prediction"]["modules"]["胜平负"]
        ordinary.update(top1="负", top2=["负", "平"], probabilities={"胜": .26, "平": .30, "负": .44})
        current = docs(row)
        lock_picks(current, before, {"001"}, NOW.replace(hour=13), lambda *args: False)
        pick = current["latest.json"]["matches"][0][KEY]
        self.assertEqual(pick["status"], "WITHDRAWN")
        self.assertEqual(pick["picks"], ["平", "负"])

    def test_only_verified_ninety_minute_result(self):
        row=fixture(result_verification={"status":"VERIFIED"},
                    settlement={"ft":"1:1","scope":"90min_regular_ft","verified_at":f"{DAY}T20:00:00+08:00"})
        self.assertEqual(verified_ft(row),"1:1")
        row["settlement"]["scope"]="aet"
        self.assertIsNone(verified_ft(row))
        row["settlement"]["scope"]="90min_regular_ft"
        row["result_verification"]["status"]="REVIEW"
        self.assertIsNone(verified_ft(row))

if __name__ == "__main__":
    unittest.main()

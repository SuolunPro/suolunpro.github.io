import unittest

from cold_warning_e import advance, evaluate, transition
from publish_engine4_forecast import apply_g1_shadow, local


class GroupETests(unittest.TestCase):
    def test_rounds_and_veto(self):
        state = {}

        def step(g1, h1, collection, baseline=False):
            nonlocal state
            state = advance(state, baseline, dict(g1=g1, h1=h1, market_at=collection), collection, "胜")
            return state["candidate"], state["veto"]

        self.assertEqual(step(True, None, "1"), (False, False))
        self.assertEqual(step(True, None, "1"), (False, False))
        self.assertEqual(step(None, None, None), (False, False))
        self.assertEqual(step(True, False, "2"), (False, False))
        self.assertEqual(step(True, False, "3"), (True, False))
        self.assertEqual(step(None, None, None), (True, False))
        self.assertEqual(step(False, True, "4", baseline=True), (True, True))
        self.assertEqual(step(None, None, None, baseline=True), (True, True))
        self.assertEqual(step(False, False, "5", baseline=True), (True, False))
        self.assertEqual(step(False, True, "6", baseline=True), (True, True))
        self.assertEqual(step(None, None, None), (False, False))
        self.assertEqual(step(None, None, None, baseline=True), (True, False))

    def test_input_quality_and_favorite_alignment(self):
        timestamp = "2026-12-07T12:30:00+08:00"
        at = local(timestamp)
        teams = [{"team": team} for team in ("主队", "平局", "客队")]
        index = [dict(row, jcHotCold=18) for row in teams]
        macau = dict(time="即时", initial="0.90 -0.5/1 0.90", current="0.99 -0.75 0.81")
        row = dict(home="主队", away="客队", sp_evidence={"spf": {"captured_at": timestamp}},
                   market=dict(captured_at=timestamp, asia={"澳门": macau}),
                   bifa=dict(captured_at=timestamp, prematch_verified=True,
                             index_rows=index, transaction_rows=teams))
        home = evaluate(row, "胜", at, local)
        away = evaluate(row, "负", at, local)
        self.assertEqual((home["g1"], home["h1"], away["g1"], away["h1"]),
                         (True, False, False, True))
        row["bifa_collection"] = {"status": "TIMEOUT"}
        self.assertIsNone(evaluate(row, "负", at, local)["h1"])
        macau["time"] = "1天前"
        self.assertIsNone(evaluate(row, "胜", at, local)["g1"])
        row["identity_status"] = "PENDING_VERIFICATION"
        self.assertIsNone(evaluate(row, "胜", at, local).get("ordinary_top1"))


    def test_g1_shadow_keeps_evidence_and_h1(self):
        at = "2026-12-08T19:00:00+08:00"
        evidence = dict(g1=True, h1=False, h5=True, market_at=at)
        baseline = dict(triggered=False, status="NOT_TRIGGERED", channels=[])
        prior = dict(e_group={"streak": 1})
        formal = transition(prior, baseline, evidence, at, "胜", at)
        row = dict(prediction={"modules": {"冷门预警": formal}})
        apply_g1_shadow(row)
        projected = row["prediction"]["modules"]["冷门预警"]
        self.assertFalse(projected["triggered"])
        self.assertEqual(projected["channels"], [])
        self.assertEqual(projected["e_group"], formal["e_group"])
        self.assertTrue(row["prediction"]["cold_cycle_featured_excluded"])

        baseline.update(triggered=True, status="TRIGGERED", channels=["4822"],
                        direction="主队不胜", trigger_top1="胜")
        for veto in (False, True):
            full = transition(formal, baseline, dict(evidence, h1=veto), at, "胜", at)
            row["prediction"]["modules"]["冷门预警"] = full
            apply_g1_shadow(row)
            projected = row["prediction"]["modules"]["冷门预警"]
            self.assertEqual(projected["triggered"], not veto)
            self.assertEqual(projected["channels"], [] if veto else ["4822"])
            self.assertTrue(projected["e_group"]["evidence"]["h5"])

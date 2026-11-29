import copy
import unittest
from datetime import datetime

from publish_engine4_forecast import BJT, prepare_forecast, verify


class ForecastPublicationTests(unittest.TestCase):
    def test_concurrent_verified_results_survive_forecast_publication(self):
        day = "2026-11-29"
        now = datetime(2026, 11, 29, 17, tzinfo=BJT)
        rows = [
            {"match_no": f"{i:03}", "source_id": str(i),
             "kickoff": f"{day} {'13' if i < 3 else '19'}:00",
             "home": f"Home {i}", "away": f"Away {i}",
             "predicted_at": f"{day}T11:00:00+08:00",
             "prediction": {"status": "PREDICTED"}}
            for i in range(1, 5)
        ]
        forecast = {"sale_day": day, "matches": copy.deepcopy(rows)}
        rows[0].update(settlement={"ft": "0:1", "ht": "0:0", "hits": {"score": True}},
                       result_verification={"status": "VERIFIED", "source": "supabase_independent"})
        rows[1].update(settlement={"ft": "1:2", "ht": "0:0"},
                       result_verification={"status": "VERIFIED", "source": "supabase_independent"})
        forecast["matches"][0]["settlement"] = {"ft": "0:1", "ht": "0:0"}
        forecast["matches"][1]["settlement"] = {"ft": "2:2", "ht": "0:0"}
        forecast["matches"][2].update(predicted_at=f"{day}T16:55:00+08:00",
                                      settlement={"ft": "3:3"},
                                      result_verification={"status": "VERIFIED"})
        forecast["matches"][3]["away"] = "Different team"
        baseline = {"sale_day": day, "matches": rows}
        conflicts = set()
        prepared = prepare_forecast(forecast, baseline, now, {"003", "004"}, conflicts)
        published = verify(prepared, baseline, now)
        self.assertEqual(published["001"], rows[0])
        self.assertEqual(published["002"], rows[1])
        self.assertEqual(published["003"]["predicted_at"], f"{day}T16:55:00+08:00")
        self.assertNotIn("settlement", published["003"])
        self.assertNotIn("result_verification", published["003"])
        self.assertEqual(published["004"], rows[3])
        self.assertEqual(conflicts, {(day, "002", "settlement"), (day, "004", "fixture_identity")})

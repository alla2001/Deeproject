"""Offline checks. Run with .venv/Scripts/python -m unittest test_portfolio."""
import asyncio
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from radar import portfolio as p


class PortfolioTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        path = Path(tmp.name)
        config = patch.multiple(p, CACHE=path/"state.json", DB=path/"samples.db")
        config.start()
        self.addCleanup(config.stop)
        self.app = p.Portfolio({})
        self.addCleanup(self.app.db.close)

    def test_growth_and_unavailable_data(self):
        g = next(iter(self.app.games.values()))
        self.assertNotIn("delta", self.app.snapshot()["games"][0])
        g.update(at=p.now()-86400,ccu=12,visits=100)
        self.app.sample([g])
        g.update(at=p.now(),ccu=9,visits=155)
        delta = self.app.snapshot()["games"][0]
        self.assertEqual((delta["delta"],delta["gain"]),(-3,55))

    def test_readonly_queries(self):
        uid = next(iter(self.app.games))
        self.app.games = {uid:self.app.games[uid]}
        async def mock(client,key,game,name,dims):
            self.assertEqual(uid,game)
            if name=="ForwardD1Retention":
                return []
            return [dict(breakdowns=[dict(value="Tablet")] if dims else [],
                         dataPoints=[dict(time="2026-12-22T00:00:00Z",value=6)])]
        with patch.object(p,"metric",mock):
            asyncio.run(self.app.cloud(None,["placeholder"]))
        row = self.app.snapshot()["games"][0]
        self.assertEqual(row["devices"]["2026-12-22"]["Tablet"],6)
        self.assertNotIn("d1",row["daily"]["2026-12-22"])
        self.assertNotIn("placeholder",p.CACHE.read_text())


class FitTests(unittest.TestCase):
    def test_membership_is_not_ownership(self):
        from radar.fit import reason
        self.assertFalse(reason(dict(id=1,creator=['Group',973055822],idea="old list")))
        self.assertTrue(reason(dict(id=2,creator=['User',1001])))
        self.assertTrue(reason(dict(id=3001,creator=['Group',2009])))

    def test_partial_and_invalid_curves(self):
        from radar.fit import buckets
        def point(m,v,day="2026-12-19"):
            return dict(breakdowns=[dict(dimension="SessionTimeBucket",value=str(m*60))],
                        dataPoints=[dict(time=day,value=v)])
        f=buckets([point(0,500),point(10,100),point(20,10,"2026-12-18"),point(30,0)])
        self.assertEqual(f["reached"][10],100)
        self.assertIsNone(f["reached"][20])
        self.assertEqual(f["reached"][30],0)
        self.assertIsNone(buckets([point(0,20),point(10,21)]))

    def test_return_is_not_overall_d1(self):
        from radar.fit import journey
        report=dict(audience="new_players",overview=dict(d1Rate=.5),survival=dict(
            minutes=[0,10,30],eligible=[600,550,510],reached=[600,102,10]))
        self.assertIsNone(journey(report,"2026-12-22",7)["d1S10"])
        report["audienceFit"]=dict(eligible30=510,reached=[510]*31,d1S10=dict(eligible=84,returned=9))
        self.assertEqual(journey(report,"2026-12-22",7)["d1S10"]["returned"],9)
        report["audience"]="all_players"
        self.assertIsNone(journey(report,"2026-12-22",7))


    def test_local_durations(self):
        from radar.fit import duration_fit
        data=dict(version=1,at=1798030397000,days=14,bins=[
            [599999,1,1,1,5],[600000,1,1,1,2],[1200000,1,1,0,2],
            [2400000,1,0,0,1],[1800000,0,0,0,1],[50000,0,0,0,1]])
        r=duration_fit(data)
        self.assertEqual([r["reached"][m] for m in (0,10,20,30)],[11,6,4,2])
        self.assertEqual(r["d1S10"],dict(eligible=4,returned=2))
        self.assertAlmostEqual(r["avg"],14.999991666666666)
        self.assertAlmostEqual(r["from10"],1/3)
        self.assertIsNone(duration_fit(dict(data,bins=[])))


"""Regression tests for Roblox-only Engagement."""
import asyncio
import threading
import unittest
from unittest.mock import patch,Mock
from radar.portfolio import Portfolio


class Engagement(unittest.TestCase):
    def test_group_game_direct_metric_and_partial_update(self):
        game=dict(id=3002,creator=['Group',2008],title='Example',memberGroup=True,
                  daily={'2026-12-20':{'session':4.2}},browserFit={'avg':42})
        p=Portfolio.__new__(Portfolio)
        p.lock=threading.RLock()
        p.games={str(game['id']):game}
        p.cloud_results={}
        p.save=Mock()
        async def metric(client,key,uid,name,breakdown):
            self.assertEqual(uid,'3002')
            if breakdown or name not in ('AverageSessionLengthMinutes','Visits'):
                return []
            value=8.75 if name=='AverageSessionLengthMinutes' else 123
            return [{'dataPoints':[{'time':'2026-12-22T00:00:00Z','value':value}]}]
        with patch('radar.portfolio.metric',metric):
            asyncio.run(p.cloud(None,['test']))
        self.assertEqual(game['daily']['2026-12-22'],{'session':8.75,'visits':123})
        self.assertEqual(game['daily']['2026-12-20']['session'],4.2)
        self.assertEqual(p.cloud_results['3002'],'Updated')
        p.save.assert_called_once()


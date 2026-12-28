import time
import tempfile
import threading
import unittest
from unittest.mock import patch
from pathlib import Path
from types import SimpleNamespace
from radar import auto_sessions as auto
from radar.fit import reason, USER


class Automation(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.enterContext(patch.object(auto,'STATE',Path(self.temp.name)/'state.json'))
        self.games=[dict(id=i,creator=['Group',111],memberGroup=True,title=str(i)) for i in range(1,6)]
        self.games[0]['creator']=['User',USER]
        self.games[4]['memberGroup']=False
        p=SimpleNamespace(lock=threading.RLock(), games={str(g['id']):g for g in self.games},save=lambda:None)
        self.s=auto.Schedule(p,8765)

    def test_access_and_exclusions(self):
        self.s.configure(dict(enabled=True,removed=[4]))
        self.assertFalse(reason(self.games[1]))
        def collect(uid,worker):
            auto.reader.job={}
            return ['imported','editor','unverified'][uid-1]
        with patch.object(auto.reader,'job',{}),patch.object(auto.reader,'collect',side_effect=collect) as read,patch.object(auto.time,'sleep'):
            self.s.sweep()
        self.assertEqual([call.args[0] for call in read.call_args_list],[2,3,1])
        self.assertTrue(reason(self.games[1]))
        self.assertFalse(reason(self.games[2]))
        self.assertGreater(self.s.settings['next'],time.time()+1790)
        self.assertFalse(self.s.status['running'])
        self.s.configure(dict(enabled=False))
        restored=auto.Schedule(self.s.portfolio,8765)
        self.assertFalse(restored.settings['enabled'])
        self.assertEqual(restored.settings['removed'],[4])

    def test_missing_window_stops_batch(self):
        self.s.configure(dict(enabled=True))
        with patch.object(auto.reader,'job',{}),patch.object(auto.reader,'collect',return_value='window') as read:
            self.s.sweep()
        self.assertEqual(read.call_count,1)
        self.assertIn('unavailable',self.s.status['message'])

    def test_browser_automation_defaults_off(self):
        self.assertFalse(self.s.info()['enabled'])
        with patch.object(auto.reader,'collect') as collect:
            self.s.sweep()
            collect.assert_not_called()

    def test_stale_verification(self):
        self.games[1]['verifiedAccess']=time.time()-86401
        self.assertEqual(reason(self.games[1]),'Previously verified group project')
        self.games[1]['memberGroup']=False
        self.assertFalse(reason(self.games[1]))
        self.assertIn(b'Read 3',self.s.page())
        self.assertIn(b'Check 3',self.s.page())


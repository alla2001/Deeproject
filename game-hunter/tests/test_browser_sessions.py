import tempfile
import unittest
from datetime import datetime
from pathlib import Path
from unittest.mock import patch
from radar import browser_sessions as b


class BrowserSessions(unittest.TestCase):
    def test_repeat_import_and_censoring(self):
        now = datetime(2026, 12, 23, 14, 0).timestamp()
        def page(status, duration):
            rows = [[status,'a','Android · Phone','Dec 23, 2026, 1:00 PM',duration,'Town, V29'],
                    ['Ended','b','Windows · Computer','Dec 23, 2026, 1:10 PM','10 min','Town, V29'],
                    ['Ended','c','iOS · Tablet','Dec 23, 2026, 1:55 PM','1 min','Town, V29']]
            return [dict(first=1,last=3,total=3,available=12,rows=rows)]
        with tempfile.TemporaryDirectory() as tmp, patch.object(b,'DB',Path(tmp)/'test.db'), patch.object(b.time,'time',return_value=now):
            b.save(1,page('Active','5 min'))
            r=b.report(1)
            self.assertEqual(r['recent'],1)
            self.assertEqual(r['groups'][0]['counts'],[[2,2],[2,2],[1,1],[0,1],[0,1]])
            b.save(1,page('Ended','30 min'))
            b.save(1,page('Active','5 min'))
            r=b.report(1)
            self.assertEqual(r['total'],3)
            self.assertEqual(r['groups'][0]['avg'],20)
            self.assertEqual(r['groups'][0]['counts'][-1],[1,2])
            curve=b.curves()[1]
            self.assertEqual(curve['eligible'],[2]*31)
            self.assertEqual(curve['reached'][10],2)
            self.assertEqual(curve['reached'][30],1)
            self.assertEqual(curve['avg'],20)
            self.assertNotIn('d1S10',curve)
            self.assertNotIn('meta',b.report(2))

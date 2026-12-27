import runpy
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

preview = runpy.run_path(str(Path(__file__).resolve().parents[1]/'cloud/ghostphone-cloud-worker.py'))['open_agent_media']
class PreviewTest(unittest.TestCase):
    def test_target(self):
        row = dict(device="00000000-0000-4000-8000-000000000001",media="approved.mp4")
        docker=Mock(return_value="127.0.0.1:32793")
        run=Mock(side_effect=[Mock(),Mock(stdout="Row: 0 _id=123"),Mock(stdout="Status: ok\nActivity: com.android.gallery3d/.app.GalleryActivity")])
        with patch.dict(preview.__globals__,docker=docker,subprocess=Mock(run=run)):
            self.assertTrue(preview(row))
            self.assertIn("android.intent.action.VIEW",run.call_args.args[0][-1])
            self.assertIn('ghostphone-cloud-'+row['device'].replace('-',''),docker.call_args.args)
            self.assertIn("content://media/external/video/media/123",run.call_args.args[0][-1])
            with self.assertRaises(ValueError):
                preview(dict(row,media="../unsafe.jpg"))
            self.assertEqual(docker.call_count,3)
if __name__=='__main__': unittest.main()

import os, runpy, time, json, hmac, unittest
from pathlib import Path
from unittest.mock import patch, Mock
from uuid import uuid4

with patch.dict(os.environ,GHOSTPHONE_NODE_ID='test',GHOSTPHONE_VIEWER_SECRET='x'*32,GHOSTPHONE_VIEWER_ORIGIN='https://gateway.invalid'):
    module=runpy.run_path(str(Path(__file__).resolve().parents[1]/'cloud/ghostphone-hd-gateway.py'))
request=module['gallery_request']
class TestGallery(unittest.TestCase):
    def setUp(self):
        self.device=str(uuid4())
        self.payload=dict(persona=self.device,sub=str(uuid4()),node='test',aud='https://gateway.invalid',
                          op='/api/phone/dcim',parameters={},exp=time.time()+45,jti=str(uuid4()))
    def signed(self):
        body=json.dumps(self.payload).encode()
        return body,hmac.digest(b'x'*32,b'gallery-v1.'+body,'sha256').hex()
    def test_scope(self):
        with patch.object(module['worker'],'supabase',return_value=[]) as db,patch('subprocess.run') as run:
            self.assertRaises(ValueError,request,*self.signed())
            self.assertIn(self.payload['sub'],db.call_args.args[0])
            self.assertIn(self.device,db.call_args.args[0])
            run.assert_not_called()
    def test_list_once(self):
        with patch.object(module['worker'],'supabase',return_value=[{'id':self.device}]),patch('subprocess.run',return_value=Mock(stdout=b'foto.jpg\nprivate.txt\n')) as run:
            signed=self.signed()
            self.assertEqual(request(*signed)['files'],[dict(name='foto.jpg',is_video=False)])
            self.assertIn('ghostphone-cloud-'+self.device.replace('-',''),run.call_args.args[0])
            self.assertRaises(ValueError,request,*signed)
            self.assertEqual(run.call_count,2)
    def test_invalid_session(self):
        with patch.object(module['worker'],'supabase') as db:
            self.assertRaises(ValueError,request,self.signed()[0],'')
            self.payload.update(exp=time.time()-1)
            self.assertRaises(ValueError,request,*self.signed())
            db.assert_not_called()
if __name__=='__main__': unittest.main()

class TestGalleryParts(unittest.TestCase):
    def test_reassembly_and_ownership(self):
        assemble=request.__globals__['assemble_gallery_part']
        persona=str(uuid4())
        data=b'a'*(2**21)
        args=dict(transfer=str(uuid4()),index=0,total=len(data)+4)
        self.assertIsNone(assemble('owner',persona,'video.mp4',args,data))
        args['index']=1
        self.assertRaises(ValueError,assemble,'other',persona,'video.mp4',args,b'1234')
        self.assertRaises(ValueError,assemble,'owner',persona,'other.mp4',args,b'1234')
        self.assertRaises(ValueError,assemble,'owner',persona,'video.mp4',args,b'12')
        with assemble('owner',persona,'video.mp4',args,b'1234') as stream:
            self.assertEqual(stream.read(),data+b'1234')
        self.assertNotIn(persona,request.__globals__['GALLERY_PENDING'])

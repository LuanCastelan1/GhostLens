import base64, io, json, runpy, unittest, zipfile
from pathlib import Path

scan = runpy.run_path(str(Path(__file__).resolve().parents[1]/'tools/check-public-credentials.py'))['scan']

def archive(name, content):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf,'w',zipfile.ZIP_DEFLATED) as z:
        z.writestr(name,content)
    return buf.getvalue()

def token(role):
    def encode(obj):
        return base64.urlsafe_b64encode(json.dumps(obj).encode()).rstrip(b'=')
    return b'.'.join([encode({'typ':'JWT'}),encode({'role':role}),b'fixture_only_not_real'])

class Credentials(unittest.TestCase):
    def test_public_key(self):
        scan(token('anon'))
    def test_private_tokens(self):
        for role in ['service_role','authenticated','postgres','supabase_admin']:
            with self.assertRaises(ValueError):
                scan(token(role))
    def test_encoded_installer(self):
        data = archive('bin/data',archive('settings.js',b'wsk_'+b'live_'+b'x'*32))
        with self.assertRaises(ValueError):
            scan(base64.b64encode(data),name='setup.zip.b64')
    def test_private_files(self):
        for name in ['a/.env.local','dump.sql','cert.key','a/.git/config']:
            with self.assertRaises(ValueError):
                scan(archive(name,b'fixture'))
    def test_malformed(self):
        with self.assertRaises(ValueError):
            scan(b'invalid!',name='setup.zip.b64')
    def test_clean(self):
        scan(base64.b64encode(archive('config.js',token('anon'))),name='client.zip.b64')

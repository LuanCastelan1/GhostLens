"""Offline pre-release check. Never print a matched value or execute an installer."""
from pathlib import Path
from zipfile import ZipFile, BadZipFile
import io, re, sys, base64, json, zlib, lzma

PATTERN = re.compile(rb"wsk_(?:live|test)_[A-Za-z0-9_-]{18,}|sb_secret_[A-Za-z0-9_-]{18,}|(?:sk|rk)_(?:live|test)_[A-Za-z0-9_-]{18,}|sk-(?:proj-|or-v1-)?[A-Za-z0-9_-]{25,}|whsec_[A-Za-z0-9_]{20,}|-----BEGIN (?:RSA |OPENSSH |EC )?PRIVATE KEY-----")
MAX_FILE = 128 * 1024 * 1024

JWT = re.compile(rb'eyJ[\w-]{4,2048}\.([\w-]{4,16384})\.[\w-]{12,}')
PRIVATE = re.compile(r'(^|/)(\.env(\..*)?|\.git|[^/]+\.(sql|pem|p12|pfx|key|bak))(/|$)', re.I)

def scan(data, zipped=False, depth=0, budget=None, name=''):
    if PRIVATE.search(name.replace(chr(92), '/')):
        raise ValueError('artefato privado')
    if name.lower().endswith('.zip.b64'):
        data = base64.b64decode(b''.join(data.split()), validate=True)
        zipped = True
    for match in JWT.finditer(data):
        try:
            payload = json.loads(base64.urlsafe_b64decode(match[1]+b'==='))
        except (ValueError, RecursionError):
            continue
        if isinstance(payload, dict) and (payload.get('role') in ('service_role','authenticated','postgres','supabase_admin') or payload.get('session_id')):
            raise ValueError('JWT privado')
    if budget is None:
        budget = [256 * 1024 * 1024]
    if PATTERN.search(data):
        raise ValueError('possível credencial')
    if not zipped and not data.startswith(b'PK\x03\x04'):
        return
    if depth >= 4:
        raise ValueError('ZIP aninhado demais para validar')
    with ZipFile(io.BytesIO(data)) as z:
        for member in z.infolist():
            budget[0] -= member.file_size
            if member.file_size > MAX_FILE or budget[0] < 0:
                raise ValueError('ZIP excede limite de inspeção')
            scan(z.read(member), member.filename.lower().endswith('.zip'), depth+1, budget, member.filename)

def main(root):
    if not (root/'public').is_dir():
        return 1
    failures = 0
    for p in sorted(root.rglob('*')):
        rel = p.relative_to(root)
        if rel.parts[0] in ('.git','node_modules','.vercel','workflows_runninghub','workflows'):
            continue
        if rel.parts[0] == 'public' and p.is_symlink():
            print('Link simbólico público bloqueado',rel)
            failures += 1
            continue
        if p.is_symlink() or not p.is_file():
            continue
        if rel.parts[0] != 'public' and p.suffix.lower() not in {'.html','.js','.cjs','.mjs','.ts','.tsx','.py','.zip'}:
            continue
        try:
            if p.stat().st_size > MAX_FILE:
                raise ValueError('arquivo grande')
            scan(p.read_bytes(), p.suffix.lower()=='.zip', name=rel.as_posix() if rel.parts[0]=='public' else p.name)
        except (ValueError, OSError, RuntimeError, BadZipFile, EOFError, zlib.error, lzma.LZMAError):
            print('Revisão obrigatória: credencial possível ou arquivo não verificável em',rel)
            failures += 1
    return int(failures > 0)

if __name__ == '__main__':
    sys.exit(main(Path(sys.argv[1]).resolve() if len(sys.argv)>1 else Path(__file__).resolve().parents[1]))

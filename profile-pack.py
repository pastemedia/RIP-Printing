"""Extract CMYK data only from the local OEM archives, with original package provenance."""
from pathlib import Path
import re, zipfile, hashlib, json
root=Path('dist/OEM')
catalog=[]
with zipfile.ZipFile('dist/Omega-ICC.zip','w',compression=zipfile.ZIP_DEFLATED,compresslevel=1) as out:
    for archive in sorted(root.glob('*.zip')):
        if '-ECO-' in archive.name:
            mode='Eco-solvent'
        elif '-SUB-' in archive.name:
            mode='Sublimation'
        elif '-UV-DTF-' in archive.name:
            mode='UV DTF'
        elif '-UV-' in archive.name:
            mode='UV'
        else:
            continue
        with zipfile.ZipFile(archive) as z:
            for entry in z.infolist():
                if not entry.filename.lower().endswith(('.icc','.icm')) or entry.file_size>8000000:
                    continue
                data=z.read(entry)
                if data[12:20]!=b'prtrCMYK' or data[36:40]!=b'acsp':
                    continue
                name=Path(entry.filename).name
                label=re.sub('[^a-zA-Z0-9._ -]','_',name)
                dest=f'{len(catalog)+1:02d}-{label}'
                out.writestr(dest,data)
                passes=re.search(r'(\d+)\s*pass',name,re.I)
                catalog.append(dict(file=dest,mode=mode,source=archive.name,sha256=hashlib.sha256(data).hexdigest(),passes=int(passes.group(1)) if passes else None))
Path('profiles.json').write_text(json.dumps(catalog,indent=2)+'\n')
print(len(catalog),'profile entries')

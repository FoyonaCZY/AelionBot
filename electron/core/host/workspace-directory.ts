/** The size and time of a file and, for a web page, of the styles, scripts and images around it. */
export const WORKSPACE_FILE_STATE_SCRIPT = String.raw`
import os,sys,json,pathlib
a=json.load(sys.stdin)
root=pathlib.Path.cwd().resolve()
f=(root/a['path']).resolve()
assert f.is_relative_to(root) and f.is_file(), 'File is outside workspace or missing'
s=f.stat(); count=size=latest=0
if a['assets']:
    for folder,names,files in os.walk(f.parent,followlinks=False):
        names[:]=[n for n in names if not n.startswith('.') and n not in ('node_modules','__pycache__','venv')]
        if len(pathlib.Path(folder).relative_to(f.parent).parts)>=3: names[:]=[]
        for name in files:
            if name.rsplit('.',1)[-1].lower() not in a['assets'] or count>=400: continue
            try: t=os.lstat(os.path.join(folder,name))
            except OSError: continue
            count+=1; size+=t.st_size; latest=max(latest,t.st_mtime_ns)
print(json.dumps({'file':'%d:%d'%(s.st_size,s.st_mtime_ns),'around':'%d:%d:%d'%(count,size,latest) if a['assets'] else ''}))
`;
export const WORKSPACE_DIRECTORY_SCRIPT = String.raw`
import os,sys,json,pathlib,datetime
a=json.load(sys.stdin)
root=pathlib.Path.cwd().resolve()
folder=(root/a['path']).resolve()
assert folder.is_relative_to(root) and folder.is_dir(), 'Directory is outside workspace or missing'
entries=[]
with os.scandir(folder) as iterator:
    for entry in iterator:
        if entry.is_symlink(): continue
        try:
            directory=entry.is_dir(follow_symlinks=False)
            if not directory and not entry.is_file(follow_symlinks=False): continue
            stat=entry.stat(follow_symlinks=False)
            entries.append({'name':entry.name,'path':str((folder/entry.name).relative_to(root)).replace(os.sep,'/'),'kind':'directory' if directory else 'file','size':0 if directory else stat.st_size,'modifiedAt':datetime.datetime.fromtimestamp(stat.st_mtime,datetime.timezone.utc).isoformat()})
            if len(entries)>500: break
        except OSError: continue
entries.sort(key=lambda e:(e['kind']!='directory',e['name'].casefold()))
print(json.dumps({'path':a['path'],'entries':entries[:500],'truncated':len(entries)>500},ensure_ascii=False))
`;

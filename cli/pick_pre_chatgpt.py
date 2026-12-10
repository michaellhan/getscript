"""Pick up to N (argv[1], default 2) pre-ChatGPT posts (before 2022-11-30, 15s+) per sampled creator from study/data/catalogs2/<handle>.txt. Prints study items (group pre_chatgpt) as JSON lines."""
import json, random, glob, os, collections, sys
D='/Users/mhan/projects/ai/scriptcheck/study/data'
T={}
for l in open(f'{D}/transcripts.jsonl'):
    d=json.loads(l); T[d['id']]=d
cat={}; flag={}
for l in open(f'{D}/checks.jsonl'):
    c=json.loads(l)
    if c['group']!='current' or c.get('error') or c['id'] not in T: continue
    u=T[c['id']]['uploader']; cat[u]=c['category']
    h=c.get('headline') or ''; flag[u]='ai' if h=='AI Generated' else 'mixed' if h.startswith('AI') else 'human'
items=[]; have=0
per=int(sys.argv[1]) if len(sys.argv)>1 else 2
for f in sorted(glob.glob(f'{D}/catalogs2/*.txt')):
    u=os.path.basename(f)[:-4]
    if u not in cat: continue
    old=[]
    for line in open(f):
        p=line.strip().split('|')
        if len(p)<4 or p[1]=='NA' or p[1]>='20221130': continue
        try: dur=float(p[2])
        except: dur=0
        if dur>=15: old.append(p)
    if not old: continue
    have+=1
    for p in random.Random(u).sample(old, min(per,len(old))):
        items.append(dict(id='pre_'+p[0], group='pre_chatgpt', category=cat[u], url=f'https://www.tiktok.com/@_/video/{p[0]}', creator=u, creator_now=flag[u]))
print('creators with pre-ChatGPT posts', have, 'items', len(items), collections.Counter(i['creator_now'] for i in items), file=sys.stderr)
random.Random(1).shuffle(items)
for i in items: print(json.dumps(i))

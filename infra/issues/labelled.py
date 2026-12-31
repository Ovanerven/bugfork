# GraphQL search: 1000 results max per query, so split by label and year, sorted by comments.
import json,subprocess,sys,time
from concurrent.futures import ThreadPoolExecutor
Q='''query($q:String!,$c:String){rateLimit{remaining} search(type:ISSUE,query:$q,first:50,after:$c){issueCount pageInfo{hasNextPage endCursor} nodes{... on Issue{url title bodyText createdAt closedAt state stateReason comments{totalCount} reactions{totalCount} labels(first:15){nodes{name}} repository{nameWithOwner stargazerCount primaryLanguage{name} isArchived}}}}}'''
labels=["cannot reproduce","can't reproduce","unable to reproduce","not reproducible","cannot-reproduce","needs reproduction","needs repro","works for me"]
def run(a):
    l,y=a; out=[];c=None;n=0
    for p in range(4):
        cmd=['gh','api','graphql','-f','query='+Q,'-f',f'q=is:issue is:public label:"{l}" created:{y} sort:comments-desc']+(['-f','c='+c] if c else [])
        for t in range(4):
            r=subprocess.run(cmd,capture_output=True,text=True)
            try: s=json.loads(r.stdout)['data']['search']; break
            except Exception: time.sleep(8*(t+1)); s=None
        if not s: print('FAIL',l,y,p,r.stderr[:150],file=sys.stderr);break
        n=s['issueCount']; out+=s['nodes']
        if not s['pageInfo']['hasNextPage']:break
        c=s['pageInfo']['endCursor']
    print(l,y,n,len(out),flush=True); return [dict(x,_label=l) for x in out if x]
jobs=[(l,y) for l in labels for y in ['2022','2023','2024','2025','2026']]
with ThreadPoolExecutor(4) as e: res=[i for r in e.map(run,jobs) for i in r]
u={}
for i in res: u.setdefault(i['url'],i)
json.dump(list(u.values()),open('labelled.json','w')); print('unique',len(u))

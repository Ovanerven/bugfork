import json,subprocess,time
from concurrent.futures import ThreadPoolExecutor
F='''url title bodyText createdAt state stateReason labels(first:15){nodes{name}} comments(last:8){totalCount nodes{authorAssociation bodyText}} closedByPullRequestsReferences(first:3){totalCount nodes{url merged}} repository{nameWithOwner stargazerCount primaryLanguage{name}}'''
def gh(doc,**v):
    cmd=['gh','api','graphql','-f','query='+doc]+[a for k,x in v.items() for a in('-f',f'{k}={x}')]
    for t in range(4):
        r=subprocess.run(cmd,capture_output=True,text=True)
        try:
            d=json.loads(r.stdout)['data']
            if d: return d
        except Exception: pass
        time.sleep(5*(t+1))
    print('FAIL',r.stderr[:120]); return {}
P=['"works locally" production','"only in production"','"works on my machine"','"only happens in docker"','"works on macOS" linux error','"cannot reproduce" timezone','"cannot reproduce" "node version"','"cannot reproduce" postgres','collation error','alpine musl crash','"works in development" 500','TZ RangeError','"invalid time zone"','"after upgrading node" 500','ICU locale server','"after upgrading postgres"','"low memory" allocation failed','"read-only file system" docker error','"behind a proxy" 500 error','"self-hosted" "cannot reproduce"','"cannot reproduce locally"','"different machine" reproduce','"mysql 8" "works on"','DST "daylight saving" error']
jobs=[(p,l) for p in P for l in('TypeScript','JavaScript')]
def s(a):
    p,l=a; d=gh('query($q:String!){search(type:ISSUE,query:$q,first:50){nodes{... on Issue{'+F+'}}}}',q=f'is:issue is:public state:closed reason:completed linked:pr language:{l} created:>=2022-01-01 {p} sort:reactions-desc')
    return (d.get('search') or {}).get('nodes',[])
with ThreadPoolExecutor(6) as e: a=[i for r in e.map(s,jobs) for i in r if i]
L=[i['url'] for i in json.load(open('labelled.json')) if i['repository']['stargazerCount']>=500 and (i['repository']['primaryLanguage'] or {}).get('name') in('TypeScript','JavaScript')]
B=[L[k:k+25] for k in range(0,len(L),25)]
def m(b): 
    d=gh('{'+' '.join(f'i{n}:resource(url:"{u}"){{... on Issue{{{F}}}}}' for n,u in enumerate(b))+'}'); return [x for x in d.values() if x]
with ThreadPoolExecutor(6) as e: c=[i for r in e.map(m,B) for i in r]
u={i['url']:i for i in a+c if i['repository']['stargazerCount']>=300}
json.dump(list(u.values()),open('hunt.json','w'));print('phrase',len(a),'labelled',len(c),'unique',len(u),'fixed by PR',sum(i['closedByPullRequestsReferences']['totalCount']>0 for i in u.values()))

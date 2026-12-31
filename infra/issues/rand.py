# Unbiased sample: every issue created on 100 random days, any "can't reproduce" label, plus its comments.
import json,random,subprocess,time,datetime as D
from concurrent.futures import ThreadPoolExecutor
random.seed(20261231)
L='"cannot reproduce","can\'t reproduce","unable to reproduce","not reproducible","cannot-reproduce","works for me"'
Q='''query($q:String!,$c:String){search(type:ISSUE,query:$q,first:50,after:$c){issueCount pageInfo{hasNextPage endCursor} nodes{... on Issue{url title bodyText createdAt state stateReason labels(first:15){nodes{name}} comments(last:6){totalCount nodes{authorAssociation bodyText}} closedByPullRequestsReferences(first:2){totalCount} repository{nameWithOwner stargazerCount primaryLanguage{name}}}}}}'''
def gql(q,c=None):
    cmd=['gh','api','graphql','-f','query='+Q,'-f','q='+q]+(['-f','c='+c] if c else [])
    for t in range(5):
        r=subprocess.run(cmd,capture_output=True,text=True)
        try:
            return json.loads(r.stdout)['data']['search']
        except Exception: time.sleep(5*(t+1))
    raise SystemExit('fail '+r.stderr[:200])
days=random.sample([D.date(2022,1,1)+D.timedelta(i) for i in range((D.date(2026,12,1)-D.date(2022,1,1)).days)],100)
def day(d):
    q=f'is:issue is:public label:{L} created:{d}'; out=[];c=None
    while 1:
        s=gql(q,c); out+=s['nodes']
        if not s['pageInfo']['hasNextPage']: return s['issueCount'],out
        c=s['pageInfo']['endCursor']
with ThreadPoolExecutor(6) as e: R=list(e.map(day,days))
json.dump([i for _,o in R for i in o if i],open('random.json','w'))
print('found',sum(n for n,_ in R),'got',sum(len(o) for _,o in R))
for y in range(2022,2027): print(y, gql(f'is:issue is:public label:{L} created:{y}')['issueCount'])
print('all time',gql(f'is:issue is:public label:{L}')['issueCount'])

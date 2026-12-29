"""Collect authorised, version-1 event JSON feeds. No scraping or paid APIs."""
import datetime as dt
import json, pathlib, re, sys, unicodedata
from urllib.request import Request, urlopen
from urllib.parse import urlsplit

ROOT = pathlib.Path(__file__).resolve().parent
JST = dt.timezone(dt.timedelta(hours=9))
VENUES = {'castle','festival','dome','orix','cube','nhk','intex','asue'}
TYPES = {'concert','festival','classical','theater','sports','expo','other'}

def valid_url(x):
    return isinstance(x,str) and urlsplit(x).scheme == 'https' and bool(urlsplit(x).hostname) and not urlsplit(x).username

def key(e):
    title = unicodedata.normalize('NFKC',e['title']).lower()
    return (e['date'],e['venue'],re.sub(r'[\s「」『』’\']','',title),e['start'])

def date_ok(x):
    try: return isinstance(x,str) and dt.date.fromisoformat(x).isoformat()==x
    except (ValueError, TypeError): return False

def time_ok(x):
    return isinstance(x,str) and (x=='' or re.fullmatch(r'(?:[01]\d|2[0-3]):[0-5]\d',x) is not None)

def verify(payload, venue, days, today):
    if not isinstance(payload,dict) or payload.get('version')!=1: raise ValueError('version')
    es,cs=payload.get('events'),payload.get('checks')
    if not isinstance(es,list) or len(es)>500 or not isinstance(cs,list) or len(cs)>100: raise ValueError('arrays')
    events,checks=[],[]
    for e in es:
        if not isinstance(e,dict): raise ValueError('event')
        if e.get('venue')!=venue: continue
        if not date_ok(e.get('date')) or not date_ok(e.get('checkedAt')): raise ValueError('date')
        if e['date'] not in days or e['checkedAt']!=today: continue
        if not isinstance(e.get('title'),str) or not e['title'].strip() or len(e['title'])>100 or e.get('type') not in TYPES: raise ValueError('title/type')
        if not time_ok(e.get('start')) or not time_ok(e.get('end')) or not valid_url(e.get('source')): raise ValueError('time/source')
        a=e.get('attendance')
        if a is not None and (type(a) is not int or not 1<=a<=200000): raise ValueError('attendance')
        events.append({k:e.get(k) for k in ('date','venue','title','type','start','end','attendance','source','checkedAt')})
    for c in cs:
        if not isinstance(c,dict): raise ValueError('check')
        if c.get('venue')!=venue: continue
        if not date_ok(c.get('date')) or not date_ok(c.get('checkedAt')): raise ValueError('check date')
        if c['date'] not in days or c['checkedAt']!=today: continue
        if c.get('status') not in ('unconfirmed','not_listed') or not valid_url(c.get('source')): raise ValueError('check status/source')
        checks.append({k:c[k] for k in ('date','venue','status','source','checkedAt')})
    if any(c['status']=='not_listed' and any(e['date']==c['date'] for e in events) for c in checks): raise ValueError('conflicting status')
    return events,checks

def merge(old, batches, now):
    dates={(now.date()+dt.timedelta(days=i)).isoformat() for i in (-1,0,1)}
    events={key(e):e for e in old['events'] if e['date']>=min(dates)}
    checks={(c['date'],c['venue']):c for c in old['checks'] if c['date']>=min(dates)}
    changed=False
    for es,cs in batches:
        for c in cs:
            if c['status']=='not_listed':
                events={k:e for k,e in events.items() if (e['date'],e['venue'])!=(c['date'],c['venue'])}
            checks[(c['date'],c['venue'])]=c
            changed=True
        for e in es:
            events[key(e)]=e
            checks.pop((e['date'],e['venue']),None)
            changed=True
    if not changed: return old
    if len(events)>500 or len(checks)>100: raise ValueError('limit; previous data retained')
    return {'version':1,'updatedAt':now.isoformat(),'events':sorted(events.values(),key=lambda e:(e['date'],e['venue'],e['start'])),'checks':list(checks.values())}

def main():
    now=dt.datetime.now(JST); today=now.date().isoformat()
    days={(now.date()+dt.timedelta(days=i)).isoformat() for i in (-1,0,1)}
    config=json.loads((ROOT/'sources.json').read_text(encoding='utf-8'))
    path=ROOT/'events-shared.json'
    old=json.loads(path.read_text(encoding='utf-8-sig'))
    batches=[]; ok=0; errors=[]
    for source in config['sources']:
        if source.get('enabled') is not True: continue
        venue=source['venue']; u=source.get('url')
        try:
            if venue not in VENUES or not valid_url(u) or not source.get('permission','').strip(): raise ValueError('permission or URL missing')
            with urlopen(Request(u,headers={'User-Agent':'OsakaTaxiDemandNavi/4 (authorised event feed)'}),timeout=20) as response:
                if not valid_url(response.geturl()): raise ValueError('unsafe redirect')
                raw=response.read(2_000_001)
            if len(raw)>2_000_000: raise ValueError('feed too large')
            es,cs=verify(json.loads(raw.decode('utf-8-sig')),venue,days,today)
            if not es and not cs: raise ValueError('no current verified records (not an empty-event assertion)')
            batches.append((es,cs)); ok+=1
        except Exception as exc:
            errors.append(venue+': '+type(exc).__name__);print(errors[-1],file=sys.stderr)
    if not batches:
        print('No authorised current feed data. Previous file retained.',file=sys.stderr)
        return 1
    merged=merge(old,batches,now)
    if merged!=old:
        tmp=path.with_suffix('.tmp')
        tmp.write_text(json.dumps(merged,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
        tmp.replace(path)
    print(f'Feeds updated: {ok}/8; incomplete coverage is not absence of events. Errors: {len(errors)}')
    return 0

if __name__=='__main__': sys.exit(main())

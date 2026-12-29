"""Osaka Taxi Demand Navi: public event schedules, authorised by the operator.
Only event titles, dates, explicitly published times and source links are kept.
No images, contact details, advertising text, guessed attendance or paid APIs.
"""
import datetime as dt
import json, pathlib, re, sys, time, unicodedata
from urllib.request import Request, urlopen
from urllib.parse import urlencode, urljoin, urlsplit
from concurrent.futures import ThreadPoolExecutor
from lxml import html

ROOT=pathlib.Path(__file__).resolve().parent
JST=dt.timezone(dt.timedelta(hours=9))
VENUES={
 'castle':'https://www.osaka-johall.com/event/',
 'festival':'https://www.festivalhall.jp/events/calendar/',
 'dome':'https://www.kyoceradome-osaka.jp/schedule/',
 'orix':'https://www.orixtheater.jp/event/',
 'cube':'https://www.gco.co.jp/event/',
 'nhk':'https://www.nhk-osakahall.jp/event/',
 'intex':'https://www.intex-osaka.com/jp/event/',
 'asue':'https://www.yahataya-park.jp/osaka_arena/schedule/schedule1.html'}
TYPES={'concert','festival','classical','theater','sports','expo','other'}
TIME=r'(?<![\d:])([01]?\d|2[0-3]):([0-5]\d)(?!\d)'
CANCEL=re.compile(r'(公演中止|開催中止|公演延期|開催延期|中止のお知らせ|延期のお知らせ|\[中止\]|【中止】|【延期】|\(中止\)|\(延期\))',re.I)

def norm(x):
    return ' '.join(unicodedata.normalize('NFKC',str(x or '')).split())
EXCLUDED_TITLE = re.compile('JSBC\\s*SNOW\\s*TOWN|期間限定店舗|常設店舗|通常営業|店舗営業|ショップ営業|営業時間要確認|^(?:営業|休館日|休業日|準備日|設営日|撤去日|搬入日|搬出日|会場準備|会場設営|会場撤去|設備点検|メンテナンス|リハーサル|非公開予約)(?:\\s*[（(][^）)]*[）)])?$|(?:設営|撤去|搬入|搬出|準備)のみ$', re.I)
def excluded(title):
    return bool(EXCLUDED_TITLE.search(norm(title)))
def text(e):
    return norm(' '.join(e.itertext())) if hasattr(e,'itertext') else norm(e)
def first(xs):return xs[0] if xs else None
def t(node,xpath):
    x=first(node.xpath(xpath));return text(x) if x is not None else ''
def cl(name):return f'contains(concat(" ",normalize-space(@class)," ")," {name} ")'
def date(y,m,d):return dt.date(int(y),int(m),int(d)).isoformat()
def times(s):
    return list(dict.fromkeys(f'{int(h):02d}:{mi}' for h,mi in re.findall(TIME,norm(s))))
def ranges(s):
    v=norm(s)
    m=re.search(r'(?<![\d:])([01]?\d|2[0-3]):([0-5]\d)\s*[〜～~－–—-]\s*([01]?\d|2[0-3]):([0-5]\d)',v)
    return (f'{int(m[1]):02d}:{m[2]}',f'{int(m[3]):02d}:{m[4]}') if m else ('','')
def labelled(s,label):
    # Assign each time to its closest explicit label. Ambiguous ties are omitted.
    v=norm(s); out=[]
    labels=r'開場|開演|開始|終演|終了|閉場|開館|閉館|受付'
    for tm in re.finditer(TIME,v):
        pre=re.search(r'('+labels+r')(?:時間)?(?:予定)?([ :/／]*)$',v[:tm.start()])
        post=re.match(r'([ ]*)('+labels+r')',v[tm.end():])
        candidates=[]
        if pre:candidates.append((len(pre[2]),pre[1]))
        if post:candidates.append((len(post[1]),post[2]))
        if not candidates:continue
        best=min(c[0] for c in candidates)
        tags={tag for dist,tag in candidates if dist==best}
        if len(tags)==1 and re.fullmatch(label,next(iter(tags))):out.extend(times(tm[0]))
    return list(dict.fromkeys(out))
def genre(title,g='',default='other'):
    s=norm(title+' '+g)
    if re.search('クラシック|交響楽団|オーケストラ|交響曲|室内楽|フィルハーモニー|シンフォニー',s):return 'classical'
    if re.search('野球|バレーボール|バスケット|エヴェッサ|B[.]LEAGUE|卓球|バドミントン|スポーツ大会|チアダンス|CheerDance|サッカー|格闘技|スポーツ',s,re.I):return 'sports'
    if re.search('落語|漫才|演劇|舞台公演|ミュージカル|歌舞伎|お笑い|劇団',s):return 'theater'
    if re.search('音楽フェス|ROCK FESTIVAL|RADIO CRAZY',s,re.I):return 'festival'
    if re.search('展示会|見本市|商談会|EXPO|マルシェ|展覧会',s,re.I):return 'expo'
    if re.search('コンサート|音楽・芸能|音楽|ライブ|LIVE|演奏会|リサイタル',s,re.I):return 'concert'
    return default
def make(v,d,title,kind,start,end,source):
    title=norm(title).strip()
    if not title or len(title)>100:return None
    return {'date':d,'venue':v,'title':title,'type':kind,'start':start,'end':end,'attendance':None,'source':source}
def add(rows,v,d,title,kind,starts,ends,source):
    if not title or len(norm(title))>100:raise ValueError('title missing/too long')
    if excluded(title):return
    for i,s in enumerate(starts or ['']):
        e=make(v,d,title,kind,s,ends[i] if len(ends)==len(starts or ['']) else '',source)
        if e: rows.append(e)
def decode(raw):
    for enc in ('utf-8-sig','cp932','euc_jp'):
        try:return raw.decode(enc)
        except UnicodeError:continue
    raise ValueError('encoding')
def fetch(url):
    # Same official origin only. Public site GET requests; no login / access circumvention.
    h=urlsplit(url).hostname
    if h not in {urlsplit(x).hostname for x in VENUES.values()}:raise ValueError('not official host')
    req=Request(url,headers={'User-Agent':'OsakaTaxiDemandNavi/5.1 (authorised public event schedule)', 'Accept':'text/html,application/json;q=0.9,*/*;q=0.5'})
    with urlopen(req,timeout=20) as r:
        if urlsplit(r.geturl()).hostname not in {h,h.removeprefix('www.'),'www.'+h.removeprefix('www.')}:raise ValueError('redirect outside venue')
        b=r.read(2_000_001)
    if len(b)>2_000_000:raise ValueError('response too large')
    return decode(b)
def dom(url):return html.fromstring(fetch(url))
def days_for(y,m,days):return [d for d in days if d[:7]==f'{y:04d}-{m:02d}']
def marker(docs,expr):
    if not docs.xpath(expr):raise ValueError('page structure changed')

def castle(y,m,days,today):
    v='castle';u=VENUES[v]+f'?ym={y}{m:02d}';p=dom(u)
    marker(p,'//h2[contains(normalize-space(.),"%d年%d月のイベント")]'%(y,m))
    marker(p,'//section[@id="search"]')
    records=[];unknown=set(d for d in days if d<today);cancel=set()
    for el in p.xpath(f'//ul[{cl("event-list-wrap")}]/li'):
        s=t(el,f'.//span[{cl("date-num")}]');title=t(el,f'.//dt[{cl("event-ttl")}]')
        if not re.fullmatch(r'\d{1,2}',s):raise ValueError('unparsed day/dates')
        d=date(y,m,s)
        if d not in days:continue
        if CANCEL.search(title):cancel.add(d);continue
        if not title:unknown.add(d);continue
        starts=[];ends=[]
        for pair in el.xpath(f'.//li[span[{cl("d-ttl")}]]'):
            label=t(pair,f'./span[{cl("d-ttl")}]');val=t(pair,f'./span[{cl("d-txt")}]')
            if label in ('開演','開始','開始時間'):starts.extend(times(val))
            if label in ('終演','終了','終演予定','終了予定'):ends.extend(times(val))
        g=t(el,f'.//li[{cl("event-genre")}]')
        add(records,v,d,title,genre(title,g),starts,ends,u)
    return result(days,records,unknown,cancel,u)

def festival(y,m,days,today):
    v='festival';u=VENUES[v]+f'{y}/{m:02d}/';p=dom(u)
    marker(p,f'//h2[{cl("year-month")}][contains(normalize-space(.),"{y}年{m}月")]')
    cells=p.xpath(f'//table[{cl("tbl-calendar")}]//td[span[{cl("_date")}]]')
    if len(cells)<28:raise ValueError('calendar incomplete')
    records=[];unknown=set();cancel=set()
    for cell in cells:
        n=t(cell,f'./span[{cl("_date")}]')
        if not n.isdigit():continue
        d=date(y,m,n)
        if d not in days:continue
        for el in cell.xpath(f'./div[{cl("program")}]'):
            title=t(el,f'.//p[{cl("_title")}]')
            if CANCEL.search(title):cancel.add(d);continue
            if not title:unknown.add(d);continue
            start=t(el,f'.//p[{cl("_start")}]')
            add(records,v,d,title,genre(title),times(start),[],u)
    return result(days,records,unknown,cancel,u)

def dome(y,m,days,today):
    v='dome';records=[];unknown=set();cancel=set()
    base=VENUES[v]+f'?cat=all&monthId={m}&yearId={y}'
    for u,sky in [(base,False),(base+'&type=skyhall',True)]:
        p=dom(u)
        # explicit event calendar year/month, not link titles from neighbour months
        marker(p,f'//p[{cl("month")}][contains(normalize-space(.),"{m}月")][parent::*[contains(normalize-space(.),"{y}年")]]')
        marker(p,f'//div[{cl("event-list")}]')
        sections=p.xpath(f'//section[{cl("event-box")}]')
        for el in sections:
            m0=re.fullmatch(r'event(\d{4}-\d{2}-\d{2})',el.get('id',''))
            if not m0:raise ValueError('event date')
            d=m0[1]
            if d not in days:continue
            title=t(el,'.//div[@class="top"]/h2') or t(el,'.//div[@class="top"]/h1')
            if CANCEL.search(title):cancel.add(d);continue
            if not title:unknown.add(d);continue
            g=t(el,'.//div[@class="top"]/span')
            txt=t(el,f'.//li[{cl("date")}]')
            st=re.split(r'開始時間\s*:',txt,maxsplit=1)
            value=st[1] if len(st)>1 else ''
            a,b=ranges(value);ss=[a] if a else times(value)
            kind=genre(title,g)
            add(records,v,d,title,kind,ss,[b] if b else [],u)
    return result(days,records,unknown,cancel,base)

def strip_html(s):
    if not s:return ''
    return norm(' '.join(html.fragment_fromstring(str(s),create_parent=True).itertext()))
def orix(y,m,days,today):
    v='orix';u=VENUES[v]+f'?monthId={m}&yearId={y}'
    api=f'https://www.orixtheater.jp/update/event/{y}/{y}{m}event.json'
    items=json.loads(fetch(api))
    if not isinstance(items,list) or any(not isinstance(x,dict) or 'event_date_array' not in x for x in items):raise ValueError('calendar JSON structure')
    records=[];unknown=set();cancel=set()
    for item in items:
        for a in item['event_date_array']:
            try:d=date(*a.split('/'))
            except Exception:raise ValueError('calendar date')
            if d not in days:continue
            if item.get('private_flg') or item.get('reserved_flg'):unknown.add(d);continue
            title=strip_html(item.get('event_title'));sub=strip_html(item.get('event_sub_title'))
            title=norm(title+(' '+sub if sub and sub!=title else ''))
            if CANCEL.search(title):cancel.add(d);continue
            if not title:unknown.add(d);continue
            detail=strip_html(item.get('event_date_detail'))
            # isolate the explicitly dated clause before selecting time labels
            parts=list(re.finditer(r'(?:\d{4}年)?(\d{1,2})月(\d{1,2})日',detail))
            starts=[];ends=[]
            for i,p in enumerate(parts):
                if int(p[1])==m and int(p[2])==int(d[-2:]):
                    clause=detail[p.end():parts[i+1].start() if i+1<len(parts) else len(detail)]
                    starts.extend(labelled(clause,'開演|開始'))
                    ends.extend(labelled(clause,'終演|終了'))
            add(records,v,d,title,genre(title),starts,ends,u)
    return result(days,records,unknown,cancel,u)

def cube(y,m,days,today):
    v='cube';u=VENUES[v]+f'?date={y}{m:02d}'
    records=[];unknown=set();cancel=set();seen=set();nxt=u
    while nxt:
        if nxt in seen or len(seen)>=12:raise ValueError('pagination limit')
        seen.add(nxt);p=dom(nxt);marker(p,f'//div[{cl("event__list")}]')
        selected=t(p,f'//div[{cl("list-item")} and {cl("active")}]/a')
        if selected!=f'{m}月':raise ValueError('month mismatch')
        for el in p.xpath(f'//div[{cl("event-item")}]'):
            title=t(el,f'.//div[{cl("title-inner")}]')
            ds=el.xpath(f'.//td[{cl("date")}]//div[{cl("content")}]')
            if not ds:raise ValueError('missing dates')
            found=[]
            # Each content element is one date, or explicit range within it.
            for block in ds:
                nums=re.findall(r'(\d{1,2})/(\d{1,2})',text(block))
                if not nums:raise ValueError('missing date')
                a=dt.date(y,int(nums[0][0]),int(nums[0][1]))
                b=dt.date(y if int(nums[-1][0])>=a.month else y+1,int(nums[-1][0]),int(nums[-1][1]))
                if (b-a).days>31 or b<a:raise ValueError('unparsed range')
                found.extend((a+dt.timedelta(days=i)).isoformat() for i in range((b-a).days+1))
            for d in set(found).intersection(days):
                if CANCEL.search(title):cancel.add(d);continue
                g=t(el,f'.//span[{cl("cat")}]')
                add(records,v,d,title,genre(title,g),[],[],u)
        nexturl=first(p.xpath('//a[@rel="next"]/@href'))
        nxt=urljoin(nxt,nexturl) if nexturl else None
        if nxt:time.sleep(.5)
    return result(days,records,unknown,cancel,u)

def nhk(y,m,days,today):
    v='nhk';u=VENUES[v];p=dom(u)
    heading=first(p.xpath(f'//h2[{cl("eventh2")}][normalize-space(.)="{y}年{m}月"]'))
    if heading is None:raise ValueError('month not available')
    tables=heading.getparent().xpath(f'.//table[{cl("ta_event")}]')
    if len(tables)!=1:raise ValueError('table not found')
    records=[];unknown=set();cancel=set();last_title='';last_day=None
    for tr in tables[0].xpath('.//tr[td]'):
        td=first(tr.xpath(f'./td[{cl("td_eventDT")}]'))
        if td is None:continue
        n=t(td,'.//strong');m0=re.match(r'^\d{1,2}',n)
        if not m0:raise ValueError('day not found')
        last_day=date(y,m,m0[0])
        title=t(tr,f'./td[not({cl("td_eventDT")})]//p[{cl("fxl")}]')
        if title:last_title=title
        else:title=last_title
        if last_day not in days:continue
        if not title:unknown.add(last_day);continue
        if CANCEL.search(title):cancel.add(last_day);continue
        add(records,v,last_day,title,genre(title),labelled(text(td),'開演|開始'),labelled(text(td),'終演|終了'),u)
    return result(days,records,unknown,cancel,u)

def intex(y,m,days,today):
    v='intex';records=[];unknown=set();cancel=set();u=VENUES[v]
    for d in days:
        q=u+'ajax_search/?event_date='+d.replace('-','')
        try: p=dom(q)
        except Exception as ex:
            print(f'intex {d}: 未確認 ({type(ex).__name__}: {str(ex)[:160]})',file=sys.stderr);unknown.add(d);continue
        grid=first(p.xpath('self::*[@data-total_count] | .//*[@data-total_count]'))
        if grid is None or not grid.get('data-total_count','').isdigit():unknown.add(d);continue
        items=grid.xpath(f'.//div[{cl("grid-item")}]')
        if int(grid.get('data-total_count'))!=len(items):unknown.add(d);continue
        for el in items:
            if d.replace('-','') not in el.get('class','').split():unknown.add(d);continue
            title=t(el,f'.//h3[{cl("event-ttl")}]');g=t(el,f'.//p[{cl("event-tag")}]')
            if CANCEL.search(title):cancel.add(d);continue
            if not title:unknown.add(d);continue
            body=first(el.xpath(f'.//div[{cl("detail-time")}][.//p[{cl("detail-set-ttl")}][contains(.,"開催時間")]]//div[{cl("detail-set-txt")}]'))
            a=b=''
            if body is not None:
                # split HTML line breaks, select explicit date if any
                lines=[norm(x) for x in body.xpath('.//p//text()') if norm(x)]
                dated=False
                for line in lines:
                    dm=re.search(r'(?:(\d{4})年)?(\d{1,2})月(\d{1,2})日',line)
                    if dm:
                        dated=True
                        if int(dm[2])==m and int(dm[3])==int(d[-2:]):a,b=ranges(line);break
                if not dated and len(lines)==1:a,b=ranges(lines[0])
            add(records,v,d,title,genre(title,g),[a] if a else [],[b] if b else [],u+'#'+el.get('id','').removeprefix('show_'))
        time.sleep(.4)
    return result(days,records,unknown,cancel,u)

def asue(y,m,days,today):
    v='asue';u=VENUES[v]+f'?floor=1&select_month={y}-{m:02d}-01';p=dom(u)
    marker(p,f'//p[{cl("month")}][normalize-space(.)="{y}年{m}月"]')
    bodies=p.xpath('//tbody[@day]')
    if len(bodies)<28:raise ValueError('schedule incomplete')
    records=[];unknown=set();cancel=set()
    for row in bodies:
        d=date(y,m,row.get('day'))
        if d not in days:continue
        for cell in row.xpath('./tr[1]/td[position()>2] | ./tr[position()>1]/td'):
            s=text(cell)
            if not s or re.fullmatch(r'[―—ー○〇×\-\s]+',s):continue
            if re.search('準備|撤去|点検|休館|休業|設営|練習|貸切',s):unknown.add(d);continue
            if CANCEL.search(s):cancel.add(d);continue
            g=genre(s)
            if g=='other' and not re.search('大会|選手権|フェス|公演|杯|試合|催事',s):unknown.add(d);continue
            add(records,v,d,s,g,[],[],u)
    return result(days,records,unknown,cancel,u)

def result(days,records,unknown,cancel,source):
    # A positive listing is evidence of an event; a blank/unclear day is not proof of no event.
    return {d:{'events':[r for r in records if r['date']==d],'unknown':d in unknown,'cancelled':d in cancel,'source':source} for d in days}

PARSERS={'castle':castle,'festival':festival,'dome':dome,'orix':orix,'cube':cube,'nhk':nhk,'intex':intex,'asue':asue}

def canonical(s):return re.sub(r'[\W_]+','',norm(s).casefold())
def same(a,b):return canonical(a['title'])==canonical(b['title']) or ('snowtown' in canonical(a['title']) and 'snowtown' in canonical(b['title']))

def merge_day(old,r,d,v,today):
    old=[e for e in old if e['date']==d and e['venue']==v and not excluded(e['title'])]
    current=[e for e in r['events'] if not excluded(e['title'])]; out=[]
    # On an unavailable source retain old entries with their original checkedAt.
    if not current:
        if r['cancelled']:return [],'unconfirmed'
        if old:return old,'unconfirmed'
        return [],'unconfirmed' if r['unknown'] or d<today else 'not_listed'
    for e in current:
        # Preserve prior official/manual known facts only for the same event & identical opening, and do not invent any.
        matches=[o for o in old if same(o,e) and (o['start']==e['start'] or not o['start'] or not e['start'])]
        if len(matches)==1:
            o=matches[0]
            if e['type']=='other' and o.get('type') in TYPES:e['type']=o['type']
            if '営業時間要確認' in o['title']:
                e['title']=o['title']; e['start']=e['end']=''; r['unknown']=True
            # Do not label old start/end/attendance as freshly confirmed when missing in the current source.
        e['checkedAt']=today
        out.append(e)
    # A successful current listing replaces prior snapshots for this venue/date; past and ambiguous pages retain unmatched prior information.
    if (r['unknown'] or d<today) and not r['cancelled']:
        out.extend(o for o in old if not any(same(o,e) for e in current))
    dedup={}
    for e in out:dedup[(canonical(e['title']),e['start'])]=e
    return list(dedup.values()),'unconfirmed' if r['unknown'] else 'listed'

def run(config,old,now):
    today=now.date().isoformat();ds=sorted((now.date()+dt.timedelta(days=i)).isoformat() for i in (-1,0,1))
    months=sorted({(int(d[:4]),int(d[5:7])) for d in ds})
    configured={s['venue']:s for s in config['sources'] if s.get('enabled') is True and s.get('permission')}
    def worker(v):
        r={};healthy=0
        if v not in configured:return v,r,healthy
        for y,m in months:
            days=days_for(y,m,ds)
            try:
                r.update(PARSERS[v](y,m,days,today));healthy+=1
            except Exception as ex:print(f'{v} {y}-{m:02d}: 未確認 ({type(ex).__name__}: {str(ex)[:160]})',file=sys.stderr)
        return v,r,healthy
    data={};health=0
    with ThreadPoolExecutor(max_workers=4) as ex:
        for v,r,h in ex.map(worker,VENUES):data[v]=r;health+=h
    if not health:raise RuntimeError('all venue sources unavailable; previous data retained')
    events=[];checks=[]
    for v in VENUES:
        for d in ds:
            r=data[v].get(d,{'events':[],'unknown':True,'cancelled':False,'source':VENUES[v]})
            es,status=merge_day(old['events'],r,d,v,today)
            events.extend(es)
            if status!='listed':
                checks.append({'date':d,'venue':v,'status':status,'source':r['source'],'checkedAt':today})
            print(d,v,status,len(es),flush=True)
    if len(events)>500 or len(checks)>100:raise ValueError('schema limit')
    return {'version':1,'updatedAt':now.isoformat(),'events':sorted(events,key=lambda e:(e['date'],e['venue'],e['start'],e['title'])),'checks':checks}

def main():
    conf=json.loads((ROOT/'sources.json').read_text(encoding='utf-8-sig'))
    path=ROOT/'events-shared.json';old=json.loads(path.read_text(encoding='utf-8-sig'))
    data=run(conf,old,dt.datetime.now(JST))
    tmp=path.with_suffix('.tmp');tmp.write_text(json.dumps(data,ensure_ascii=False,indent=2)+'\n',encoding='utf-8');tmp.replace(path)

if __name__=='__main__':main()

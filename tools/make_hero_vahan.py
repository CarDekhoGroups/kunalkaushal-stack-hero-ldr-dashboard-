"""Build dashboard/data/hero_vahan.json (Vahan Gap tab) from the BD Contribution pipeline.

Input : <BD Contribution>/pipeline/hero_bd_join.json and asof.json (built by build_contrib.py there).
Output: dashboard/data/hero_vahan.json - counts only, no personal data:
  mk  : [[vahan_state, market], ...]                  markets (a city / RTO group, or "Rest of <state>")
  v   : [[mk, month_idx, ICE_regs, EV_regs], ...]     Hero registrations on Vahan
  map : {"<state>|<city>" normalised: mk}             our lead city -> market (same matching as the contribution site)
  st  : {"<state>" normalised: vahan_state}

Run after each Vahan month update in BD Contribution:
  python tools/make_hero_vahan.py ["C:/Users/.../Desktop/BD Contribution/pipeline"]
"""
import json, os, re, sys
from datetime import datetime

HERE = os.path.dirname(os.path.abspath(__file__))
DEFAULT_SRC = os.path.join(os.path.expanduser('~'), 'Desktop', 'BD Contribution', 'pipeline')
OUT = os.path.join(HERE, '..', 'dashboard', 'data', 'hero_vahan.json')


def norm(s):
    s = str(s or '').lower().replace('&', ' and ')
    return re.sub(r'[^a-z0-9]+', '', s)


def main():
    src = sys.argv[1] if len(sys.argv) > 1 else DEFAULT_SRC
    d = json.load(open(os.path.join(src, 'hero_bd_join.json'), encoding='utf-8'))
    asof = json.load(open(os.path.join(src, 'asof.json'), encoding='utf-8'))
    if d.get('oem') != 'Hero':
        sys.exit('not the Hero join file')
    months = d['months']                                   # ['2026-08', ...]
    mi = {m: i for i, m in enumerate(months)}

    mk, mkx, v = [], {}, {}
    for st, market, mo, fuel, _l, _r, regs in d['rows']:
        k = (st, market)
        if k not in mkx:
            mkx[k] = len(mk); mk.append([st, market])
        e = v.setdefault((mkx[k], mi[mo]), [0, 0])
        e[0 if fuel == 'ICE' else 1] += regs

    cmap, smap, clash = {}, {}, 0
    for bd_state, bd_city, market, _method in d['bdc']:
        # the market's own state (a city may sit in a market of the same state only)
        cand = [i for (s, m), i in mkx.items() if m == market and norm(s) == norm(bd_state)]
        if not cand:
            cand = [i for (s, m), i in mkx.items() if m == market]
        if not cand:
            continue
        key = norm(bd_state) + '|' + norm(bd_city)
        if key in cmap and cmap[key] != cand[0]:
            clash += 1
        cmap[key] = cand[0]
        smap[norm(bd_state)] = mk[cand[0]][0]
    for s, _m in mk:
        smap.setdefault(norm(s), s)

    out = {
        'oem': 'Hero', 'fuel_note': 'ICE only in the tab (Hero leads have no EV; Vida EV registrations kept for reference)',
        'from': months[0] + '-01', 'through': asof['data_end'], 'updated': asof['updated'],
        'built': datetime.now().strftime('%Y-%m-%d %H:%M'),
        'months': months, 'mk': mk,
        'v': [[k[0], k[1], e[0], e[1]] for k, e in sorted(v.items())],
        'map': cmap, 'st': smap,
    }
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, 'w', encoding='utf-8') as f:
        json.dump(out, f, ensure_ascii=False, separators=(',', ':'))
    ice = sum(e[0] for e in v.values()); ev = sum(e[1] for e in v.values())
    print('months', months, '| through', asof['data_end'], '| markets', len(mk), '| city keys', len(cmap),
          '| ICE regs', ice, '| EV regs', ev, '| key clashes', clash, '|', os.path.getsize(OUT) // 1024, 'KB')


if __name__ == '__main__':
    main()

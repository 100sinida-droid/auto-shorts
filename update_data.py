"""손품협회 data.js 매일 갱신 스크립트

국토교통부 실거래가 공개시스템(rt.molit.go.kr)에서 서울·경기·인천 아파트 매매
최근 1년치 CSV를 받아, data.js 에 있는 5,000개 단지의
거래건수·대표면적·월별 중위가·최근 거래·준공연도·도로명만 새로 계산합니다.
지도 좌표와 유튜브 영상은 그대로 둡니다. 인증키는 필요 없습니다.

실행: pip install requests
      python update_data.py
"""
import datetime as dt
import re
import statistics
import sys
import time
from collections import Counter, defaultdict

import requests; from contextlib import suppress

BASE = "https://rt.molit.go.kr"
SIDO = [("11000", "서울특별시", "서울"), ("41000", "경기도", "경기"), ("28000", "인천광역시", "인천")]
SHORT2FULL = {s: f for _, f, s in SIDO}
DATA_JS = "data.js"


def fetch_csv(sess, code, name, frm, to):
    data = [
        ("srhThingNo", "A"), ("srhDelngSecd", "1"), ("srhAddrGbn", "1"), ("srhLfstsSecd", "1"),
        ("sidoNm", name), ("sggNm", "전체"), ("emdNm", "전체"), ("loadNm", ""), ("areaNm", "전체"),
        ("hsmpNm", ""), ("hsmpNm", ""), ("hsmpNm", ""), ("mobileAt", ""),
        ("srhFromDt", frm), ("srhToDt", to), ("srhNewRonSecd", ""), ("srhSidoCd", code),
        ("srhSggCd", ""), ("srhEmdCd", ""), ("srhRoadNm", ""), ("srhLoadCd", ""), ("srhHsmpCd", ""),
        ("srhArea", ""), ("srhFromAmount", ""), ("srhToAmount", ""),
    ]
    for attempt in range(6):
        try:
            r = sess.post(f"{BASE}/pt/xls/ptXlsCSVDown.do", data=data, timeout=(20, 300))
            r.raise_for_status()
            for enc in ("euc-kr", "cp949", "utf-8"):
                try:
                    text = r.content.decode(enc)
                except UnicodeDecodeError:
                    continue
                if "시군구" in text:
                    return text
            raise RuntimeError("CSV 형식을 읽지 못함")
        except Exception as e:  # noqa: BLE001
            print(f"  {name} 재시도 {attempt + 1}/6: {e}")
            time.sleep(30)
    raise RuntimeError(f"{name} 자료를 받지 못했습니다")


def parse(text):
    rows = []
    for line in text.splitlines():
        line = line.strip()
        if re.match(r'^"\d+","', line):
            c = line[1:-1].split('","')
            if len(c) >= 18 and c[16] == "-" and c[11] != "-" and c[5]:
                rows.append(c)
    return rows


def won(c):
    return int(c[9].replace(",", ""))


def summarize(rows):
    bands = Counter(round(float(c[6])) for c in rows)
    band = bands.most_common(1)[0][0]
    months = defaultdict(list)
    for c in rows:
        if abs(float(c[6]) - band) <= 1.5:
            months[c[7]].append(won(c))
    series = ",".join(f"{m[2:]}:{round(statistics.median(v))}" for m, v in sorted(months.items()))
    recent = sorted(rows, key=lambda c: c[7] + c[8].zfill(2), reverse=True)[:6]
    recent_s = ",".join(f"{c[7][2:]}{c[8].zfill(2)}:{float(c[6]):.1f}:{c[11]}:{won(c)}" for c in recent)
    built = Counter(c[14] for c in rows).most_common(1)[0][0]
    roads = Counter(c[15] for c in rows if c[15] and c[15] != "-")
    road = roads.most_common(1)[0][0] if roads else ""
    return len(rows), band, series, recent_s, built, road


def main():
    src = open(DATA_JS, encoding="utf-8").read()
    m_cx = re.search(r"complexes: `(.*?)`", src, re.S)
    if not m_cx:
        sys.exit("data.js 에서 complexes 를 찾지 못했습니다")
    lines = m_cx.group(1).split("\n")

    today = dt.date.today()
    frm = (today - dt.timedelta(days=365)).isoformat()
    to = today.isoformat()
    sess = requests.Session()
    sess.headers["User-Agent"] = "Mozilla/5.0 (sonpum data updater)"
    with suppress(Exception): sess.get(f"{BASE}/pt/xls/xls.do?mobileAt=", timeout=(20, 60))

    groups = defaultdict(list)
    for code, name, short in SIDO:
        rows = parse(fetch_csv(sess, code, name, frm, to))
        print(f"{short}: 유효 거래 {len(rows):,}건")
        if len(rows) < 1000:
            sys.exit(f"{short} 거래가 너무 적어 data.js 를 바꾸지 않았습니다")
        for c in rows:
            groups[(c[1], c[5].replace("|", " ").replace("`", "'"))].append(c)
        time.sleep(3)

    out, hit = [], 0
    for line in lines:
        c = line.split("|")
        key = (SHORT2FULL[c[1]] + " " + c[2], c[0])
        rows = groups.get(key)
        if rows:
            cnt, band, series, recent, built, road = summarize(rows)
            c[3], c[4], c[5], c[6], c[7], c[8] = built, road.replace("|", " ").replace("`", "'"), str(cnt), str(band), series, recent
            hit += 1
        out.append("|".join(c))
    print(f"단지 {len(lines):,}곳 중 {hit:,}곳 갱신")
    if hit < len(lines) * 0.8:
        sys.exit("갱신된 단지가 너무 적어 data.js 를 바꾸지 않았습니다")

    body = "\n".join(out)
    new = src[:m_cx.start(1)] + body + src[m_cx.end(1):]
    new = re.sub(r'updated: "[^"]*"', f'updated: "{to}"', new, count=1)
    new = re.sub(r"계약일 \d{4}-\d{2}-\d{2}~\d{4}-\d{2}-\d{2}", f"계약일 {frm}~{to}", new, count=1)
    with open(DATA_JS, "w", encoding="utf-8") as f:
        f.write(new)
    print(f"{DATA_JS} 저장 완료 ({to})")


if __name__ == "__main__":
    main()

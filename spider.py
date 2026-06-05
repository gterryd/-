import os
import re
import time
import requests
from bs4 import BeautifulSoup
from urllib.parse import urljoin, urldefrag, urlparse, parse_qs

MOODLE_SESSION = "YOUR_MOODLE_SESSION_COOKIE_HERE"
COURSE_ID = "0000"

BASE = "https://courses.example.edu.cn"
OUT_DIR = "quiz_output"
KEYWORD = "计入平时成绩"

session = requests.Session()
session.cookies.set("MoodleSession", MOODLE_SESSION, domain="courses.example.edu.cn")
session.headers.update({
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
                  "(KHTML, like Gecko) Chrome/120.0 Safari/537.36"
})


def get(url):
    r = session.get(url, timeout=20, allow_redirects=True)
    r.encoding = "utf-8"
    return r


def post(url, data):
    r = session.post(url, data=data, timeout=20, allow_redirects=True)
    r.encoding = "utf-8"
    return r


def safe_name(s):
    return re.sub(r'[\\/:*?"<>|\r\n\t]+', "_", s).strip()[:80]


def form_data_from(form):
    data = {}
    for inp in form.find_all("input"):
        t = (inp.get("type") or "text").lower()
        n = inp.get("name")
        if not n or t in ("submit", "button", "image", "reset"):
            continue
        if t in ("checkbox", "radio"):
            continue
        data[n] = inp.get("value", "")
    for sel in form.find_all("select"):
        n = sel.get("name")
        if not n:
            continue
        opt = sel.find("option", selected=True) or sel.find("option")
        data[n] = opt.get("value", "") if opt else ""
    for ta in form.find_all("textarea"):
        n = ta.get("name")
        if n:
            data[n] = ta.get_text()
    return data


def fetch_course_activities():
    url = f"{BASE}/course/view.php?id={COURSE_ID}"
    html = get(url).text
    soup = BeautifulSoup(html, "lxml")
    if soup.title and "登录" in soup.title.text:
        raise SystemExit("Cookie 失效，请重新复制 MoodleSession")
    acts = []
    for li in soup.select("li.activity"):
        a = li.select_one("a.aalink, a")
        if not a or not a.get("href"):
            continue
        href = a["href"]
        if "/mod/" not in href:
            continue
        name_tag = a.select_one(".instancename")
        name = name_tag.get_text(" ", strip=True) if name_tag else a.get_text(" ", strip=True)
        name = re.sub(r"\s+", " ", name).replace("访问的链接", "").strip()
        mtype = re.search(r"/mod/([^/]+)/", href)
        mtype = mtype.group(1) if mtype else ""
        acts.append({"name": name, "url": href, "type": mtype})
    return acts


def start_or_continue_attempt(quiz_view_url):
    r = get(quiz_view_url)
    soup = BeautifulSoup(r.text, "lxml")

    cont = soup.select_one("a[href*='/mod/quiz/attempt.php']")
    if cont:
        return cont["href"]

    form = soup.find("form", action=re.compile(r"startattempt\.php"))
    if form:
        data = form_data_from(form)
        r2 = post(urljoin(BASE, form.get("action")), data)
        if "/mod/quiz/attempt.php" in r2.url:
            return r2.url
        s2 = BeautifulSoup(r2.text, "lxml")
        form2 = s2.find("form", action=re.compile(r"startattempt\.php"))
        if form2:
            data2 = form_data_from(form2)
            r3 = post(urljoin(BASE, form2.get("action")), data2)
            if "/mod/quiz/attempt.php" in r3.url:
                return r3.url
        cont2 = s2.select_one("a[href*='/mod/quiz/attempt.php']")
        if cont2:
            return cont2["href"]
    return None


def collect_attempt_pages(first_page_html, first_url):
    soup = BeautifulSoup(first_page_html, "lxml")
    urls = []
    for btn in soup.select("a.qnbutton, a[href*='/mod/quiz/attempt.php']"):
        href = btn.get("href", "")
        if "/mod/quiz/attempt.php" not in href:
            continue
        clean = urldefrag(urljoin(BASE, href))[0]
        if clean not in urls:
            urls.append(clean)
    base_clean = urldefrag(first_url)[0]
    if base_clean not in urls:
        urls.insert(0, base_clean)

    def page_key(u):
        q = parse_qs(urlparse(u).query)
        return int(q.get("page", ["0"])[0])
    urls.sort(key=page_key)
    return urls


def fill_and_submit_page(page_url, is_last):
    html = get(page_url).text
    soup = BeautifulSoup(html, "lxml")
    form = soup.find("form", id="responseform") or soup.find("form", action=re.compile("processattempt"))
    if not form:
        return None

    data = form_data_from(form)

    radio_pick = {}
    for inp in form.find_all("input", {"type": "radio"}):
        n = inp.get("name")
        v = inp.get("value", "")
        if not n or v in ("-1", ""):
            continue
        if n not in radio_pick:
            radio_pick[n] = v
    data.update(radio_pick)

    cb_pick = {}
    for inp in form.find_all("input", {"type": "checkbox"}):
        n = inp.get("name")
        if not n or n in data:
            continue
        if n not in cb_pick:
            cb_pick[n] = inp.get("value", "1")
    data.update(cb_pick)

    this_page = parse_qs(urlparse(page_url).query).get("page", ["0"])[0]
    data["thispage"] = this_page
    data["nextpage"] = "-1" if is_last else str(int(this_page) + 1)
    data.pop("finishattempt", None)

    action = form.get("action") or ""
    return post(urljoin(BASE, action), data)


def finish_attempt(summary_url):
    html = get(summary_url).text
    soup = BeautifulSoup(html, "lxml")
    form = soup.find("form", action=re.compile("processattempt"))
    if not form:
        return None
    data = form_data_from(form)
    data["finishattempt"] = "1"
    action = form.get("action")
    return post(urljoin(BASE, action), data)


def parse_review_questions(html):
    soup = BeautifulSoup(html, "lxml")
    blocks = []
    for q in soup.select("div.que"):
        qtext_tag = q.select_one(".qtext")
        qtext = qtext_tag.get_text("\n", strip=True) if qtext_tag else ""
        opts = []
        for opt in q.select(".answer > div"):
            txt = opt.get_text(" ", strip=True)
            if txt:
                opts.append(txt)
        right_tag = q.select_one(".rightanswer")
        right = right_tag.get_text(" ", strip=True) if right_tag else ""
        blocks.append({"q": qtext, "opts": opts, "right": right})
    return blocks


def crawl_review_all_pages(review_url):
    html = get(review_url).text
    soup = BeautifulSoup(html, "lxml")
    urls = [urldefrag(review_url)[0]]
    for a in soup.select("a[href*='/mod/quiz/review.php']"):
        href = urldefrag(urljoin(BASE, a["href"]))[0]
        if href not in urls:
            urls.append(href)

    def page_key(u):
        q = parse_qs(urlparse(u).query)
        return int(q.get("page", ["0"])[0])
    urls.sort(key=page_key)

    all_blocks = []
    seen = set()
    for u in urls:
        if u in seen:
            continue
        seen.add(u)
        ph = get(u).text
        all_blocks.extend(parse_review_questions(ph))
        time.sleep(0.4)
    return all_blocks


def crawl_quiz(activity):
    name = safe_name(activity["name"])
    print(f"\n[处理] {name}")
    out_path = os.path.join(OUT_DIR, f"{name}.txt")

    attempt_url = start_or_continue_attempt(activity["url"])
    if not attempt_url:
        with open(out_path, "w", encoding="utf-8") as f:
            f.write(f"# {activity['name']}\n来源: {activity['url']}\n\n[无法开启试答]\n")
        print("    无法开启试答，跳过")
        return

    q = parse_qs(urlparse(attempt_url).query)
    attempt_id = q.get("attempt", [""])[0]
    cmid = q.get("cmid", [""])[0]
    print(f"    attempt={attempt_id} cmid={cmid}")

    first_html = get(attempt_url).text
    page_urls = collect_attempt_pages(first_html, attempt_url)
    print(f"    共 {len(page_urls)} 页，逐页随机作答中...")

    for i, purl in enumerate(page_urls):
        is_last = i == len(page_urls) - 1
        fill_and_submit_page(purl, is_last)
        time.sleep(0.4)

    summary_url = f"{BASE}/mod/quiz/summary.php?attempt={attempt_id}&cmid={cmid}"
    print("    提交交卷...")
    finish_attempt(summary_url)
    time.sleep(0.6)

    review_url = f"{BASE}/mod/quiz/review.php?attempt={attempt_id}&cmid={cmid}"
    print("    抓取答案页...")
    blocks = crawl_review_all_pages(review_url)

    with open(out_path, "w", encoding="utf-8") as f:
        f.write(f"# {activity['name']}\n来源: {activity['url']}\n复习页: {review_url}\n\n")
        if not blocks:
            f.write("[未解析到题目，可能老师未开放复习或答案显示]\n")
        for i, b in enumerate(blocks, 1):
            f.write(f"\n【第{i}题】\n{b['q']}\n")
            for o in b["opts"]:
                f.write(f"  {o}\n")
            if b["right"]:
                f.write(f"正确答案: {b['right']}\n")
    print(f"    完成，共 {len(blocks)} 题 -> {out_path}")


def main():
    os.makedirs(OUT_DIR, exist_ok=True)
    acts = fetch_course_activities()
    targets = [a for a in acts if a["type"] == "quiz" and KEYWORD in a["name"]]
    print(f"共 {len(acts)} 个活动，匹配"{KEYWORD}"的测验 {len(targets)} 个")
    for a in targets:
        print(f"  - {a['name']}")

    for a in targets:
        try:
            crawl_quiz(a)
            time.sleep(1)
        except Exception as e:
            print(f"出错 {a['name']}: {e}")


if __name__ == "__main__":
    main()

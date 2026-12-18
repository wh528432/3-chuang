# -*- coding: utf-8 -*-
"""积庆新茶小程序 · 静态自检（主包 + 分包）
用法: python tools/lint.py
"""
import os, re, json, sys
from html.parser import HTMLParser

HERE = os.path.dirname(os.path.abspath(__file__))
APP = os.path.join(os.path.dirname(HERE), "miniprogram")
VOID = {"image", "input", "icon", "progress", "switch", "slider", "textarea", "import", "include"}


class P(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.stack = []
        self.err = []

    def handle_starttag(self, tag, attrs):
        if tag in VOID:
            return
        self.stack.append((tag, self.getpos()))

    def handle_startendtag(self, tag, attrs):
        pass

    def handle_endtag(self, tag):
        if tag in VOID:
            return
        if not self.stack:
            self.err.append("多余闭合 </%s> @%s" % (tag, self.getpos()))
            return
        t, pos = self.stack.pop()
        if t != tag:
            self.err.append("标签不匹配 <%s>@%s vs </%s>@%s" % (t, pos, tag, self.getpos()))


def collect_page_dirs():
    dirs = []
    main = os.path.join(APP, "pages")
    if os.path.isdir(main):
        for d in sorted(os.listdir(main)):
            p = os.path.join(main, d)
            if os.path.isdir(p):
                dirs.append(("pages/" + d, p))
    pkg = os.path.join(APP, "packages")
    if os.path.isdir(pkg):
        for root, subdirs, files in os.walk(pkg):
            if "index.wxml" in files:
                rel = os.path.relpath(root, APP).replace("\\", "/")
                dirs.append((rel, root))
    return dirs


def main():
    icons = set(
        re.findall(
            r"\.ic-([a-z0-9\-]+)\{",
            open(os.path.join(APP, "styles", "icons.wxss"), encoding="utf-8").read(),
        )
    )
    problems = []
    pages = collect_page_dirs()

    for label, d in pages:
        f = {e: os.path.join(d, "index." + e) for e in ("wxml", "js", "json", "wxss")}
        for e, p in f.items():
            if not os.path.exists(p):
                problems.append("%s: 缺 index.%s" % (label, e))
        if os.path.exists(f["json"]):
            try:
                json.load(open(f["json"], encoding="utf-8"))
            except Exception as ex:
                problems.append("%s: index.json 非法 %s" % (label, ex))
        if not (os.path.exists(f["wxml"]) and os.path.exists(f["js"])):
            continue
        w = open(f["wxml"], encoding="utf-8").read()
        j = open(f["js"], encoding="utf-8").read()
        for h in set(
            re.findall(
                r'(?:bind|catch)(?:tap|input|change|confirm|submit|longpress|scroll|blur|focus)="([A-Za-z0-9_]+)"',
                w,
            )
        ):
            if not re.search(r"\b" + h + r"\s*[(:]", j):
                problems.append("%s: 事件 %s 在 JS 中不存在" % (label, h))
        for grp in re.findall(r'\bic ([^"\'{}]*)', w):
            for cls in grp.split():
                if cls.startswith("ic-") and cls[3:] not in icons:
                    problems.append("%s: 图标 %s 不存在" % (label, cls))
        for m in re.finditer(r"[\U0001F300-\U0001FAFF\u2600-\u27BF]", w):
            problems.append("%s: WXML 含 emoji %s" % (label, m.group()))
        for m in re.finditer(r'<[a-z\-]+[^>]*wx:for="[^"]*"[^>]*>', w):
            if "wx:key" not in m.group():
                problems.append("%s: wx:for 缺 wx:key -> %s" % (label, m.group()[:50]))
        pr = P()
        pr.feed(w)
        for e in pr.err[:4]:
            problems.append("%s: %s" % (label, e))
        if pr.stack:
            problems.append("%s: 未闭合 %s" % (label, [t for t, _ in pr.stack][:5]))
        for ext in ("wxss",):
            if os.path.exists(f[ext]):
                s = open(f[ext], encoding="utf-8").read()
                for m in re.finditer(r"(?<![\d.\-])(\d+)px\b", s):
                    if m.group(1) != "0":
                        problems.append("%s: WXSS 用了 px %s" % (label, m.group()))

    # 分包公共样式
    for root, _, files in os.walk(os.path.join(APP, "packages")):
        for fn in files:
            if fn.endswith(".wxss"):
                p = os.path.join(root, fn)
                s = open(p, encoding="utf-8").read()
                for m in re.finditer(r"(?<![\d.\-])(\d+)px\b", s):
                    if m.group(1) != "0":
                        problems.append("packages/%s: WXSS 用了 px %s" % (fn, m.group()))

    # tab 页同步
    tabs = {"home": 0, "mall": 1, "experience": 2, "community": 3, "member": 4}
    for page, idx in tabs.items():
        p = os.path.join(APP, "pages", page, "index.js")
        if not os.path.exists(p):
            continue
        js = open(p, encoding="utf-8").read()
        if "getTabBar" not in js or f"selected: {idx}" not in js.replace("\n", " "):
            problems.append("%s: 未在 onShow 同步 tabBar selected %d" % (page, idx))

    # app.json 与磁盘一致性
    cfg = json.load(open(os.path.join(APP, "app.json"), encoding="utf-8"))
    registered = set(cfg.get("pages", []))
    for p in registered:
        if not os.path.exists(os.path.join(APP, p + ".wxml")):
            problems.append("app.json: 注册了 %s 但文件不存在" % p)
    for label, d in pages:
        if label.startswith("pages/") and (label + "/index") not in registered:
            problems.append("app.json: %s 有目录但未注册" % label)
    for sp in cfg.get("subPackages", []) or []:
        for pg in sp.get("pages", []):
            full = os.path.join(APP, sp["root"], pg + ".wxml")
            if not os.path.exists(full):
                problems.append("app.json: 分包页面 %s/%s 文件不存在" % (sp["root"], pg))

    print("页面 %d 个 / 图标 %d 个" % (len(pages), len(icons)))
    print("问题 %d 个" % len(problems))
    for p in problems:
        print("  -", p)
    return 1 if problems else 0


if __name__ == "__main__":
    raise SystemExit(main())

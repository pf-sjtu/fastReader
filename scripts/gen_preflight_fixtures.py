#!/usr/bin/env python3
"""
生成提取预检的共享夹具 tests/fixtures/extraction-preflight/cases.json。

前端 tests/preflight.test.ts 与 CLI tests/python/test_preflight_cases.py 读同一份。
正文全部是本脚本里自写的句子，再按「用例想复现的故障」做变形（插入 U+FFFD、
按 pdf.js 方式在字间插空格、追加页眉、合并章节……），不含任何真书文本。
期望值（expect）由构造方式直接给出，不是跑规则得到的——否则夹具就成了规则的回声。

用法：uv run python scripts/gen_preflight_fixtures.py
"""

import json
import random
import re
from pathlib import Path

OUT = Path(__file__).resolve().parents[1] / "tests" / "fixtures" / "extraction-preflight" / "cases.json"

# ---- 自写语料（虚构的「云岭镇」与一个玩具经济学话题）----
ZH = [
    "云岭镇坐落在两条河交汇的地方，清晨的雾气要到九点才会散尽。",
    "老周在渡口摆了三十年的茶摊，他记得每一个常客爱喝的浓淡。",
    "那年秋天的粮价涨得很快，镇上的人开始在门口挂出新的价目牌。",
    "账房先生把算盘拨得噼啪作响，却始终算不清那笔多出来的款子。",
    "学堂的先生说，一件东西值多少钱，不取决于它花了多少力气。",
    "货郎挑着担子走过石桥，担子一头是针线，另一头是孩子们的糖。",
    "有人主张把集市搬到河对岸，理由是那里的地势更高，不怕涨水。",
    "他们花了整整一个冬天讨论渡船的收费，结论却只有短短一行字。",
    "春耕之前，各家把农具搬到院子里晾晒，铁器上的锈迹像淡淡的云。",
    "商会的账本上记着每一笔往来，最早的一页已经被虫蛀得看不清了。",
    "稀缺使人做出取舍，而取舍的代价就是被放弃的下一个最好选择。",
    "市场并不总是出清，价格调整需要时间，信息也很少是完整的。",
    "当供给增加而需求不变时，价格会趋于下降，但幅度取决于弹性。",
    "镇东的磨坊换了新石磨，出粉更细，来磨面的人排到了街口。",
    "孩子们在晒谷场上追逐，惊起了一群正在啄食的麻雀。",
    "船夫唱着没人听得懂的调子，桨声把调子切成均匀的小段。",
    "雨季来临时，山路被冲出深深的沟壑，商队只好改走水路。",
    "县里派来的书吏翻了三天旧档，最后只抄走了一份地契的副本。",
    "边际收益递减并不意味着停止投入，只是提醒人们比较下一单位的得失。",
    "铁匠铺的炉火从不熄灭，夜里远远望去像一颗落在街角的红星。",
    "茶摊旁的老槐树据说比镇子还要年长，树干上刻满了行人的名字。",
    "她把攒下的铜钱数了又数，决定先还清欠药铺的那一小笔账。",
    "年底的庙会上，各行各业的人聚在一起，交换着对来年收成的猜测。",
    "合作之所以困难，是因为每个人都想让别人先付出一点代价。",
    "渡口的告示栏每月更新一次，上面总有人用炭笔添上自己的看法。",
    "他沿着河岸走了很久，才发现那座桥其实一直在他身后不远处。",
    "制度的好坏，往往要在最不顺利的年景里才能看得分明。",
    "夜里风大，窗纸呼呼作响，屋里的油灯却始终没有晃动。",
    "药铺的伙计把当归和黄芪分装成小包，用红线扎好摆上柜台。",
    "他们约定以粮食作为计价的单位，因为粮食人人都需要，也不易作假。",
    "山那边的盐商每年来两次，带来的消息比带来的盐更受欢迎。",
    "课堂上学生们争论着，一个人多得到一份，是否必然意味着另一个人少了一份。",
    "雾散之后，对岸的屋脊露了出来，瓦片在初阳里泛着青灰色的光。",
    "账目清清楚楚地写在纸上，可人们记得的永远是自己吃亏的那几笔。",
    "纺车转动的声音陪着整个村子入睡，也在黎明前悄悄停下。",
    "要理解一个价格，先要问谁在买、谁在卖、他们各自知道些什么。",
    "石板路被磨得发亮，雨天走上去需要格外小心地选择落脚的位置。",
    "镇长在祠堂里宣布了新的章程，台下的议论声却比台上的话更长。",
]

EN = [
    "The harbour town woke slowly, the way a large animal does when it is not hungry.",
    "Margaret kept the ledgers in a drawer that stuck unless you lifted it first.",
    "Prices in the market moved by small steps, each one noticed and none discussed.",
    "He argued that a fair wage was whatever the next employer would be willing to pay.",
    "Every spring the river rose a little further than anyone had planned for.",
    "The clerk copied the figures twice, once in ink and once in his own head.",
    "Trade across the strait depended on the weather far more than on any treaty.",
    "She had learned that most disagreements were about timing rather than substance.",
    "A good institution, he wrote, is one that still works when the people are tired.",
    "The old mill was converted into a school and later into a modest warehouse.",
    "Nobody could say exactly when the custom began, only that it had always been done.",
    "Supply and demand were taught as a pair of scissors, though no one cut anything.",
    "The ferry crossed at dawn and dusk, carrying farmers, goats and the occasional lawyer.",
    "When the harvest failed the merchants raised their prices and the priests raised their voices.",
    "He measured the field twice and still came away with two different answers.",
    "The council met on Tuesdays, mostly to decide where to meet the following week.",
    "In the evenings the lamplighter walked the quay, and the water kept his reflection.",
    "She kept a list of the things she could not afford and was surprised by its brevity.",
    "Scarcity forces a choice, and the choice always has a shadow of what was given up.",
    "The cartographer left the northern coast blank and wrote only the word perhaps.",
]

SHORT_WORDS = (
    "the and of to in it is was for on as at by he we an or if so no up us my me do go be am"
    " old new big red low far day sea map ink tea oil net sun ice ash gap fee tax cap bid"
).split()

CJK_RE = re.compile(r"[぀-ヿ㐀-䶿一-鿿]")


def zh_para(rng, sentences=5):
    return "".join(rng.choice(ZH) for _ in range(sentences))


def zh_text(rng, min_chars, sep="\n"):
    """若干段落，累计不少于 min_chars 个字符。"""
    paras, total = [], 0
    while total < min_chars:
        p = zh_para(rng, rng.randint(3, 6))
        paras.append(p)
        total += len(p) + len(sep)
    return sep.join(paras)


def en_para(rng, sentences=4):
    return " ".join(rng.choice(EN) for _ in range(sentences))


def en_text(rng, min_chars, sep="\n"):
    paras, total = [], 0
    while total < min_chars:
        p = en_para(rng, rng.randint(3, 5))
        paras.append(p)
        total += len(p) + len(sep)
    return sep.join(paras)


def zh_exact(rng, n):
    """正好 n 个字符的中文（按句取，再截断）。"""
    s = ""
    while len(s) < n:
        s += rng.choice(ZH)
    return s[:n]


def inject_fffd(rng, text, count):
    """把 count 个非空白字符原位替换成 U+FFFD（长度不变）。"""
    idx = [i for i, c in enumerate(text) if not c.isspace()]
    for i in rng.sample(idx, count):
        text = text[:i] + "�" + text[i + 1:]
    return text


def space_cjk(text):
    """pdf.js 风格：文本项逐字拼接时在相邻汉字之间插一个空格。"""
    out = []
    for i, c in enumerate(text):
        out.append(c)
        if CJK_RE.match(c) and i + 1 < len(text) and CJK_RE.match(text[i + 1]):
            out.append(" ")
    return "".join(out)


def chapters_zh(rng, n, chars=700, start=1):
    return [{"title": f"第{i}章", "content": zh_text(rng, chars)} for i in range(start, start + n)]


CASES = []


def case(cid, note, fmt, chapters, expect_rules, blocked=False, pdf=None):
    CASES.append({
        "id": cid,
        "note": note,
        "format": fmt,
        "chapters": chapters,
        "pdf": pdf,
        "expect": {"blocked": blocked, "rules": sorted(set(expect_rules))},
    })


def build():
    # ---- 干净样本 ----
    rng = random.Random(1)
    case("clean-zh", "干净的中文书：不应有任何命中", "epub", chapters_zh(rng, 6), [])

    rng = random.Random(2)
    case("clean-en", "干净的英文书", "epub",
         [{"title": f"Chapter {i}", "content": en_text(rng, 1800)} for i in range(1, 7)], [])

    rng = random.Random(3)
    mixed = []
    for i in range(1, 6):
        paras = []
        for _ in range(8):
            paras.append(zh_para(rng, 2) + "使用 Python 处理 CSV 数据，再用 SQL 与 Excel 对照结果。")
        mixed.append({"title": f"第{i}章", "content": "\n".join(paras)})
    case("clean-mixed", "中英混排（词间空格在汉字与字母之间，不是汉字之间）：不应误报空格化", "epub", mixed, [])

    rng = random.Random(4)
    chs = chapters_zh(rng, 3, 800)
    chs.insert(0, {"title": "第0章", "content": inject_fffd(rng, zh_exact(rng, 10000), 3)})
    case("placeholder-few", "1 万字里 3 个 U+FFFD（书里合法的占位符）：不报乱码", "epub", chs, [])

    rng = random.Random(5)
    case("clean-many-chapters", "50 章长度各异的正常书", "epub",
         [{"title": f"第{i}章", "content": zh_text(rng, 400 + (i * 37) % 500)} for i in range(1, 51)], [])

    # ---- 乱码 ----
    rng = random.Random(6)
    chs = chapters_zh(rng, 3, 800)
    chs.insert(0, {"title": "第0章", "content": inject_fffd(rng, zh_exact(rng, 10000), 80)})
    case("garbled-fffd", "一章 1 万字含 80 个 U+FFFD（0.8%）：该章乱码，整书比例不到 2% 不阻断", "epub", chs, ["garbled:0"])

    rng = random.Random(7)
    chs = chapters_zh(rng, 4, 800)
    chs[2]["content"] = zh_exact(rng, 400) + "锟斤拷锟斤拷" + zh_exact(rng, 200) + "烫烫烫烫" + zh_exact(rng, 300) + "锟斤拷"
    case("garbled-mojibake", "典型错码串出现 4 处", "epub", chs, ["garbled:2"])

    rng = random.Random(8)
    chs = [{"title": f"第{i}章", "content": inject_fffd(rng, zh_exact(rng, 1000), 50)} for i in range(1, 5)]
    case("garbled-book", "每章约 5% 替换字符：每章乱码并整书阻断", "text", chs,
         ["garbled:0", "garbled:1", "garbled:2", "garbled:3", "garbledBook"], blocked=True)

    # ---- 空章与过短 ----
    rng = random.Random(9)
    chs = chapters_zh(rng, 5, 700)
    chs[1]["content"] = "  \n\t "
    chs[3]["content"] = ""
    case("empty-chapters", "第 2、4 章是空的", "epub", chs, ["empty:1", "empty:3"])

    rng = random.Random(10)
    chs = chapters_zh(rng, 4, 700)
    chs[1]["content"] = zh_exact(rng, 80)
    chs.append({"title": "Epigraph", "content": " ".join(rng.choice(SHORT_WORDS) for _ in range(40))})
    for i in range(3):
        chs.append({"title": f"第{5 + i}章", "content": zh_text(rng, 700)})
    case("too-short", "一章 80 字、一章 40 词", "epub", chs, ["tooShort:1", "tooShort:4"])

    rng = random.Random(11)
    chs = chapters_zh(rng, 4, 700)
    chs[2]["content"] = zh_exact(rng, 199)
    chs[3]["content"] = zh_exact(rng, 200)
    case("too-short-boundary", "199 字过短、200 字不算", "epub", chs, ["tooShort:2"])

    # ---- CJK 空格化 ----
    rng = random.Random(12)
    chs = chapters_zh(rng, 5, 700)
    spaced = "第 一 章 经 济 学 的 起 源\n" + space_cjk(zh_text(rng, 600))
    chs[2]["content"] = spaced
    case("cjk-spaced-one", "一章被 pdf.js 式空格打散，其余正常：只标这一章", "pdf", chs, ["cjkSpaced:2"],
         pdf={"totalPages": 20, "textPages": 19, "emptyPages": 1})

    rng = random.Random(13)
    chs = [{"title": f"第{i}章", "content": space_cjk(zh_text(rng, 700))} for i in range(1, 5)]
    case("cjk-spaced-book", "全书都被打散：逐章命中并给出整书警告", "pdf", chs,
         ["cjkSpaced:0", "cjkSpaced:1", "cjkSpaced:2", "cjkSpaced:3", "cjkSpacedBook"],
         pdf={"totalPages": 20, "textPages": 20, "emptyPages": 0})

    # ---- 重复页眉页脚 ----
    rng = random.Random(14)
    chs = []
    for i in range(1, 13):
        paras = []
        for k in range(4):
            if k % 2 == 0:
                paras.append(f"云岭纪事 · 内部资料 第{i * 10 + k}页")
            paras.append(zh_para(rng, 3))
        chs.append({"title": f"第{i}章", "content": "\n".join(paras)})
    case("header-text", "每章两处相同的页眉行（数字归一后相同，共 24 次）", "epub", chs, ["repeatedHeader"])

    rng = random.Random(15)
    chs = []
    page = 0
    for c in range(1, 4):
        pages = []
        for _ in range(20):
            page += 1
            pages.append(f"云岭纪事 第{page}页 " + zh_para(rng, 3))
        chs.append({"title": f"第{c}章", "content": "\n\n".join(pages)})
    case("header-pdf", "PDF 每页开头是短页眉（pdf.js 不换行，页眉短于 30 字）", "pdf", chs, ["repeatedHeader"],
         pdf={"totalPages": 60, "textPages": 60, "emptyPages": 0})

    rng = random.Random(16)
    chs = []
    for c in range(1, 4):
        pages = [zh_para(rng, 3) for _ in range(20)]
        chs.append({"title": f"第{c}章", "content": "\n\n".join(pages)})
    case("header-pdf-clean", "PDF 每页正文各不相同：不应命中页眉", "pdf", chs, [],
         pdf={"totalPages": 60, "textPages": 60, "emptyPages": 0})

    rng = random.Random(17)
    chs = []
    for i in range(1, 11):
        lines = [f"Chapter {i}", en_para(rng, 3), "* * *", "“Okay.”", en_para(rng, 3), "Okay.", "Yes.", en_para(rng, 3),
                 "* * *", "Okay.", en_para(rng, 3)]
        chs.append({"title": f"Chapter {i}", "content": "\n".join(lines)})
    case("fiction-repeats", "标题行、分隔符、短对白多次重复：都不是页眉", "epub", chs, [])

    # ---- 切章异常 ----
    rng = random.Random(18)
    case("no-split", "整本一章、5 万字以上", "text",
         [{"title": "全文", "content": en_text(rng, 50200)}], ["noSplit"])

    rng = random.Random(19)
    chs = chapters_zh(rng, 5, 1500)
    chs.append({"title": "第6章", "content": zh_text(rng, 9000)})
    case("extreme-length", "6 章，最长一章占全书 54%", "epub", chs, ["extremeLength"])

    rng = random.Random(20)
    chs = chapters_zh(rng, 5, 2000)
    chs.append({"title": "第6章", "content": zh_text(rng, 3000)})
    case("balanced-length", "6 章，最长一章约占 24%：不报章长极端", "epub", chs, [])

    rng = random.Random(21)
    chs = []
    for i in range(1, 202):
        text = ""
        while len(text.split()) < 110:
            text += " ".join(rng.choice(SHORT_WORDS) for _ in range(10)) + " "
        chs.append({"title": f"Part {i}", "content": text.strip()})
    assert all(len(c["content"]) < 500 and len(c["content"].split()) >= 100 for c in chs)
    case("over-split", "201 章、章长中位数不足 500 字", "epub", chs, ["overSplit"])

    # ---- 疑似扫描件（PDF 逐页报告）----
    rng = random.Random(22)
    case("pdf-scan-partial", "300 页里 220 页没有文本（73%）", "pdf", chapters_zh(rng, 4, 1200), ["scanned"], blocked=True,
         pdf={"totalPages": 300, "textPages": 80, "emptyPages": 220})

    rng = random.Random(23)
    chs = [{"title": f"第{i}章", "content": zh_exact(rng, 900)} for i in range(1, 4)]
    case("pdf-scan-sparse", "有文本页平均不足 50 字（90 页共 2700 字）", "pdf", chs, ["scanned"], blocked=True,
         pdf={"totalPages": 100, "textPages": 90, "emptyPages": 10})

    rng = random.Random(24)
    case("pdf-ok", "50 页里 2 页空白、有文本页均 80 字以上", "pdf", chapters_zh(rng, 4, 1000), [],
         pdf={"totalPages": 50, "textPages": 48, "emptyPages": 2})

    case("pdf-scan-full", "全扫描：逐页统计 120 页全空、没有任何章节文本", "pdf", [], ["scanned"], blocked=True,
         pdf={"totalPages": 120, "textPages": 0, "emptyPages": 120})

    rng = random.Random(25)
    chs = chapters_zh(rng, 4, 1200)
    case("pdf-scan-boundary", "空页恰好 60%：阻断（阈值含等号）", "pdf", chs, ["scanned"], blocked=True,
         pdf={"totalPages": 100, "textPages": 40, "emptyPages": 60})


if __name__ == "__main__":
    build()
    OUT.parent.mkdir(parents=True, exist_ok=True)
    payload = {
        "description": "提取预检跨端用例：chapters 为章节（标题+正文），pdf 为可选逐页统计；"
                       "expect.rules 里 `规则` 是整书级命中、`规则:下标` 是章级命中（下标从 0 起）；"
                       "由 scripts/gen_preflight_fixtures.py 生成，勿手改",
        "cases": CASES,
    }
    OUT.write_text(json.dumps(payload, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    size = OUT.stat().st_size
    print(f"写入 {OUT}（{len(CASES)} 个用例，{size / 1024:.0f} KB）")

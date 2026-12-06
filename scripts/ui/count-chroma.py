#!/usr/bin/env python3
"""Count chromatic colour literals per file: the one yardstick of the monochrome work.

tests/ui-monotone-contract.test.ts runs this script and holds every file to tests/fixtures/contracts/chroma-inventory.json
(a ratchet: a count may fall, never rise; a file that is not in the fixture has a budget of zero). Use the same script to
refresh the fixture when a count falls.

Scope: ui/src (*.css, *.ts, *.tsx, *.js, *.jsx, *.mjs), ui/index.html and all of desktop (pages, lib, scripts, main: *.css, *.html, *.js, *.mjs, *.cjs; node_modules skipped).
Chromatic = sRGB channel spread (max-min over r,g,b after rounding to 0..255) > 2.
Excluded: anything inside comments. Digit-only hex tokens of 3 or 4 digits inside strings are
treated as issue references (e.g. '#123') and skipped; a 6 or 8 digit one ('#111827') is a colour and counts.
Recognized literal forms: #rgb #rgba #rrggbb #rrggbbaa, rgb()/rgba(), hsl()/hsla(),
hwb(), oklch(), oklab(), lab(), lch(), color(srgb|srgb-linear|display-p3|a98-rgb|prophoto-rgb|rec2020 ...)
(lab and lch count as chromatic from a chroma above 1.5 Lab units, an approximation of the same spread rule),
and the CSS colour keywords that are not grey (red, dodgerblue, ...). A keyword counts only where it is a colour:
in the value of a colour property in CSS text (also inside a string of script), or as the string given to a
colour key (color, background, fill, stroke, borderColor, boxShadow, ...) in script and markup.
A colour function this script cannot read (color() in xyz, relative colours) is reported as "unsupported" and
tests/ui-monotone-contract.test.ts holds that count at zero, so a gap cannot grow unseen.

Usage: python3 -I scripts/ui/count-chroma.py <repo_root> <out_dir>
Writes <out_dir>/chroma-inventory.tsv (file, count, representative literals) and
<out_dir>/chroma-matches.tsv (every match), and prints the totals.
"""
import math
import os
import re
import sys
from collections import defaultdict

ROOT = sys.argv[1]
OUT = sys.argv[2]

SCAN_DIRS = [
    ("ui/src", (".css", ".ts", ".tsx", ".js", ".jsx", ".mjs")),
    ("desktop", (".css", ".html", ".js", ".mjs", ".cjs")),
]
SCAN_FILES = ["ui/index.html"]
SCRIPT_EXTS = (".ts", ".tsx", ".js", ".jsx", ".mjs")

HEX_RE = re.compile(r"#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{4}|[0-9a-fA-F]{3})(?![0-9A-Za-z_\-])")
FUNC_RE = re.compile(r"(?<![\w-])(rgba?|hsla?|oklch|oklab|lab|lch|hwb|color)\(([^()]*)\)", re.IGNORECASE)
RGB_SPACES = ("srgb", "srgb-linear", "display-p3", "a98-rgb", "prophoto-rgb", "rec2020")

GREY_KEYWORDS = {"black", "white", "gray", "grey", "silver", "dimgray", "dimgrey", "darkgray", "darkgrey",
                 "lightgray", "lightgrey", "gainsboro", "whitesmoke"}
ALL_KEYWORDS = set("""aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood
cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey
darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey
darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite
gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon
lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue
lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid
mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin
navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff
peru pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver
skyblue slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow
yellowgreen""".split())
CHROMATIC_KEYWORDS = ALL_KEYWORDS - GREY_KEYWORDS
COLOR_PROPS = (r"color|background(?:-color|-image)?|border(?:-(?:top|right|bottom|left|block|inline)(?:-(?:start|end))?)?(?:-color)?|"
               r"outline(?:-color)?|fill|stroke|box-shadow|text-shadow|text-decoration(?:-color)?|caret-color|accent-color|"
               r"column-rule(?:-color)?|scrollbar-color|stop-color|flood-color|lighting-color|--[\w-]+")
# camelCase and attribute spellings of the same properties, for script and markup
COLOR_KEYS = (r"color|background|backgroundColor|backgroundImage|border|borderColor|borderTopColor|borderRightColor|borderBottomColor|"
              r"borderLeftColor|outline|outlineColor|fill|stroke|boxShadow|textShadow|textDecorationColor|caretColor|accentColor|"
              r"stopColor|floodColor|lightingColor|stop-color|flood-color|lighting-color")
DECL_RE = re.compile(r"(?<![\w-])(" + COLOR_PROPS + r")\s*:\s*([^;{}\n\"'`]*)", re.IGNORECASE)
KEY_RE = re.compile(r"(?<![\w-])(" + COLOR_KEYS + r")\s*[:=]\s*\{?\s*([\"'`])([^\"'`\n]*)\2")
KEYWORD_RE = re.compile(r"(?<![\w#.$@\-])([A-Za-z]+)(?![\w\-.(])")


def mask_regions(text, ext):
    """Return a list kind[i] in {'code','string','comment'} for each char."""
    n = len(text)
    kind = ["code"] * n
    is_html = ext == ".html"
    is_js = ext in SCRIPT_EXTS
    i = 0
    while i < n:
        c = text[i]
        if is_html and text.startswith("<!--", i):
            j = text.find("-->", i + 4)
            j = n if j < 0 else j + 3
            for k in range(i, j):
                kind[k] = "comment"
            i = j
            continue
        if text.startswith("/*", i):
            j = text.find("*/", i + 2)
            j = n if j < 0 else j + 2
            for k in range(i, j):
                kind[k] = "comment"
            i = j
            continue
        if is_js and text.startswith("//", i):
            j = text.find("\n", i)
            j = n if j < 0 else j
            for k in range(i, j):
                kind[k] = "comment"
            i = j
            continue
        if c in "'\"`":
            j = i + 1
            while j < n:
                d = text[j]
                if d == "\\":
                    j += 2
                    continue
                if d == c:
                    j += 1
                    break
                if d == "\n" and c != "`":
                    break
                j += 1
            j = min(j, n)
            for k in range(i, j):
                kind[k] = "string"
            i = j
            continue
        i += 1
    return kind


def parse_nums(args):
    s = args.replace("/", " ").replace(",", " ")
    return [t for t in s.split() if t]


def comp255(tok, scale=255.0):
    if tok.lower() == "none":
        return 0.0
    if tok.endswith("%"):
        return float(tok[:-1]) / 100.0 * scale
    return float(tok)


def hsl_to_rgb(h, s, l):
    h = h % 360.0
    s = min(max(s, 0.0), 1.0)
    l = min(max(l, 0.0), 1.0)
    c = (1 - abs(2 * l - 1)) * s
    x = c * (1 - abs((h / 60.0) % 2 - 1))
    m = l - c / 2
    if h < 60:
        r, g, b = c, x, 0
    elif h < 120:
        r, g, b = x, c, 0
    elif h < 180:
        r, g, b = 0, c, x
    elif h < 240:
        r, g, b = 0, x, c
    elif h < 300:
        r, g, b = x, 0, c
    else:
        r, g, b = c, 0, x
    return [(r + m) * 255, (g + m) * 255, (b + m) * 255]


def oklch_to_rgb(L, C, H):
    h = math.radians(H)
    a = C * math.cos(h)
    b = C * math.sin(h)
    l_ = L + 0.3963377774 * a + 0.2158037573 * b
    m_ = L - 0.1055613458 * a - 0.0638541728 * b
    s_ = L - 0.0894841775 * a - 1.2914855480 * b
    l, m, s = l_ ** 3, m_ ** 3, s_ ** 3
    lin = [
        4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
        -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
        -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s,
    ]
    out = []
    for v in lin:
        v = min(max(v, 0.0), 1.0)
        g = 12.92 * v if v <= 0.0031308 else 1.055 * (v ** (1 / 2.4)) - 0.055
        out.append(min(max(g, 0.0), 1.0) * 255)
    return out


UNSUPPORTED = "unsupported"
LAB_CHROMA_LIMIT = 1.5


def _num(tok):
    tok = tok.lower()
    if tok == "none":
        return 0.0
    if tok.endswith("%"):
        return float(tok[:-1]) / 100.0
    return float(re.sub(r"deg$", "", tok))


def color_function_channels(t):
    """color(<space> r g b): the channels of an RGB space, UNSUPPORTED for xyz and relative colours, None when it is not a colour at all."""
    if not t or t[0].lower() not in RGB_SPACES + ("xyz", "xyz-d50", "xyz-d65", "from"):
        return None
    if t[0].lower() not in RGB_SPACES or len(t) < 4:
        return UNSUPPORTED
    try:
        return [_num(x) * 255 if not x.endswith("%") else float(x[:-1]) / 100.0 * 255 for x in t[1:4]]
    except ValueError:
        return UNSUPPORTED


def func_channels(name, args):
    """sRGB channels of a colour function, UNSUPPORTED when it is a colour this script cannot read, None when it is not a colour literal."""
    name = name.lower()
    t = parse_nums(args)
    if name == "color":
        return color_function_channels(t)
    if len(t) < 3:
        return None
    try:
        if name.startswith("rgb"):
            return [comp255(x) for x in t[:3]]
        if name.startswith("hsl"):
            h = float(re.sub(r"deg$", "", t[0]))
            s = float(t[1][:-1]) / 100.0 if t[1].endswith("%") else float(t[1]) / 100.0
            l = float(t[2][:-1]) / 100.0 if t[2].endswith("%") else float(t[2]) / 100.0
            return hsl_to_rgb(h, s, l)
        if name == "hwb":
            h = float(re.sub(r"deg$", "", t[0]))
            w, b = _num(t[1]), _num(t[2])
            if w + b >= 1.0:
                grey = w / (w + b) * 255
                return [grey, grey, grey]
            base = hsl_to_rgb(h, 1.0, 0.5)
            return [c / 255 * (1 - w - b) * 255 + w * 255 for c in base]
        if name == "oklch":
            L = comp255(t[0], 1.0)
            C = comp255(t[1], 0.4)
            H = float(re.sub(r"deg$", "", t[2]))
            return oklch_to_rgb(L, C, H)
        if name == "oklab":
            L = comp255(t[0], 1.0)
            a_, b_ = comp255(t[1], 0.4), comp255(t[2], 0.4)
            return oklch_to_rgb(L, math.hypot(a_, b_), math.degrees(math.atan2(b_, a_)))
        if name in ("lab", "lch"):
            # CIE Lab: the grey axis is a = b = 0 (C = 0). Chroma above LAB_CHROMA_LIMIT is chromatic; the channels returned
            # only need to carry that verdict through the spread test, so a coloured value is mapped to a spread of 255.
            if name == "lab":
                chroma = math.hypot(comp255(t[1], 125.0), comp255(t[2], 125.0))
            else:
                chroma = comp255(t[1], 150.0)
            return [255.0, 0.0, 0.0] if chroma > LAB_CHROMA_LIMIT else [128.0, 128.0, 128.0]
    except ValueError:
        return None
    return None


def is_chromatic(channels):
    r, g, b = [int(round(max(0.0, min(255.0, v)))) for v in channels]
    return (max(r, g, b) - min(r, g, b)) > 2


def named_color_hits(text, ext, kind):
    """(position, token) of every non-grey CSS colour keyword that is used as a colour, outside comments."""
    hits = {}

    def scan_value(value, base):
        for m in KEYWORD_RE.finditer(value):
            if m.group(1).lower() in CHROMATIC_KEYWORDS:
                hits[base + m.start(1)] = m.group(1)

    for m in DECL_RE.finditer(text):
        if kind[m.start()] == "comment":
            continue
        scan_value(m.group(2), m.start(2))
    if ext in SCRIPT_EXTS or ext == ".html":
        for m in KEY_RE.finditer(text):
            if kind[m.start()] == "comment":
                continue
            scan_value(m.group(3), m.start(3))
    return sorted(hits.items())


def scan_file(path, rel, ext, records, unsupported):
    with open(path, encoding="utf-8", errors="replace") as fh:
        text = fh.read()
    kind = mask_regions(text, ext)

    def line_of(pos):
        return text.count("\n", 0, pos) + 1

    for m in HEX_RE.finditer(text):
        k = kind[m.start()]
        if k == "comment":
            continue
        tok = m.group(0)
        body = tok[1:]
        if k == "string" and body.isdigit() and len(body) <= 4:
            continue  # issue-number style reference like '#123' (3-4 digits; a 6 or 8 digit token such as '#111827' is a colour)
        if m.start() > 0 and (text[m.start() - 1].isalnum() or text[m.start() - 1] in "&_-"):
            continue
        rgb = [int(body[i:i + 2], 16) for i in (0, 2, 4)] if len(body) in (6, 8) else (
            [int(body[i] * 2, 16) for i in (0, 1, 2)] if len(body) in (3, 4) else None)
        if rgb is None:
            continue
        if is_chromatic(rgb):
            records.append((rel, line_of(m.start()), tok, k))

    for m in FUNC_RE.finditer(text):
        if kind[m.start()] == "comment":
            continue
        ch = func_channels(m.group(1), m.group(2))
        if ch is None:
            continue
        if ch == UNSUPPORTED:
            unsupported.append((rel, line_of(m.start()), m.group(0)))
        elif is_chromatic(ch):
            records.append((rel, line_of(m.start()), m.group(0), kind[m.start()]))

    for pos, tok in named_color_hits(text, ext, kind):
        records.append((rel, line_of(pos), tok, kind[pos]))


def scan_tree():
    records, unsupported, scanned = [], [], 0
    for base, exts in SCAN_DIRS:
        top = os.path.join(ROOT, base)
        for dirpath, dirs, files in os.walk(top):
            dirs[:] = [d for d in dirs if d != "node_modules"]
            for f in files:
                if not f.endswith(exts):
                    continue
                full = os.path.join(dirpath, f)
                rel = os.path.relpath(full, ROOT)
                scanned += 1
                scan_file(full, rel, os.path.splitext(f)[1], records, unsupported)
    for rel in SCAN_FILES:
        full = os.path.join(ROOT, rel)
        if os.path.isfile(full):
            scanned += 1
            scan_file(full, rel, os.path.splitext(rel)[1], records, unsupported)
    return records, unsupported, scanned


def main():
    os.makedirs(OUT, exist_ok=True)
    records, unsupported, scanned = scan_tree()

    per_file = defaultdict(list)
    for rel, line, tok, k in records:
        per_file[rel].append((line, tok, k))

    rows = []
    for rel in sorted(per_file):
        items = per_file[rel]
        reps = []
        for _l, tok, _k in items:
            if tok.lower() not in [r.lower() for r in reps]:
                reps.append(tok)
            if len(reps) >= 4:
                break
        rows.append((rel, len(items), ", ".join(reps)))

    with open(os.path.join(OUT, "chroma-inventory.tsv"), "w", encoding="utf-8") as fh:
        fh.write("file\tcount\trepresentative_literals\n")
        for rel, cnt, reps in sorted(rows, key=lambda r: (-r[1], r[0])):
            fh.write(f"{rel}\t{cnt}\t{reps}\n")

    with open(os.path.join(OUT, "chroma-matches.tsv"), "w", encoding="utf-8") as fh:
        fh.write("file\tline\tliteral\tcontext\n")
        for rel, line, tok, k in records:
            fh.write(f"{rel}\t{line}\t{tok}\t{k}\n")

    by_group = defaultdict(int)
    for rel, cnt, _ in rows:
        grp = "ui/src css" if rel.startswith("ui/src") and rel.endswith(".css") else (
            "ui/src ts/tsx" if rel.startswith("ui/src") else (
                "desktop css" if rel.endswith(".css") else "desktop script/html"))
        by_group[grp] += cnt

    print(f"scanned_files\t{scanned}")
    print(f"files_with_chromatic\t{len(rows)}")
    print(f"chromatic_total\t{len(records)}")
    for grp in ("ui/src css", "ui/src ts/tsx", "desktop css", "desktop script/html"):
        print(f"group\t{grp}\t{by_group.get(grp, 0)}")
    print(f"unsupported_color_fn_occurrences\t{len(unsupported)}")
    for rel, line, tok in unsupported[:20]:
        print(f"unsupported\t{rel}:{line}\t{tok}")


if __name__ == "__main__":
    main()

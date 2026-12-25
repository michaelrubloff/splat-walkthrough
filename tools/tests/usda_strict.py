"""A strict reader for the small part of USD's text form that the object export uses. For tests only.

It knows nothing of the writer. Anything outside the subset raises UsdaError with a line number. It does not replace
USD's own library: it proves the text is well formed and the arithmetic is right, not that a program shows the boxes.
"""
import itertools
import math
import re

TOKEN = re.compile(r'''(?P<space>[ \t\r\n]+)
    |(?P<string>"(?:[^"\\\r\n]|\\.)*")
    |(?P<number>[-+]?(?:\d+(?:\.\d+)?)(?:[eE][-+]?\d+)?(?![A-Za-z0-9_.:]))
    |(?P<word>[A-Za-z_][A-Za-z0-9_]*(?::[A-Za-z_][A-Za-z0-9_]*)*(?:\[\])?)
    |(?P<mark>[()\[\]{}=,])''', re.X)
NAME = re.compile(r"[A-Za-z_][A-Za-z0-9_]*")
ESCAPES = {'"': '"', "\\": "\\", "n": "\n", "t": "\t", "r": "\r", "'": "'"}
WIDTH = {"float3": 3, "double3": 3, "color3f": 3}
# Attributes USD itself defines, with the only type accepted here. Every other one must say `custom`.
KNOWN = {"extent": "float3[]", "primvars:displayColor": "color3f[]", "size": "double",
         "xformOp:transform": "matrix4d", "xformOp:translate": "double3", "xformOp:rotateY": "float",
         "xformOp:scale": "float3", "xformOpOrder": "token[]"}
CUSTOM = ("int", "double", "double3", "string", "matrix4d")
LAYER = {"defaultPrim": "string", "doc": "string", "metersPerUnit": "double", "upAxis": "string"}


class UsdaError(ValueError):
    def __init__(self, line, why):
        super().__init__(f"line {line}: {why}")
        self.line = line


class Prim:
    def __init__(self, kind, name, parent, line):
        self.kind, self.name, self.parent, self.line = kind, name, parent, line
        self.attrs, self.types, self.children = {}, {}, {}

    def walk(self):
        yield self
        for child in self.children.values():
            yield from child.walk()


class Stage:
    def __init__(self, layer, roots):
        self.layer, self.roots = layer, roots

    def prims(self, kind=None):
        return [p for root in self.roots.values() for p in root.walk() if kind in (None, p.kind)]


class Reader:
    def __init__(self, text):
        first, _, rest = text.partition("\n")
        if first != "#usda 1.0":
            raise UsdaError(1, "the first line must be #usda 1.0")
        self.tokens, at, line = [], 0, 2
        while at < len(rest):
            m = TOKEN.match(rest, at)
            if not m:
                raise UsdaError(line, f"unexpected text {rest[at:at+12]!r}")
            if m.lastgroup != "space":
                self.tokens.append((m.lastgroup, m.group(), line))
            line += m.group().count("\n")
            at = m.end()
        self.end = ("end", "end of file", line)
        self.at = 0

    def peek(self):
        return self.tokens[self.at] if self.at < len(self.tokens) else self.end

    def take(self, *wanted, kind=None):
        found = self.peek()
        if (wanted and found[1] not in wanted) or (kind and found[0] != kind) or found is self.end:
            raise UsdaError(found[2], f"expected {' or '.join(wanted) or kind}, found {found[1]}")
        self.at += 1
        return found[1]

    def fail(self, why):
        raise UsdaError(self.peek()[2], why)

    def number(self, whole=False):
        line = self.peek()[2]
        text = self.take(kind="number")
        if whole and not re.fullmatch(r"-?\d+", text):
            raise UsdaError(line, f"{text} is not an int")
        value = int(text) if whole else float(text)
        if not math.isfinite(value) or whole and not -2**31 <= value < 2**31:
            raise UsdaError(line, f"{text} is out of range")
        return value

    def string(self):
        line = self.peek()[2]

        def decode(m):
            if m.group(1) not in ESCAPES:
                raise UsdaError(line, f"unknown escape {m.group()}")
            return ESCAPES[m.group(1)]
        return re.sub(r"\\(.)", decode, self.take(kind="string")[1:-1])

    def many(self, item, count=None, marks="()"):
        self.take(marks[0])
        values = []
        while self.peek()[1] != marks[1] or self.peek()[0] != "mark":
            if values:
                self.take(",")
            values.append(item())
        if count is not None and len(values) != count:
            self.fail(f"expected {count} values, found {len(values)}")
        self.take(marks[1])
        return values

    def value(self, kind):
        if kind.endswith("[]"):
            return self.many(lambda: self.value(kind[:-2]), marks="[]")
        if kind in ("string", "token"):
            return self.string()
        if kind in WIDTH:
            return self.many(self.number, WIDTH[kind])
        if kind == "matrix4d":
            return self.many(lambda: self.many(self.number, 4), 4)
        return self.number(whole=kind == "int")

    def layer(self):
        found = {}
        self.take("(")
        while self.peek()[1] != ")":
            _, key, line = self.peek()
            if key not in LAYER or key in found:
                self.fail(f"unknown or repeated layer entry {key}")
            self.take()
            self.take("=")
            found[key] = self.value(LAYER[key])
            if key == "upAxis" and found[key] not in ("Y", "Z"):
                raise UsdaError(line, "upAxis must be Y or Z")
            if key == "metersPerUnit" and found[key] <= 0:
                raise UsdaError(line, "metersPerUnit must be above 0")
        for key in ("defaultPrim", "upAxis", "metersPerUnit"):
            if key not in found:
                self.fail(f"no {key}")
        self.take(")")
        return found

    def attribute(self, prim):
        line = self.peek()[2]
        lead = self.take() if self.peek()[1] in ("custom", "uniform") else ""
        kind, name = self.take(kind="word"), self.take(kind="word")
        if name in KNOWN:
            if kind != KNOWN[name] or lead != ("uniform" if name == "xformOpOrder" else ""):
                raise UsdaError(line, f"{name} must be {KNOWN[name]}")
        elif lead != "custom" or kind not in CUSTOM or name.endswith("[]") or ":" not in name \
                or name.startswith(("xformOp", "primvars")):
            raise UsdaError(line, f"unknown attribute {lead} {kind} {name}")
        if name in prim.attrs:
            raise UsdaError(line, f"{name} appears twice")
        self.take("=")
        prim.attrs[name], prim.types[name] = self.value(kind), kind

    def prim(self, siblings, parent=None):
        self.take("def")
        line = self.peek()[2]
        kind = self.take("Xform", "Cube")
        name = self.string()
        if not NAME.fullmatch(name):
            raise UsdaError(line, f"bad prim name {name!r}")
        if name in siblings:
            raise UsdaError(line, f"prim {name} appears twice")
        prim = siblings[name] = Prim(kind, name, parent, line)
        self.take("{")
        while self.peek()[1] != "}":
            if self.peek()[1] == "def":
                self.prim(prim.children, prim)
            elif prim.children:
                self.fail("an attribute after a child prim")
            else:
                self.attribute(prim)
        order = prim.attrs.get("xformOpOrder", [])
        ops = [a for a in prim.attrs if a.startswith("xformOp:")]
        if sorted(order) != sorted(ops):
            self.fail(f"{name}: xformOpOrder {order} does not match the ops {ops}")
        self.take("}")

    def stage(self):
        layer, roots = self.layer(), {}
        while self.peek() is not self.end:
            self.prim(roots)
        if layer["defaultPrim"] not in roots:
            self.fail("defaultPrim does not exist")
        return Stage(layer, roots)


def parse(data):
    """A Stage from text or from the bytes of a file (UTF-8, no byte order mark)."""
    if isinstance(data, bytes):
        data = data.decode("utf-8")
    return Reader(data).stage()


def product(a, b):
    return [[sum(a[i][k] * b[k][j] for k in range(4)) for j in range(4)] for i in range(4)]


def local(prim):
    """USD matrices act on row vectors. The last op in xformOpOrder acts on a point first."""
    total = [[float(i == j) for j in range(4)] for i in range(4)]
    for op in prim.attrs.get("xformOpOrder", []):
        v = prim.attrs[op]
        m = [[float(i == j) for j in range(4)] for i in range(4)]
        if op == "xformOp:transform":
            m = v
        elif op == "xformOp:translate":
            m[3][:3] = v
        elif op == "xformOp:scale":
            for i in range(3):
                m[i][i] = v[i]
        else:  # counterclockwise about +Y: +X turns toward -Z
            c, s = math.cos(math.radians(v)), math.sin(math.radians(v))
            m[0][0], m[0][2], m[2][0], m[2][2] = c, -s, s, c
        total = product(m, total)
    return total


def corners(prim):
    """The eight corners of a Cube in the stage's world."""
    m, up = local(prim), prim.parent
    while up:
        m, up = product(m, local(up)), up.parent
    half = prim.attrs["size"] / 2
    return [tuple(sum(a * m[i][j] for i, a in enumerate((*p, 1))) for j in range(3))
            for p in itertools.product((-half, half), repeat=3)]

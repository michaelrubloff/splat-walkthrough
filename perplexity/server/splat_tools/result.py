import json


def check(name, status, value=None, limit=None, tag=None, fix=None):
    if status not in ("PASS", "WARN", "FAIL"):
        raise ValueError("Invalid check status")
    return dict(name=name, status=status, value=value, limit=limit, tag=tag, fix=fix)


def result(ok, summary, next, checks=None, *, required=None, **extra):
    # The caller budgets the page around required data, such as a plan that must be resubmitted intact.
    if required:
        body = json.loads(result(ok, summary, next, checks, **extra))
        return json.dumps({**body, **required}, allow_nan=False)
    payload = dict(ok=bool(ok), summary=summary, checks=list(checks or ()), next=next, **extra)
    encode = lambda: json.dumps(payload, allow_nan=False)
    if len(encode()) <= 2000:
        return encode()
    payload["trimmed"] = True
    for key in sorted(extra.keys() - {"job_id"}, key=lambda k: len(json.dumps(extra[k])), reverse=True):
        del payload[key]
        if len(encode()) <= 2000:
            return encode()
    actionable = [c for status in ("FAIL", "WARN") for c in payload["checks"] if c["status"] == status]
    payload["checks"] = []
    for key in ("summary", "next"):
        while len(encode()) > 2000 and len(payload[key]) > 64:
            payload[key] = payload[key][:len(payload[key]) // 2] + "..."
    for row in actionable:
        payload["checks"].append(row)
        if len(encode()) > 2000:
            payload["checks"].pop()
    return encode()

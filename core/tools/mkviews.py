"""Write src/generated/survey.json for the Survey composition.
usage:
  python -I tools/mkviews.py pano   x,z [x,z ...]                   8 views per position (45 deg steps), world
  python -I tools/mkviews.py uvpano U,V[,h[,pitch]] ...             same, room frame
  python -I tools/mkviews.py look   x,z,yaw[,pitch[,hfov[,h]]] ...  explicit views (world)
  python -I tools/mkviews.py uv     U,V,tU,tV,tH[,hfov[,h]] ...     room frame: stand at (U,V), look at target
  python -I tools/mkviews.py uvdir  U,V,dirdeg[,pitch[,hfov[,h]]]   room frame: heading in plan degrees
                                                                   (0 = +U, 90 = +V, i.e. clockwise on the plan)
World: metres, up = +Y, floor at 0. yaw: degrees, 0 = +X, 90 = +Z.
--place <name|index>: in a film of several places, views of that place, in its own frame (each view then carries
"place", and the Survey render shows that place alone, as when it is surveyed on its own).
"""
import sys, os, json, math
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import scene

A, N = scene.A, scene.N
uv2w = scene.uv_to_xz


def plan_dir_to_yaw(deg):
    """heading on the room plan (0 = +U, 90 = +V) -> world yaw (0 = +X, 90 = +Z)."""
    t = math.radians(deg)
    dx = math.cos(t) * A[0] + math.sin(t) * N[0]
    dz = math.cos(t) * A[1] + math.sin(t) * N[1]
    return math.degrees(math.atan2(dz, dx))


mode, args = sys.argv[1], sys.argv[2:]
views = []
if mode in ('pano', 'uvpano'):
    for a in args:
        p = list(map(float, a.split(',')))
        x, z = p[:2]
        h = p[2] if len(p) > 2 else 1.5
        pitch = p[3] if len(p) > 3 else -6.0
        if mode == 'uvpano':
            x, z = uv2w(x, z)
        for k in range(8):
            yaw = plan_dir_to_yaw(k * 45.0) if mode == 'uvpano' else k * 45.0
            views.append(dict(x=float(x), z=float(z), h=h, yaw=yaw, pitch=pitch, hfov=84.0))
elif mode == 'uv':
    for a in args:
        p = list(map(float, a.split(',')))
        u, v, tu, tv, th = p[:5]
        hfov = p[5] if len(p) > 5 else 64.0
        h = p[6] if len(p) > 6 else 1.47
        x, z = uv2w(u, v); tx, tz = uv2w(tu, tv)
        dist = math.hypot(tx - x, tz - z)
        views.append(dict(x=float(x), z=float(z), h=h, yaw=math.degrees(math.atan2(tz - z, tx - x)),
                          pitch=math.degrees(math.atan2(th - h, dist)), hfov=hfov))
elif mode == 'uvdir':
    for a in args:
        p = list(map(float, a.split(',')))
        u, v, dd = p[:3]
        pitch = p[3] if len(p) > 3 else -6.0
        hfov = p[4] if len(p) > 4 else 70.0
        h = p[5] if len(p) > 5 else 1.5
        x, z = uv2w(u, v)
        views.append(dict(x=float(x), z=float(z), h=h, yaw=plan_dir_to_yaw(dd), pitch=pitch, hfov=hfov))
else:
    for a in args:
        p = list(map(float, a.split(',')))
        x, z, yaw = p[:3]
        pitch = p[3] if len(p) > 3 else -6.0
        hfov = p[4] if len(p) > 4 else 70.0
        h = p[5] if len(p) > 5 else 1.5
        views.append(dict(x=x, z=z, h=h, yaw=yaw, pitch=pitch, hfov=hfov))
if scene.PLACE:
    for v in views:
        v['place'] = scene.PLACE
json.dump(views, open('src/generated/survey.json', 'w'), indent=0)
json.dump(views, open('tools/out/survey_views.json', 'w'))
print(len(views), 'views')

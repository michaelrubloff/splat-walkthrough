import sys, json, numpy as np
c = np.load(sys.argv[1]); pts = json.loads(open(sys.argv[2]).read())
clear, X0, Z0, RES = c['clear'], float(c['X0']), float(c['Z0']), float(c['RES'])
for p in pts:
    i, j = int((p[1] - Z0) / RES), int((p[0] - X0) / RES)
    print(f'{p}: clearance {clear[i, j]:.2f} m')

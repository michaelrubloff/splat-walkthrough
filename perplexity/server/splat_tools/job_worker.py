"""Private entry point for jobs launched by the stdio server."""
from pathlib import Path
import sys

if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
    from splat_tools import config, jobs

    config.CONFIG_FILE = Path(sys.argv[1])
    jobs.execute(Path(sys.argv[2]), sys.argv[3], sys.argv[4:])

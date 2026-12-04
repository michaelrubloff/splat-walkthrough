from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "server"))
from splat_tools import app, config

config.CONFIG_FILE = Path(sys.argv[1])
if "test-tools" in sys.argv[2:]:
    @app.tool("test")
    def _raise_for_test() -> str:
        """Raise a test exception."""
        raise ValueError("boom")

app.main()

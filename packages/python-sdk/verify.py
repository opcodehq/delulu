"""Run the wheel from outside the checkout, without a registry or a source import."""

import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parent
parser = argparse.ArgumentParser()
parser.add_argument("--api", action="store_true")
args = parser.parse_args()

with TemporaryDirectory(prefix="delulu-wheel-") as tmp:
    work = Path(tmp)
    source = work / "src"
    target = work / "installed"
    shutil.copytree(ROOT, source, ignore=shutil.ignore_patterns(
        "build", "dist", "*.egg-info", "__pycache__", ".venv"
    ))

    def python(*command):
        subprocess.run([sys.executable, "-I", *command], cwd=work, check=True)

    python(str(ROOT / "generate.py"), "--check")
    contract = work / "sdk" / "openapi.json"
    contract.parent.mkdir()
    shutil.copyfile(ROOT.parent / "sdk" / contract.name, contract)
    python("-m", "pip", "wheel", "--no-index", "--no-build-isolation", "--no-deps",
           "--wheel-dir", str(work), str(source))
    vectors = work / "sdk/test/completion-fixtures.json"
    vectors.parent.mkdir()
    shutil.copyfile(ROOT.parent / "sdk/test" / vectors.name, vectors)
    wheel, = work.glob("*.whl")
    python("-m", "pip", "install", "--no-index", "--no-deps", "--target", str(target), str(wheel))
    python("-c", """
import sys, unittest
from pathlib import Path
sys.path.insert(0, "installed")
import delulu_sdk
assert Path(delulu_sdk.__file__).resolve().is_relative_to(Path("installed").resolve())
assert Path(delulu_sdk.__file__).with_name("py.typed").exists()
suite = unittest.defaultTestLoader.discover("src/tests")
assert suite.countTestCases()
if not unittest.TextTestRunner(verbosity=2).run(suite).wasSuccessful():
    sys.exit(1)
print("Installed wheel verified", len(delulu_sdk.Client.operations), "operations")
""")
    if args.api:
        shutil.copyfile(source / "tests" / "reviewed_post.py", target / "reviewed_post.py")
        report = work / "api-results.json"
        subprocess.run(
            ["pnpm", "--filter", "@delulu/http-api", "test:integration",
             "--reporter=default", "--reporter=json", f"--outputFile.json={report}"],
            cwd=ROOT.parents[1], check=True,
            env={**os.environ, "DELULU_TEST_PYTHON_SDK": str(target)},
        )
        cases = [case for suite in json.loads(report.read_text())["testResults"]
                 for case in suite["assertionResults"]
                 if case["title"] == "schedules a reviewed post through the installed Python SDK"]
        if len(cases) != 1 or cases[0]["status"] != "passed":
            raise RuntimeError("The installed Python SDK approval scenario must run")

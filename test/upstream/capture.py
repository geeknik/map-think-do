"""Collect one report in a fresh sandbox. This executes third-party Python code."""

import hashlib
import json
import random
import resource
import sys
import tarfile
from pathlib import Path

import pytest


def unpack(name, version, digest, prefix, selected=None):
    archive = Path(f"../../{name}-{version}.tgz")
    if (
        archive.stat().st_size > 3_000_000
        or hashlib.sha256(archive.read_bytes()).hexdigest() != digest
    ):
        raise ValueError("Source archive mismatch")
    with tarfile.open(archive) as tar:
        for entry in tar:
            _, _, relative = entry.name.partition("/")
            if not relative.startswith(prefix) or not entry.isfile():
                continue
            if not prefix and not relative.startswith("more_itertools/"):
                continue
            target = Path(relative.removeprefix(prefix))
            if selected is not None and str(target) not in selected:
                continue
            if target.is_absolute() or ".." in target.parts or entry.size > 1_000_000:
                raise ValueError("Invalid archive entry")
            target.parent.mkdir(parents=True, exist_ok=True)
            with target.open("xb") as out:
                out.write(tar.extractfile(entry).read())


class Events:
    def __init__(self):
        self.outcomes = {}

    def pytest_runtest_logreport(self, report):
        if report.when == "call" or not report.passed:
            owner, test = report.nodeid.rsplit("::", 1)
            key = (
                owner.removesuffix(".py").replace(".py::", ".").replace("::", ".")
                + "::"
                + test
            )
            if key in self.outcomes:
                raise ValueError("Ambiguous outcome")
            self.outcomes[key] = report.outcome


def main(name, lib, suite):
    resource.setrlimit(resource.RLIMIT_CPU, (15, 15))
    resource.setrlimit(resource.RLIMIT_FSIZE, (1024 * 1024, 1024 * 1024))
    random.seed(0)
    spec = json.loads(Path(__file__).with_name("manifest.json").read_text())[
        "projects"
    ][name]
    hashes = spec["archives"]
    files = [f"test_{module}.py" for module in spec["modules"]]
    unpack(name, lib, hashes[lib], "" if name == "more-itertools" else "src/")
    unpack(name, suite, hashes[suite], "tests/", files + ["conftest.py"])
    sys.path.insert(0, str(Path.cwd()))
    Path("pytest.ini").write_text("[pytest]\n")
    events = Events()
    code = pytest.main(
        [
            "-q",
            "-c",
            "pytest.ini",
            "--rootdir=.",
            "-p",
            "no:cacheprovider",
            "--tb=no",
            "--junitxml=report.xml",
            *files,
        ],
        plugins=[events],
    )
    if code not in (0, 1) or not events.outcomes:
        raise RuntimeError("Incomplete pytest run")
    Path("events.json").write_text(json.dumps(events.outcomes, sort_keys=True))


if __name__ == "__main__":
    main(*sys.argv[1:])

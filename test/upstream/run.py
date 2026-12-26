"""Compare installed CLI output on original pytest XML with independently captured events."""

import argparse
import hashlib
import json
import os
import platform
import resource
import subprocess
import tempfile
import time
from pathlib import Path
from xml.etree import ElementTree as ET

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
MANIFEST = HERE / "manifest.json"
OUTPUT = HERE / "v1" / "results.json"
REPORTS = ("00", "01", "02", "03", "13", "23", "33")
HISTORIES = {"library": [3, 4, 5, 6, 3], "suite": [0, 1, 2, 3]}
SOURCES = (
    "index.ts",
    "src/compare-cli.ts",
    "src/cognitive/test-run-comparison.ts",
    "package.json",
    "package-lock.json",
    "tsconfig.json",
    "test/upstream/capture.py",
    "test/upstream/run.py",
)
BUILD = ("index.js", "src/compare-cli.js", "src/cognitive/test-run-comparison.js")


def require(condition):
    if not condition:
        raise ValueError("Upstream comparison check failed")


def sha(data):
    return hashlib.sha256(data).hexdigest()


def fingerprint(value):
    return sha(json.dumps(value, sort_keys=True, separators=(",", ":")).encode())


def read(path, limit=1024 * 1024):
    require(path.is_file() and not path.is_symlink() and path.stat().st_size <= limit)
    return path.read_bytes()


def preflight(work, binary):
    spec = json.loads(read(MANIFEST))
    require(spec["id"] == "v1" and spec["histories"] == HISTORIES)
    require(spec["reports"] == list(REPORTS) and spec["output"] == "v1/results.json")
    require(set(spec["projects"]) == {"click", "jinja2", "more-itertools"})
    require(spec["python"] == platform.python_version())
    require(spec["node"] == subprocess.check_output(["node", "-v"], text=True).strip())
    require(spec["source"] == {name: sha(read(ROOT / name)) for name in SOURCES})
    require(
        spec["build"]
        == {name: sha(read(binary.resolve().parent / name)) for name in BUILD}
    )
    require(binary.resolve().name == "index.js")
    modules = binary.resolve().parents[3]
    require(
        spec["dependencies"]
        == {
            k: json.loads(read(modules / k / "package.json"))["version"]
            for k in ("saxes", "xmlchars", "zod")
        }
    )
    require(len(spec["source_commit"]) == 40)
    require(all(c in "0123456789abcdef" for c in spec["source_commit"]))
    for name, digest in spec["source"].items():
        require(
            sha(
                subprocess.check_output(
                    ["git", "show", spec["source_commit"] + ":" + name], cwd=ROOT
                )
            )
            == digest
        )
    for project, info in spec["projects"].items():
        require(len(info["archives"]) == 4 and set(info["inputs"]) == set(REPORTS))
        for key, pins in info["inputs"].items():
            case = work / f"{project}-{key}"
            require(
                pins
                == {
                    name: sha(read(case / name))
                    for name in ("events.json", "report.xml")
                }
            )
    return spec


def expected(history):
    # Derive each classification from a test's two last event codes.
    n = len(history)
    result = {
        "baseline": f"run-{n - 1}",
        "current": f"run-{n}",
        "regressed": [],
        "recurring": [],
        "fixed": [],
        "still_failing": [],
        "skipped": [],
        "missing": [],
        "unclassified_failures": [],
        "still_passing": 0,
        "unclassified_passes": 0,
    }
    for test in sorted(set(history[-2]) | set(history[-1])):
        states = "".join(run.get(test, "-") for run in history)
        transition = states[-2:]
        if transition == "pf":
            result["regressed"].append(test)
            last = states[:-2].rfind("f")
            if last != -1:
                result["recurring"].append(
                    {"test": test, "last_failed": f"run-{last + 1}"}
                )
        elif transition == "ff":
            result["still_failing"].append(test)
        elif transition == "fp":
            result["fixed"].append(test)
        elif transition == "pp":
            result["still_passing"] += 1
        elif states.endswith("p"):
            result["unclassified_passes"] += 1
        else:
            labels = {"-": "missing", "s": "skipped", "f": "unclassified_failures"}
            result[labels[states[-1]]].append(test)
    return result


def score(history, actual, code):
    truth = expected(history)
    regressions = set(truth["regressed"])
    before, after = history[-2:]
    failed = {t for t in after if after[t] == "f"}
    delta = failed - {t for t in before if before[t] == "f"}
    prior_pass = failed & {t for t in before if before[t] == "p"}
    return {
        "exact": fingerprint(actual) == fingerprint(truth)
        and code == int(bool(regressions)),
        "cli_exact": isinstance(actual, dict)
        and actual.get("regressed") == truth["regressed"],
        "exit": code,
        "output_sha256": fingerprint(actual),
        "regressions": len(regressions),
        "recurring": len(truth["recurring"]),
        "unclassified": len(truth["unclassified_failures"]),
        "diff_exact": delta == regressions,
        "diff_extra": len(delta - regressions),
        "prior_pass_exact": prior_pass == regressions,
    }


def compare(binary, paths):
    with tempfile.TemporaryDirectory() as home:
        p = subprocess.run(
            [binary, "compare", "--json", *paths],
            cwd=home,
            timeout=5,
            env={
                "HOME": home,
                "PATH": os.environ["PATH"],
                "NODE_OPTIONS": "--max-old-space-size=128",
            },
            capture_output=True,
            check=False,
        )
        require(p.returncode in (0, 1, 2) and not list(Path(home).iterdir()))
        if p.returncode == 2:
            require(not p.stdout)
            return None, 2
        require(not p.stderr)
        return json.loads(p.stdout), p.returncode


def matrix(work, project):
    runs = []
    for key in REPORTS:
        data = json.loads(read(work / f"{project}-{key}" / "events.json"))
        require(0 < len(data) <= 512)
        runs.append(
            {
                name: {"passed": "p", "failed": "f", "skipped": "s"}[s]
                for name, s in data.items()
            }
        )
    return {t: "".join(r.get(t, "-") for r in runs) for t in sorted(set().union(*runs))}


def reconstruct(path, events):
    suite = ET.Element("testsuite", tests=str(len(events)))
    for name, state in events.items():
        owner, test = name.split("::", 1)
        case = ET.SubElement(suite, "testcase", classname=owner, name=test)
        if state != "p":
            ET.SubElement(case, "failure" if state == "f" else "skipped")
    ET.ElementTree(suite).write(path, encoding="utf-8")


def evaluate(binary, work, project, vectors, replay=False):
    reports, events = [], []
    for i, key in enumerate(REPORTS):
        run = {name: v[i] for name, v in vectors.items() if v[i] != "-"}
        if replay:
            path = work / f"{project}-{key}.xml"
            reconstruct(path, run)
        else:
            path = work / f"{project}-{key}" / "report.xml"
        reports.append(path)
        events.append(run)
    rows = []
    for axis, sequence in HISTORIES.items():
        for end in range(2, len(sequence) + 1):
            indexes = sequence[:end]
            output, code = compare(binary, [reports[i] for i in indexes])
            row = score([events[i] for i in indexes], output, code)
            rows.append(dict(axis=axis, step=end - 1, **row))
    return rows


def save(data):
    formatted = subprocess.check_output(
        [ROOT / "node_modules/.bin/prettier", "--parser", "json"],
        input=json.dumps(data).encode(),
        cwd=ROOT,
        timeout=10,
    )
    with tempfile.NamedTemporaryFile(dir=OUTPUT.parent, delete=False) as f:
        f.write(formatted)
        f.flush()
        os.fsync(f.fileno())
    os.replace(f.name, OUTPUT)


def run(binary, work):
    spec = preflight(work, binary)
    manifest = sha(read(MANIFEST))
    OUTPUT.parent.mkdir()
    save({"status": "IN_PROGRESS", "manifest": manifest})
    start = time.monotonic_ns()
    projects = {}
    for project in spec["projects"]:
        vectors = matrix(work, project)
        rows = evaluate(binary, work, project, vectors)
        projects[project] = {"events": vectors, "rows": rows}
    usage = resource.getrusage(resource.RUSAGE_CHILDREN)
    metrics = {
        "wall_ms": (time.monotonic_ns() - start) // 1000000,
        "child_cpu_ms": round(1000 * (usage.ru_utime + usage.ru_stime)),
        "child_maxrss": usage.ru_maxrss,
    }
    require(preflight(work, binary) == spec and sha(read(MANIFEST)) == manifest)
    record = {"manifest": manifest, "projects": projects, "metrics": metrics}
    save({"status": "COMPLETE", "sha256": fingerprint(record), "record": record})


def verify(binary):
    data = json.loads(read(OUTPUT))
    record = data["record"]
    require(data["status"] == "COMPLETE" and data["sha256"] == fingerprint(record))
    require(record["manifest"] == sha(read(MANIFEST)))
    spec = json.loads(read(MANIFEST))
    require(
        set(record["projects"])
        == set(spec["projects"])
        == {"click", "jinja2", "more-itertools"}
        and spec["histories"] == HISTORIES
    )
    with tempfile.TemporaryDirectory() as tmp:
        for project, result in record["projects"].items():
            vectors = result["events"]
            require(all(len(v) == len(REPORTS) for v in vectors.values()))
            for i, key in enumerate(REPORTS):
                events = {
                    name: {"p": "passed", "s": "skipped", "f": "failed"}[v[i]]
                    for name, v in vectors.items()
                    if v[i] != "-"
                }
                require(
                    sha(json.dumps(events, sort_keys=True).encode())
                    == spec["projects"][project]["inputs"][key]["events.json"]
                )
            rows = evaluate(binary, Path(tmp), project, vectors, True)
            require(rows == result["rows"])
            print(project, sum(row["exact"] for row in rows), "exact of", len(rows))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["check", "run", "verify"])
    parser.add_argument("binary", type=Path)
    parser.add_argument("work", type=Path, nargs="?")
    args = parser.parse_args()
    exe = args.binary.absolute()
    if args.action == "verify":
        verify(exe)
    elif args.work:
        if args.action == "check":
            preflight(args.work.resolve(), exe)
        else:
            run(exe, args.work.resolve())
    else:
        parser.error("supply the captured work directory")

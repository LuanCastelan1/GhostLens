#!/usr/bin/env python3
"""Inventory and compare exported ComfyUI graphs without altering inputs."""
import argparse
from collections import Counter
import hashlib
import json
from pathlib import Path


def edge(raw):
    if isinstance(raw, list) and len(raw) >= 6:
        link_id, source, source_slot, target, target_slot, kind = raw[:6]
    elif isinstance(raw, dict):
        link_id, source, source_slot, target, target_slot, kind = (
            raw.get(key) for key in
            ("id", "origin_id", "origin_slot", "target_id", "target_slot", "type")
        )
    else:
        raise ValueError("Unsupported link format")
    return dict(id=link_id, source=source, source_slot=source_slot, target=target,
                target_slot=target_slot, type=kind)


def inspect_graph(graph, scope="root", viewport=None):
    nodes = graph.get("nodes", [])
    links = [edge(raw) for raw in graph.get("links", [])]
    by_id = {str(n["id"]): n for n in nodes}
    groups = graph.get("groups", [])
    for link in links:
        for endpoint, ports in (("source", "outputs"), ("target", "inputs")):
            node = by_id.get(str(link[endpoint]), {})
            slots = node.get(ports, [])
            index = link[f"{endpoint}_slot"]
            if isinstance(index, int) and 0 <= index < len(slots):
                link[f"{endpoint}_port"] = slots[index].get("name")

    def bounds(node):
        position, size = node.get("pos"), node.get("size")
        if isinstance(size, dict):
            size = [size.get("0"), size.get("1")]
        if all(isinstance(pair, (list, tuple)) and len(pair) >= 2 and
               all(isinstance(v, (int, float)) for v in pair[:2])
               for pair in (position, size)):
            return [*position[:2], *size[:2]]
        return None

    def overlaps(first, second):
        x, y, w, h = first
        a, b, c, d = second
        return x < a + c and a < x + w and y < b + d and b < y + h

    artifacts = {}
    for n in nodes:
        n_bounds = bounds(n)
        flags = n.get("flags") or {}
        artifacts[str(n["id"])] = {
            "type": n["type"], "title": n.get("title"), "mode": n.get("mode"),
            "flags": flags, "bounds": n_bounds,
            "outside_viewport": None if viewport is None or n_bounds is None
            else not overlaps(n_bounds, viewport),
            "groups_by_overlap": [group.get("title") for group in groups
                                  if n_bounds and len(group.get("bounding", [])) == 4
                                  and overlaps(n_bounds, group["bounding"])],
            "inputs": n.get("inputs", []), "outputs": n.get("outputs", []),
            "properties": n.get("properties", {}),
            "widgets": n.get("widgets_values"),
            "opaque": n["type"] == "RHHiddenNodes",
        }
    definitions = graph.get("definitions") or {}
    subgraphs = definitions.get("subgraphs", [])
    interfaces = {str(graph[key]["id"]): graph[key] for key in ("inputNode", "outputNode")
                  if isinstance(graph.get(key), dict) and "id" in graph[key]}
    aliases = {}
    for node_id, node in artifacts.items():
        values = node["widgets"]
        if (node["type"] in ("SetNode", "GetNode") and isinstance(values, list)
                and values and isinstance(values[0], str)):
            alias = aliases.setdefault(values[0], {"setters": [], "getters": []})
            alias["setters" if node["type"] == "SetNode" else "getters"].append(node_id)
    return {
        "scope": scope, "nodes": artifacts, "links": links, "groups": groups,
        "interface_nodes": interfaces, "inputs": graph.get("inputs", []),
        "outputs": graph.get("outputs", []),
        "named_set_get_candidates": aliases,
        "unresolved_endpoints": [
            {"link": link["id"], "endpoint": endpoint, "node": link[endpoint]}
            for link in links for endpoint in ("source", "target")
            if str(link[endpoint]) not in by_id and str(link[endpoint]) not in interfaces
        ],
        "metadata": {key: graph[key] for key in ("id", "revision", "version", "config", "extra", "state")
                     if key in graph},
        "subgraphs": [inspect_graph(sub, str(sub.get("id", sub.get("name"))), viewport)
                      for sub in subgraphs],
    }


def inspect_api(prompt):
    nodes = {}
    links = []
    for node_id, node in prompt.items():
        nodes[node_id] = {"type": node["class_type"], "inputs": node.get("inputs", {}),
                          "metadata": node.get("_meta", {}), "opaque": node["class_type"] == "RHHiddenNodes"}
        for port, value in node.get("inputs", {}).items():
            if (isinstance(value, list) and len(value) == 2 and isinstance(value[0], str)
                    and value[0] in prompt and type(value[1]) is int):
                links.append({"source": value[0], "source_slot": value[1],
                              "target": node_id, "target_port": port})
    return {"scope": "root", "nodes": nodes, "links": links, "subgraphs": []}


def analyze(path, viewport):
    raw = path.read_bytes()
    result = {"path": str(path), "sha256": hashlib.sha256(raw).hexdigest()}
    if not raw.strip():
        return dict(result, format="empty")
    try:
        doc = json.loads(raw)
    except (ValueError, UnicodeError) as exc:
        return dict(result, format="invalid_json", error=str(exc))
    if isinstance(doc, dict) and isinstance(doc.get("nodes"), list):
        result.update(format="ui", graph=inspect_graph(doc, viewport=viewport))
    else:
        prompt = doc.get("prompt", doc) if isinstance(doc, dict) else None
        if (isinstance(prompt, dict) and prompt and all(
                isinstance(value, dict) and isinstance(value.get("class_type"), str)
                for value in prompt.values())):
            result.update(format="api", graph=inspect_api(prompt))
        else:
            result["format"] = "other_json"
    return result


def flatten(graph, prefix=()):
    scope = (*prefix, graph["scope"])
    yield scope, graph
    for subgraph in graph["subgraphs"]:
        yield from flatten(subgraph, scope)


def compare(first, second):
    left = dict(flatten(first["graph"]))
    right = dict(flatten(second["graph"]))
    differences = []
    for scope in sorted(left.keys() | right.keys()):
        a, b = left.get(scope, {}), right.get(scope, {})
        a_nodes, b_nodes = a.get("nodes", {}), b.get("nodes", {})
        widgets = {}
        fields = ("type", "mode", "widgets", "inputs", "properties")
        for key in sorted(a_nodes.keys() & b_nodes.keys()):
            changes = {field: [a_nodes[key].get(field), b_nodes[key].get(field)]
                       for field in fields if a_nodes[key].get(field) != b_nodes[key].get(field)}
            if changes:
                widgets[key] = changes
        # Compare connections by their endpoints and ports, independent of link IDs.
        def connections(graph):
            return {json.dumps({k: v for k, v in link.items() if k != "id"}, sort_keys=True)
                    for link in graph.get("links", [])}

        a_edges, b_edges = connections(a), connections(b)
        types = lambda nodes: Counter(n["type"] for n in nodes.values())
        differences.append({"scope": scope, "alignment": "node IDs within matching scope",
                            "nodes_added": sorted(b_nodes.keys() - a_nodes.keys()),
                            "nodes_removed": sorted(a_nodes.keys() - b_nodes.keys()),
                            "types_added": dict(types(b_nodes) - types(a_nodes)),
                            "types_removed": dict(types(a_nodes) - types(b_nodes)),
                            "changed_nodes": widgets,
                            "links_added": [json.loads(x) for x in sorted(b_edges - a_edges)],
                            "links_removed": [json.loads(x) for x in sorted(a_edges - b_edges)]})
    return differences


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("paths", type=Path, nargs="+")
    parser.add_argument("--recursive", action="store_true", help="Recurse into directory arguments")
    parser.add_argument("--viewport", nargs=4, type=float, metavar=("X", "Y", "W", "H"),
                        help="Explicit visible rectangle in graph coordinates")
    parser.add_argument("--compare", action="store_true", help="Compare exactly two graph files")
    args = parser.parse_args()
    if args.viewport and min(args.viewport[2:]) <= 0:
        parser.error("viewport width and height must be positive")
    files = {}
    for path in args.paths:
        if not path.exists():
            parser.error(f"path does not exist: {path}")
        items = path.rglob("*") if path.is_dir() and args.recursive else (
            path.iterdir() if path.is_dir() else [path])
        for item in sorted(items):
            if item.is_file() and item.suffix.lower() == ".json":
                files[item.resolve()] = None
    results = []
    for path in files:
        try:
            results.append(analyze(path, args.viewport))
        except (OSError, ValueError, KeyError, TypeError, AttributeError) as exc:
            results.append({"path": str(path), "format": "error", "error": str(exc)})
    report = {"files": results}
    if args.compare:
        if len(results) != 2 or any("graph" not in result for result in results):
            parser.error("--compare requires exactly two valid graph files")
        report["comparison"] = compare(*results)
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return int(any(result["format"] in ("error", "invalid_json") for result in results))


if __name__ == "__main__":
    raise SystemExit(main())

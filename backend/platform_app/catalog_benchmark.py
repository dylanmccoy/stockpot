"""Replay the curated candidate retrieval examples against an isolated catalog."""
from platform_app.catalog import search


def replay(connection, household, cases):
    results = []
    for case in cases:
        candidates = search(connection, household, case["query"])
        ids = [item["id"] for item in candidates]
        expected = set(case["expected"])
        results.append({"query": case["query"], "top": ids[:3],
                        "top_one": bool(ids and ids[0] in expected),
                        "recall_at_three": len(expected.intersection(ids[:3])) / len(expected)})
    return {"dataset_version": "catalog-v1", "cases": results,
            "top_one": sum(r["top_one"] for r in results),
            "total": len(results)}

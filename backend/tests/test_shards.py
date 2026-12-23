"""CI splits the suite with `--shard`. Every test must land in exactly one part."""
import pytest

from tests.conftest import shard


@pytest.mark.parametrize("count", [1, 2, 3, 7])
def test_shards_cover_every_test_once(count):
    items = list(range(100))
    parts = [shard(items, f"{index}/{count}") for index in range(1, count + 1)]
    assert sorted(sum(parts, [])) == items


@pytest.mark.parametrize("spec", ["0/2", "3/2"])
def test_a_shard_outside_the_range_is_refused(spec):
    with pytest.raises(pytest.UsageError):
        shard([1, 2], spec)

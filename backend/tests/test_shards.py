"""CI splits the suite with `--shard`. Every test must land in exactly one part."""
import pytest

from tests.conftest import long_first, shard


@pytest.mark.parametrize("count", [1, 2, 3, 7])
def test_shards_cover_every_test_once(count):
    items = list(range(100))
    parts = [shard(items, f"{index}/{count}") for index in range(1, count + 1)]
    assert sorted(sum(parts, [])) == items


@pytest.mark.parametrize("spec", ["0/2", "3/2"])
def test_a_shard_outside_the_range_is_refused(spec):
    with pytest.raises(pytest.UsageError):
        shard([1, 2], spec)


@pytest.mark.parametrize("workers", [1, 5, 6, 12])
@pytest.mark.parametrize("long", [set(), {99}, set(range(40, 54)), set(range(100))])
def test_every_worker_starts_with_its_share_of_the_long_tests(workers, long):
    dealt = long_first(list(range(100)), long.__contains__, workers)
    assert sorted(dealt) == list(range(100))
    shares = []
    for number in range(workers):  # As `--dist worksteal` cuts the list.
        size = len(dealt) // (workers - number)
        part, dealt = dealt[:size], dealt[size:]
        shares.append(sum(item in long for item in part))
        assert all(item in long for item in part[:shares[-1]])
    assert max(shares) - min(shares) <= 1

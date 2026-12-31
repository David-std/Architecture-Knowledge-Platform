import sys

import pytest

from app.memory import release_memory


@pytest.mark.skipif(not sys.platform.startswith("linux"), reason="only glibc gives it back")
def test_what_a_document_leaves_behind_is_given_back() -> None:
    def resident() -> int:
        with open("/proc/self/status") as status:
            line = next(line for line in status if line.startswith("RssAnon"))
        return int(line.split()[1])

    # Small pieces, with the last one kept: the heap cannot shrink by itself.
    pieces = [bytes(100_000) + bytes([index % 256]) for index in range(3_000)]
    kept = pieces[-1]
    before = resident()
    del pieces
    release_memory()
    assert kept
    assert before - resident() > 200_000

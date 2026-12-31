"""Gives back the memory that reading a document leaves behind.

Reading pages in several threads leaves the C allocator with gigabytes that
nobody uses and that the system does not get back, on a computer that somebody
else is using too.
"""

from __future__ import annotations

import ctypes
import gc
import sys


def release_memory() -> None:
    gc.collect()
    if sys.platform.startswith("linux"):
        # Only glibc has it; without it there is nothing to ask for.
        trim = getattr(ctypes.CDLL(None), "malloc_trim", None)
        if trim is not None:
            trim(0)

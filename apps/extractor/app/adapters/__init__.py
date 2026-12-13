"""Document intelligence adapters."""

from .deterministic import DeterministicTextAdapter
from .optional import DoclingAdapter

__all__ = [
    "DeterministicTextAdapter",
    "DoclingAdapter",
]

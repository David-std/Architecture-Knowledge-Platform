"""Minimal invariants for the HTTP SOURCE retrieval evaluator."""
from __future__ import annotations
import importlib.util
from pathlib import Path
import unittest

module_path = Path(__file__).with_name("s2-http-source-recall.py")
spec = importlib.util.spec_from_file_location("s2_http_source_recall", module_path)
assert spec and spec.loader
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

class SourceRecallScoring(unittest.TestCase):
    def test_quote_nearest_utf16_locator(self):
        raw = "😀 header. Sentence A. Sentence A."
        quote="Sentence A."
        second=raw.rfind(quote)
        self.assertEqual(mod.locate_quote(raw, quote, mod.utf16_position(raw, second)), (second,second+len(quote)))

    def test_quote_owner_locator_mismatch_fails(self):
        with self.assertRaises(ValueError):
            mod.locate_quote("a "*40 + "Sentence A.", "Sentence A.", 0)

    def test_body_unique_exact_and_normalized(self):
        self.assertEqual(mod.locate_body("A Rust versions are managed with rustup. B", "Rust versions are managed with rustup."), (2,40))
        self.assertIsNotNone(mod.locate_body("A Rust versions\nare managed\twith rustup. B", "Rust versions are managed with rustup."))

    def test_ambiguous_is_not_silently_positive(self):
        self.assertIsNone(mod.locate_body("Rust versions are managed. Rust versions are managed.", "Rust versions are managed."))

    def test_union_coverage_not_double_counted(self):
        self.assertFalse(mod.coverage([(0,7),(5,12)],[(0,15)]))
        self.assertTrue(mod.coverage([(0,8),(8,15)],[(0,15)]))

    def test_multiple_quotes_all_required(self):
        self.assertFalse(mod.coverage([(0,20)],[(0,8),(30,38)]))

if __name__=="__main__":
    unittest.main()

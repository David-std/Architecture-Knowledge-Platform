"""Synthetic Spanish Snowball stemming tests for SOURCE candidate generation."""
import importlib.util
import inspect
import unittest
from pathlib import Path

p=Path(__file__).with_name("s2_spanish_snowball_stage1.py")
spec=importlib.util.spec_from_file_location("s2_spanish",p)
assert spec and spec.loader
module=importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

class SpanishStemmingTests(unittest.TestCase):
    def test_spanish_morphology_matches_plural_and_singular(self):
        self.assertEqual(module.stems("conciliaciones bancarias"),
                         module.stems("conciliación bancaria"))

    def test_question_and_verified_original_only(self):
        self.assertEqual(list(inspect.signature(module.spanish_candidates).parameters),
                         ["question","originals","excluded"])

    def test_exact_original_span_preserved(self):
        original="La autorización bancaria permite revisar movimientos contables."
        windows=module.spanish_candidates(
            "¿Qué autorizaciones bancarias revisan los movimientos contables?",
            {"sha":original},[])
        self.assertTrue(windows)
        self.assertEqual(windows[0][2],original)

    def test_unrelated_source_does_not_forge_evidence(self):
        self.assertEqual(module.spanish_candidates(
            "autorizaciones bancarias",{"sha":"Rocks and mountain passes"},[]),[])

    def test_original_span_exclusion_preserved(self):
        source="La conciliación bancaria revisa los movimientos."
        self.assertEqual(module.spanish_candidates(
            "conciliaciones bancarias",{"sha":source},[("sha",0,len(source))]),[])

    def test_bounded_candidate_budget(self):
        original=("Autorizaciones bancarias y conciliaciones contables "+
                  "con movimientos registrados. ")*200
        result=module.spanish_candidates("autorización bancaria conciliación contable",
                                         {"sha":original},[])
        self.assertLessEqual(len(result),12)

if __name__=="__main__":
    unittest.main()

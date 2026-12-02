"""Synthetic, no-private-source checks for automated-only G50 gate math."""
import importlib.util
import unittest
from pathlib import Path

SCRIPT=Path(__file__).with_name("s2-score-automated-development-gate.py")
spec=importlib.util.spec_from_file_location("g50",SCRIPT)
g50=importlib.util.module_from_spec(spec)
assert spec.loader is not None
spec.loader.exec_module(g50)

class TestG50AutomatedGate(unittest.TestCase):
    def test_zero_of_eight_is_not_certified_ten_percent_far(self):
        lo,hi=g50.wilson(0,8)
        self.assertEqual(lo,0)
        self.assertGreater(hi,0.10)
        self.assertAlmostEqual(hi,0.32440756488388023)

    def test_eight_of_eight_has_uncertainty(self):
        lo,hi=g50.wilson(8,8)
        self.assertLess(lo,0.80)
        self.assertEqual(hi,1)

    def test_invalid_rate_inputs_rejected(self):
        for k,n in ((-1,8),(9,8),(0,0),(0,-1)):
            with self.subTest(k=k,n=n):
                with self.assertRaisesRegex(ValueError,"INVALID_WILSON_INPUT"):
                    g50.wilson(k,n)

if __name__=="__main__":
    unittest.main()

"""Independent synthetic checks for G58 denominator and stage semantics."""
import importlib.util
import unittest
from pathlib import Path

P = Path(__file__).with_name("s2-reconcile-benchmark-metrics.py")
spec=importlib.util.spec_from_file_location("g58",P)
assert spec is not None and spec.loader is not None
g58=importlib.util.module_from_spec(spec)
spec.loader.exec_module(g58)

def item(language,category,visible,admitted,aff,valid):
 return {
  "language":language,
  "category":category,
  "referenceQuoteVisible":visible,
  "applicationAdmittedHits":admitted,
  "httpStatus":200,
  "writerStatus":"STRUCTURALLY_VALID" if valid else "REJECTED",
  "formalAffirmative":aff,
  "affirmativeQuoteCitationProxy":aff and visible,
  "notProductAdmittedContext":True,
 }

class TestG58Funnel(unittest.TestCase):
 def test_stage_counts_are_not_interchanged(self):
  rows=[
   item("en","ANSWERABLE_EXPLICIT",True,0,True,True),
   item("es","ANSWERABLE_EXPLICIT",True,1,True,True),
   item("en","NOT_ANSWERABLE",False,0,True,True),
   item("es","AMBIGUOUS",False,1,False,False),
  ]
  r=g58.current_funnel(rows)
  a=r["all"]
  self.assertEqual(a["questions"],4)
  self.assertEqual(a["provisionalSourcePositiveQuestions"],2)
  self.assertEqual(a["positiveLiteralReferenceVisibleTop4"],2)
  self.assertEqual(a["positiveVisibleButNoSearchAdmission"],1)
  self.assertEqual(a["positiveVisibleAndSomeHitAdmitted"],1)
  self.assertEqual(a["searchAnyAdmittedQuestions"],2)
  self.assertEqual(a["positiveSomeHitAdmitted"],1)
  self.assertEqual(a["negativeSomeHitAdmitted"],0)
  self.assertEqual(a["negativeFormalAffirmativesRequireReview"],1)
  self.assertEqual(a["writerStructurallyRejected"],1)
  self.assertEqual(a["searchAnyAdmittedRateOfAllQuestionsPct"],50.0)
  self.assertEqual(r["en"]["searchAnyAdmittedQuestions"],0)
  self.assertEqual(r["es"]["searchAnyAdmittedQuestions"],2)
  self.assertTrue(a["writerExecutedOnExploratoryNotProductAdmitted"])

 def test_invalid_percentage_denominator_does_not_become_success(self):
  for args in ((0,0),(2,1),(-1,5),(1,-1)):
   with self.subTest(args=args):
    with self.assertRaisesRegex(ValueError,"RATE_DENOMINATOR_INVALID"):
     g58.percent(*args)

 def test_normal_percentage_has_numeric_not_semantic_label(self):
  self.assertEqual(g58.percent(83,93),89.25)
  self.assertEqual(g58.percent(58,200),29.0)

 def test_missing_or_misaligned_label_category_fails(self):
  rows=[item("en","UNKNOWN",False,0,False,True)]
  with self.assertRaisesRegex(ValueError,"ROW_PARTITION_all"):
   g58.current_funnel(rows)

 def test_duplicate_category_coverage_is_disjoint(self):
  rows=[
   item("en","ANSWERABLE_EXPLICIT",True,1,True,True),
   item("en","NOT_ANSWERABLE",True,0,False,True),
  ]
  a=g58.current_funnel(rows)["all"]
  self.assertEqual(a["positiveLiteralReferenceVisibleTop4"],1)
  self.assertEqual(a["negativeFormalAffirmativesRequireReview"],0)

if __name__=="__main__":
 unittest.main()
